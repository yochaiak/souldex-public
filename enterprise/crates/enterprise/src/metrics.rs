//! Workspace-shared, versioned financial metric declarations.
//! The catalog authorizes metadata and approval only. An analytical worker
//! must validate the current physical schema, row grain and actual calculation.
use crate::audit::{
    context_live, insert_audit, wall_ms, AuditKind, AuditOutcome, AuditRecord, AuditStore,
    StoreError,
};
use crate::auth::{valid_id, Action, ExecutionContext, Scope, SourceRef};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fmt, path::Path, time::Duration};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_metric_heads(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, metric TEXT NOT NULL, owner TEXT NOT NULL,
 latest_version INTEGER NOT NULL CHECK(latest_version>0),
 active_version INTEGER CHECK(active_version>0 AND active_version<=latest_version),
 PRIMARY KEY(tenant,workspace,metric),
 FOREIGN KEY(tenant,owner) REFERENCES enterprise_accounts(tenant,actor)
);
CREATE TABLE IF NOT EXISTS enterprise_metric_versions(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, metric TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, acl_revision INTEGER NOT NULL CHECK(acl_revision>0),
 definition TEXT NOT NULL, definition_hash TEXT NOT NULL,
 proposed_revision INTEGER NOT NULL CHECK(proposed_revision>0), proposed_ms INTEGER NOT NULL CHECK(proposed_ms>=0),
 PRIMARY KEY(tenant,workspace,metric,version),
 FOREIGN KEY(tenant,workspace,metric) REFERENCES enterprise_metric_heads(tenant,workspace,metric)
);
CREATE TABLE IF NOT EXISTS enterprise_metric_approvals(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, metric TEXT NOT NULL, version INTEGER NOT NULL,
 reviewer TEXT NOT NULL, approved_revision INTEGER NOT NULL CHECK(approved_revision>0),
 approved_ms INTEGER NOT NULL CHECK(approved_ms>=0),
 PRIMARY KEY(tenant,workspace,metric,version),
 FOREIGN KEY(tenant,workspace,metric,version) REFERENCES enterprise_metric_versions(tenant,workspace,metric,version),
 FOREIGN KEY(tenant,reviewer) REFERENCES enterprise_accounts(tenant,actor)
);
CREATE INDEX IF NOT EXISTS enterprise_metric_source
 ON enterprise_metric_versions(tenant,workspace,source_id,source_version,acl_revision);
CREATE INDEX IF NOT EXISTS enterprise_metric_inbox
 ON enterprise_metric_versions(tenant,workspace,source_id,source_version,acl_revision,metric,version);
CREATE TRIGGER IF NOT EXISTS enterprise_metric_versions_immutable BEFORE UPDATE ON enterprise_metric_versions
BEGIN SELECT RAISE(ABORT,'metric_version_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_versions_no_delete BEFORE DELETE ON enterprise_metric_versions
BEGIN SELECT RAISE(ABORT,'metric_version_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_versions_no_replace BEFORE INSERT ON enterprise_metric_versions
WHEN EXISTS(SELECT 1 FROM enterprise_metric_versions WHERE tenant=NEW.tenant AND workspace=NEW.workspace
 AND metric=NEW.metric AND version=NEW.version)
BEGIN SELECT RAISE(ABORT,'metric_version_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_approvals_immutable BEFORE UPDATE ON enterprise_metric_approvals
BEGIN SELECT RAISE(ABORT,'metric_approval_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_approvals_no_delete BEFORE DELETE ON enterprise_metric_approvals
BEGIN SELECT RAISE(ABORT,'metric_approval_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_approvals_no_replace BEFORE INSERT ON enterprise_metric_approvals
WHEN EXISTS(SELECT 1 FROM enterprise_metric_approvals WHERE tenant=NEW.tenant AND workspace=NEW.workspace
 AND metric=NEW.metric AND version=NEW.version)
BEGIN SELECT RAISE(ABORT,'metric_approval_immutable'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_heads_valid_update BEFORE UPDATE ON enterprise_metric_heads
WHEN NEW.tenant<>OLD.tenant OR NEW.workspace<>OLD.workspace OR NEW.metric<>OLD.metric OR NEW.owner<>OLD.owner
 OR NEW.latest_version<OLD.latest_version OR (NEW.active_version IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM enterprise_metric_approvals WHERE tenant=NEW.tenant AND workspace=NEW.workspace
   AND metric=NEW.metric AND version=NEW.active_version))
BEGIN SELECT RAISE(ABORT,'metric_head_invalid'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_metric_heads_no_replace BEFORE INSERT ON enterprise_metric_heads
WHEN EXISTS(SELECT 1 FROM enterprise_metric_heads WHERE tenant=NEW.tenant AND workspace=NEW.workspace AND metric=NEW.metric)
BEGIN SELECT RAISE(ABORT,'metric_head_immutable'); END;
";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MetricError {
    Invalid,
    Denied,
    Stale,
    Conflict,
    NotFound,
    Storage,
}
impl fmt::Display for MetricError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "invalid metric definition or request",
            Self::Denied => "metric authorization denied",
            Self::Stale => "metric authorization changed or expired",
            Self::Conflict => "metric version conflict",
            Self::NotFound => "authorized metric version unavailable",
            Self::Storage => "metric catalog unavailable",
        })
    }
}
impl std::error::Error for MetricError {}
impl From<rusqlite::Error> for MetricError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}
impl From<StoreError> for MetricError {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::PolicyChanged => Self::Stale,
            StoreError::AuthorizationScope => Self::Denied,
            StoreError::Conflict => Self::Conflict,
            StoreError::Invalid(_) => Self::Invalid,
            _ => Self::Storage,
        }
    }
}
pub type Result<T> = std::result::Result<T, MetricError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ColumnType {
    Integer { bits: u16, unsigned: bool },
    Decimal { precision: u8, scale: u8 },
    Text,
    Date,
    Boolean,
    Float { bits: u8 },
    Timestamp,
}
impl ColumnType {
    fn valid(&self) -> bool {
        match self {
            Self::Integer { bits, .. } => matches!(*bits, 8 | 16 | 32 | 64 | 128),
            Self::Decimal { precision, scale } => {
                (1..=38).contains(precision) && scale <= precision
            }
            Self::Float { bits } => matches!(*bits, 32 | 64),
            _ => true,
        }
    }
    fn exact_number(&self) -> bool {
        matches!(self, Self::Integer { .. } | Self::Decimal { .. })
    }
    fn key(&self) -> bool {
        self.exact_number() || *self == Self::Text
    }
    fn period(&self) -> bool {
        self.key() || *self == Self::Date
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExpectedColumn {
    pub name: String,
    pub column_type: ColumnType,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CurrencyScale {
    Major,
    Minor,
    Thousands,
    Millions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Currency {
    /// Explicit three-letter source code. No conversion or ISO inference.
    pub code: String,
    pub scale: CurrencyScale,
    pub column: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeriodGrain {
    FiscalYear,
    FiscalQuarter,
    Month,
    Day,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Period {
    pub column: String,
    pub grain: PeriodGrain,
    pub value_type: ColumnType,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricDefinition {
    pub name: String,
    pub source: SourceRef,
    /// Complete expected ordered schema of the one registered tabular source.
    pub schema: Vec<ExpectedColumn>,
    /// This catalog supports an additive sum, with no user SQL or expressions.
    pub amount_column: String,
    pub currency: Currency,
    pub period: Period,
    /// The worker must verify the asserted unique, non-null row key.
    pub record_key: String,
}

fn label(value: &str, maximum: usize) -> bool {
    !value.is_empty()
        && value.len() <= maximum
        && value.trim() == value
        && !value.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' |
                    '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
}

impl MetricDefinition {
    pub fn validate(&self) -> Result<()> {
        if !label(&self.name, 256)
            || !valid_id(&self.source.id)
            || !valid_id(&self.source.version)
            || self.source.acl_revision == 0
            || self.source.acl_revision >= i64::MAX as u64
            || !(4..=256).contains(&self.schema.len())
            || self.currency.code.len() != 3
            || !self.currency.code.bytes().all(|b| b.is_ascii_uppercase())
        {
            return Err(MetricError::Invalid);
        }
        let mut names = HashSet::new();
        for field in &self.schema {
            if !label(&field.name, 256)
                || !field.column_type.valid()
                || !names.insert(field.name.to_lowercase())
            {
                return Err(MetricError::Invalid);
            }
        }
        let distinct: HashSet<_> = [
            &self.amount_column,
            &self.currency.column,
            &self.period.column,
            &self.record_key,
        ]
        .into_iter()
        .collect();
        if distinct.len() != 4 {
            return Err(MetricError::Invalid);
        }
        let column = |name: &str| {
            self.schema
                .iter()
                .find(|field| field.name == name)
                .map(|field| &field.column_type)
                .ok_or(MetricError::Invalid)
        };
        let period = column(&self.period.column)?;
        if !column(&self.amount_column)?.exact_number()
            || *column(&self.currency.column)? != ColumnType::Text
            || !column(&self.record_key)?.key()
            || !period.period()
            || *period != self.period.value_type
        {
            return Err(MetricError::Invalid);
        }
        Ok(())
    }

    fn encode(&self) -> Result<(String, String)> {
        self.validate()?;
        let body = serde_json::to_string(self).map_err(|_| MetricError::Invalid)?;
        if body.len() > 64 * 1024 {
            return Err(MetricError::Invalid);
        }
        let digest = hash(body.as_bytes());
        Ok((body, digest))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MetricVersion {
    pub id: String,
    pub version: u64,
    pub owner: String,
    pub reviewer: Option<String>,
    pub definition: MetricDefinition,
    pub definition_sha256: String,
    pub proposed_policy_revision: u64,
    pub proposed_ms: i64,
    pub approved_policy_revision: Option<u64>,
    pub approved_ms: Option<i64>,
    pub active: bool,
}

/// Compact discovery metadata. The full declaration is fetched by explicitly
/// opening the draft under a new authorization context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MetricDraftSummary {
    pub id: String,
    pub version: u64,
    pub name: String,
    pub owner: String,
    pub definition_sha256: String,
    pub proposed_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MetricDraftPage {
    pub items: Vec<MetricDraftSummary>,
    pub next_after: Option<String>,
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn source_context<'a>(context: &'a ExecutionContext, actions: &[Action]) -> Result<&'a SourceRef> {
    if !actions.contains(&context.action()) || context.sources().len() != 1 {
        return Err(MetricError::Denied);
    }
    Ok(&context.sources()[0])
}

fn identifier(id: &str, version: u64) -> Result<()> {
    if !valid_id(id) || version == 0 || version >= i64::MAX as u64 {
        return Err(MetricError::Invalid);
    }
    Ok(())
}

fn sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn emit(
    db: &Connection,
    context: &ExecutionContext,
    id: &str,
    version: u64,
    operation: &'static str,
    definition_hash: &str,
    source: &SourceRef,
) -> Result<()> {
    // The public audit log carries opaque hashes and operation names, not
    // human metric names, fields, raw declarations or source identifiers.
    let scope = context.scope();
    let resource = hash(
        serde_json::json!([1, &scope.tenant, &scope.workspace, id])
            .to_string()
            .as_bytes(),
    );
    let binding = hash(
        serde_json::json!([1, [[&source.id, &source.version, source.acl_revision]]])
            .to_string()
            .as_bytes(),
    );
    let digest = hash(
        serde_json::json!([1, operation, version, definition_hash])
            .to_string()
            .as_bytes(),
    );
    insert_audit(
        db,
        AuditRecord {
            sequence: 0,
            scope: scope.clone(),
            time_ms: wall_ms()?,
            policy_revision: context.policy_revision(),
            kind: AuditKind::Access,
            outcome: AuditOutcome::Succeeded,
            resource: resource.clone(),
            operation: operation.into(),
            correlation: resource,
            worker: None,
            fence: None,
            digest: Some(digest),
            reason: None,
            previous_hash: None,
            hash: String::new(),
            source_binding: Some(binding),
        },
    )?;
    Ok(())
}

const SELECT_VERSION: &str = "
SELECT h.metric,v.version,h.owner,a.reviewer,v.definition,v.definition_hash,
 v.proposed_revision,v.proposed_ms,a.approved_revision,a.approved_ms,
 COALESCE(h.active_version=v.version,0)
FROM enterprise_metric_heads h JOIN enterprise_metric_versions v
 ON v.tenant=h.tenant AND v.workspace=h.workspace AND v.metric=h.metric
LEFT JOIN enterprise_metric_approvals a
 ON a.tenant=v.tenant AND a.workspace=v.workspace AND a.metric=v.metric AND a.version=v.version
WHERE h.tenant=?1 AND h.workspace=?2 AND v.source_id=?3 AND v.source_version=?4 AND v.acl_revision=?5
";

fn read_version(row: &Row<'_>) -> rusqlite::Result<(MetricVersion, String)> {
    let body: String = row.get(4)?;
    let digest: String = row.get(5)?;
    if body.len() > 64 * 1024 || hash(body.as_bytes()) != digest {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let definition: MetricDefinition =
        serde_json::from_str(&body).map_err(|_| rusqlite::Error::InvalidQuery)?;
    definition
        .validate()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    let metric = MetricVersion {
        id: row.get(0)?,
        version: row.get(1)?,
        owner: row.get(2)?,
        reviewer: row.get(3)?,
        definition,
        definition_sha256: digest.clone(),
        proposed_policy_revision: row.get(6)?,
        proposed_ms: row.get(7)?,
        approved_policy_revision: row.get(8)?,
        approved_ms: row.get(9)?,
        active: row.get(10)?,
    };
    if metric.active
        && (metric.reviewer.is_none() || metric.reviewer.as_ref() == Some(&metric.owner))
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok((metric, digest))
}

enum Lookup {
    Active,
    Draft,
    Version,
}

fn lookup(
    db: &Connection,
    scope: &Scope,
    source: &SourceRef,
    id: &str,
    version: u64,
    mode: Lookup,
) -> Result<(MetricVersion, String)> {
    let condition = match mode {
        Lookup::Active => " AND h.active_version=v.version AND a.reviewer IS NOT NULL",
        Lookup::Draft => " AND h.latest_version=v.version AND a.reviewer IS NULL",
        Lookup::Version => "",
    };
    let query = format!("{SELECT_VERSION} AND h.metric=?6 AND v.version=?7{condition}");
    let result = db
        .query_row(
            &query,
            params![
                scope.tenant,
                scope.workspace,
                source.id,
                source.version,
                source.acl_revision,
                id,
                version
            ],
            read_version,
        )
        .optional()?
        .ok_or(MetricError::NotFound)?;
    if result.0.definition.source != *source {
        return Err(MetricError::Storage);
    }
    Ok(result)
}

/// Fence completion of a metric job against retirement or supersession.
/// The caller holds the shared database's immediate completion transaction.
/// No additional connection or transaction may separate this check from the
/// effect it authorizes.
pub(crate) fn verify_active_in_transaction(
    db: &Connection,
    context: &ExecutionContext,
    id: &str,
    version: u64,
    expected: &MetricDefinition,
) -> Result<()> {
    verify_metric_for_action(db, context, id, version, expected, &[Action::SubmitJob])
}

pub(crate) fn verify_artifact_metric_in_transaction(
    db: &Connection,
    context: &ExecutionContext,
    id: &str,
    version: u64,
    expected: &MetricDefinition,
) -> Result<()> {
    verify_metric_for_action(db, context, id, version, expected, &[Action::Export, Action::ApproveOperation])
}

fn verify_metric_for_action(
    db: &Connection,
    context: &ExecutionContext,
    id: &str,
    version: u64,
    expected: &MetricDefinition,
    actions: &[Action],
) -> Result<()> {
    if db.is_autocommit() {
        return Err(MetricError::Storage);
    }
    identifier(id, version)?;
    let source = source_context(context, actions)?;
    context_live(db, context, wall_ms()?)?;
    let (metric, _) = lookup(db, context.scope(), source, id, version, Lookup::Active)?;
    if &metric.definition != expected {
        return Err(MetricError::Conflict);
    }
    context_live(db, context, wall_ms()?)?;
    Ok(())
}

/// Use the same service-controlled SQLite file as the policy and audit stores.
pub struct MetricStore {
    db: Connection,
}
impl MetricStore {
    pub fn open(path: &Path) -> Result<Self> {
        if !path
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_file())
        {
            return Err(MetricError::Invalid);
        }
        // Initialize the existing shared audit schema and WAL configuration.
        drop(AuditStore::open(path)?);
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        db.pragma_update(None, "synchronous", "FULL")?;
        // Refuse a standalone database which has no policy-store identity.
        let identity: String = db.query_row(
            "SELECT id FROM enterprise_policy_store WHERE singleton=1",
            [],
            |row| row.get(0),
        )?;
        if !valid_id(&identity) {
            return Err(MetricError::Storage);
        }
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// The owner is always the authenticated submitting member. Updating a
    /// definition creates a new draft with compare-and-swap version semantics.
    /// A previously approved version remains active while review is pending.
    pub fn propose(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        expected_version: Option<u64>,
        definition: MetricDefinition,
    ) -> Result<MetricVersion> {
        let source = source_context(context, &[Action::SubmitJob])?;
        if !valid_id(id) {
            return Err(MetricError::Invalid);
        }
        if source != &definition.source {
            return Err(MetricError::Denied);
        }
        if let Some(version) = expected_version {
            identifier(id, version)?;
        }
        let (body, digest) = definition.encode()?;
        let scope = context.scope();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let head: Option<(String, u64)> = tx
            .query_row(
                "SELECT owner,latest_version FROM enterprise_metric_heads
             WHERE tenant=?1 AND workspace=?2 AND metric=?3",
                params![scope.tenant, scope.workspace, id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let version = match (head, expected_version) {
            (None, None) => {
                tx.execute(
                    "INSERT INTO enterprise_metric_heads(tenant,workspace,metric,owner,latest_version)
                     VALUES(?1,?2,?3,?4,1)",
                    params![scope.tenant,scope.workspace,id,scope.actor],
                )?;
                1
            }
            (Some((owner, current)), Some(expected))
                if owner == scope.actor && current == expected =>
            {
                let next = current.checked_add(1).ok_or(MetricError::Conflict)?;
                identifier(id, next)?;
                if tx.execute(
                    "UPDATE enterprise_metric_heads SET latest_version=?1
                     WHERE tenant=?2 AND workspace=?3 AND metric=?4 AND owner=?5 AND latest_version=?6",
                    params![next,scope.tenant,scope.workspace,id,scope.actor,current],
                )? != 1 {
                    return Err(MetricError::Conflict);
                }
                next
            }
            _ => return Err(MetricError::Conflict),
        };
        tx.execute(
            "INSERT INTO enterprise_metric_versions(tenant,workspace,metric,version,source_id,source_version,
             acl_revision,definition,definition_hash,proposed_revision,proposed_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![scope.tenant,scope.workspace,id,version,source.id,source.version,source.acl_revision,
             body,digest,context.policy_revision(),now],
        )?;
        emit(
            &tx,
            context,
            id,
            version,
            "metric_proposed",
            &digest,
            source,
        )?;
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(MetricVersion {
            id: id.into(),
            version,
            owner: scope.actor.clone(),
            reviewer: None,
            definition,
            definition_sha256: digest,
            proposed_policy_revision: context.policy_revision(),
            proposed_ms: now,
            approved_policy_revision: None,
            approved_ms: None,
            active: false,
        })
    }

    /// An independently authorized reviewer can inspect the latest draft's
    /// exact source-bound declaration before making an approval decision.
    pub fn review_definition(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
    ) -> Result<MetricVersion> {
        identifier(id, version)?;
        let source = source_context(context, &[Action::ApproveMetric])?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let (metric, _) = lookup(&tx, context.scope(), source, id, version, Lookup::Draft)?;
        if metric.owner == context.scope().actor {
            return Err(MetricError::Denied);
        }
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(metric)
    }

    /// A proposing member may reopen their current unapproved declaration
    /// from the exact source. Another member's draft is unavailable here.
    pub fn owner_draft(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
    ) -> Result<MetricVersion> {
        identifier(id, version)?;
        let source = source_context(context, &[Action::SubmitJob])?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let (metric, _) = lookup(&tx, context.scope(), source, id, version, Lookup::Draft)?;
        if metric.owner != context.scope().actor {
            return Err(MetricError::NotFound);
        }
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(metric)
    }

    /// Discover latest unapproved drafts from other actors in this source.
    /// Pagination is by opaque metric ID, within the same fresh scope.
    /// Approval, retirement and new proposals may change a later page.
    pub fn review_pending(
        &mut self,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: u32,
    ) -> Result<MetricDraftPage> {
        self.pending(context, after, limit, false)
    }

    /// Discover the submitting member's own pending drafts after restart.
    pub fn owner_pending(
        &mut self,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: u32,
    ) -> Result<MetricDraftPage> {
        self.pending(context, after, limit, true)
    }

    fn pending(
        &mut self,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: u32,
        own: bool,
    ) -> Result<MetricDraftPage> {
        let action = if own {
            Action::SubmitJob
        } else {
            Action::ApproveMetric
        };
        let source = source_context(context, &[action])?;
        if !(1..=100).contains(&limit) || after.is_some_and(|cursor| !valid_id(cursor)) {
            return Err(MetricError::Invalid);
        }
        let scope = context.scope();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let items = {
            // Both predicates are fixed here. The authorized source, actor,
            // cursor and page size are always bound as parameters.
            let actor = if own { "=" } else { "<>" };
            let mut stmt = tx.prepare(&format!(
                "{SELECT_VERSION} AND h.latest_version=v.version AND a.reviewer IS NULL
                 AND h.owner{actor}?6 AND h.metric>?7 ORDER BY h.metric LIMIT ?8"
            ))?;
            let rows = stmt.query_map(
                params![
                    scope.tenant,
                    scope.workspace,
                    source.id,
                    source.version,
                    source.acl_revision,
                    scope.actor,
                    after.unwrap_or(""),
                    limit + 1
                ],
                read_version,
            )?;
            let mut items = Vec::new();
            for row in rows {
                let (metric, _) = row?;
                if metric.definition.source != *source
                    || metric.reviewer.is_some()
                    || metric.active
                    || (metric.owner == scope.actor) != own
                {
                    return Err(MetricError::Storage);
                }
                items.push(MetricDraftSummary {
                    id: metric.id,
                    version: metric.version,
                    name: metric.definition.name,
                    owner: metric.owner,
                    definition_sha256: metric.definition_sha256,
                    proposed_ms: metric.proposed_ms,
                });
            }
            items
        };
        let mut items = items;
        let next_after = if items.len() > limit as usize {
            items.pop();
            items.last().map(|item| item.id.clone())
        } else {
            None
        };
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(MetricDraftPage { items, next_after })
    }

    /// Approval asserts the reviewer's acceptance of the *declaration*.
    /// It does not assert that any source was parsed or any sum verified.
    pub fn approve(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
        definition_sha256: &str,
    ) -> Result<MetricVersion> {
        identifier(id, version)?;
        if !sha256(definition_sha256) {
            return Err(MetricError::Invalid);
        }
        let source = source_context(context, &[Action::ApproveMetric])?;
        let scope = context.scope();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let (mut metric, digest) = lookup(&tx, scope, source, id, version, Lookup::Version)?;
        if scope.actor == metric.owner {
            return Err(MetricError::Denied);
        }
        let latest: u64 = tx.query_row(
            "SELECT latest_version FROM enterprise_metric_heads WHERE tenant=?1 AND workspace=?2 AND metric=?3",
            params![scope.tenant, scope.workspace, id],
            |row| row.get(0),
        )?;
        if metric.reviewer.is_some() || latest != version || digest != definition_sha256 {
            return Err(MetricError::Conflict);
        }
        tx.execute(
            "INSERT INTO enterprise_metric_approvals(tenant,workspace,metric,version,reviewer,approved_revision,approved_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![scope.tenant,scope.workspace,id,version,scope.actor,context.policy_revision(),now],
        )?;
        if tx.execute(
            "UPDATE enterprise_metric_heads SET active_version=?1
             WHERE tenant=?2 AND workspace=?3 AND metric=?4 AND latest_version=?1",
            params![version, scope.tenant, scope.workspace, id],
        )? != 1
        {
            return Err(MetricError::Conflict);
        }
        emit(
            &tx,
            context,
            id,
            version,
            "metric_approved",
            &digest,
            source,
        )?;
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        metric.active = true;
        metric.reviewer = Some(scope.actor.clone());
        metric.approved_policy_revision = Some(context.policy_revision());
        metric.approved_ms = Some(now);
        Ok(metric)
    }

    /// Disable the currently active version without modifying its declaration
    /// or approval history. A newly proposed version needs a new review.
    pub fn retire(&mut self, context: &ExecutionContext, id: &str, version: u64) -> Result<()> {
        identifier(id, version)?;
        let source = source_context(context, &[Action::ApproveMetric])?;
        let scope = context.scope();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let (_, digest) = lookup(&tx, scope, source, id, version, Lookup::Active)?;
        if tx.execute(
            "UPDATE enterprise_metric_heads SET active_version=NULL
             WHERE tenant=?1 AND workspace=?2 AND metric=?3 AND active_version=?4",
            params![scope.tenant, scope.workspace, id, version],
        )? != 1
        {
            return Err(MetricError::Conflict);
        }
        emit(&tx, context, id, version, "metric_retired", &digest, source)?;
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(())
    }

    /// A run must reference the active approved version explicitly, using a
    /// fresh submit context for its exact source. Call again before execution
    /// and before accepting a finished result, as approvals can change.
    pub fn execution_definition(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
    ) -> Result<MetricVersion> {
        self.active_definition(context, id, version, &[Action::SubmitJob])
    }

    pub(crate) fn artifact_definition(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
    ) -> Result<MetricVersion> {
        self.active_definition(context, id, version, &[Action::Export, Action::ApproveOperation])
    }

    fn active_definition(
        &mut self,
        context: &ExecutionContext,
        id: &str,
        version: u64,
        actions: &[Action],
    ) -> Result<MetricVersion> {
        identifier(id, version)?;
        let source = source_context(context, actions)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let (metric, _) = lookup(&tx, context.scope(), source, id, version, Lookup::Active)?;
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(metric)
    }

    /// Return only active approved declarations for the exact authorized
    /// source, never other members' drafts or another source's metadata.
    pub fn list_approved(
        &mut self,
        context: &ExecutionContext,
        limit: u32,
    ) -> Result<Vec<MetricVersion>> {
        let source = source_context(context, &[Action::Read, Action::Analyze, Action::SubmitJob])?;
        if !(1..=100).contains(&limit) {
            return Err(MetricError::Invalid);
        }
        let scope = context.scope();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, wall_ms()?)?;
        let rows = {
            let mut stmt = tx.prepare(&format!(
                "{SELECT_VERSION} AND h.active_version=v.version AND a.reviewer IS NOT NULL
                 ORDER BY h.metric LIMIT ?6"
            ))?;
            let rows = stmt.query_map(
                params![
                    scope.tenant,
                    scope.workspace,
                    source.id,
                    source.version,
                    source.acl_revision,
                    limit
                ],
                read_version,
            )?;
            let mut metrics = Vec::new();
            for result in rows {
                let (metric, _) = result?;
                if metric.definition.source != *source {
                    return Err(MetricError::Storage);
                }
                metrics.push(metric);
            }
            metrics
        };
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::{now_seconds, AuthError, PolicyStore, Role, SourceAccess},
        identity::Principal,
    };
    use tempfile::TempDir;

    const ISSUER: &str = "https://directory.example.invalid";
    const TENANT: &str = "tenant-a";
    const WORKSPACE: &str = "finance";
    const METRIC: &str = "metric-fixture";
    const READ: SourceAccess = SourceAccess {
        read: true,
        analyze: false,
        export: false,
    };
    const ANALYZE: SourceAccess = SourceAccess {
        analyze: true,
        ..READ
    };

    fn source(id: &str) -> SourceRef {
        SourceRef {
            id: id.into(),
            version: "source-v1".into(),
            acl_revision: 1,
        }
    }

    fn exact() -> ColumnType {
        ColumnType::Decimal {
            precision: 38,
            scale: 12,
        }
    }

    fn declaration(source: &SourceRef) -> MetricDefinition {
        MetricDefinition {
            name: "Private fiscal metric".into(),
            source: source.clone(),
            schema: [
                ("entry", ColumnType::Text),
                ("Net expenditure", exact()),
                ("currency_code", ColumnType::Text),
                ("fiscal period", exact()),
            ]
            .into_iter()
            .map(|(name, column_type)| ExpectedColumn {
                name: name.into(),
                column_type,
            })
            .collect(),
            amount_column: "Net expenditure".into(),
            currency: Currency {
                code: "ILS".into(),
                scale: CurrencyScale::Major,
                column: "currency_code".into(),
            },
            period: Period {
                column: "fiscal period".into(),
                grain: PeriodGrain::FiscalYear,
                value_type: exact(),
            },
            record_key: "entry".into(),
        }
    }

    fn enroll(
        policy: &mut PolicyStore,
        tenant: &str,
        workspace: &str,
        subject: &str,
        roles: &[Role],
        sources: &[SourceRef],
        access: SourceAccess,
    ) -> Principal {
        let actor = policy.set_account(tenant, ISSUER, subject, true).unwrap();
        let scope = Scope::new(tenant, actor, workspace).unwrap();
        for role in roles {
            policy.set_role(&scope, *role, true).unwrap();
        }
        for source in sources {
            policy
                .set_source(tenant, workspace, source, now_seconds().unwrap() + 600)
                .unwrap();
            policy.set_source_access(&scope, source, access).unwrap();
        }
        Principal::test(ISSUER, subject)
    }

    struct Fixture {
        dir: TempDir,
        policy: PolicyStore,
        store: MetricStore,
        owner: Principal,
        reviewer: Principal,
        reader: Principal,
        source: SourceRef,
        other: SourceRef,
    }
    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("enterprise.sqlite");
            let mut policy = PolicyStore::open(&path).unwrap();
            let source_a = source("source-a");
            let other = source("source-b");
            let both = [source_a.clone(), other.clone()];
            let owner = enroll(
                &mut policy,
                TENANT,
                WORKSPACE,
                "owner",
                &[Role::Member, Role::MetricReviewer],
                &both,
                ANALYZE,
            );
            let reviewer = enroll(
                &mut policy,
                TENANT,
                WORKSPACE,
                "reviewer",
                &[Role::MetricReviewer],
                &both,
                READ,
            );
            let reader = enroll(
                &mut policy,
                TENANT,
                WORKSPACE,
                "reader",
                &[Role::Member],
                &both,
                ANALYZE,
            );
            let store = MetricStore::open(&path).unwrap();
            Self {
                dir,
                policy,
                store,
                owner,
                reviewer,
                reader,
                source: source_a,
                other,
            }
        }

        fn context(
            &self,
            principal: &Principal,
            action: Action,
            source: &SourceRef,
        ) -> ExecutionContext {
            self.policy
                .authorize(
                    principal,
                    TENANT,
                    WORKSPACE,
                    action,
                    std::slice::from_ref(source),
                )
                .unwrap()
        }

        fn owner(&self) -> ExecutionContext {
            self.context(&self.owner, Action::SubmitJob, &self.source)
        }

        fn reviewer(&self) -> ExecutionContext {
            self.context(&self.reviewer, Action::ApproveMetric, &self.source)
        }

        fn member(&self) -> ExecutionContext {
            self.context(&self.reader, Action::SubmitJob, &self.source)
        }

        fn approved(&mut self) {
            let owner = self.owner();
            let reviewer = self.reviewer();
            let draft = self
                .store
                .propose(&owner, METRIC, None, declaration(&self.source))
                .unwrap();
            self.store
                .approve(&reviewer, METRIC, 1, &draft.definition_sha256)
                .unwrap();
        }
    }

    #[test]
    fn definitions_are_explicit_typed_and_reject_unknown_fields() {
        let source = source("a");
        let good = declaration(&source);
        good.validate().unwrap();
        let invalid: [fn(&mut MetricDefinition); 9] = [
            |item| item.amount_column = "missing".into(),
            |item| item.schema[1].column_type = ColumnType::Float { bits: 64 },
            |item| item.currency.code = "ils".into(),
            |item| item.period.value_type = ColumnType::Text,
            |item| item.record_key = item.currency.column.clone(),
            |item| item.schema[2].name = item.schema[1].name.to_uppercase(),
            |item| {
                item.schema[1].column_type = ColumnType::Decimal {
                    precision: 4,
                    scale: 5,
                }
            },
            |item| item.source.acl_revision = 0,
            |item| item.schema[0].name = "entry\u{202e}".into(),
        ];
        for mutate in invalid {
            let mut bad = good.clone();
            mutate(&mut bad);
            assert_eq!(bad.validate(), Err(MetricError::Invalid));
        }
        let mut json = serde_json::to_value(&good).unwrap();
        json["sql"] = serde_json::json!("SELECT 1");
        assert!(serde_json::from_value::<MetricDefinition>(json).is_err());
        let mut json = serde_json::to_value(&good).unwrap();
        json["currency"]["expression"] = serde_json::json!("arbitrary");
        assert!(serde_json::from_value::<MetricDefinition>(json).is_err());
    }

    #[test]
    fn reviewer_is_independent_and_only_latest_approved_version_executes() {
        let mut f = Fixture::new();
        let owner = f.owner();
        let reviewer = f.reviewer();
        let member = f.member();
        let definition = declaration(&f.source);
        let v1 = f
            .store
            .propose(&owner, METRIC, None, definition.clone())
            .unwrap();
        assert_eq!(v1.owner, f.owner.actor());
        assert!(v1.reviewer.is_none());
        assert!(!v1.active);
        assert_eq!(
            f.store.propose(&owner, METRIC, None, definition.clone()),
            Err(MetricError::Conflict)
        );
        assert_eq!(
            f.store
                .propose(&member, METRIC, Some(1), definition.clone()),
            Err(MetricError::Conflict)
        );
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 1),
            Err(MetricError::NotFound)
        );
        assert!(f.store.list_approved(&member, 10).unwrap().is_empty());
        assert_eq!(
            f.store.approve(&member, METRIC, 1, &v1.definition_sha256),
            Err(MetricError::Denied)
        );

        let self_review = f.context(&f.owner, Action::ApproveMetric, &f.source);
        assert_eq!(
            f.store.review_definition(&self_review, METRIC, 1),
            Err(MetricError::Denied)
        );
        assert_eq!(
            f.store
                .approve(&self_review, METRIC, 1, &v1.definition_sha256),
            Err(MetricError::Denied)
        );
        assert_eq!(f.store.review_definition(&reviewer, METRIC, 1).unwrap(), v1);
        assert_eq!(
            f.store.approve(&reviewer, METRIC, 1, "wrong"),
            Err(MetricError::Invalid)
        );
        assert_eq!(
            f.store.approve(&reviewer, METRIC, 1, &"0".repeat(64)),
            Err(MetricError::Conflict)
        );
        let active = f
            .store
            .approve(&reviewer, METRIC, 1, &v1.definition_sha256)
            .unwrap();
        assert_eq!(active.reviewer.as_deref(), Some(f.reviewer.actor()));
        assert!(active.active);
        assert_eq!(
            f.store.approve(&reviewer, METRIC, 1, &v1.definition_sha256),
            Err(MetricError::Conflict)
        );
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 1).unwrap(),
            active
        );
        assert_eq!(
            f.store.list_approved(&member, 10).unwrap(),
            vec![active.clone()]
        );

        let mut changed = definition.clone();
        changed.name = "Updated fiscal metric".into();
        let pending = f
            .store
            .propose(&owner, METRIC, Some(1), changed.clone())
            .unwrap();
        assert_eq!(pending.version, 2);
        assert!(!pending.active);
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 1).unwrap(),
            active
        );
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 2),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store.propose(&owner, METRIC, Some(1), changed.clone()),
            Err(MetricError::Conflict)
        );

        let latest = f.store.propose(&owner, METRIC, Some(2), changed).unwrap();
        assert_eq!(latest.version, 3);
        assert_eq!(
            f.store
                .approve(&reviewer, METRIC, 2, &pending.definition_sha256),
            Err(MetricError::Conflict)
        );
        let approved = f
            .store
            .approve(&reviewer, METRIC, 3, &latest.definition_sha256)
            .unwrap();
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 1),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 3).unwrap(),
            approved
        );
        f.store.retire(&reviewer, METRIC, 3).unwrap();
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 3),
            Err(MetricError::NotFound)
        );
        assert!(f.store.list_approved(&member, 10).unwrap().is_empty());
        assert_eq!(
            f.store.retire(&reviewer, METRIC, 3),
            Err(MetricError::NotFound)
        );
    }

    fn completion_check(
        store: &mut MetricStore,
        context: &ExecutionContext,
        version: u64,
        expected: &MetricDefinition,
    ) -> Result<()> {
        let tx = store
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let result = verify_active_in_transaction(&tx, context, METRIC, version, expected);
        tx.rollback().unwrap();
        result
    }

    #[test]
    fn metric_inboxes_page_only_live_source_bound_latest_drafts() {
        let mut f = Fixture::new();
        f.approved();
        let owner = f.owner();
        let reviewer = f.reviewer();
        let member = f.member();
        let owner_review = f.context(&f.owner, Action::ApproveMetric, &f.source);
        let other_owner = f.context(&f.owner, Action::SubmitJob, &f.other);
        let other_review = f.context(&f.reviewer, Action::ApproveMetric, &f.other);
        let d = declaration(&f.source);
        let a1 = f.store.propose(&owner, "a-owner", None, d.clone()).unwrap();
        let mut revised = d.clone();
        revised.name = "Updated draft".into();
        let a2 = f
            .store
            .propose(&owner, "a-owner", Some(a1.version), revised.clone())
            .unwrap();
        let b = f.store.propose(&owner, "b-owner", None, d.clone()).unwrap();
        f.store.propose(&member, "c-peer", None, d.clone()).unwrap();
        f.store
            .propose(&other_owner, "d-other-source", None, declaration(&f.other))
            .unwrap();
        f.store.propose(&owner, METRIC, Some(1), revised).unwrap();

        let page = f.store.review_pending(&reviewer, None, 2).unwrap();
        assert_eq!(
            page.items.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["a-owner", "b-owner"]
        );
        assert_eq!(page.items[0].version, 2);
        assert_eq!(page.items[0].definition_sha256, a2.definition_sha256);
        assert_eq!(page.next_after.as_deref(), Some("b-owner"));
        let later = f
            .store
            .review_pending(&reviewer, page.next_after.as_deref(), 2)
            .unwrap();
        assert_eq!(
            later
                .items
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["c-peer", METRIC]
        );
        assert_eq!(later.items[1].version, 2);
        assert!(later.next_after.is_none());
        let summary = serde_json::to_string(&page).unwrap();
        assert!(
            !summary.contains("Net expenditure")
                && !summary.contains("schema")
                && !summary.contains("source-v1")
        );

        let own_review = f.store.review_pending(&owner_review, None, 10).unwrap();
        assert_eq!(
            own_review
                .items
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["c-peer"]
        );
        let own = f.store.owner_pending(&owner, None, 2).unwrap();
        assert_eq!(
            own.items.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["a-owner", "b-owner"]
        );
        assert_eq!(own.next_after.as_deref(), Some("b-owner"));
        let own_later = f
            .store
            .owner_pending(&owner, own.next_after.as_deref(), 2)
            .unwrap();
        assert_eq!(
            own_later
                .items
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            [METRIC]
        );
        assert!(own_later.next_after.is_none());
        assert_eq!(f.store.owner_draft(&owner, "a-owner", 2).unwrap(), a2);
        assert_eq!(
            f.store.owner_draft(&owner, "a-owner", 1),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store.owner_draft(&owner, "c-peer", 1),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store.owner_pending(&reviewer, None, 10),
            Err(MetricError::Denied)
        );
        assert_eq!(
            f.store.review_pending(&member, None, 10),
            Err(MetricError::Denied)
        );
        assert_eq!(
            f.store
                .review_pending(&reviewer, Some("invalid cursor"), 10),
            Err(MetricError::Invalid)
        );
        assert_eq!(
            f.store.review_pending(&reviewer, None, 101),
            Err(MetricError::Invalid)
        );
        let other = f.store.review_pending(&other_review, None, 10).unwrap();
        assert_eq!(
            other
                .items
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["d-other-source"]
        );

        f.store
            .approve(&reviewer, "b-owner", 1, &b.definition_sha256)
            .unwrap();
        assert!(f
            .store
            .review_pending(&reviewer, None, 10)
            .unwrap()
            .items
            .iter()
            .all(|m| m.id != "b-owner"));
        assert!(f
            .store
            .owner_pending(&owner, None, 10)
            .unwrap()
            .items
            .iter()
            .all(|m| m.id != "b-owner"));
        assert_eq!(
            f.store.owner_draft(&owner, "b-owner", 1),
            Err(MetricError::NotFound)
        );

        for (tenant, workspace) in [("tenant-b", WORKSPACE), (TENANT, "other-workspace")] {
            let principal = enroll(
                &mut f.policy,
                tenant,
                workspace,
                "reviewer",
                &[Role::MetricReviewer],
                std::slice::from_ref(&f.source),
                READ,
            );
            let context = f
                .policy
                .authorize(
                    &principal,
                    tenant,
                    workspace,
                    Action::ApproveMetric,
                    std::slice::from_ref(&f.source),
                )
                .unwrap();
            assert!(f
                .store
                .review_pending(&context, None, 10)
                .unwrap()
                .items
                .is_empty());
        }
        let current = f.reviewer();
        let scope = Scope::new(TENANT, f.reviewer.actor(), WORKSPACE).unwrap();
        f.policy
            .set_source_access(
                &scope,
                &f.source,
                SourceAccess {
                    read: false,
                    analyze: false,
                    export: false,
                },
            )
            .unwrap();
        assert_eq!(
            f.store.review_pending(&current, None, 10),
            Err(MetricError::Stale)
        );
        assert_eq!(
            f.policy
                .authorize(
                    &f.reviewer,
                    TENANT,
                    WORKSPACE,
                    Action::ApproveMetric,
                    std::slice::from_ref(&f.source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
    }

    #[test]
    fn transaction_completion_guard_rejects_changed_binding_supersession_and_retirement() {
        let mut f = Fixture::new();
        f.approved();
        let member = f.member();
        let owner = f.owner();
        let reviewer = f.reviewer();
        let original = declaration(&f.source);
        assert_eq!(
            completion_check(&mut f.store, &member, 1, &original),
            Ok(())
        );
        let mut revised = original.clone();
        revised.currency.scale = CurrencyScale::Thousands;
        assert_eq!(
            completion_check(&mut f.store, &member, 1, &revised),
            Err(MetricError::Conflict)
        );
        let next = f
            .store
            .propose(&owner, METRIC, Some(1), revised.clone())
            .unwrap();
        assert_eq!(
            completion_check(&mut f.store, &member, 1, &original),
            Ok(())
        );
        f.store
            .approve(&reviewer, METRIC, 2, &next.definition_sha256)
            .unwrap();
        assert_eq!(
            completion_check(&mut f.store, &member, 1, &original),
            Err(MetricError::NotFound)
        );
        assert_eq!(completion_check(&mut f.store, &member, 2, &revised), Ok(()));
        f.store.retire(&reviewer, METRIC, 2).unwrap();
        assert_eq!(
            completion_check(&mut f.store, &member, 2, &revised),
            Err(MetricError::NotFound)
        );
    }

    #[test]
    fn source_tenant_workspace_and_action_scope_never_disclose_other_declarations() {
        let mut f = Fixture::new();
        f.approved();
        let wrong_source = f.context(&f.reader, Action::SubmitJob, &f.other);
        let wrong_review = f.context(&f.reviewer, Action::ApproveMetric, &f.other);
        let read = f.context(&f.reader, Action::Read, &f.source);
        assert!(f.store.list_approved(&wrong_source, 10).unwrap().is_empty());
        assert_eq!(
            f.store.execution_definition(&wrong_source, METRIC, 1),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store.retire(&wrong_review, METRIC, 1),
            Err(MetricError::NotFound)
        );
        assert_eq!(
            f.store
                .propose(&wrong_source, "new", None, declaration(&f.source)),
            Err(MetricError::Denied)
        );
        assert_eq!(
            f.store.execution_definition(&read, METRIC, 1),
            Err(MetricError::Denied)
        );
        assert_eq!(f.store.list_approved(&read, 10).unwrap().len(), 1);
        let both = f
            .policy
            .authorize(
                &f.reader,
                TENANT,
                WORKSPACE,
                Action::SubmitJob,
                &[f.source.clone(), f.other.clone()],
            )
            .unwrap();
        assert_eq!(f.store.list_approved(&both, 10), Err(MetricError::Denied));
        assert_eq!(
            f.store.execution_definition(&both, METRIC, 1),
            Err(MetricError::Denied)
        );
        assert_eq!(
            f.policy
                .authorize(
                    &f.reviewer,
                    TENANT,
                    WORKSPACE,
                    Action::SubmitJob,
                    std::slice::from_ref(&f.source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        assert_eq!(
            f.policy
                .authorize(
                    &f.reader,
                    TENANT,
                    WORKSPACE,
                    Action::ApproveMetric,
                    std::slice::from_ref(&f.source)
                )
                .unwrap_err(),
            AuthError::Denied
        );

        for (tenant, workspace) in [("tenant-b", WORKSPACE), (TENANT, "other-workspace")] {
            let principal = enroll(
                &mut f.policy,
                tenant,
                workspace,
                "reader",
                &[Role::Member, Role::MetricReviewer],
                std::slice::from_ref(&f.source),
                ANALYZE,
            );
            let context = f
                .policy
                .authorize(
                    &principal,
                    tenant,
                    workspace,
                    Action::SubmitJob,
                    std::slice::from_ref(&f.source),
                )
                .unwrap();
            let reviewer = f
                .policy
                .authorize(
                    &principal,
                    tenant,
                    workspace,
                    Action::ApproveMetric,
                    std::slice::from_ref(&f.source),
                )
                .unwrap();
            assert!(f.store.list_approved(&context, 10).unwrap().is_empty());
            assert_eq!(
                f.store.execution_definition(&context, METRIC, 1),
                Err(MetricError::NotFound)
            );
            assert_eq!(
                f.store.retire(&reviewer, METRIC, 1),
                Err(MetricError::NotFound)
            );
        }
    }

    #[test]
    fn policy_epoch_source_revisions_expiry_and_store_identity_are_rechecked() {
        let mut f = Fixture::new();
        f.approved();
        let stale = f.member();
        let scope = Scope::new(TENANT, f.reader.actor(), WORKSPACE).unwrap();
        f.policy.set_role(&scope, Role::Member, true).unwrap();
        assert_eq!(
            f.store.execution_definition(&stale, METRIC, 1),
            Err(MetricError::Stale)
        );
        let fresh = f.member();
        assert!(f.store.execution_definition(&fresh, METRIC, 1).is_ok());

        let mut another = Fixture::new();
        assert_eq!(
            another.store.execution_definition(&fresh, METRIC, 1),
            Err(MetricError::Stale)
        );

        let expires = now_seconds().unwrap() + 2;
        let short = Principal::test_at(ISSUER, "reader", expires - 2, expires);
        let context = f.context(&short, Action::SubmitJob, &f.source);
        while now_seconds().unwrap() < expires {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(
            f.store.execution_definition(&context, METRIC, 1),
            Err(MetricError::Stale)
        );

        let updated = SourceRef {
            acl_revision: 2,
            ..f.source.clone()
        };
        let stale = f.member();
        f.policy
            .set_source(TENANT, WORKSPACE, &updated, now_seconds().unwrap() + 600)
            .unwrap();
        f.policy
            .set_source_access(&scope, &updated, ANALYZE)
            .unwrap();
        assert_eq!(
            f.store.execution_definition(&stale, METRIC, 1),
            Err(MetricError::Stale)
        );
        assert_eq!(
            f.policy
                .authorize(
                    &f.reader,
                    TENANT,
                    WORKSPACE,
                    Action::SubmitJob,
                    std::slice::from_ref(&f.source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        let new_context = f.context(&f.reader, Action::SubmitJob, &updated);
        assert!(f.store.list_approved(&new_context, 10).unwrap().is_empty());
        assert_eq!(
            f.store.execution_definition(&new_context, METRIC, 1),
            Err(MetricError::NotFound)
        );
        let changed = SourceRef {
            version: "source-v2".into(),
            acl_revision: 3,
            ..updated
        };
        f.policy
            .set_source(TENANT, WORKSPACE, &changed, now_seconds().unwrap() + 600)
            .unwrap();
        f.policy
            .set_source_access(&scope, &changed, ANALYZE)
            .unwrap();
        assert_eq!(
            f.store.execution_definition(&new_context, METRIC, 1),
            Err(MetricError::Stale)
        );
        let new_content = f.context(&f.reader, Action::SubmitJob, &changed);
        assert_eq!(
            f.store.execution_definition(&new_content, METRIC, 1),
            Err(MetricError::NotFound)
        );
    }

    #[test]
    fn mutation_audit_is_atomic_and_catalog_approval_survives_reopen() {
        let mut f = Fixture::new();
        let owner = f.owner();
        let reviewer = f.reviewer();
        let member = f.member();
        let definition = declaration(&f.source);
        // Force the shared audit insert to fail after the tentative mutation.
        // The entire immediate transaction must roll back.
        f.store
            .db
            .execute_batch(
                "CREATE TRIGGER metric_test_audit_fail BEFORE INSERT ON enterprise_audit
             WHEN NEW.operation LIKE 'metric_%' BEGIN SELECT RAISE(ABORT,'test'); END;",
            )
            .unwrap();
        assert_eq!(
            f.store.propose(&owner, METRIC, None, definition.clone()),
            Err(MetricError::Storage)
        );
        f.store
            .db
            .execute_batch("DROP TRIGGER metric_test_audit_fail;")
            .unwrap();
        let draft = f.store.propose(&owner, METRIC, None, definition).unwrap();
        assert_eq!(draft.version, 1);
        f.store
            .db
            .execute_batch(
                "CREATE TRIGGER metric_test_audit_fail BEFORE INSERT ON enterprise_audit
             WHEN NEW.operation='metric_approved' BEGIN SELECT RAISE(ABORT,'test'); END;",
            )
            .unwrap();
        assert_eq!(
            f.store
                .approve(&reviewer, METRIC, 1, &draft.definition_sha256),
            Err(MetricError::Storage)
        );
        assert_eq!(
            f.store.review_definition(&reviewer, METRIC, 1).unwrap(),
            draft
        );
        assert_eq!(
            f.store.execution_definition(&member, METRIC, 1),
            Err(MetricError::NotFound)
        );
        f.store
            .db
            .execute_batch("DROP TRIGGER metric_test_audit_fail;")
            .unwrap();
        let active = f
            .store
            .approve(&reviewer, METRIC, 1, &draft.definition_sha256)
            .unwrap();
        let path = f.dir.path().join("enterprise.sqlite");
        drop(f.store);
        let mut restored = MetricStore::open(&path).unwrap();
        assert_eq!(
            restored.execution_definition(&member, METRIC, 1).unwrap(),
            active
        );
        restored
            .db
            .execute_batch(
                "CREATE TRIGGER metric_test_audit_fail BEFORE INSERT ON enterprise_audit
             WHEN NEW.operation='metric_retired' BEGIN SELECT RAISE(ABORT,'test'); END;",
            )
            .unwrap();
        assert_eq!(
            restored.retire(&reviewer, METRIC, 1),
            Err(MetricError::Storage)
        );
        assert_eq!(
            restored.execution_definition(&member, METRIC, 1).unwrap(),
            active
        );
        restored
            .db
            .execute_batch("DROP TRIGGER metric_test_audit_fail;")
            .unwrap();
        restored.retire(&reviewer, METRIC, 1).unwrap();
        assert!(restored.list_approved(&member, 10).unwrap().is_empty());
        assert!(restored
            .db
            .execute(
                "UPDATE enterprise_metric_versions SET definition='invalid'",
                []
            )
            .is_err());
        assert!(restored.db.execute("INSERT OR REPLACE INTO enterprise_metric_approvals SELECT * FROM enterprise_metric_approvals", []).is_err());
        let audit = AuditStore::open(&path).unwrap();
        let owner_scope = owner.scope();
        let reviewer_scope = reviewer.scope();
        assert_eq!(audit.verify_chain(owner_scope).unwrap().count, 1);
        assert_eq!(audit.verify_chain(reviewer_scope).unwrap().count, 2);
        let owner_events = audit.events(owner_scope, 0, 10).unwrap();
        let reviewer_events = audit.events(reviewer_scope, 0, 10).unwrap();
        assert_eq!(owner_events[0].operation, "metric_proposed");
        assert_eq!(
            reviewer_events
                .iter()
                .map(|event| event.operation.as_str())
                .collect::<Vec<_>>(),
            vec!["metric_approved", "metric_retired"]
        );
        for event in owner_events.iter().chain(&reviewer_events) {
            let json = serde_json::to_string(event).unwrap();
            for secret in [
                "Private fiscal metric",
                "Net expenditure",
                "currency_code",
                METRIC,
                &f.source.id,
            ] {
                assert!(!json.contains(secret), "{secret} entered audit metadata");
            }
            assert_eq!(event.resource.len(), 64);
            assert_eq!(event.digest.as_ref().unwrap().len(), 64);
            assert_eq!(event.source_binding.as_ref().unwrap().len(), 64);
        }
    }
}
