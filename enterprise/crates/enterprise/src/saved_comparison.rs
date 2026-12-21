//! Durable owner-scoped comparison tasks. Credentials are never persisted.
use crate::{
    audit::{context_live, wall_ms, AccessEvent, AuditStore, StoreError},
    auth::{Action, ExecutionContext, Scope},
    gateway::InvestigationRequest,
    source_objects::ObjectIdentity,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};

pub(crate) const MAX_SAVED_PENDING: u8 = 8;
const SCHEMA:&str="
CREATE TABLE IF NOT EXISTS enterprise_saved_comparisons(
 tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL, task_id TEXT NOT NULL,
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, acl_revision INTEGER NOT NULL,
 policy_revision INTEGER NOT NULL, investigation_id TEXT NOT NULL,
 spec_json TEXT NOT NULL, spec_sha256 TEXT NOT NULL, original_key_lease TEXT, original_dynamic INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','running','interrupted','completed','failed','cancelled')),
 generation INTEGER NOT NULL CHECK(generation>0), attempts INTEGER NOT NULL CHECK(attempts>=0),
 created_ms INTEGER NOT NULL CHECK(created_ms>=0), updated_ms INTEGER NOT NULL CHECK(updated_ms>=created_ms),
 reason TEXT, report_sha256 TEXT,
 PRIMARY KEY(tenant,actor,workspace,task_id), UNIQUE(tenant,actor,workspace,investigation_id),
 CHECK(policy_revision>0 AND acl_revision>0 AND original_dynamic IN (0,1)),
 CHECK((state='completed' AND report_sha256 IS NOT NULL) OR (state<>'completed' AND report_sha256 IS NULL)),
 CHECK((state IN ('queued','running','completed') AND reason IS NULL) OR (state IN ('interrupted','failed','cancelled') AND reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS enterprise_saved_comparison_scope ON enterprise_saved_comparisons(tenant,actor,workspace,source_id,source_version,acl_revision,policy_revision,task_id);
CREATE INDEX IF NOT EXISTS enterprise_saved_comparison_pending ON enterprise_saved_comparisons(tenant) WHERE state='queued';
CREATE TABLE IF NOT EXISTS enterprise_saved_queue_limit_events(
 sequence INTEGER PRIMARY KEY CHECK(sequence>0),
 pending_per_tenant INTEGER CHECK(pending_per_tenant IS NULL OR (typeof(pending_per_tenant)='integer' AND pending_per_tenant BETWEEN 1 AND 8)),
 time_ms INTEGER NOT NULL CHECK(time_ms>=0),
 operator_uid INTEGER NOT NULL CHECK(operator_uid>=0), operator_euid INTEGER NOT NULL CHECK(operator_euid>=0)
);
CREATE TRIGGER IF NOT EXISTS enterprise_saved_queue_limit_no_update BEFORE UPDATE ON enterprise_saved_queue_limit_events
 BEGIN SELECT RAISE(ABORT,'saved_queue_limit_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_saved_queue_limit_no_delete BEFORE DELETE ON enterprise_saved_queue_limit_events
 BEGIN SELECT RAISE(ABORT,'saved_queue_limit_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_saved_queue_limit_no_replace BEFORE INSERT ON enterprise_saved_queue_limit_events
 WHEN EXISTS(SELECT 1 FROM enterprise_saved_queue_limit_events WHERE sequence=NEW.sequence)
 BEGIN SELECT RAISE(ABORT,'saved_queue_limit_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_saved_comparison_no_delete BEFORE DELETE ON enterprise_saved_comparisons BEGIN SELECT RAISE(ABORT,'saved_comparison_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_saved_comparison_no_replace BEFORE INSERT ON enterprise_saved_comparisons
 WHEN EXISTS(SELECT 1 FROM enterprise_saved_comparisons WHERE tenant=NEW.tenant AND actor=NEW.actor AND workspace=NEW.workspace AND (task_id=NEW.task_id OR investigation_id=NEW.investigation_id))
 BEGIN SELECT RAISE(ABORT,'saved_comparison_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_saved_comparison_no_rebind BEFORE UPDATE ON enterprise_saved_comparisons
 WHEN NEW.tenant<>OLD.tenant OR NEW.actor<>OLD.actor OR NEW.workspace<>OLD.workspace OR NEW.task_id<>OLD.task_id
 OR NEW.source_id<>OLD.source_id OR NEW.source_version<>OLD.source_version OR NEW.acl_revision<>OLD.acl_revision
 OR NEW.policy_revision<>OLD.policy_revision OR NEW.investigation_id<>OLD.investigation_id OR NEW.spec_json<>OLD.spec_json
 OR NEW.spec_sha256<>OLD.spec_sha256 OR NEW.original_key_lease IS NOT OLD.original_key_lease OR NEW.original_dynamic<>OLD.original_dynamic
 OR NEW.created_ms<>OLD.created_ms OR NEW.updated_ms<OLD.updated_ms OR NEW.generation<OLD.generation OR NEW.attempts<OLD.attempts
 OR OLD.state IN ('completed','failed','cancelled')
 BEGIN SELECT RAISE(ABORT,'saved_comparison_history'); END;
";
type Result<T> = std::result::Result<T, StoreError>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedQueueLimitEvent {
    pub sequence: i64,
    pub pending_per_tenant: Option<u8>,
    pub time_ms: i64,
    pub operator_uid: u32,
    pub operator_euid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedQueueLimitStatus {
    pub global_pending_limit: u8,
    pub pending_per_tenant: Option<u8>,
    pub last_change: Option<SavedQueueLimitEvent>,
}

fn queue_limit_status(db: &Connection) -> Result<SavedQueueLimitStatus> {
    let last_change = db
        .query_row(
            "SELECT sequence,pending_per_tenant,time_ms,operator_uid,operator_euid FROM enterprise_saved_queue_limit_events ORDER BY sequence DESC LIMIT 1",
            [],
            |row| {
                Ok(SavedQueueLimitEvent {
                    sequence: row.get(0)?,
                    pending_per_tenant: row.get(1)?,
                    time_ms: row.get(2)?,
                    operator_uid: row.get(3)?,
                    operator_euid: row.get(4)?,
                })
            },
        )
        .optional()?;
    let pending_per_tenant = last_change
        .as_ref()
        .and_then(|event| event.pending_per_tenant);
    if pending_per_tenant.is_some_and(|limit| !(1..=MAX_SAVED_PENDING).contains(&limit)) {
        return Err(StoreError::AuditIntegrity);
    }
    Ok(SavedQueueLimitStatus {
        global_pending_limit: MAX_SAVED_PENDING,
        pending_per_tenant,
        last_change,
    })
}

fn check_pending_capacity(db: &Connection, tenant: &str) -> Result<()> {
    let Some(limit) = queue_limit_status(db)?.pending_per_tenant else {
        return Ok(());
    };
    // This runs inside the same immediate transaction as the durable queued
    // insert or resume. A dispatching job counts until it visibly transitions
    // to running, and a rejected admission creates no record or reservation.
    let (total, tenant_total): (u32, u32) = db.query_row(
        "SELECT count(*),coalesce(sum(tenant=?1),0) FROM enterprise_saved_comparisons WHERE state='queued'",
        [tenant],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if total >= u32::from(MAX_SAVED_PENDING) || tenant_total >= u32::from(limit) {
        return Err(StoreError::QueueFull);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SavedState {
    Queued,
    Running,
    Interrupted,
    Completed,
    Failed,
    Cancelled,
}
impl SavedState {
    fn code(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Interrupted => "interrupted",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
    fn parse(value: &str) -> Result<Self> {
        match value {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "interrupted" => Ok(Self::Interrupted),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err(StoreError::AuditIntegrity),
        }
    }
    fn permits(self, next: Self) -> bool {
        matches!(
            (self, next),
            (
                Self::Queued,
                Self::Running | Self::Interrupted | Self::Failed | Self::Cancelled
            ) | (
                Self::Running,
                Self::Completed | Self::Interrupted | Self::Failed | Self::Cancelled
            ) | (Self::Interrupted, Self::Queued | Self::Cancelled)
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SavedSpec {
    pub owner: Scope,
    pub policy_store_id: String,
    pub request: InvestigationRequest,
    pub investigation_id: String,
    pub original_key_lease: Option<String>,
    pub original_dynamic: bool,
    pub definition_sha256: String,
    pub runtime_sha256: String,
    pub object: ObjectIdentity,
}
impl SavedSpec {
    pub(crate) fn internal_request(&self) -> InvestigationRequest {
        let mut request = self.request.clone();
        request.investigation_id = self.investigation_id.clone();
        request
    }
    fn json(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|_| StoreError::AuditIntegrity)
    }
    fn live(&self, db: &Connection, context: &ExecutionContext) -> Result<()> {
        context_live(db, context, wall_ms()?)?;
        if self.owner != *context.scope()
            || self.policy_store_id != context.store_id()
            || self.request.policy_revision != context.policy_revision()
            || context.sources() != std::slice::from_ref(&self.request.source)
            || context.action() != Action::SubmitJob
        {
            return Err(StoreError::PolicyChanged);
        }
        match &self.original_key_lease {
            Some(lease)
                if crate::identity_keys::lease_live(
                    db,
                    lease,
                    crate::auth::now_seconds().map_err(|_| StoreError::ClockRegression)?,
                )? =>
            {
                Ok(())
            }
            None if !self.original_dynamic && !context.dynamic_keys() => Ok(()),
            _ => Err(StoreError::PolicyChanged),
        }
    }
}
#[derive(Debug, Clone)]
pub(crate) struct SavedTask {
    pub spec: SavedSpec,
    pub spec_sha256: String,
    pub state: SavedState,
    pub generation: u64,
    pub attempts: u64,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub reason: Option<String>,
    pub report_sha256: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
pub struct SavedTaskSummary {
    pub request: InvestigationRequest,
    pub spec_sha256: String,
    pub definition_sha256: String,
    pub runtime_sha256: String,
    pub state: SavedState,
    pub attempts: u64,
    pub created_ms: i64,
    pub updated_ms: i64,
    pub reason: Option<String>,
    pub report_sha256: Option<String>,
}
impl SavedTask {
    pub(crate) fn summary(&self) -> SavedTaskSummary {
        SavedTaskSummary {
            request: self.spec.request.clone(),
            spec_sha256: self.spec_sha256.clone(),
            definition_sha256: self.spec.definition_sha256.clone(),
            runtime_sha256: self.spec.runtime_sha256.clone(),
            state: self.state,
            attempts: self.attempts,
            created_ms: self.created_ms,
            updated_ms: self.updated_ms,
            reason: self.reason.clone(),
            report_sha256: self.report_sha256.clone(),
        }
    }
}
#[derive(Debug, Serialize)]
pub struct SavedTaskPage {
    pub tasks: Vec<SavedTaskSummary>,
    pub next_after: Option<String>,
}

const FIELDS:&str="tenant,actor,workspace,task_id,source_id,source_version,acl_revision,policy_revision,investigation_id,spec_json,spec_sha256,original_key_lease,original_dynamic,state,generation,attempts,created_ms,updated_ms,reason,report_sha256";
fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedTask> {
    let json: String = row.get(9)?;
    let digest: String = row.get(10)?;
    let spec: SavedSpec = serde_json::from_str(&json).map_err(|_| rusqlite::Error::InvalidQuery)?;
    if digest != format!("{:x}", Sha256::digest(json.as_bytes()))
        || spec.request.tenant != spec.owner.tenant
        || spec.request.workspace != spec.owner.workspace
        || spec.owner.tenant != row.get::<_, String>(0)?
        || spec.owner.actor != row.get::<_, String>(1)?
        || spec.owner.workspace != row.get::<_, String>(2)?
        || spec.request.investigation_id != row.get::<_, String>(3)?
        || spec.request.source.id != row.get::<_, String>(4)?
        || spec.request.source.version != row.get::<_, String>(5)?
        || spec.request.source.acl_revision != row.get::<_, u64>(6)?
        || spec.request.policy_revision != row.get::<_, u64>(7)?
        || spec.investigation_id != row.get::<_, String>(8)?
        || spec.original_key_lease != row.get::<_, Option<String>>(11)?
        || spec.original_dynamic != row.get::<_, bool>(12)?
    {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(SavedTask {
        spec,
        spec_sha256: digest,
        state: SavedState::parse(&row.get::<_, String>(13)?)
            .map_err(|_| rusqlite::Error::InvalidQuery)?,
        generation: row.get(14)?,
        attempts: row.get(15)?,
        created_ms: row.get(16)?,
        updated_ms: row.get(17)?,
        reason: row.get(18)?,
        report_sha256: row.get(19)?,
    })
}
fn load(db: &Connection, scope: &Scope, id: &str) -> Result<Option<SavedTask>> {
    Ok(db.query_row(&format!("SELECT {FIELDS} FROM enterprise_saved_comparisons WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND task_id=?4"),
        params![scope.tenant,scope.actor,scope.workspace,id],read_row).optional()?)
}
fn log(
    db: &Connection,
    task: &SavedTask,
    operation: Action,
    reason: String,
    allowed: bool,
) -> Result<()> {
    AuditStore::insert_access(
        db,
        &task.spec.owner,
        AccessEvent {
            time_ms: wall_ms()?,
            policy_revision: task.spec.request.policy_revision,
            resource: task.spec.request.investigation_id.clone(),
            operation,
            correlation: task.spec.request.investigation_id.clone(),
            allowed,
            reason: Some(reason),
        },
    )?;
    Ok(())
}

pub(crate) struct SavedTaskStore {
    db: Connection,
}
impl SavedTaskStore {
    pub(crate) fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch("PRAGMA synchronous=FULL;")?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }
    pub(crate) fn queue_limit_status(&self) -> Result<SavedQueueLimitStatus> {
        queue_limit_status(&self.db)
    }
    pub(crate) fn configure_queue_limit(
        &mut self,
        pending_per_tenant: Option<u8>,
    ) -> Result<SavedQueueLimitStatus> {
        if pending_per_tenant.is_some_and(|limit| !(1..=MAX_SAVED_PENDING).contains(&limit)) {
            return Err(StoreError::Invalid("saved pending per-tenant ceiling"));
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        // This is an OS-administrator setting, separate from source grants
        // and their revision fences. Existing queued work is grandfathered.
        // SAFETY: both calls take no arguments and do not dereference memory.
        let (uid, euid) = unsafe { (libc::getuid(), libc::geteuid()) };
        tx.execute("INSERT INTO enterprise_saved_queue_limit_events(pending_per_tenant,time_ms,operator_uid,operator_euid) VALUES(?1,?2,?3,?4)",
            params![pending_per_tenant,wall_ms()?,uid,euid])?;
        let status = queue_limit_status(&tx)?;
        tx.commit()?;
        Ok(status)
    }
    pub(crate) fn recover(&mut self) -> Result<()> {
        // The private gateway process lock guarantees no previous dispatcher
        // can still commit a report. An old worker lease remains independently fenced.
        let pending = {
            let mut stmt=self.db.prepare(&format!("SELECT {FIELDS} FROM enterprise_saved_comparisons WHERE state IN ('queued','running')"))?;
            let rows = stmt.query_map([], read_row)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for task in pending {
            self.transition(
                &task,
                None,
                SavedState::Interrupted,
                Some("service_interrupted"),
                None,
                |_| Ok(()),
            )?;
        }
        Ok(())
    }
    pub(crate) fn get(&self, context: &ExecutionContext, id: &str) -> Result<SavedTask> {
        let tx = self.db.unchecked_transaction()?;
        let task = load(&tx, context.scope(), id)?.ok_or(StoreError::NotFound)?;
        task.spec.live(&tx, context)?;
        tx.commit()?;
        Ok(task)
    }
    pub(crate) fn pending(&self, scope: &Scope, id: &str) -> Result<Option<SavedTask>> {
        load(&self.db, scope, id)
    }
    pub(crate) fn submit_replay(
        &self,
        context: &ExecutionContext,
        request: &InvestigationRequest,
    ) -> Result<Option<SavedTask>> {
        // Read the immutable request binding and current authority in one
        // snapshot, as in get(). Only a new admission needs the write lock.
        let tx = self.db.unchecked_transaction()?;
        let current = load(&tx, context.scope(), &request.investigation_id)?;
        if let Some(task) = &current {
            task.spec.live(&tx, context)?;
            if task.spec.request != *request {
                return Err(StoreError::Conflict);
            }
        }
        tx.commit()?;
        Ok(current)
    }
    pub(crate) fn insert(
        &mut self,
        context: &ExecutionContext,
        spec: SavedSpec,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<SavedTask> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        spec.live(&tx, context)?;
        guard(&tx)?;
        if load(&tx, &spec.owner, &spec.request.investigation_id)?.is_some() {
            return Err(StoreError::Conflict);
        }
        check_pending_capacity(&tx, &spec.owner.tenant)?;
        let json = spec.json()?;
        let digest = format!("{:x}", Sha256::digest(json.as_bytes()));
        let now = wall_ms()?;
        tx.execute("INSERT INTO enterprise_saved_comparisons VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'queued',1,0,?14,?14,NULL,NULL)",
            params![spec.owner.tenant,spec.owner.actor,spec.owner.workspace,spec.request.investigation_id,spec.request.source.id,
                spec.request.source.version,spec.request.source.acl_revision,spec.request.policy_revision,spec.investigation_id,json,digest,
                spec.original_key_lease,spec.original_dynamic,now])?;
        let task = load(&tx, &spec.owner, &spec.request.investigation_id)?
            .ok_or(StoreError::AuditIntegrity)?;
        log(
            &tx,
            &task,
            Action::SubmitTask,
            "comparison_task_saved".into(),
            true,
        )?;
        spec.live(&tx, context)?;
        tx.commit()?;
        Ok(task)
    }
    pub(crate) fn page(
        &self,
        context: &ExecutionContext,
        after: Option<&str>,
        limit: u32,
    ) -> Result<SavedTaskPage> {
        let tx = self.db.unchecked_transaction()?;
        context_live(&tx, context, wall_ms()?)?;
        let source = context
            .sources()
            .first()
            .ok_or(StoreError::AuthorizationScope)?;
        let scope = context.scope();
        let now = crate::auth::now_seconds().map_err(|_| StoreError::ClockRegression)?;
        let mut rows = {
            let mut stmt=tx.prepare(&format!("SELECT {FIELDS} FROM enterprise_saved_comparisons t WHERE tenant=?1 AND actor=?2 AND workspace=?3
            AND source_id=?4 AND source_version=?5 AND acl_revision=?6 AND policy_revision=?7 AND task_id>?8 AND
            ((original_key_lease IS NULL AND original_dynamic=0 AND ?9=0) OR EXISTS(SELECT 1 FROM enterprise_identity_key_leases k
            WHERE k.lease_id=t.original_key_lease AND k.active=1 AND k.valid_until>?10)) ORDER BY task_id LIMIT ?11"))?;
            let rows = stmt.query_map(
                params![
                    scope.tenant,
                    scope.actor,
                    scope.workspace,
                    source.id,
                    source.version,
                    source.acl_revision,
                    context.policy_revision(),
                    after.unwrap_or(""),
                    context.dynamic_keys(),
                    now,
                    limit + 1
                ],
                read_row,
            )?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let next_after = if rows.len() > limit as usize {
            rows.pop();
            rows.last()
                .map(|task| task.spec.request.investigation_id.clone())
        } else {
            None
        };
        let mut tasks = Vec::new();
        for row in rows {
            row.spec.live(&tx, context)?;
            tasks.push(row.summary());
        }
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(SavedTaskPage { tasks, next_after })
    }
    pub(crate) fn transition(
        &mut self,
        expected: &SavedTask,
        context: Option<&ExecutionContext>,
        next: SavedState,
        reason: Option<&str>,
        report: Option<&str>,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<SavedTask> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = load(
            &tx,
            &expected.spec.owner,
            &expected.spec.request.investigation_id,
        )?
        .ok_or(StoreError::NotFound)?;
        if current.generation != expected.generation
            || current.spec_sha256 != expected.spec_sha256
            || current.state != expected.state
            || !current.state.permits(next)
        {
            return Err(StoreError::Conflict);
        }
        if let Some(ctx) = context {
            current.spec.live(&tx, ctx)?;
        } else if !matches!(next, SavedState::Interrupted | SavedState::Failed) {
            return Err(StoreError::AuthorizationScope);
        }
        guard(&tx)?;
        if next == SavedState::Queued {
            check_pending_capacity(&tx, &current.spec.owner.tenant)?;
        }
        let generation = current
            .generation
            .checked_add(u64::from(matches!(
                next,
                SavedState::Queued
                    | SavedState::Cancelled
                    | SavedState::Interrupted
                    | SavedState::Failed
            )))
            .ok_or(StoreError::Conflict)?;
        let attempts = current
            .attempts
            .checked_add(u64::from(next == SavedState::Running))
            .ok_or(StoreError::Conflict)?;
        let now = wall_ms()?.max(current.updated_ms);
        if tx.execute("UPDATE enterprise_saved_comparisons SET state=?1,generation=?2,attempts=?3,updated_ms=?4,reason=?5,report_sha256=?6
            WHERE tenant=?7 AND actor=?8 AND workspace=?9 AND task_id=?10 AND generation=?11",
            params![next.code(),generation,attempts,now,reason,report,current.spec.owner.tenant,current.spec.owner.actor,current.spec.owner.workspace,
                current.spec.request.investigation_id,current.generation])?!=1 {return Err(StoreError::Conflict);}
        let task = load(
            &tx,
            &current.spec.owner,
            &current.spec.request.investigation_id,
        )?
        .ok_or(StoreError::AuditIntegrity)?;
        let op = match next {
            SavedState::Queued => Action::ResumeTask,
            SavedState::Cancelled => Action::CancelTask,
            SavedState::Completed => Action::InspectTask,
            _ => Action::SubmitTask,
        };
        let audit_reason = match report {
            Some(digest) => format!("comparison_report_{digest}"),
            None => format!("comparison_task_{}", reason.unwrap_or(next.code())),
        };
        log(
            &tx,
            &task,
            op,
            audit_reason,
            !matches!(next, SavedState::Interrupted | SavedState::Failed),
        )?;
        if let Some(ctx) = context {
            current.spec.live(&tx, ctx)?;
        }
        tx.commit()?;
        Ok(task)
    }
    pub(crate) fn require_running_if_saved(
        db: &Connection,
        context: &ExecutionContext,
        investigation: &str,
    ) -> Result<()> {
        let scope = context.scope();
        let task=db.query_row(&format!("SELECT {FIELDS} FROM enterprise_saved_comparisons WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation_id=?4"),
            params![scope.tenant,scope.actor,scope.workspace,investigation],read_row).optional()?;
        if let Some(task) = task {
            if task.state != SavedState::Running {
                return Err(StoreError::Conflict);
            }
            task.spec.live(db, context)?;
        }
        Ok(())
    }
    pub(crate) fn guard_investigation(
        &self,
        context: &ExecutionContext,
        investigation: &str,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        Self::require_running_if_saved(&tx, context, investigation)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::{now_seconds, PolicyStore, Role, SourceAccess, SourceRef},
        gateway::InvestigationPlan,
        identity::Principal,
    };
    use std::fs::File;

    fn fixture() -> (
        tempfile::TempDir,
        SavedTaskStore,
        ExecutionContext,
        SavedSpec,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("enterprise.sqlite");
        let mut policy = PolicyStore::open(&path).unwrap();
        let principal = Principal::test("issuer", "owner");
        let actor = policy
            .set_account("tenant", "issuer", "owner", true)
            .unwrap();
        let scope = Scope::new("tenant", actor, "workspace").unwrap();
        let source = SourceRef {
            id: "ledger".into(),
            version: "a".repeat(64),
            acl_revision: 1,
        };
        policy.set_role(&scope, Role::Member, true).unwrap();
        policy
            .set_source("tenant", "workspace", &source, now_seconds().unwrap() + 600)
            .unwrap();
        policy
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
        let context = policy
            .authorize(
                &principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        AuditStore::open(&path).unwrap();
        crate::identity_keys::IdentityKeyStore::open(&path).unwrap();
        let store = SavedTaskStore::open(&path).unwrap();
        let object =
            ObjectIdentity::file(&File::create(dir.path().join("object")).unwrap()).unwrap();
        let spec = SavedSpec {
            owner: scope,
            policy_store_id: context.store_id().into(),
            request: InvestigationRequest {
                tenant: "tenant".into(),
                workspace: "workspace".into(),
                source,
                policy_revision: context.policy_revision(),
                investigation_id: "b".repeat(32),
                plan: InvestigationPlan::CompareMetric {
                    metric_id: "metric".into(),
                    metric_version: 1,
                    periods: vec!["2024".into(), "2025".into()],
                },
            },
            investigation_id: "saved-internal".into(),
            original_key_lease: None,
            original_dynamic: false,
            definition_sha256: "c".repeat(64),
            runtime_sha256: "d".repeat(64),
            object,
        };
        (dir, store, context, spec)
    }

    #[test]
    fn tenant_ceiling_is_atomic_live_and_persistent_across_recovery() {
        let (dir, mut store, ctx, first_spec) = fixture();
        let path = dir.path().join("enterprise.sqlite");
        let mut second_spec = first_spec.clone();
        second_spec.request.investigation_id = "c".repeat(32);
        second_spec.investigation_id = "saved-internal-second".into();
        let mut third_spec = second_spec.clone();
        third_spec.request.investigation_id = "d".repeat(32);
        third_spec.investigation_id = "saved-internal-third".into();

        assert_eq!(store.queue_limit_status().unwrap().last_change, None);
        let mut operator = SavedTaskStore::open(&path).unwrap();
        for invalid in [0, MAX_SAVED_PENDING + 1] {
            assert!(matches!(operator.configure_queue_limit(Some(invalid)), Err(StoreError::Invalid(_))));
        }
        let limit = operator.configure_queue_limit(Some(1)).unwrap();
        assert_eq!(limit.pending_per_tenant, Some(1));
        assert_eq!(store.queue_limit_status().unwrap(), limit);

        let first = store.insert(&ctx, first_spec.clone(), |_| Ok(())).unwrap();
        assert!(matches!(store.insert(&ctx, second_spec.clone(), |_| Ok(())), Err(StoreError::QueueFull)));
        assert!(store.pending(&second_spec.owner, &second_spec.request.investigation_id).unwrap().is_none());
        let replay = store.submit_replay(&ctx, &first_spec.request).unwrap().unwrap();
        assert_eq!(replay.spec_sha256, first.spec_sha256);
        assert_eq!(replay.state, SavedState::Queued);
        let mut changed = first_spec.request.clone();
        changed.plan = InvestigationPlan::CompareMetric {
            metric_id: "metric".into(), metric_version: 1, periods: vec!["2025".into(), "2024".into()],
        };
        assert!(matches!(store.submit_replay(&ctx, &changed), Err(StoreError::Conflict)));

        operator.configure_queue_limit(None).unwrap();
        let second = store.insert(&ctx, second_spec.clone(), |_| Ok(())).unwrap();
        operator.configure_queue_limit(Some(1)).unwrap();
        assert_eq!(store.get(&ctx, &first_spec.request.investigation_id).unwrap().state, SavedState::Queued);
        assert_eq!(store.get(&ctx, &second_spec.request.investigation_id).unwrap().state, SavedState::Queued);
        let running = store.transition(&first, Some(&ctx), SavedState::Running, None, None, |_| Ok(())).unwrap();
        assert!(matches!(store.insert(&ctx, third_spec.clone(), |_| Ok(())), Err(StoreError::QueueFull)));
        store.transition(&second, Some(&ctx), SavedState::Cancelled, Some("user_cancelled"), None, |_| Ok(())).unwrap();
        store.insert(&ctx, third_spec.clone(), |_| Ok(())).unwrap();
        drop(store);

        let mut store = SavedTaskStore::open(&path).unwrap();
        store.recover().unwrap();
        assert_eq!(store.queue_limit_status().unwrap().pending_per_tenant, Some(1));
        let first = store.get(&ctx, &first_spec.request.investigation_id).unwrap();
        let third = store.get(&ctx, &third_spec.request.investigation_id).unwrap();
        assert_eq!(first.state, SavedState::Interrupted);
        assert!(first.generation > running.generation);
        assert_eq!(third.state, SavedState::Interrupted);
        let first = store.transition(&first, Some(&ctx), SavedState::Queued, None, None, |_| Ok(())).unwrap();
        assert!(matches!(store.transition(&third, Some(&ctx), SavedState::Queued, None, None, |_| Ok(())), Err(StoreError::QueueFull)));
        let unchanged = store.get(&ctx, &third_spec.request.investigation_id).unwrap();
        assert_eq!(unchanged.state, SavedState::Interrupted);
        assert_eq!(unchanged.generation, third.generation);
        store.transition(&first, Some(&ctx), SavedState::Cancelled, Some("user_cancelled"), None, |_| Ok(())).unwrap();
        let third = store.transition(&third, Some(&ctx), SavedState::Queued, None, None, |_| Ok(())).unwrap();
        assert_eq!(third.state, SavedState::Queued);
        assert_eq!(operator.queue_limit_status().unwrap().last_change.unwrap().sequence, 3);
        assert!(operator.db.execute("UPDATE enterprise_saved_queue_limit_events SET pending_per_tenant=2", []).is_err());
        assert!(operator.db.execute("DELETE FROM enterprise_saved_queue_limit_events", []).is_err());
        assert!(operator.db.execute("INSERT OR REPLACE INTO enterprise_saved_queue_limit_events VALUES(1,8,0,0,0)", []).is_err());
    }

    #[test]
    fn restart_and_cancel_fence_the_old_task_generation() {
        let (_dir, mut store, ctx, spec) = fixture();
        let queued = store.insert(&ctx, spec, |_| Ok(())).unwrap();
        let running = store
            .transition(&queued, Some(&ctx), SavedState::Running, None, None, |_| {
                Ok(())
            })
            .unwrap();
        store
            .guard_investigation(&ctx, &running.spec.investigation_id)
            .unwrap();
        store.recover().unwrap();
        let interrupted = store
            .get(&ctx, &running.spec.request.investigation_id)
            .unwrap();
        assert_eq!(interrupted.state, SavedState::Interrupted);
        assert!(interrupted.generation > running.generation);
        let digest = "e".repeat(64);
        assert!(store
            .transition(
                &running,
                Some(&ctx),
                SavedState::Completed,
                None,
                Some(&digest),
                |_| Ok(())
            )
            .is_err());
        let queued = store
            .transition(
                &interrupted,
                Some(&ctx),
                SavedState::Queued,
                None,
                None,
                |_| Ok(()),
            )
            .unwrap();
        let running = store
            .transition(&queued, Some(&ctx), SavedState::Running, None, None, |_| {
                Ok(())
            })
            .unwrap();
        assert_eq!(running.attempts, 2);
        let cancelled = store
            .transition(
                &running,
                Some(&ctx),
                SavedState::Cancelled,
                Some("user_cancelled"),
                None,
                |_| Ok(()),
            )
            .unwrap();
        assert!(store
            .guard_investigation(&ctx, &cancelled.spec.investigation_id)
            .is_err());
        assert!(store
            .transition(
                &running,
                Some(&ctx),
                SavedState::Completed,
                None,
                Some(&digest),
                |_| Ok(())
            )
            .is_err());
        assert!(cancelled.report_sha256.is_none());
    }

    #[test]
    fn report_publication_and_audit_roll_back_together() {
        let (_dir, mut store, ctx, spec) = fixture();
        let queued = store.insert(&ctx, spec, |_| Ok(())).unwrap();
        let running = store
            .transition(&queued, Some(&ctx), SavedState::Running, None, None, |_| {
                Ok(())
            })
            .unwrap();
        let digest = "e".repeat(64);
        store.db.execute_batch("CREATE TRIGGER fail_report_audit BEFORE INSERT ON enterprise_audit WHEN NEW.reason LIKE 'comparison_report_%' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(store
            .transition(
                &running,
                Some(&ctx),
                SavedState::Completed,
                None,
                Some(&digest),
                |_| Ok(())
            )
            .is_err());
        let current = store
            .get(&ctx, &running.spec.request.investigation_id)
            .unwrap();
        assert_eq!(current.state, SavedState::Running);
        assert!(current.report_sha256.is_none());
        store
            .db
            .execute_batch("DROP TRIGGER fail_report_audit;")
            .unwrap();
        let done = store
            .transition(
                &current,
                Some(&ctx),
                SavedState::Completed,
                None,
                Some(&digest),
                |_| Ok(()),
            )
            .unwrap();
        store.recover().unwrap();
        let restored = store
            .get(&ctx, &done.spec.request.investigation_id)
            .unwrap();
        assert_eq!(restored.state, SavedState::Completed);
        assert_eq!(restored.report_sha256.as_deref(), Some(digest.as_str()));
        assert!(store
            .transition(
                &done,
                Some(&ctx),
                SavedState::Cancelled,
                Some("user_cancelled"),
                None,
                |_| Ok(())
            )
            .is_err());
    }
}
