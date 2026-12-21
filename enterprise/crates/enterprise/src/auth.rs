//! Persistent, deny-by-default authorization for server execution contexts.
use crate::identity::Principal;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

#[path = "auth/discovery.rs"]
mod discovery;
#[path = "auth/directory.rs"]
pub mod directory;
#[path = "auth/source_acl.rs"]
pub mod source_acl;
#[path = "auth/source_sync.rs"]
pub mod source_sync;
pub use discovery::{
    MembershipCursor, MembershipPage, SourceCapability, SourcePage, WorkspaceMembership,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthError {
    Invalid,
    Denied,
    Stale,
    Storage,
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "invalid authorization input",
            Self::Denied => "authorization denied",
            Self::Stale => "authorization changed or expired",
            Self::Storage => "authorization store unavailable",
        })
    }
}
impl std::error::Error for AuthError {}
impl From<rusqlite::Error> for AuthError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}
pub type Result<T> = std::result::Result<T, AuthError>;

pub(crate) fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

pub(crate) fn now_seconds() -> Result<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| AuthError::Storage)
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scope {
    pub tenant: String,
    pub actor: String,
    pub workspace: String,
}
impl Scope {
    pub fn new(
        tenant: impl Into<String>,
        actor: impl Into<String>,
        workspace: impl Into<String>,
    ) -> Result<Self> {
        let scope = Self {
            tenant: tenant.into(),
            actor: actor.into(),
            workspace: workspace.into(),
        };
        scope.validate()?;
        Ok(scope)
    }
    pub fn validate(&self) -> Result<()> {
        [
            self.tenant.as_str(),
            self.actor.as_str(),
            self.workspace.as_str(),
        ]
        .into_iter()
        .all(valid_id)
        .then_some(())
        .ok_or(AuthError::Invalid)
    }
}

/// Stable directory identity. Never derive membership from display name or email.
pub fn actor_id(issuer: &str, subject: &str) -> Result<String> {
    if issuer.is_empty()
        || issuer.len() > 2048
        || subject.is_empty()
        || subject.len() > 255
        || issuer.chars().any(char::is_control)
        || subject.chars().any(char::is_control)
    {
        return Err(AuthError::Invalid);
    }
    let mut hash = Sha256::new();
    hash.update((issuer.len() as u64).to_be_bytes());
    hash.update(issuer.as_bytes());
    hash.update(subject.as_bytes());
    Ok(format!("{:x}", hash.finalize()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Member,
    PolicyAdmin,
    Auditor,
    Operator,
    Approver,
    MetricReviewer,
}
impl Role {
    fn value(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::PolicyAdmin => "policy_admin",
            Self::Auditor => "auditor",
            Self::Operator => "operator",
            Self::Approver => "approver",
            Self::MetricReviewer => "metric_reviewer",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Read,
    Analyze,
    Export,
    SubmitJob,
    InspectJob,
    CancelJob,
    ResumeJob,
    ManagePolicy,
    InspectAudit,
    Operate,
    ApproveOperation,
    ApproveMetric,
    DiscoverWorkspace,
    DiscoverSources,
    PreviewPlan,
    CancelPlan,
    SubmitTask,
    ResumeTask,
    InspectTask,
    CancelTask,
}
impl Action {
    fn role(self) -> Role {
        match self {
            Self::ManagePolicy => Role::PolicyAdmin,
            Self::InspectAudit => Role::Auditor,
            Self::Operate => Role::Operator,
            Self::ApproveOperation => Role::Approver,
            Self::ApproveMetric => Role::MetricReviewer,
            _ => Role::Member,
        }
    }
    /// Discovery is a scoped read of the actor's current membership only.
    /// All other actions continue to require their specific assigned role.
    fn any_workspace_role(self) -> bool {
        matches!(self, Self::DiscoverWorkspace | Self::DiscoverSources)
    }

    fn requires_sources(self) -> bool {
        matches!(
            self,
            Self::Read
                | Self::Analyze
                | Self::Export
                | Self::SubmitJob
                | Self::PreviewPlan
                | Self::CancelPlan
                | Self::SubmitTask
                | Self::ResumeTask
                | Self::InspectTask
                | Self::CancelTask
                | Self::ApproveOperation
                | Self::ApproveMetric
        )
    }
}

/// A source version and ACL revision from the trusted connector catalog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceRef {
    pub id: String,
    pub version: String,
    pub acl_revision: u64,
}
impl SourceRef {
    pub fn validate(&self) -> Result<()> {
        if !valid_id(&self.id)
            || !valid_id(&self.version)
            || self.acl_revision == 0
            || self.acl_revision >= i64::MAX as u64
        {
            return Err(AuthError::Invalid);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SourceAccess {
    pub read: bool,
    pub analyze: bool,
    pub export: bool,
}
impl SourceAccess {
    fn validate(self) -> Result<()> {
        if (self.analyze || self.export) && !self.read {
            return Err(AuthError::Invalid);
        }
        Ok(())
    }
}

/// Only the policy store can construct this value. It is deliberately not deserializable.
#[derive(Debug, Clone)]
pub struct ExecutionContext {
    scope: Scope,
    principal: Principal,
    store_id: String,
    policy_revision: u64,
    valid_until: u64,
    action: Action,
    sources: Vec<SourceRef>,
}
impl ExecutionContext {
    pub fn scope(&self) -> &Scope {
        &self.scope
    }
    pub fn policy_revision(&self) -> u64 {
        self.policy_revision
    }
    pub fn store_id(&self) -> &str {
        &self.store_id
    }
    /// Exclusive authorization expiry, in Unix seconds.
    pub fn valid_until(&self) -> u64 {
        self.valid_until.min(self.principal.expires_at())
    }
    pub(crate) fn signing_key_lease(&self) -> Option<&str> { self.principal.signing_key_lease() }
    pub(crate) fn dynamic_keys(&self) -> bool { self.principal.dynamic_keys() }
    pub fn action(&self) -> Action {
        self.action
    }
    pub fn sources(&self) -> &[SourceRef] {
        &self.sources
    }
}

/// Administrative policy operations are attributed to the actual local
/// service/operator OS identity. Target actors are immutable directory hashes,
/// never raw subjects, display names, or credentials.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PolicyMutation {
    AccountEnabled {
        actor: String,
        tokens_after: u64,
    },
    AccountDisabled {
        actor: String,
        tokens_after: u64,
    },
    RoleAdded {
        actor: String,
        workspace: String,
        role: Role,
        changed: bool,
    },
    RoleRemoved {
        actor: String,
        workspace: String,
        role: Role,
        changed: bool,
    },
    SourceRefreshed {
        workspace: String,
        source: SourceRef,
        valid_until: u64,
    },
    SourceImported {
        workspace: String,
        source: SourceRef,
        valid_until: u64,
        reference_changed: bool,
    },
    SourceGrantChanged {
        workspace: String,
        actor: String,
        source: SourceRef,
        read: bool,
        analyze: bool,
        export: bool,
    },
    SourceAccessRevoked {
        workspace: String,
        actor: String,
        source: SourceRef,
    },
    SourceRevoked {
        workspace: String,
        source: SourceRef,
    },
    SourceAclSnapshotApplied {
        workspace: String,
        previous: SourceRef,
        source: SourceRef,
        observed_at: u64,
        valid_until: u64,
        snapshot_sha256: String,
        grants: u64,
        added: u64,
        removed: u64,
        changed: u64,
    },
    SourceConnectorSnapshotApplied {
        workspace:String,
        source_id:String,
        previous:Option<SourceRef>,
        source:Option<SourceRef>,
        binding_sha256:String,
        provider_generation:u64,
        provider_snapshot_sha256:String,
        deleted:bool,
        observed_at:u64,
        valid_until:u64,
        snapshot_sha256:String,
        grants:u64,
        added:u64,
        removed:u64,
        changed:u64,
        object_published:bool,
        bytes:Option<u64>,
    },
    DirectoryConfigured {
        directory_id: String,
        issuer_sha256: String,
        enabled: bool,
    },
    DirectoryRoleMappingChanged {
        directory_id: String,
        group_sha256: String,
        workspace: String,
        role: Role,
        enabled: bool,
    },
    DirectorySnapshotApplied {
        directory_id: String,
        generation: u64,
        observed_at: u64,
        valid_until: u64,
        snapshot_sha256: String,
        subjects: u64,
        memberships: u64,
        added: u64,
        removed: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PolicyEvent {
    pub sequence: i64,
    pub tenant: String,
    pub revision: u64,
    pub time_ms: i64,
    pub operator_uid: u32,
    pub operator_euid: u32,
    pub mutation: PolicyMutation,
}

fn append_policy_event(db: &Connection, tenant: &str, mutation: PolicyMutation) -> Result<()> {
    let revision: u64 = db.query_row(
        "SELECT revision FROM enterprise_tenants WHERE tenant=?1",
        [tenant],
        |row| row.get(0),
    )?;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| AuthError::Storage)?;
    let time_ms = i64::try_from(time.as_millis()).map_err(|_| AuthError::Storage)?;
    // SAFETY: these POSIX functions take no arguments and return the
    // process's real/effective local user IDs. No input can supply them.
    let (uid, euid) = unsafe { (libc::getuid(), libc::geteuid()) };
    let body = serde_json::to_string(&mutation).map_err(|_| AuthError::Storage)?;
    db.execute(
        "INSERT INTO enterprise_policy_events(tenant,revision,time_ms,operator_uid,operator_euid,mutation)
         VALUES(?1,?2,?3,?4,?5,?6)",
        params![tenant,revision,time_ms,uid,euid,body],
    )?;
    Ok(())
}

/// Called within the operation's immediate transaction. Authorization and its
/// audit event advance together, including directory reconciliation.
fn advance_policy_event(db: &Connection, tenant: &str, mutation: PolicyMutation) -> Result<u64> {
    let revision = db.query_row(
        "UPDATE enterprise_tenants SET revision=revision+1
         WHERE tenant=?1 AND revision < 9223372036854775807 RETURNING revision",
        [tenant],
        |row| row.get::<_, u64>(0),
    ).optional()?.ok_or(AuthError::Storage)?;
    append_policy_event(db, tenant, mutation)?;
    Ok(revision)
}

const SCHEMA: &str = "
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS enterprise_policy_store(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
INSERT OR IGNORE INTO enterprise_policy_store VALUES(1,lower(hex(randomblob(32))));
CREATE TABLE IF NOT EXISTS enterprise_tenants(
 tenant TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0));
CREATE TABLE IF NOT EXISTS enterprise_accounts(
 tenant TEXT NOT NULL, actor TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 tokens_after INTEGER NOT NULL CHECK(tokens_after>=0),
 PRIMARY KEY(tenant,actor), FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant));
CREATE TABLE IF NOT EXISTS enterprise_roles(
 tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL, role TEXT NOT NULL,
 PRIMARY KEY(tenant,actor,workspace,role),
 FOREIGN KEY(tenant,actor) REFERENCES enterprise_accounts(tenant,actor));
CREATE INDEX IF NOT EXISTS enterprise_roles_actor_workspace ON enterprise_roles(actor,tenant,workspace,role);
CREATE TABLE IF NOT EXISTS enterprise_sources(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL,
 acl_revision INTEGER NOT NULL CHECK(acl_revision>0), acl_valid_until INTEGER NOT NULL,
 PRIMARY KEY(tenant,workspace,id), FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant));
CREATE TABLE IF NOT EXISTS enterprise_grants(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL,
 version TEXT NOT NULL, acl_revision INTEGER NOT NULL,
 can_read INTEGER NOT NULL CHECK(can_read IN (0,1)), can_analyze INTEGER NOT NULL CHECK(can_analyze IN (0,1)),
 can_export INTEGER NOT NULL CHECK(can_export IN (0,1)), PRIMARY KEY(tenant,workspace,id,actor),
 FOREIGN KEY(tenant,workspace,id) REFERENCES enterprise_sources(tenant,workspace,id),
 FOREIGN KEY(tenant,actor) REFERENCES enterprise_accounts(tenant,actor));
CREATE INDEX IF NOT EXISTS enterprise_grants_actor_scope ON enterprise_grants(actor,tenant,workspace,id);
CREATE TABLE IF NOT EXISTS enterprise_policy_events(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, tenant TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), time_ms INTEGER NOT NULL CHECK(time_ms>=0),
 operator_uid INTEGER NOT NULL CHECK(operator_uid>=0), operator_euid INTEGER NOT NULL CHECK(operator_euid>=0),
 mutation TEXT NOT NULL, UNIQUE(tenant,revision),
 FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant));
CREATE INDEX IF NOT EXISTS enterprise_policy_events_scope ON enterprise_policy_events(tenant,sequence);
CREATE TRIGGER IF NOT EXISTS enterprise_policy_events_no_update BEFORE UPDATE ON enterprise_policy_events
BEGIN SELECT RAISE(ABORT,'policy_audit_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_policy_events_no_delete BEFORE DELETE ON enterprise_policy_events
BEGIN SELECT RAISE(ABORT,'policy_audit_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_policy_events_no_replace BEFORE INSERT ON enterprise_policy_events
WHEN EXISTS(SELECT 1 FROM enterprise_policy_events
 WHERE sequence=NEW.sequence OR (tenant=NEW.tenant AND revision=NEW.revision))
BEGIN SELECT RAISE(ABORT,'policy_audit_append_only'); END;
";

/// Administrative methods belong to trusted directory/connector services only.
/// Never expose these directly as renderer or unauthenticated HTTP operations.
pub struct PolicyStore {
    db: Connection,
}
impl PolicyStore {
    pub fn open(path: &Path) -> Result<Self> {
        if path.symlink_metadata().is_ok_and(|m| !m.is_file()) {
            return Err(AuthError::Invalid);
        }
        Self::initialize(Connection::open(path)?)
    }
    pub fn in_memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory()?)
    }
    fn initialize(db: Connection) -> Result<Self> {
        db.busy_timeout(std::time::Duration::from_secs(3))?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch(directory::SCHEMA)?;
        db.execute_batch(source_acl::SCHEMA)?;
        db.execute_batch(source_sync::SCHEMA)?;
        db.execute_batch(crate::connector_schedule::SCHEMA)?;
        Ok(Self { db })
    }

    /// Stable identity used by the service to bind its private scratch ledger.
    pub(crate) fn store_identity(&self) -> Result<String> {
        Ok(self.db.query_row(
            "SELECT id FROM enterprise_policy_store WHERE singleton=1",
            [],
            |row| row.get(0),
        )?)
    }

    fn change(
        &mut self,
        tenant: &str,
        operation: impl FnOnce(&Connection) -> Result<PolicyMutation>,
    ) -> Result<()> {
        if !valid_id(tenant) {
            return Err(AuthError::Invalid);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT OR IGNORE INTO enterprise_tenants VALUES(?1,1)",
            [tenant],
        )?;
        let mutation = operation(&tx)?;
        advance_policy_event(&tx, tenant, mutation)?;
        tx.commit()?;
        Ok(())
    }

    /// Local administrative audit reader. Access to the protected service
    /// database is the current OS-operator boundary, not a remote IdP role.
    pub fn policy_events(&self, tenant: &str, after: i64, limit: u32) -> Result<Vec<PolicyEvent>> {
        if !valid_id(tenant) || after < 0 || !(1..=1000).contains(&limit) {
            return Err(AuthError::Invalid);
        }
        let mut statement=self.db.prepare(
            "SELECT sequence,revision,time_ms,operator_uid,operator_euid,mutation
             FROM enterprise_policy_events WHERE tenant=?1 AND sequence>?2 ORDER BY sequence LIMIT ?3"
        )?;
        let mut rows = statement.query(params![tenant, after, limit])?;
        let mut events = Vec::new();
        while let Some(row) = rows.next()? {
            let mutation: String = row.get(5)?;
            events.push(PolicyEvent {
                sequence: row.get(0)?,
                tenant: tenant.into(),
                revision: row.get(1)?,
                time_ms: row.get(2)?,
                operator_uid: row.get(3)?,
                operator_euid: row.get(4)?,
                mutation: serde_json::from_str(&mutation).map_err(|_| AuthError::Storage)?,
            });
        }
        Ok(events)
    }

    pub fn set_account(
        &mut self,
        tenant: &str,
        issuer: &str,
        subject: &str,
        enabled: bool,
    ) -> Result<String> {
        let actor = actor_id(issuer, subject)?;
        // A disabled identity must not regain access using its old bearer token after reactivation.
        self.change(tenant, |db| {
            let revoked_at = now_seconds()?.checked_add(1).ok_or(AuthError::Storage)?;
            db.execute("INSERT INTO enterprise_accounts VALUES(?1,?2,?3,CASE WHEN ?3=1 THEN 0 ELSE ?4 END)
                ON CONFLICT(tenant,actor) DO UPDATE SET enabled=excluded.enabled,
                tokens_after=CASE WHEN excluded.enabled=0 OR (enabled=0 AND excluded.enabled=1) THEN MAX(tokens_after,?4) ELSE tokens_after END",
                params![tenant,actor,enabled,revoked_at])?;
            let tokens_after=db.query_row("SELECT tokens_after FROM enterprise_accounts WHERE tenant=?1 AND actor=?2",
                params![tenant,actor],|r|r.get(0))?;
            Ok(if enabled { PolicyMutation::AccountEnabled {actor:actor.clone(),tokens_after} }
                else { PolicyMutation::AccountDisabled {actor:actor.clone(),tokens_after} })
        })?;
        Ok(actor)
    }

    pub fn set_role(&mut self, scope: &Scope, role: Role, enabled: bool) -> Result<()> {
        scope.validate()?;
        self.change(&scope.tenant, |db| {
            let changed=if enabled {
                db.execute("INSERT OR IGNORE INTO enterprise_roles VALUES(?1,?2,?3,?4)", params![scope.tenant,scope.actor,scope.workspace,role.value()])?
            } else {
                db.execute("DELETE FROM enterprise_roles WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND role=?4", params![scope.tenant,scope.actor,scope.workspace,role.value()])?
            }!=0;
            let actor=scope.actor.clone();
            let workspace=scope.workspace.clone();
            Ok(if enabled { PolicyMutation::RoleAdded {actor,workspace,role,changed} }
                else { PolicyMutation::RoleRemoved {actor,workspace,role,changed} })
        })
    }

    pub fn set_source(
        &mut self,
        tenant: &str,
        workspace: &str,
        source: &SourceRef,
        valid_until: u64,
    ) -> Result<()> {
        source.validate()?;
        if !valid_id(workspace) || valid_until == 0 || valid_until > i64::MAX as u64 {
            return Err(AuthError::Invalid);
        }
        self.change(tenant, |db| {
            if source_sync::managed(db,tenant,workspace,&source.id)? {return Err(AuthError::Denied)}
            let old = Self::source_revision(db, tenant, workspace, &source.id)?;
            Self::check_source_revision(old.as_ref(), source)?;
            Self::write_source(db, tenant, workspace, source, valid_until)
        })
    }

    fn source_revision(db: &Connection, tenant: &str, workspace: &str, id: &str)
        -> Result<Option<(String,u64,u64)>> {
        Ok(db.query_row(
            "SELECT version,acl_revision,acl_valid_until FROM enterprise_sources
             WHERE tenant=?1 AND workspace=?2 AND id=?3",
            params![tenant,workspace,id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
        ).optional()?)
    }

    fn check_source_revision(old: Option<&(String,u64,u64)>, source: &SourceRef) -> Result<()> {
        // ACL revisions must never go backwards, even if content is unchanged.
        if let Some((version, revision, _)) = old {
            if source.acl_revision < *revision || (&source.version != version && source.acl_revision == *revision) {
                return Err(AuthError::Stale);
            }
        }
        Ok(())
    }

    fn write_source(db: &Connection, tenant: &str, workspace: &str, source: &SourceRef, valid_until: u64)
        -> Result<PolicyMutation> {
        db.execute("INSERT INTO enterprise_sources VALUES(?1,?2,?3,?4,?5,?6)
            ON CONFLICT(tenant,workspace,id) DO UPDATE SET version=excluded.version,acl_revision=excluded.acl_revision,acl_valid_until=excluded.acl_valid_until",
            params![tenant,workspace,source.id,source.version,source.acl_revision,valid_until])?;
        Ok(PolicyMutation::SourceRefreshed {workspace:workspace.into(),source:source.clone(),valid_until})
    }

    /// The trusted importer publishes only small, already-verified reference
    /// metadata inside this transaction, after checking the ACL revision.
    /// A verified, identical import is idempotent. Physical restoration
    /// advances the policy epoch even when its byte digest remains unchanged.
    pub fn register_imported_source(
        &mut self, tenant: &str, workspace: &str, source: &SourceRef, valid_until: u64,
        publish: impl FnOnce() -> Result<bool>,
    ) -> Result<bool> {
        source.validate()?;
        if !valid_id(tenant) || !valid_id(workspace) || valid_until > i64::MAX as u64 {
            return Err(AuthError::Invalid);
        }
        let tx = self.db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("INSERT OR IGNORE INTO enterprise_tenants VALUES(?1,1)",[tenant])?;
        let old = Self::source_revision(&tx,tenant,workspace,&source.id)?;
        Self::check_source_revision(old.as_ref(),source)?;
        let managed=source_sync::managed(&tx,tenant,workspace,&source.id)?;
        let identical = old.as_ref().is_some_and(|(version,revision,expiry)|
            version == &source.version && *revision == source.acl_revision && *expiry == valid_until);
        if managed && !identical {return Err(AuthError::Denied)}
        if !managed && valid_until<=now_seconds()? {return Err(AuthError::Invalid)}
        let reference_changed = publish()?;
        if !managed && valid_until <= now_seconds()? {
            return Err(AuthError::Stale);
        }
        if identical && !reference_changed {
            tx.commit()?;
            return Ok(false);
        }
        Self::write_source(&tx,tenant,workspace,source,valid_until)?;
        advance_policy_event(&tx,tenant,PolicyMutation::SourceImported {
            workspace: workspace.into(), source: source.clone(), valid_until, reference_changed,
        })?;
        tx.commit()?;
        Ok(true)
    }

    pub fn set_source_access(
        &mut self,
        scope: &Scope,
        source: &SourceRef,
        access: SourceAccess,
    ) -> Result<()> {
        scope.validate()?;
        source.validate()?;
        access.validate()?;
        self.change(&scope.tenant, |db| {
            if access.read && source_sync::managed(db,&scope.tenant,&scope.workspace,&source.id)? {
                return Err(AuthError::Denied);
            }
            let eligible: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM enterprise_sources WHERE tenant=?1 AND workspace=?2 AND id=?3 AND version=?4 AND acl_revision=?5)",
                params![scope.tenant,scope.workspace,source.id,source.version,source.acl_revision],|r|r.get(0))?;
            if !eligible { return Err(AuthError::Stale); }
            db.execute("INSERT INTO enterprise_grants VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
                ON CONFLICT(tenant,workspace,id,actor) DO UPDATE SET version=excluded.version,acl_revision=excluded.acl_revision,
                can_read=excluded.can_read,can_analyze=excluded.can_analyze,can_export=excluded.can_export",
                params![scope.tenant,scope.workspace,source.id,scope.actor,source.version,source.acl_revision,access.read,access.analyze,access.export])?;
            if !access.read {crate::connector_schedule::suspend_source(db,&scope.tenant,&scope.workspace,&source.id)?;}
            let actor=scope.actor.clone();
            let workspace=scope.workspace.clone();
            let source=source.clone();
            Ok(if access.read { PolicyMutation::SourceGrantChanged {actor,workspace,source,
                read:access.read,analyze:access.analyze,export:access.export} }
                else { PolicyMutation::SourceAccessRevoked {actor,workspace,source} })
        })
    }

    pub fn revoke_source(&mut self, tenant: &str, workspace: &str, id: &str) -> Result<()> {
        if !valid_id(workspace) || !valid_id(id) {
            return Err(AuthError::Invalid);
        }
        self.change(tenant, |db| {
            // Keep tombstone and increment revision so previously issued source references stay invalid.
            let changed = db.execute(
                "UPDATE enterprise_sources SET acl_revision=acl_revision+1,acl_valid_until=0
                WHERE tenant=?1 AND workspace=?2 AND id=?3 AND acl_revision<9223372036854775807",
                params![tenant, workspace, id],
            )?;
            if changed != 1 {
                return Err(AuthError::Denied);
            }
            db.execute(
                "DELETE FROM enterprise_grants WHERE tenant=?1 AND workspace=?2 AND id=?3",
                params![tenant, workspace, id],
            )?;
            crate::connector_schedule::suspend_source(db,tenant,workspace,id)?;
            let source=db.query_row("SELECT id,version,acl_revision FROM enterprise_sources WHERE tenant=?1 AND workspace=?2 AND id=?3",
                params![tenant,workspace,id],|row|Ok(SourceRef{id:row.get(0)?,version:row.get(1)?,acl_revision:row.get(2)?}))?;
            Ok(PolicyMutation::SourceRevoked {workspace:workspace.into(),source})
        })
    }

    pub fn authorize(
        &self,
        principal: &Principal,
        tenant: &str,
        workspace: &str,
        action: Action,
        sources: &[SourceRef],
    ) -> Result<ExecutionContext> {
        let scope = Scope::new(tenant, principal.actor(), workspace)?;
        if sources.len() > 4096 || action.requires_sources() != !sources.is_empty() {
            return Err(AuthError::Invalid);
        }
        for source in sources {
            source.validate()?;
        }
        let now = now_seconds()?;
        if principal.expires_at() <= now {
            return Err(AuthError::Stale);
        }
        let tx = self.db.unchecked_transaction()?;
        let store_id: String = tx.query_row(
            "SELECT id FROM enterprise_policy_store WHERE singleton=1",
            [],
            |r| r.get(0),
        )?;
        let authority: Option<(u64, u64)> = tx.query_row(
            "SELECT t.revision,MAX(m.valid_until) FROM enterprise_tenants t
             JOIN enterprise_accounts a ON a.tenant=t.tenant
             JOIN enterprise_effective_roles m ON m.tenant=a.tenant AND m.actor=a.actor
             WHERE t.tenant=?1 AND a.actor=?2 AND a.enabled=1 AND a.tokens_after<=?3
               AND m.workspace=?4 AND (?5=1 OR m.role=?6) AND m.valid_until>?7
             GROUP BY t.revision",
            params![scope.tenant,scope.actor,principal.issued_at(),scope.workspace,action.any_workspace_role(),action.role().value(),now],
            |row| Ok((row.get(0)?,row.get(1)?)),
        ).optional()?;
        let (revision, role_valid_until) = authority.ok_or(AuthError::Denied)?;
        let mut valid_until = principal.authorization_ceiling().min(role_valid_until);
        if !sources.is_empty() {
            let required = action.required_source_access();
            let mut check = tx.prepare("SELECT s.acl_valid_until FROM enterprise_sources s JOIN enterprise_grants g
                ON g.tenant=s.tenant AND g.workspace=s.workspace AND g.id=s.id AND g.version=s.version AND g.acl_revision=s.acl_revision
                WHERE s.tenant=?1 AND s.workspace=?2 AND s.id=?3 AND s.version=?4 AND s.acl_revision=?5
                AND s.acl_valid_until>?6 AND g.actor=?7 AND g.can_read=1 AND (?8=0 OR g.can_analyze=1) AND (?9=0 OR g.can_export=1)")?;
            for source in sources {
                let allowed: Option<u64> = check
                    .query_row(
                        params![
                            scope.tenant,
                            scope.workspace,
                            source.id,
                            source.version,
                            source.acl_revision,
                            now,
                            scope.actor,
                            required.analyze,
                            required.export
                        ],
                        |r| r.get(0),
                    )
                    .optional()?;
                valid_until = valid_until.min(allowed.ok_or(AuthError::Denied)?);
            }
        }
        tx.commit()?;
        if valid_until.min(principal.expires_at()) <= now_seconds()? {
            return Err(AuthError::Stale);
        }
        Ok(ExecutionContext {
            scope,
            principal: principal.clone(),
            store_id,
            policy_revision: revision,
            valid_until,
            action,
            sources: sources.to_vec(),
        })
    }

    /// Reauthorize before each sensitive effect and before returning derived results.
    pub fn revalidate(&self, context: &ExecutionContext) -> Result<()> {
        if context.valid_until() <= now_seconds()? {
            return Err(AuthError::Stale);
        }
        let fresh = self.authorize(
            &context.principal,
            &context.scope.tenant,
            &context.scope.workspace,
            context.action,
            &context.sources,
        )?;
        if fresh.store_id != context.store_id || fresh.policy_revision != context.policy_revision {
            return Err(AuthError::Stale);
        }
        Ok(())
    }
}

#[cfg(test)]
mod policy_audit_tests {
    use super::*;

    fn source() -> SourceRef {
        SourceRef {
            id: "source-1".into(),
            version: "v1".into(),
            acl_revision: 1,
        }
    }

    #[test]
    fn local_policy_events_record_actual_mutations_and_survive_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("policy.sqlite");
        let mut store = PolicyStore::open(&path).unwrap();
        let tenant = "ministry";
        let issuer = "https://private-idp.example.invalid";
        let subject = "private-directory-subject";
        let actor = store.set_account(tenant, issuer, subject, true).unwrap();
        let scope = Scope::new(tenant, &actor, "team").unwrap();
        store.set_role(&scope, Role::Member, true).unwrap();
        // An idempotent admin operation still advances the policy revision;
        // its event records whether role membership actually changed.
        store.set_role(&scope, Role::Member, true).unwrap();
        let source = source();
        let until = now_seconds().unwrap() + 600;
        store
            .set_source(tenant, &scope.workspace, &source, until)
            .unwrap();
        store
            .set_source_access(
                &scope,
                &source,
                SourceAccess {
                    read: true,
                    analyze: true,
                    export: false,
                },
            )
            .unwrap();
        store
            .set_account("other-tenant", issuer, subject, true)
            .unwrap();
        store
            .set_source_access(
                &scope,
                &source,
                SourceAccess {
                    read: false,
                    analyze: false,
                    export: false,
                },
            )
            .unwrap();
        store
            .revoke_source(tenant, &scope.workspace, &source.id)
            .unwrap();
        store.set_role(&scope, Role::Member, false).unwrap();
        store.set_account(tenant, issuer, subject, false).unwrap();

        let events = store.policy_events(tenant, 0, 100).unwrap();
        assert_eq!(events.len(), 9);
        assert_eq!(
            events.iter().map(|e| e.revision).collect::<Vec<_>>(),
            (2..=10).collect::<Vec<_>>()
        );
        // SAFETY: POSIX ID queries have no mutable memory arguments.
        let (uid, euid) = unsafe { (libc::getuid(), libc::geteuid()) };
        assert!(events.iter().all(|e| e.tenant == tenant
            && e.operator_uid == uid
            && e.operator_euid == euid
            && e.time_ms > 0));
        assert_eq!(
            events[0].mutation,
            PolicyMutation::AccountEnabled {
                actor: actor.clone(),
                tokens_after: 0
            }
        );
        assert_eq!(
            events[1].mutation,
            PolicyMutation::RoleAdded {
                actor: actor.clone(),
                workspace: scope.workspace.clone(),
                role: Role::Member,
                changed: true
            }
        );
        assert_eq!(
            events[2].mutation,
            PolicyMutation::RoleAdded {
                actor: actor.clone(),
                workspace: scope.workspace.clone(),
                role: Role::Member,
                changed: false
            }
        );
        assert_eq!(
            events[3].mutation,
            PolicyMutation::SourceRefreshed {
                workspace: scope.workspace.clone(),
                source: source.clone(),
                valid_until: until
            }
        );
        assert_eq!(
            events[4].mutation,
            PolicyMutation::SourceGrantChanged {
                workspace: scope.workspace.clone(),
                actor: actor.clone(),
                source: source.clone(),
                read: true,
                analyze: true,
                export: false
            }
        );
        assert_eq!(
            events[5].mutation,
            PolicyMutation::SourceAccessRevoked {
                workspace: scope.workspace.clone(),
                actor: actor.clone(),
                source: source.clone()
            }
        );
        assert_eq!(
            events[6].mutation,
            PolicyMutation::SourceRevoked {
                workspace: scope.workspace.clone(),
                source: SourceRef {
                    acl_revision: 2,
                    ..source.clone()
                }
            }
        );
        assert_eq!(
            events[7].mutation,
            PolicyMutation::RoleRemoved {
                actor: actor.clone(),
                workspace: scope.workspace.clone(),
                role: Role::Member,
                changed: true
            }
        );
        assert!(
            matches!(&events[8].mutation,PolicyMutation::AccountDisabled {actor:target,tokens_after}
            if target==&actor && *tokens_after>0)
        );
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(!serialized.contains(issuer));
        assert!(!serialized.contains(subject));
        assert!(serialized.contains("source_access_revoked"));
        let page = store.policy_events(tenant, events[4].sequence, 2).unwrap();
        assert_eq!(page, events[5..7]);
        assert_eq!(
            store.policy_events("other-tenant", 0, 100).unwrap().len(),
            1
        );
        assert!(store.policy_events("unknown", 0, 100).unwrap().is_empty());
        assert_eq!(
            store.policy_events(tenant, 0, 0).unwrap_err(),
            AuthError::Invalid
        );
        assert_eq!(
            store.policy_events("invalid tenant", 0, 100).unwrap_err(),
            AuthError::Invalid
        );

        drop(store);
        let store = PolicyStore::open(&path).unwrap();
        assert_eq!(store.policy_events(tenant, 0, 100).unwrap(), events);
        assert!(store
            .db
            .execute(
                "UPDATE enterprise_policy_events SET time_ms=0 WHERE sequence=?1",
                [events[0].sequence]
            )
            .is_err());
        assert!(store
            .db
            .execute(
                "DELETE FROM enterprise_policy_events WHERE sequence=?1",
                [events[0].sequence]
            )
            .is_err());
        assert!(store.db.execute("INSERT OR REPLACE INTO enterprise_policy_events SELECT * FROM enterprise_policy_events WHERE sequence=?1",
            [events[0].sequence]).is_err());
        assert_eq!(store.policy_events(tenant, 0, 100).unwrap(), events);
    }

    #[test]
    fn denied_audit_insert_rolls_back_policy_epoch_and_all_mutations() {
        let mut store = PolicyStore::in_memory().unwrap();
        let principal = Principal::test("issuer", "alice");
        let actor = store
            .set_account("tenant", "issuer", "alice", true)
            .unwrap();
        let scope = Scope::new("tenant", actor, "workspace").unwrap();
        store.set_role(&scope, Role::Member, true).unwrap();
        let source = source();
        store
            .set_source(
                &scope.tenant,
                &scope.workspace,
                &source,
                now_seconds().unwrap() + 600,
            )
            .unwrap();
        store
            .set_source_access(
                &scope,
                &source,
                SourceAccess {
                    read: true,
                    analyze: true,
                    export: false,
                },
            )
            .unwrap();
        let context = store
            .authorize(
                &principal,
                &scope.tenant,
                &scope.workspace,
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        // Job control remains a member-local action. The gateway separately
        // authorizes the exact bound source context for a durable mutation.
        for action in [Action::InspectJob, Action::CancelJob, Action::ResumeJob] {
            assert!(store
                .authorize(&principal, &scope.tenant, &scope.workspace, action, &[])
                .is_ok());
        }
        let before = store.policy_events(&scope.tenant, 0, 100).unwrap();
        store
            .db
            .execute_batch(
                "CREATE TRIGGER fixture_deny_audit BEFORE INSERT ON enterprise_policy_events
            BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END;",
            )
            .unwrap();

        assert_eq!(
            store.revoke_source(&scope.tenant, &scope.workspace, &source.id),
            Err(AuthError::Storage)
        );
        // Source tombstone, grant deletion, tenant revision and audit append
        // must all roll back together.
        store.revalidate(&context).unwrap();
        assert_eq!(store.policy_events(&scope.tenant, 0, 100).unwrap(), before);
        assert_eq!(
            store.set_account("new-tenant", "issuer", "other", true),
            Err(AuthError::Storage)
        );
        let created: bool = store
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM enterprise_tenants WHERE tenant='new-tenant')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!created);
        assert!(store
            .policy_events("new-tenant", 0, 100)
            .unwrap()
            .is_empty());

        store
            .db
            .execute_batch("DROP TRIGGER fixture_deny_audit")
            .unwrap();
        store
            .revoke_source(&scope.tenant, &scope.workspace, &source.id)
            .unwrap();
        assert!(store.revalidate(&context).is_err());
        let after = store.policy_events(&scope.tenant, 0, 100).unwrap();
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(
            after.last().unwrap().revision,
            context.policy_revision() + 1
        );
        assert_eq!(
            after.last().unwrap().mutation,
            PolicyMutation::SourceRevoked {
                workspace: scope.workspace,
                source: SourceRef {
                    acl_revision: 2,
                    ..source
                }
            }
        );
    }
}
