//! Durable, single-use approvals for immutable operation proposals.
//! An approval is a recorded authorization decision, never an executed effect.
use crate::{
    audit::{
        context_live, insert_audit, wall_ms, AuditKind, AuditOutcome, AuditRecord, StoreError,
    },
    auth::{valid_id, Action, ExecutionContext, Scope},
};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};

type Result<T> = std::result::Result<T, StoreError>;
const MAX_TTL_SECONDS: u64 = 24 * 60 * 60;

const SCHEMA: &str = "
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS enterprise_approval_requests(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 requester TEXT NOT NULL, store_id TEXT NOT NULL, policy_revision INTEGER NOT NULL,
 artifact_sha256 TEXT NOT NULL, destination_sha256 TEXT NOT NULL,
 source_binding TEXT NOT NULL, action_sha256 TEXT NOT NULL,
 requested_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL, requested_ttl_seconds INTEGER NOT NULL,
 PRIMARY KEY(tenant,workspace,id),
 CHECK(policy_revision>0 AND requested_ms>=0 AND expires_ms>requested_ms
       AND requested_ttl_seconds BETWEEN 1 AND 86400
       AND expires_ms-requested_ms<=requested_ttl_seconds*1000)
);
CREATE TABLE IF NOT EXISTS enterprise_approval_decisions(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 approver TEXT NOT NULL, approved_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant,workspace,id),
 FOREIGN KEY(tenant,workspace,id) REFERENCES enterprise_approval_requests(tenant,workspace,id),
 CHECK(approved_ms>=0 AND expires_ms>approved_ms)
);
CREATE TABLE IF NOT EXISTS enterprise_approval_consumptions(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 consumed_ms INTEGER NOT NULL, receipt_sha256 TEXT NOT NULL,
 PRIMARY KEY(tenant,workspace,id),
 FOREIGN KEY(tenant,workspace,id) REFERENCES enterprise_approval_decisions(tenant,workspace,id),
 CHECK(consumed_ms>=0)
);
CREATE TABLE IF NOT EXISTS enterprise_approval_signing_keys(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('request','decision')),
 lease_id TEXT NOT NULL,
 PRIMARY KEY(tenant,workspace,id,phase),
 FOREIGN KEY(tenant,workspace,id) REFERENCES enterprise_approval_requests(tenant,workspace,id),
 FOREIGN KEY(lease_id) REFERENCES enterprise_identity_key_leases(lease_id)
);
CREATE TRIGGER IF NOT EXISTS enterprise_approval_signing_key_no_update BEFORE UPDATE ON enterprise_approval_signing_keys
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_signing_key_no_delete BEFORE DELETE ON enterprise_approval_signing_keys
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_signing_key_no_replace BEFORE INSERT ON enterprise_approval_signing_keys
WHEN EXISTS(SELECT 1 FROM enterprise_approval_signing_keys WHERE tenant=NEW.tenant AND workspace=NEW.workspace AND id=NEW.id AND phase=NEW.phase)
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE INDEX IF NOT EXISTS enterprise_approval_inbox
 ON enterprise_approval_requests(tenant,workspace,source_binding,store_id,policy_revision,id);
CREATE TRIGGER IF NOT EXISTS enterprise_approval_request_no_update BEFORE UPDATE ON enterprise_approval_requests
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_request_no_delete BEFORE DELETE ON enterprise_approval_requests
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_request_no_replace BEFORE INSERT ON enterprise_approval_requests
WHEN EXISTS(SELECT 1 FROM enterprise_approval_requests WHERE tenant=NEW.tenant AND workspace=NEW.workspace AND id=NEW.id)
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_decision_no_update BEFORE UPDATE ON enterprise_approval_decisions
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_decision_no_delete BEFORE DELETE ON enterprise_approval_decisions
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_decision_no_replace BEFORE INSERT ON enterprise_approval_decisions
WHEN EXISTS(SELECT 1 FROM enterprise_approval_decisions WHERE tenant=NEW.tenant AND workspace=NEW.workspace AND id=NEW.id)
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_consumption_no_update BEFORE UPDATE ON enterprise_approval_consumptions
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_consumption_no_delete BEFORE DELETE ON enterprise_approval_consumptions
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_approval_consumption_no_replace BEFORE INSERT ON enterprise_approval_consumptions
WHEN EXISTS(SELECT 1 FROM enterprise_approval_consumptions WHERE tenant=NEW.tenant AND workspace=NEW.workspace AND id=NEW.id)
BEGIN SELECT RAISE(ABORT,'approval_append_only'); END;
";

fn sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn digest(material: serde_json::Value) -> String {
    format!("{:x}", Sha256::digest(material.to_string().as_bytes()))
}

/// The gateway must compute these digests from immutable bytes and the
/// canonical destination descriptor it has validated. No caller-supplied
/// path, free-form command, or executable operation is stored or accepted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedOperation {
    pub artifact_sha256: String,
    pub destination_sha256: String,
}
impl ProposedOperation {
    fn validate(&self) -> Result<()> {
        if !sha256(&self.artifact_sha256) || !sha256(&self.destination_sha256) {
            return Err(StoreError::Invalid("operation digest"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ApprovalDecision {
    pub approver: String,
    pub approved_ms: i64,
    pub expires_ms: i64,
    #[serde(skip)]
    signing_key_lease: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConsumptionReceipt {
    pub scope: Scope,
    pub id: String,
    pub action_sha256: String,
    pub approver: String,
    pub policy_revision: u64,
    pub consumed_ms: i64,
    pub receipt_sha256: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ApprovalRecord {
    pub scope: Scope,
    pub id: String,
    pub operation: ProposedOperation,
    pub source_binding: String,
    pub action_sha256: String,
    pub policy_revision: u64,
    pub requested_ms: i64,
    pub expires_ms: i64,
    pub requested_ttl_seconds: u64,
    pub decision: Option<ApprovalDecision>,
    pub consumption: Option<ConsumptionReceipt>,
    #[serde(skip)]
    store_id: String,
    #[serde(skip)]
    signing_key_lease: Option<String>,
}

/// Discovery exposes only the opaque request identity and timing. The
/// separately authorized review retrieves the exact proposed artifact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PendingApproval {
    pub id: String,
    pub requester: String,
    pub action_sha256: String,
    pub requested_ms: i64,
    pub expires_ms: i64,
    #[serde(skip)]
    pub(crate) destination_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PendingApprovalPage {
    pub items: Vec<PendingApproval>,
    pub next_after: Option<String>,
}

fn source_binding(ctx: &ExecutionContext) -> Result<String> {
    if ctx.sources().is_empty() {
        return Err(StoreError::AuthorizationScope);
    }
    let mut sources: Vec<_> = ctx
        .sources()
        .iter()
        .map(|s| (&s.id, &s.version, s.acl_revision))
        .collect();
    sources.sort_unstable();
    // One reference per ID; the same authorized set is order-independent.
    if sources.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(StoreError::Invalid("duplicate source"));
    }
    Ok(digest(serde_json::json!(["approval-sources-v1", sources])))
}

fn deadline(ctx: &ExecutionContext) -> Result<i64> {
    ctx.valid_until()
        .checked_mul(1000)
        .and_then(|value| i64::try_from(value).ok())
        .ok_or(StoreError::AuthorizationScope)
}

impl ApprovalRecord {
    fn calculate_action_hash(&self) -> String {
        let mut material=serde_json::json!([
            "approval-export-v1",
            self.store_id,
            self.scope.tenant,
            self.scope.workspace,
            self.scope.actor,
            self.id,
            self.policy_revision,
            self.source_binding,
            self.operation.artifact_sha256,
            self.operation.destination_sha256,
            self.requested_ms,
            self.expires_ms,
            self.requested_ttl_seconds
        ]);
        if let Some(lease)=&self.signing_key_lease {
            let values=material.as_array_mut().expect("approval hash array");
            values[0]=serde_json::json!("approval-export-v2");
            values.push(serde_json::json!(lease));
        }
        digest(material)
    }

    fn verify_context(&self, ctx: &ExecutionContext, now: i64) -> Result<()> {
        if self.store_id != ctx.store_id() || self.policy_revision != ctx.policy_revision() {
            return Err(StoreError::PolicyChanged);
        }
        if self.source_binding != source_binding(ctx)? {
            return Err(StoreError::AuthorizationScope);
        }
        if self.calculate_action_hash() != self.action_sha256 {
            return Err(StoreError::AuditIntegrity);
        }
        if now < self.requested_ms {
            return Err(StoreError::ClockRegression);
        }
        if now >= self.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        Ok(())
    }

    fn receipt(&self, decision: &ApprovalDecision, consumed_ms: i64) -> ConsumptionReceipt {
        let mut material=serde_json::json!([
            "approval-consumption-v1",
            self.action_sha256,
            decision.approver,
            decision.approved_ms,
            decision.expires_ms,
            consumed_ms
        ]);
        if let Some(lease)=&decision.signing_key_lease {
            let values=material.as_array_mut().expect("consumption hash array");
            values[0]=serde_json::json!("approval-consumption-v2");
            values.push(serde_json::json!(lease));
        }
        let receipt_sha256=digest(material);
        ConsumptionReceipt {
            scope: self.scope.clone(),
            id: self.id.clone(),
            action_sha256: self.action_sha256.clone(),
            approver: decision.approver.clone(),
            policy_revision: self.policy_revision,
            consumed_ms,
            receipt_sha256,
        }
    }

    fn verify_signing_keys(&self, db:&Connection, ctx:&ExecutionContext, now:i64) -> Result<()> {
        let seconds=u64::try_from(now).map_err(|_|StoreError::ClockRegression)?/1000;
        let check=|lease:Option<&str>| -> Result<()> {
            match lease {
                Some(id) if crate::identity_keys::lease_live(db,id,seconds)? => Ok(()),
                None if !ctx.dynamic_keys() => Ok(()),
                _ => Err(StoreError::PolicyChanged),
            }
        };
        check(self.signing_key_lease.as_deref())?;
        if let Some(decision)=&self.decision {
            check(decision.signing_key_lease.as_deref())?;
        }
        Ok(())
    }
}

fn bind_signing_key(db:&Connection,ctx:&ExecutionContext,id:&str,phase:&str)->Result<()> {
    if let Some(lease)=ctx.signing_key_lease() {
        db.execute("INSERT INTO enterprise_approval_signing_keys VALUES(?1,?2,?3,?4,?5)",
            params![ctx.scope().tenant,ctx.scope().workspace,id,phase,lease])?;
    }
    Ok(())
}

fn checked_identity(ctx: &ExecutionContext, id: &str, action: Action) -> Result<()> {
    if !valid_id(id) {
        return Err(StoreError::Invalid("approval id"));
    }
    if ctx.action() != action {
        return Err(StoreError::AuthorizationScope);
    }
    ctx.scope()
        .validate()
        .map_err(|_| StoreError::AuthorizationScope)
}

fn read_record(row: &Row<'_>) -> rusqlite::Result<ApprovalRecord> {
    Ok(ApprovalRecord {
        scope: Scope {
            tenant: row.get(0)?,
            workspace: row.get(1)?,
            actor: row.get(3)?,
        },
        id: row.get(2)?,
        store_id: row.get(4)?,
        policy_revision: row.get(5)?,
        operation: ProposedOperation {
            artifact_sha256: row.get(6)?,
            destination_sha256: row.get(7)?,
        },
        source_binding: row.get(8)?,
        action_sha256: row.get(9)?,
        requested_ms: row.get(10)?,
        expires_ms: row.get(11)?,
        requested_ttl_seconds: row.get(12)?,
        signing_key_lease: row.get(13)?,
        decision: None,
        consumption: None,
    })
}

fn load(db: &Connection, scope: &Scope, id: &str) -> Result<Option<ApprovalRecord>> {
    let Some(mut record) = db
        .query_row(
            "SELECT r.tenant,r.workspace,r.id,r.requester,r.store_id,r.policy_revision,
         r.artifact_sha256,r.destination_sha256,r.source_binding,r.action_sha256,r.requested_ms,r.expires_ms,r.requested_ttl_seconds,
         (SELECT k.lease_id FROM enterprise_approval_signing_keys k WHERE k.tenant=r.tenant AND k.workspace=r.workspace AND k.id=r.id AND k.phase='request')
         FROM enterprise_approval_requests r WHERE r.tenant=?1 AND r.workspace=?2 AND r.id=?3",
            params![scope.tenant, scope.workspace, id],
            read_record,
        )
        .optional()?
    else {
        return Ok(None);
    };
    record.decision = db
        .query_row(
            "SELECT d.approver,d.approved_ms,d.expires_ms,
         (SELECT k.lease_id FROM enterprise_approval_signing_keys k WHERE k.tenant=d.tenant AND k.workspace=d.workspace AND k.id=d.id AND k.phase='decision')
         FROM enterprise_approval_decisions d WHERE d.tenant=?1 AND d.workspace=?2 AND d.id=?3",
            params![scope.tenant, scope.workspace, id],
            |row| {
                Ok(ApprovalDecision {
                    approver: row.get(0)?,
                    approved_ms: row.get(1)?,
                    expires_ms: row.get(2)?,
                    signing_key_lease: row.get(3)?,
                })
            },
        )
        .optional()?;
    if let Some(decision) = &record.decision {
        if decision.approver == record.scope.actor
            || decision.approved_ms < record.requested_ms
            || decision.expires_ms > record.expires_ms
            || decision.approved_ms >= decision.expires_ms
        {
            return Err(StoreError::AuditIntegrity);
        }
    }
    let consumed: Option<(i64, String)> = db
        .query_row(
            "SELECT consumed_ms,receipt_sha256 FROM enterprise_approval_consumptions
         WHERE tenant=?1 AND workspace=?2 AND id=?3",
            params![scope.tenant, scope.workspace, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((consumed_ms, stored_hash)) = consumed {
        let decision = record.decision.as_ref().ok_or(StoreError::AuditIntegrity)?;
        let receipt = record.receipt(decision, consumed_ms);
        if consumed_ms < decision.approved_ms
            || consumed_ms >= decision.expires_ms
            || receipt.receipt_sha256 != stored_hash
        {
            return Err(StoreError::AuditIntegrity);
        }
        record.consumption = Some(receipt);
    }
    Ok(Some(record))
}

fn audit(
    db: &Connection,
    ctx: &ExecutionContext,
    record: &ApprovalRecord,
    kind: AuditKind,
    operation: &'static str,
    now: i64,
    hash: &str,
) -> Result<()> {
    insert_audit(
        db,
        AuditRecord {
            sequence: 0,
            scope: ctx.scope().clone(),
            time_ms: now,
            policy_revision: ctx.policy_revision(),
            kind,
            outcome: AuditOutcome::Succeeded,
            resource: record.id.clone(),
            operation: operation.into(),
            correlation: record.id.clone(),
            worker: None,
            fence: None,
            digest: Some(hash.into()),
            reason: None,
            previous_hash: None,
            hash: String::new(),
            source_binding: Some(record.source_binding.clone()),
        },
    )?;
    Ok(())
}

/// Open the same protected SQLite file used by PolicyStore and AuditStore.
/// Immediate transactions serialize transitions against authorization changes.
pub struct ApprovalStore {
    db: Connection,
}

impl ApprovalStore {
    pub fn open(path: &Path) -> Result<Self> {
        if path.symlink_metadata().is_ok_and(|meta| !meta.is_file()) {
            return Err(StoreError::Invalid("storage path"));
        }
        // Ensure the existing audit schema is available. Both connections use
        // the protected service database and full synchronous writes.
        crate::audit::AuditStore::open(path)?;
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(crate::identity_keys::SCHEMA)?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    pub fn request(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        operation: &ProposedOperation,
        ttl_seconds: u64,
    ) -> Result<ApprovalRecord> {
        self.request_guarded(ctx, id, operation, ttl_seconds, |_| Ok(()))
    }
    pub(crate) fn request_guarded(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        operation: &ProposedOperation,
        ttl_seconds: u64,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<ApprovalRecord> {
        checked_identity(ctx, id, Action::Export)?;
        operation.validate()?;
        if !(1..=MAX_TTL_SECONDS).contains(&ttl_seconds) {
            return Err(StoreError::Invalid("approval expiry"));
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM enterprise_approval_requests WHERE tenant=?1 AND workspace=?2 AND id=?3)",
            params![ctx.scope().tenant, ctx.scope().workspace, id], |row| row.get::<_, bool>(0),
        )? {
            return Err(StoreError::Conflict);
        }
        let expires_ms = now
            .checked_add((ttl_seconds * 1000) as i64)
            .ok_or(StoreError::Invalid("approval expiry"))?
            .min(deadline(ctx)?);
        let mut record = ApprovalRecord {
            scope: ctx.scope().clone(),
            id: id.into(),
            store_id: ctx.store_id().into(),
            signing_key_lease: ctx.signing_key_lease().map(str::to_owned),
            policy_revision: ctx.policy_revision(),
            operation: operation.clone(),
            source_binding: source_binding(ctx)?,
            action_sha256: String::new(),
            requested_ms: now,
            expires_ms,
            requested_ttl_seconds: ttl_seconds,
            decision: None,
            consumption: None,
        };
        record.action_sha256 = record.calculate_action_hash();
        tx.execute(
            "INSERT INTO enterprise_approval_requests
             (tenant,workspace,id,requester,store_id,policy_revision,artifact_sha256,destination_sha256,
              source_binding,action_sha256,requested_ms,expires_ms,requested_ttl_seconds)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![record.scope.tenant, record.scope.workspace, id, record.scope.actor, record.store_id,
                    record.policy_revision, operation.artifact_sha256, operation.destination_sha256,
                    record.source_binding, record.action_sha256, now, expires_ms, ttl_seconds],
        )?;
        bind_signing_key(&tx,ctx,id,"request")?;
        audit(
            &tx,
            ctx,
            &record,
            AuditKind::ApprovalRequested,
            "approval_requested",
            now,
            &record.action_sha256,
        )?;
        guard(&tx)?;
        let final_now = wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        record.verify_context(ctx, final_now)?;
        record.verify_signing_keys(&tx,ctx,final_now)?;
        tx.commit()?;
        Ok(record)
    }

    /// Return a currently authorized proposal and its recorded history.
    /// The requester must retain export permission. A distinct approver
    /// must be authorized to inspect the exact same source versions.
    pub fn inspect(&self, ctx: &ExecutionContext, id: &str) -> Result<ApprovalRecord> {
        let action = ctx.action();
        if !matches!(action, Action::Export | Action::ApproveOperation) {
            return Err(StoreError::AuthorizationScope);
        }
        checked_identity(ctx, id, action)?;
        let tx = self.db.unchecked_transaction()?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        let record = load(&tx, ctx.scope(), id)?.ok_or(StoreError::NotFound)?;
        let requester = record.scope.actor == ctx.scope().actor;
        if (action == Action::Export) != requester {
            return Err(StoreError::AuthorizationScope);
        }
        record.verify_context(ctx, now)?;
        record.verify_signing_keys(&tx,ctx,now)?;
        let final_now=wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        record.verify_context(ctx,final_now)?;
        record.verify_signing_keys(&tx,ctx,final_now)?;
        tx.commit()?;
        Ok(record)
    }

    /// A reviewer sees pending, undecided requests only for the exact live
    /// source binding, store and policy revision. The opaque keyset cursor
    /// cannot widen access or retrieve another request's artifact.
    pub fn review_pending(
        &mut self,
        ctx: &ExecutionContext,
        after: Option<&str>,
        limit: u32,
    ) -> Result<PendingApprovalPage> {
        if ctx.action() != Action::ApproveOperation {
            return Err(StoreError::AuthorizationScope);
        }
        if !(1..=100).contains(&limit) || after.is_some_and(|cursor| !valid_id(cursor)) {
            return Err(StoreError::Invalid("approval inbox page"));
        }
        let scope = ctx.scope();
        let binding = source_binding(ctx)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        let mut records = {
            let mut stmt = tx.prepare(
                "SELECT r.tenant,r.workspace,r.id,r.requester,r.store_id,r.policy_revision,
                 r.artifact_sha256,r.destination_sha256,r.source_binding,r.action_sha256,
                 r.requested_ms,r.expires_ms,r.requested_ttl_seconds,
                 (SELECT k.lease_id FROM enterprise_approval_signing_keys k WHERE k.tenant=r.tenant AND k.workspace=r.workspace AND k.id=r.id AND k.phase='request')
                 FROM enterprise_approval_requests r
                 WHERE r.tenant=?1 AND r.workspace=?2 AND r.source_binding=?3
                 AND r.store_id=?4 AND r.policy_revision=?5 AND r.expires_ms>?6
                 AND r.requester<>?7 AND r.id>?8
                 AND (
                    EXISTS(SELECT 1 FROM enterprise_approval_signing_keys k JOIN enterprise_identity_key_leases l ON l.lease_id=k.lease_id
                       WHERE k.tenant=r.tenant AND k.workspace=r.workspace AND k.id=r.id AND k.phase='request' AND l.active=1 AND l.valid_until>?11)
                    OR (?10=0 AND NOT EXISTS(SELECT 1 FROM enterprise_approval_signing_keys k
                       WHERE k.tenant=r.tenant AND k.workspace=r.workspace AND k.id=r.id AND k.phase='request')))
                 AND NOT EXISTS(SELECT 1 FROM enterprise_approval_decisions d
                    WHERE d.tenant=r.tenant AND d.workspace=r.workspace AND d.id=r.id)
                 AND NOT EXISTS(SELECT 1 FROM enterprise_approval_consumptions c
                    WHERE c.tenant=r.tenant AND c.workspace=r.workspace AND c.id=r.id)
                 ORDER BY r.id LIMIT ?9",
            )?;
            let rows = stmt.query_map(
                params![
                    scope.tenant,
                    scope.workspace,
                    binding,
                    ctx.store_id(),
                    ctx.policy_revision(),
                    now,
                    scope.actor,
                    after.unwrap_or(""),
                    limit + 1,
                    ctx.dynamic_keys(),
                    now / 1000
                ],
                read_record,
            )?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let final_now = wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        for record in &records {
            record.verify_context(ctx, final_now)?;
            record.verify_signing_keys(&tx,ctx,final_now)?;
            if record.scope.actor == scope.actor
                || record.scope.tenant != scope.tenant
                || record.scope.workspace != scope.workspace
            {
                return Err(StoreError::AuditIntegrity);
            }
            record.operation.validate()?;
        }
        let next_after = if records.len() > limit as usize {
            records.pop();
            records.last().map(|record| record.id.clone())
        } else {
            None
        };
        let items = records
            .into_iter()
            .map(|record| PendingApproval {
                id: record.id,
                requester: record.scope.actor,
                action_sha256: record.action_sha256,
                requested_ms: record.requested_ms,
                expires_ms: record.expires_ms,
                destination_sha256: record.operation.destination_sha256,
            })
            .collect();
        tx.commit()?;
        Ok(PendingApprovalPage { items, next_after })
    }

    pub fn approve(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        expected_action_sha256: &str,
    ) -> Result<ApprovalRecord> {
        self.approve_guarded(ctx, id, expected_action_sha256, |_| Ok(()))
    }
    pub(crate) fn approve_guarded(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        expected_action_sha256: &str,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<ApprovalRecord> {
        checked_identity(ctx, id, Action::ApproveOperation)?;
        if !sha256(expected_action_sha256) {
            return Err(StoreError::Invalid("action digest"));
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        let mut record = load(&tx, ctx.scope(), id)?.ok_or(StoreError::NotFound)?;
        record.verify_context(ctx, now)?;
        record.verify_signing_keys(&tx,ctx,now)?;
        if record.scope.actor == ctx.scope().actor {
            return Err(StoreError::AuthorizationScope);
        }
        if record.action_sha256 != expected_action_sha256 || record.decision.is_some() {
            return Err(StoreError::Conflict);
        }
        let decision = ApprovalDecision {
            approver: ctx.scope().actor.clone(),
            approved_ms: now,
            expires_ms: record.expires_ms.min(deadline(ctx)?),
            signing_key_lease: ctx.signing_key_lease().map(str::to_owned),
        };
        tx.execute(
            "INSERT INTO enterprise_approval_decisions VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                record.scope.tenant,
                record.scope.workspace,
                id,
                decision.approver,
                now,
                decision.expires_ms
            ],
        )?;
        bind_signing_key(&tx,ctx,id,"decision")?;
        audit(
            &tx,
            ctx,
            &record,
            AuditKind::ApprovalApproved,
            "approval_approved",
            now,
            &record.action_sha256,
        )?;
        guard(&tx)?;
        let final_now = wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        record.verify_context(ctx, final_now)?;
        if final_now < decision.approved_ms || final_now >= decision.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        record.decision = Some(decision);
        record.verify_signing_keys(&tx,ctx,final_now)?;
        tx.commit()?;
        Ok(record)
    }

    /// Consume a matching approval once. A successful receipt records the
    /// decision's consumption, not completion of the proposed operation.
    /// Execution adapters must separately implement fencing/idempotency for
    /// effects: this primitive alone cannot make external effects atomic.
    pub fn consume(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        operation: &ProposedOperation,
    ) -> Result<ConsumptionReceipt> {
        self.consume_guarded(ctx, id, operation, |_| Ok(()))
    }
    pub(crate) fn consume_guarded(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        operation: &ProposedOperation,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<ConsumptionReceipt> {
        checked_identity(ctx, id, Action::Export)?;
        operation.validate()?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        let record = load(&tx, ctx.scope(), id)?.ok_or(StoreError::NotFound)?;
        if record.scope.actor != ctx.scope().actor {
            return Err(StoreError::AuthorizationScope);
        }
        record.verify_context(ctx, now)?;
        record.verify_signing_keys(&tx,ctx,now)?;
        if &record.operation != operation || record.consumption.is_some() {
            return Err(StoreError::Conflict);
        }
        let decision = record.decision.as_ref().ok_or(StoreError::Conflict)?;
        if now < decision.approved_ms {
            return Err(StoreError::ClockRegression);
        }
        if now >= decision.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        let receipt = record.receipt(decision, now);
        tx.execute(
            "INSERT INTO enterprise_approval_consumptions VALUES(?1,?2,?3,?4,?5)",
            params![
                record.scope.tenant,
                record.scope.workspace,
                id,
                now,
                receipt.receipt_sha256
            ],
        )?;
        audit(
            &tx,
            ctx,
            &record,
            AuditKind::ApprovalConsumed,
            "approval_consumed",
            now,
            &receipt.receipt_sha256,
        )?;
        guard(&tx)?;
        let final_now = wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        record.verify_context(ctx, final_now)?;
        record.verify_signing_keys(&tx,ctx,final_now)?;
        if final_now < now {
            return Err(StoreError::ClockRegression);
        }
        if final_now >= decision.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        tx.commit()?;
        Ok(receipt)
    }

    /// Authorize another delivery of the same previously consumed operation.
    /// The historical transition remains singular and its receipt is returned
    /// only while the original decision and current context are still valid.
    pub(crate) fn recover_consumed_guarded(
        &mut self,
        ctx: &ExecutionContext,
        id: &str,
        operation: &ProposedOperation,
        expected_receipt: &str,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<ConsumptionReceipt> {
        checked_identity(ctx, id, Action::Export)?;
        let tx = self.db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, ctx, now)?;
        let record = load(&tx, ctx.scope(), id)?.ok_or(StoreError::NotFound)?;
        if record.scope.actor != ctx.scope().actor {
            return Err(StoreError::AuthorizationScope);
        }
        record.verify_context(ctx, now)?;
        record.verify_signing_keys(&tx, ctx, now)?;
        let decision = record.decision.as_ref().ok_or(StoreError::Conflict)?;
        let receipt = record.consumption.as_ref().ok_or(StoreError::Conflict)?;
        if &record.operation != operation || receipt.receipt_sha256 != expected_receipt {
            return Err(StoreError::Conflict);
        }
        if now < receipt.consumed_ms {
            return Err(StoreError::ClockRegression);
        }
        if now >= decision.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        guard(&tx)?;
        let final_now = wall_ms()?;
        context_live(&tx, ctx, final_now)?;
        record.verify_context(ctx, final_now)?;
        record.verify_signing_keys(&tx, ctx, final_now)?;
        if final_now < now {
            return Err(StoreError::ClockRegression);
        }
        if final_now >= decision.expires_ms {
            return Err(StoreError::PolicyChanged);
        }
        tx.commit()?;
        Ok(receipt.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        audit::AuditStore,
        auth::{now_seconds, PolicyStore, Role, SourceAccess, SourceRef},
        identity::Principal,
    };

    struct Fixture {
        _dir: tempfile::TempDir,
        policy: PolicyStore,
        path: std::path::PathBuf,
        alice: Principal,
        bob: Principal,
        source: SourceRef,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("store.sqlite");
            let mut policy = PolicyStore::open(&path).unwrap();
            let alice = Principal::test("issuer", "alice");
            let bob = Principal::test("issuer", "bob");
            let source = SourceRef {
                id: "source".into(),
                version: "v1".into(),
                acl_revision: 1,
            };
            for tenant in ["tenant", "second"] {
                for person in ["alice", "bob"] {
                    let actor = policy.set_account(tenant, "issuer", person, true).unwrap();
                    for workspace in ["work", "other"] {
                        let scope = Scope::new(tenant, &actor, workspace).unwrap();
                        policy.set_role(&scope, Role::Member, true).unwrap();
                        // Both are approvers, so the self-approval test reaches
                        // the durable distinct-actor check.
                        policy.set_role(&scope, Role::Approver, true).unwrap();
                    }
                }
                for workspace in ["work", "other"] {
                    policy
                        .set_source(tenant, workspace, &source, now_seconds().unwrap() + 300)
                        .unwrap();
                    for principal in [&alice, &bob] {
                        policy
                            .set_source_access(
                                &Scope::new(tenant, principal.actor(), workspace).unwrap(),
                                &source,
                                SourceAccess {
                                    read: true,
                                    analyze: false,
                                    export: true,
                                },
                            )
                            .unwrap();
                    }
                }
            }
            Self {
                _dir: dir,
                policy,
                path,
                alice,
                bob,
                source,
            }
        }

        fn ctx(&self, principal: &Principal, action: Action) -> ExecutionContext {
            self.policy
                .authorize(
                    principal,
                    "tenant",
                    "work",
                    action,
                    std::slice::from_ref(&self.source),
                )
                .unwrap()
        }

        fn operation() -> ProposedOperation {
            ProposedOperation {
                artifact_sha256: "a".repeat(64),
                destination_sha256: "b".repeat(64),
            }
        }

        fn store(&self) -> ApprovalStore {
            ApprovalStore::open(&self.path).unwrap()
        }
    }

    #[test]
    fn refused_dependency_guard_rolls_back_each_approval_transition() {
        let f = Fixture::new();
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let operation = Fixture::operation();
        let mut store = f.store();
        let deny = |db: &Connection| {
            assert!(!db.is_autocommit(), "guard executes inside the durable write transaction");
            Err(StoreError::PolicyChanged)
        };
        assert!(matches!(
            store.request_guarded(&requester, "guarded", &operation, 120, deny),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(store.inspect(&requester, "guarded"), Err(StoreError::NotFound)));
        let pending=store.request(&requester, "guarded", &operation, 120).unwrap();
        assert!(matches!(
            store.approve_guarded(&approver, "guarded", &pending.action_sha256, deny),
            Err(StoreError::PolicyChanged)
        ));
        assert!(store.inspect(&requester,"guarded").unwrap().decision.is_none());
        let approved=store.approve(&approver,"guarded",&pending.action_sha256).unwrap();
        assert!(approved.decision.is_some());
        assert!(matches!(
            store.consume_guarded(&requester,"guarded",&operation,deny),
            Err(StoreError::PolicyChanged)
        ));
        assert!(store.inspect(&requester,"guarded").unwrap().consumption.is_none());
        let receipt=store.consume(&requester,"guarded",&operation).unwrap();
        assert!(matches!(
            store.recover_consumed_guarded(&requester,"guarded",&operation,&receipt.receipt_sha256,deny),
            Err(StoreError::PolicyChanged)
        ));
        assert_eq!(store.inspect(&requester,"guarded").unwrap().consumption,Some(receipt));
        let events=AuditStore::open(&f.path).unwrap().events(requester.scope(),0,100).unwrap();
        assert_eq!(events.iter().filter(|event|event.kind==AuditKind::ApprovalRequested).count(),1);
        assert_eq!(events.iter().filter(|event|event.kind==AuditKind::ApprovalConsumed).count(),1);
    }

    #[test]
    fn exact_proposal_is_approved_and_consumed_once_across_restarts() {
        let f = Fixture::new();
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let operation = Fixture::operation();
        let mut store = f.store();
        let record = store.request(&requester, "req", &operation, 120).unwrap();
        assert_eq!(store.inspect(&approver, "req").unwrap(), record);
        assert!(matches!(
            store.request(&requester, "req", &operation, 120),
            Err(StoreError::Conflict)
        ));
        assert!(matches!(
            store.consume(&requester, "req", &operation),
            Err(StoreError::Conflict)
        ));
        assert!(matches!(
            store.recover_consumed_guarded(&requester, "req", &operation, &"0".repeat(64), |_| Ok(())),
            Err(StoreError::Conflict)
        ));
        drop(store);

        let mut store = f.store();
        assert!(matches!(
            store.approve(
                &f.ctx(&f.alice, Action::ApproveOperation),
                "req",
                &record.action_sha256
            ),
            Err(StoreError::AuthorizationScope)
        ));
        assert!(matches!(
            store.approve(&approver, "req", &"c".repeat(64)),
            Err(StoreError::Conflict)
        ));
        let approved = store
            .approve(&approver, "req", &record.action_sha256)
            .unwrap();
        assert_eq!(approved.decision.unwrap().approver, f.bob.actor());
        assert!(matches!(
            store.approve(&approver, "req", &record.action_sha256),
            Err(StoreError::Conflict)
        ));
        let changed = ProposedOperation {
            destination_sha256: "c".repeat(64),
            ..operation.clone()
        };
        assert!(matches!(
            store.consume(&requester, "req", &changed),
            Err(StoreError::Conflict)
        ));
        assert!(matches!(
            store.consume(&f.ctx(&f.bob, Action::Export), "req", &operation),
            Err(StoreError::AuthorizationScope)
        ));

        let receipt = store.consume(&requester, "req", &operation).unwrap();
        drop(store);
        let mut store = f.store();
        assert_eq!(
            store.inspect(&requester, "req").unwrap().consumption,
            Some(receipt.clone())
        );
        assert!(matches!(
            store.recover_consumed_guarded(&requester, "req", &operation, &"0".repeat(64), |_| Ok(())),
            Err(StoreError::Conflict)
        ));
        assert!(matches!(
            store.recover_consumed_guarded(&f.ctx(&f.bob, Action::Export), "req", &operation, &receipt.receipt_sha256, |_| Ok(())),
            Err(StoreError::AuthorizationScope)
        ));
        assert_eq!(store.recover_consumed_guarded(&requester, "req", &operation, &receipt.receipt_sha256, |_| Ok(())).unwrap(),receipt);
        assert!(matches!(
            store.consume(&requester, "req", &operation),
            Err(StoreError::Conflict)
        ));
        let audit = AuditStore::open(&f.path).unwrap();
        let alice = audit.events(requester.scope(), 0, 20).unwrap();
        let bob = audit.events(approver.scope(), 0, 20).unwrap();
        assert_eq!(
            alice.iter().map(|e| e.kind).collect::<Vec<_>>(),
            [AuditKind::ApprovalRequested, AuditKind::ApprovalConsumed]
        );
        assert_eq!(bob.len(), 1);
        assert_eq!(bob[0].kind, AuditKind::ApprovalApproved);
        assert_eq!(
            alice[0].digest.as_deref(),
            Some(record.action_sha256.as_str())
        );
        assert_eq!(
            alice[1].digest.as_deref(),
            Some(receipt.receipt_sha256.as_str())
        );
        assert_eq!(
            alice[1].previous_hash.as_deref(),
            Some(alice[0].hash.as_str())
        );
    }

    #[test]
    fn reviewer_inbox_keeps_live_pending_exact_source_requests_and_pages_by_id() {
        let mut f = Fixture::new();
        let second = SourceRef {
            id: "second".into(),
            ..f.source.clone()
        };
        f.policy
            .set_source("tenant", "work", &second, now_seconds().unwrap() + 300)
            .unwrap();
        for principal in [&f.alice, &f.bob] {
            f.policy
                .set_source_access(
                    &Scope::new("tenant", principal.actor(), "work").unwrap(),
                    &second,
                    SourceAccess {
                        read: true,
                        analyze: false,
                        export: true,
                    },
                )
                .unwrap();
        }
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let self_requester = f.ctx(&f.bob, Action::Export);
        let own_review = f.ctx(&f.alice, Action::ApproveOperation);
        let operation = Fixture::operation();
        let mut store = f.store();
        let first = store
            .request(&requester, "a-first", &operation, 120)
            .unwrap();
        let second_pending = store
            .request(&requester, "b-second", &operation, 120)
            .unwrap();
        store
            .request(&requester, "c-third", &operation, 120)
            .unwrap();
        store
            .request(&self_requester, "bob-owned", &operation, 120)
            .unwrap();
        let approved = store
            .request(&requester, "approved", &operation, 120)
            .unwrap();
        store
            .approve(&approver, "approved", &approved.action_sha256)
            .unwrap();
        let consumed = store
            .request(&requester, "consumed", &operation, 120)
            .unwrap();
        store
            .approve(&approver, "consumed", &consumed.action_sha256)
            .unwrap();
        store.consume(&requester, "consumed", &operation).unwrap();

        let export_second = f
            .policy
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::Export,
                std::slice::from_ref(&second),
            )
            .unwrap();
        store
            .request(&export_second, "other-source", &operation, 120)
            .unwrap();
        let both = [f.source.clone(), second.clone()];
        let export_both = f
            .policy
            .authorize(&f.alice, "tenant", "work", Action::Export, &both)
            .unwrap();
        store
            .request(&export_both, "dual-source", &operation, 120)
            .unwrap();
        let expired = store.request(&requester, "expired", &operation, 1).unwrap();
        let start = std::time::Instant::now();
        while wall_ms().unwrap() < expired.expires_ms {
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(20));
        }

        let page = store.review_pending(&approver, None, 2).unwrap();
        assert_eq!(
            page.items.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["a-first", "b-second"]
        );
        assert_eq!(page.items[0].action_sha256, first.action_sha256);
        assert_eq!(page.items[0].requester, f.alice.actor());
        assert_eq!(page.next_after.as_deref(), Some("b-second"));
        let later = store
            .review_pending(&approver, page.next_after.as_deref(), 2)
            .unwrap();
        assert_eq!(
            later
                .items
                .iter()
                .map(|r| r.id.as_str())
                .collect::<Vec<_>>(),
            ["c-third"]
        );
        assert!(later.next_after.is_none());
        let summary = serde_json::to_string(&page).unwrap();
        assert!(
            !summary.contains("artifact_sha256")
                && !summary.contains("destination_sha256")
                && !summary.contains("source_binding")
                && !summary.contains("operation")
        );

        let own = store.review_pending(&own_review, None, 10).unwrap();
        assert_eq!(
            own.items.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["bob-owned"]
        );
        let approve_second = f
            .policy
            .authorize(
                &f.bob,
                "tenant",
                "work",
                Action::ApproveOperation,
                std::slice::from_ref(&second),
            )
            .unwrap();
        let other = store.review_pending(&approve_second, None, 10).unwrap();
        assert_eq!(
            other
                .items
                .iter()
                .map(|r| r.id.as_str())
                .collect::<Vec<_>>(),
            ["other-source"]
        );
        let reversed = [second, f.source.clone()];
        let approve_both = f
            .policy
            .authorize(
                &f.bob,
                "tenant",
                "work",
                Action::ApproveOperation,
                &reversed,
            )
            .unwrap();
        let dual = store.review_pending(&approve_both, None, 10).unwrap();
        assert_eq!(
            dual.items.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["dual-source"]
        );
        for (t, w) in [("second", "work"), ("tenant", "other")] {
            let context = f
                .policy
                .authorize(
                    &f.bob,
                    t,
                    w,
                    Action::ApproveOperation,
                    std::slice::from_ref(&f.source),
                )
                .unwrap();
            assert!(store
                .review_pending(&context, None, 10)
                .unwrap()
                .items
                .is_empty());
        }
        assert!(matches!(
            store.review_pending(&requester, None, 10),
            Err(StoreError::AuthorizationScope)
        ));
        assert!(matches!(
            store.review_pending(&approver, Some("bad cursor"), 10),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            store.review_pending(&approver, None, 0),
            Err(StoreError::Invalid(_))
        ));
        store
            .approve(&approver, "b-second", &second_pending.action_sha256)
            .unwrap();
        assert!(store
            .review_pending(&approver, None, 10)
            .unwrap()
            .items
            .iter()
            .all(|r| r.id != "b-second"));
        drop(store);
        let mut store = f.store();
        assert_eq!(
            store
                .review_pending(&approver, None, 10)
                .unwrap()
                .items
                .len(),
            2
        );
        f.policy
            .set_role(approver.scope(), Role::Approver, true)
            .unwrap();
        assert!(matches!(
            store.review_pending(&approver, None, 10),
            Err(StoreError::PolicyChanged)
        ));
        let fresh = f.ctx(&f.bob, Action::ApproveOperation);
        assert!(store
            .review_pending(&fresh, None, 10)
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn deny_scope_role_store_source_and_epoch_mismatches() {
        let mut f = Fixture::new();
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let operation = Fixture::operation();
        let mut store = f.store();
        let record = store.request(&requester, "req", &operation, 120).unwrap();
        for (tenant, workspace) in [("second", "work"), ("tenant", "other")] {
            let other = f
                .policy
                .authorize(
                    &f.bob,
                    tenant,
                    workspace,
                    Action::ApproveOperation,
                    std::slice::from_ref(&f.source),
                )
                .unwrap();
            assert!(matches!(
                store.approve(&other, "req", &record.action_sha256),
                Err(StoreError::NotFound)
            ));
        }
        assert!(matches!(
            store.approve(&f.ctx(&f.bob, Action::Read), "req", &record.action_sha256),
            Err(StoreError::AuthorizationScope)
        ));
        let other = Fixture::new();
        assert!(matches!(
            store.request(
                &other.ctx(&other.alice, Action::Export),
                "other",
                &operation,
                120
            ),
            Err(StoreError::PolicyChanged)
        ));

        // Adding a source changes the epoch before any source binding check.
        // Create a new request at that epoch and attempt approval using only
        // one of the two authorized sources.
        let second = SourceRef {
            id: "second".into(),
            ..f.source.clone()
        };
        f.policy
            .set_source("tenant", "work", &second, now_seconds().unwrap() + 300)
            .unwrap();
        f.policy
            .set_source_access(
                requester.scope(),
                &second,
                SourceAccess {
                    read: true,
                    analyze: false,
                    export: true,
                },
            )
            .unwrap();
        f.policy
            .set_source_access(
                approver.scope(),
                &second,
                SourceAccess {
                    read: true,
                    analyze: false,
                    export: false,
                },
            )
            .unwrap();
        let both = [second, f.source.clone()];
        let export_both = f
            .policy
            .authorize(&f.alice, "tenant", "work", Action::Export, &both)
            .unwrap();
        let both_record = store
            .request(&export_both, "both", &operation, 120)
            .unwrap();
        assert!(matches!(
            store.approve(
                &f.ctx(&f.bob, Action::ApproveOperation),
                "both",
                &both_record.action_sha256
            ),
            Err(StoreError::AuthorizationScope)
        ));
        let reversed = [both[1].clone(), both[0].clone()];
        let approve_both = f
            .policy
            .authorize(
                &f.bob,
                "tenant",
                "work",
                Action::ApproveOperation,
                &reversed,
            )
            .unwrap();
        store
            .approve(&approve_both, "both", &both_record.action_sha256)
            .unwrap();

        // Policy change invalidates old and freshly issued contexts against
        // the old proposal revision, even when the requester still has access.
        f.policy
            .set_role(approver.scope(), Role::Approver, false)
            .unwrap();
        assert!(matches!(
            f.policy
                .authorize(&f.bob, "tenant", "work", Action::ApproveOperation, &both),
            Err(crate::auth::AuthError::Denied)
        ));
        assert!(matches!(
            store.consume(&export_both, "both", &operation),
            Err(StoreError::PolicyChanged)
        ));
        let fresh = f
            .policy
            .authorize(&f.alice, "tenant", "work", Action::Export, &both)
            .unwrap();
        assert!(matches!(
            store.consume(&fresh, "both", &operation),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            store.approve(&approver, "req", &record.action_sha256),
            Err(StoreError::PolicyChanged)
        ));
    }

    #[test]
    fn audit_failure_rolls_back_each_transition_and_expiry_is_exclusive() {
        let f = Fixture::new();
        let mut store = f.store();
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let operation = Fixture::operation();
        let raw = Connection::open(&f.path).unwrap();
        raw.execute_batch(
            "CREATE TRIGGER block_approval_event BEFORE INSERT ON enterprise_audit
            BEGIN SELECT RAISE(ABORT,'fixture'); END;",
        )
        .unwrap();
        assert!(store.request(&requester, "req", &operation, 120).is_err());
        raw.execute_batch("DROP TRIGGER block_approval_event;")
            .unwrap();
        let record = store.request(&requester, "req", &operation, 120).unwrap();

        raw.execute_batch(
            "CREATE TRIGGER block_approval_event BEFORE INSERT ON enterprise_audit
            BEGIN SELECT RAISE(ABORT,'fixture'); END;",
        )
        .unwrap();
        assert!(store
            .approve(&approver, "req", &record.action_sha256)
            .is_err());
        assert!(store.inspect(&requester, "req").unwrap().decision.is_none());
        raw.execute_batch("DROP TRIGGER block_approval_event;")
            .unwrap();
        store
            .approve(&approver, "req", &record.action_sha256)
            .unwrap();

        raw.execute_batch(
            "CREATE TRIGGER block_approval_event BEFORE INSERT ON enterprise_audit
            BEGIN SELECT RAISE(ABORT,'fixture'); END;",
        )
        .unwrap();
        assert!(store.consume(&requester, "req", &operation).is_err());
        assert!(store
            .inspect(&requester, "req")
            .unwrap()
            .consumption
            .is_none());
        raw.execute_batch("DROP TRIGGER block_approval_event;")
            .unwrap();
        store.consume(&requester, "req", &operation).unwrap();
        assert!(raw
            .execute("DELETE FROM enterprise_approval_requests", [])
            .is_err());
        assert!(raw
            .execute(
                "UPDATE enterprise_approval_decisions SET approver='other'",
                []
            )
            .is_err());
        assert!(raw.execute("INSERT OR REPLACE INTO enterprise_approval_consumptions SELECT * FROM enterprise_approval_consumptions", []).is_err());

        // Deterministic validation of the exclusive expiration boundary.
        assert!(matches!(
            record.verify_context(&requester, record.expires_ms),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            record.verify_context(&requester, record.requested_ms - 1),
            Err(StoreError::ClockRegression)
        ));
    }

    #[test]
    fn concurrent_consumers_have_exactly_one_durable_winner() {
        let f = Fixture::new();
        let requester = f.ctx(&f.alice, Action::Export);
        let approver = f.ctx(&f.bob, Action::ApproveOperation);
        let operation = Fixture::operation();
        let mut left = f.store();
        let mut right = f.store();
        let record = left.request(&requester, "race", &operation, 120).unwrap();
        left.approve(&approver, "race", &record.action_sha256)
            .unwrap();
        let barrier = std::sync::Barrier::new(2);
        let (one, two) = std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                barrier.wait();
                left.consume(&requester, "race", &operation)
            });
            barrier.wait();
            let second = right.consume(&requester, "race", &operation);
            (first.join().unwrap(), second)
        });
        let winner = match (one, two) {
            (Ok(receipt), Err(StoreError::Conflict)) | (Err(StoreError::Conflict), Ok(receipt)) => {
                receipt
            }
            other => panic!("expected exactly one consumption: {other:?}"),
        };
        let persisted = f.store().inspect(&requester, "race").unwrap();
        assert_eq!(persisted.consumption, Some(winner));
        let events = AuditStore::open(&f.path)
            .unwrap()
            .events(requester.scope(), 0, 10)
            .unwrap();
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == AuditKind::ApprovalConsumed)
                .count(),
            1
        );
    }

    #[test]
    fn approved_proposal_cannot_outlive_approver_authorization() {
        let f = Fixture::new();
        let requester = f.ctx(&f.alice, Action::Export);
        let operation = Fixture::operation();
        let mut store = f.store();
        let record = store
            .request(&requester, "expiry", &operation, 120)
            .unwrap();
        let recovery_record = store
            .request(&requester, "recovery-expiry", &operation, 120)
            .unwrap();
        // Keep the proposal live while the actual approver execution context
        // expires independently. The test waits only to the short deadline.
        let now = now_seconds().unwrap();
        let ephemeral = Principal::test_at("issuer", "bob", now, now + 2);
        let short = f.ctx(&ephemeral, Action::ApproveOperation);
        let approved = store
            .approve(&short, "expiry", &record.action_sha256)
            .unwrap();
        assert_eq!(
            approved.decision.unwrap().expires_ms,
            ((now + 2) * 1000) as i64
        );
        store.approve(&short, "recovery-expiry", &recovery_record.action_sha256).unwrap();
        let consumed = store.consume(&requester, "recovery-expiry", &operation).unwrap();
        assert_eq!(store.recover_consumed_guarded(&requester, "recovery-expiry", &operation, &consumed.receipt_sha256, |_| Ok(())).unwrap(),consumed);
        let start = std::time::Instant::now();
        while now_seconds().unwrap() < now + 2 {
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(matches!(
            store.consume(&requester, "expiry", &operation),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            store.recover_consumed_guarded(&requester, "recovery-expiry", &operation, &consumed.receipt_sha256, |_| Ok(())),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            store.approve(&short, "expiry", &record.action_sha256),
            Err(StoreError::PolicyChanged)
        ));
        assert!(store
            .inspect(&requester, "expiry")
            .unwrap()
            .consumption
            .is_none());
    }
}
