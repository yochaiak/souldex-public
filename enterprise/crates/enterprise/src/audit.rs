//! Durable scoped job metadata and append-only audit events.
//! Callers must obtain a fresh authorization context for each job operation.
//! This store does not authenticate users, execute jobs, or verify artifacts.
use crate::auth::{valid_id, Action, ExecutionContext, Scope};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fmt,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_jobs(
 tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL, job TEXT NOT NULL,
 idempotency TEXT NOT NULL, request_hash TEXT NOT NULL, policy_revision INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','running','paused','completed','failed','cancelled')),
 worker TEXT, lease_until INTEGER, fence INTEGER NOT NULL,
 checkpoint_seq INTEGER, checkpoint_ref TEXT, checkpoint_hash TEXT,
 receipt_ref TEXT, receipt_hash TEXT, retryable INTEGER NOT NULL, error_code TEXT,
 created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, source_binding TEXT NOT NULL,
 PRIMARY KEY(tenant,actor,workspace,job),
 UNIQUE(tenant,actor,workspace,idempotency),
 CHECK(policy_revision>0 AND fence>=0 AND created_ms>=0 AND updated_ms>=created_ms),
 CHECK((state='running' AND worker IS NOT NULL AND lease_until IS NOT NULL)
    OR (state<>'running' AND worker IS NULL AND lease_until IS NULL)),
 CHECK((checkpoint_seq IS NULL AND checkpoint_ref IS NULL AND checkpoint_hash IS NULL)
    OR (checkpoint_seq IS NOT NULL AND checkpoint_seq>0 AND checkpoint_ref IS NOT NULL AND checkpoint_hash IS NOT NULL)),
 CHECK((state='completed' AND receipt_ref IS NOT NULL AND receipt_hash IS NOT NULL)
    OR (state<>'completed' AND receipt_ref IS NULL AND receipt_hash IS NULL)),
 CHECK(retryable IN (0,1) AND (retryable=0 OR state='failed')),
 CHECK((state='failed' AND error_code IS NOT NULL) OR (state<>'failed' AND error_code IS NULL))
);
CREATE TABLE IF NOT EXISTS enterprise_audit(
 seq INTEGER PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL,
 time_ms INTEGER NOT NULL, policy_revision INTEGER NOT NULL,
 kind TEXT NOT NULL, outcome TEXT NOT NULL, resource TEXT NOT NULL, operation TEXT NOT NULL,
 correlation TEXT NOT NULL, worker TEXT, fence INTEGER, digest TEXT, reason TEXT,
 previous_hash TEXT, hash TEXT NOT NULL, source_binding TEXT
);
CREATE TABLE IF NOT EXISTS enterprise_investigations(
 tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL,
 investigation TEXT NOT NULL, request_hash TEXT NOT NULL,
 policy_revision INTEGER NOT NULL, source_binding TEXT NOT NULL, cancelled INTEGER NOT NULL,
 PRIMARY KEY(tenant,actor,workspace,investigation),
 CHECK(policy_revision>0 AND cancelled IN (0,1))
);
CREATE INDEX IF NOT EXISTS enterprise_audit_scope ON enterprise_audit(tenant,actor,workspace,seq);
CREATE INDEX IF NOT EXISTS enterprise_audit_workspace ON enterprise_audit(tenant,workspace,seq);
CREATE TRIGGER IF NOT EXISTS enterprise_audit_no_update BEFORE UPDATE ON enterprise_audit
BEGIN SELECT RAISE(ABORT,'audit_append_only'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_audit_no_delete BEFORE DELETE ON enterprise_audit
BEGIN SELECT RAISE(ABORT,'audit_append_only'); END;
";

#[derive(Debug)]
pub enum StoreError {
    Invalid(&'static str),
    NotFound,
    Conflict,
    LeaseLost,
    PolicyChanged,
    AuthorizationScope,
    ClockRegression,
    AuditIntegrity,
    QueueFull,
    Database(rusqlite::Error),
}
impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(field) => write!(f, "invalid {field}"),
            Self::NotFound => f.write_str("scoped job not found"),
            Self::Conflict => f.write_str("job transition conflict"),
            Self::LeaseLost => f.write_str("job lease lost"),
            Self::PolicyChanged => f.write_str("job authorization revision changed"),
            Self::AuthorizationScope => f.write_str("job authorization scope mismatch"),
            Self::ClockRegression => f.write_str("job clock moved backwards"),
            Self::AuditIntegrity => f.write_str("audit chain integrity check failed"),
            Self::QueueFull => f.write_str("saved comparison queue is full"),
            Self::Database(_) => f.write_str("enterprise storage error"),
        }
    }
}
impl std::error::Error for StoreError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            _ => None,
        }
    }
}
impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Database(error)
    }
}
type Result<T> = std::result::Result<T, StoreError>;

fn scope_valid(scope: &Scope) -> Result<()> {
    scope.validate().map_err(|_| StoreError::Invalid("scope"))
}
fn id(value: &str, name: &'static str) -> Result<()> {
    if !valid_id(value) {
        return Err(StoreError::Invalid(name));
    }
    Ok(())
}
fn sha(value: &str) -> Result<()> {
    if value.len() != 64
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(StoreError::Invalid("sha256"));
    }
    Ok(())
}
fn clock(now: i64) -> Result<()> {
    if now < 0 {
        return Err(StoreError::Invalid("time"));
    }
    Ok(())
}
fn expiry(now: i64, ttl: i64) -> Result<i64> {
    clock(now)?;
    if ttl <= 0 {
        return Err(StoreError::Invalid("lease duration"));
    }
    now.checked_add(ttl)
        .ok_or(StoreError::Invalid("lease expiry"))
}
fn revision(value: u64) -> Result<i64> {
    i64::try_from(value).map_err(|_| StoreError::Invalid("policy revision"))
}
fn job_binding(context: &ExecutionContext) -> Result<String> {
    if context.action() != Action::SubmitJob || context.sources().is_empty() {
        return Err(StoreError::AuthorizationScope);
    }
    ordered_source_binding(context)
}
fn ordered_source_binding(context: &ExecutionContext) -> Result<String> {
    if context.sources().is_empty() {
        return Err(StoreError::AuthorizationScope);
    }
    scope_valid(context.scope())?;
    let sources: Vec<_> = context
        .sources()
        .iter()
        .map(|s| (&s.id, &s.version, s.acl_revision))
        .collect();
    let material = serde_json::json!([1, sources]);
    Ok(format!(
        "{:x}",
        Sha256::digest(material.to_string().as_bytes())
    ))
}
pub(crate) fn wall_ms() -> Result<i64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StoreError::ClockRegression)?;
    i64::try_from(elapsed.as_millis()).map_err(|_| StoreError::ClockRegression)
}
fn context_deadline(context: &ExecutionContext) -> Result<i64> {
    context
        .valid_until()
        .checked_mul(1000)
        .and_then(|v| i64::try_from(v).ok())
        .ok_or(StoreError::AuthorizationScope)
}
fn context_time(context: &ExecutionContext, now: i64) -> Result<()> {
    let until = context_deadline(context)?;
    if now >= until || wall_ms()? >= until {
        return Err(StoreError::PolicyChanged);
    }
    Ok(())
}
/// The gateway's policy ledger lives in this same database. An immediate
/// job transaction serializes this revision check with policy changes.
pub(crate) fn context_live(db: &Connection, context: &ExecutionContext, now: i64) -> Result<()> {
    context_time(context, now)?;
    if let Some(lease) = context.signing_key_lease() {
        let seconds=u64::try_from(now).map_err(|_|StoreError::ClockRegression)?/1000;
        if !crate::identity_keys::lease_live(db,lease,seconds)? {
            return Err(StoreError::PolicyChanged);
        }
    }
    let current: Option<(String, u64)> = db
        .query_row(
            "SELECT p.id,t.revision FROM enterprise_policy_store p CROSS JOIN enterprise_tenants t
             WHERE p.singleton=1 AND t.tenant=?1",
            [&context.scope().tenant],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if !current
        .is_some_and(|(store, rev)| store == context.store_id() && rev == context.policy_revision())
    {
        return Err(StoreError::PolicyChanged);
    }
    Ok(())
}
fn operation_code(action: Action) -> &'static str {
    match action {
        Action::Read => "read",
        Action::Analyze => "analyze",
        Action::Export => "export",
        Action::SubmitJob => "submit_job",
        Action::InspectJob => "inspect_job",
        Action::CancelJob => "cancel_job",
        Action::ResumeJob => "resume_job",
        Action::ManagePolicy => "manage_policy",
        Action::InspectAudit => "inspect_audit",
        Action::Operate => "operate",
        Action::ApproveOperation => "approve_operation",
        Action::ApproveMetric => "approve_metric",
        Action::DiscoverWorkspace => "discover_workspace",
        Action::DiscoverSources => "discover_sources",
        Action::PreviewPlan => "preview_plan",
        Action::CancelPlan => "cancel_plan",
        Action::SubmitTask => "submit_task",
        Action::ResumeTask => "resume_task",
        Action::InspectTask => "inspect_task",
        Action::CancelTask => "cancel_task",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}
impl JobState {
    fn code(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
    fn parse(value: &str) -> rusqlite::Result<Self> {
        match value {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "paused" => Ok(Self::Paused),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

// A reference identifies immutable, separately stored content. This crate
// never accepts file paths for execution or stores the underlying payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ArtifactRef {
    pub reference: String,
    pub sha256: String,
}
impl ArtifactRef {
    fn validate(&self) -> Result<()> {
        id(&self.reference, "artifact reference")?;
        sha(&self.sha256)
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Checkpoint {
    pub sequence: i64,
    pub artifact: ArtifactRef,
}
impl Checkpoint {
    fn validate(&self) -> Result<()> {
        if self.sequence <= 0 {
            return Err(StoreError::Invalid("checkpoint sequence"));
        }
        self.artifact.validate()
    }
}
#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub scope: Scope,
    pub id: String,
    pub idempotency_key: String,
    pub request_sha256: String,
    pub source_binding: String,
    pub policy_revision: u64,
    pub state: JobState,
    pub fence: i64,
    pub worker: Option<String>,
    pub lease_until_ms: Option<i64>,
    pub checkpoint: Option<Checkpoint>,
    pub receipt: Option<ArtifactRef>,
    pub retryable: bool,
    pub error_code: Option<String>,
    pub created_ms: i64,
    pub updated_ms: i64,
}

#[derive(Debug, Clone)]
pub struct Lease {
    scope: Scope,
    job: String,
    worker: String,
    policy_revision: u64,
    fence: i64,
    expires_ms: i64,
}
impl Lease {
    pub fn job_id(&self) -> &str {
        &self.job
    }
    pub fn worker_id(&self) -> &str {
        &self.worker
    }
    pub fn fence(&self) -> i64 {
        self.fence
    }
    pub fn expires_ms(&self) -> i64 {
        self.expires_ms
    }
    fn from_job(job: &Job) -> Result<Self> {
        Ok(Self {
            scope: job.scope.clone(),
            job: job.id.clone(),
            worker: job.worker.clone().ok_or(StoreError::LeaseLost)?,
            policy_revision: job.policy_revision,
            fence: job.fence,
            expires_ms: job.lease_until_ms.ok_or(StoreError::LeaseLost)?,
        })
    }
    fn authorize(&self, job: &Job, now: i64) -> Result<()> {
        if self.scope != job.scope
            || self.job != job.id
            || self.policy_revision != job.policy_revision
            || self.fence != job.fence
            || job.state != JobState::Running
            || job.worker.as_deref() != Some(self.worker.as_str())
            || job.lease_until_ms.is_none_or(|until| until <= now)
        {
            return Err(StoreError::LeaseLost);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditKind {
    Access,
    Submitted,
    Claimed,
    Renewed,
    Checkpointed,
    Paused,
    Completed,
    Failed,
    Cancelled,
    Resumed,
    ApprovalRequested,
    ApprovalApproved,
    ApprovalConsumed,
}
impl AuditKind {
    fn code(self) -> &'static str {
        match self {
            Self::Access => "access",
            Self::Submitted => "submitted",
            Self::Claimed => "claimed",
            Self::Renewed => "renewed",
            Self::Checkpointed => "checkpointed",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Resumed => "resumed",
            Self::ApprovalRequested => "approval_requested",
            Self::ApprovalApproved => "approval_approved",
            Self::ApprovalConsumed => "approval_consumed",
        }
    }
    fn parse(value: &str) -> rusqlite::Result<Self> {
        match value {
            "access" => Ok(Self::Access),
            "submitted" => Ok(Self::Submitted),
            "claimed" => Ok(Self::Claimed),
            "renewed" => Ok(Self::Renewed),
            "checkpointed" => Ok(Self::Checkpointed),
            "paused" => Ok(Self::Paused),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            "resumed" => Ok(Self::Resumed),
            "approval_requested" => Ok(Self::ApprovalRequested),
            "approval_approved" => Ok(Self::ApprovalApproved),
            "approval_consumed" => Ok(Self::ApprovalConsumed),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditOutcome {
    Allowed,
    Denied,
    Succeeded,
    Failed,
}
impl AuditOutcome {
    fn code(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::Denied => "denied",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
        }
    }
    fn parse(value: &str) -> rusqlite::Result<Self> {
        match value {
            "allowed" => Ok(Self::Allowed),
            "denied" => Ok(Self::Denied),
            "succeeded" => Ok(Self::Succeeded),
            "failed" => Ok(Self::Failed),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}
/// Only short opaque identifiers and reason codes belong in audit metadata.
/// Never put a prompt, document body, credential or raw tool arguments here.
#[derive(Debug, Clone, Serialize)]
pub struct AccessEvent {
    pub time_ms: i64,
    pub policy_revision: u64,
    pub resource: String,
    pub operation: Action,
    pub correlation: String,
    pub allowed: bool,
    pub reason: Option<String>,
}
impl AccessEvent {
    fn validate(&self) -> Result<()> {
        clock(self.time_ms)?;
        revision(self.policy_revision)?;
        id(&self.resource, "resource")?;
        id(&self.correlation, "correlation")?;
        if let Some(code) = &self.reason {
            id(code, "reason code")?;
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Serialize)]
pub struct AuditRecord {
    pub sequence: i64,
    pub scope: Scope,
    pub time_ms: i64,
    pub policy_revision: u64,
    pub kind: AuditKind,
    pub outcome: AuditOutcome,
    pub resource: String,
    pub operation: String,
    pub correlation: String,
    pub worker: Option<String>,
    pub fence: Option<i64>,
    pub digest: Option<String>,
    pub reason: Option<String>,
    pub previous_hash: Option<String>,
    pub hash: String,
    pub source_binding: Option<String>,
}
impl AuditRecord {
    fn compute_hash(&self) -> String {
        // Ordered arrays avoid JSON object-key ordering dependencies.
        let body = serde_json::json!([
            1,
            self.sequence,
            [&self.scope.tenant, &self.scope.actor, &self.scope.workspace],
            self.time_ms,
            self.policy_revision,
            self.kind.code(),
            self.outcome.code(),
            self.resource,
            self.operation,
            self.correlation,
            self.worker,
            self.fence,
            self.digest,
            self.reason,
            self.previous_hash,
            self.source_binding
        ]);
        format!("{:x}", Sha256::digest(body.to_string().as_bytes()))
    }
}
/// A stable, scoped page of ordinary audit events. A page may contain
/// several actors' separate retained chains; it is not a chain proof.
#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceAuditPage {
    pub events: Vec<AuditRecord>,
    pub through: i64,
    pub next: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AuditHead {
    pub count: u64,
    pub sequence: i64,
    pub hash: Option<String>,
}

const JOB_FIELDS: &str =
    "tenant,actor,workspace,job,idempotency,request_hash,policy_revision,state,
 fence,worker,lease_until,checkpoint_seq,checkpoint_ref,checkpoint_hash,receipt_ref,receipt_hash,
 retryable,error_code,created_ms,updated_ms,source_binding";
const AUDIT_FIELDS: &str =
    "seq,tenant,actor,workspace,time_ms,policy_revision,kind,outcome,resource,
 operation,correlation,worker,fence,digest,reason,previous_hash,hash,source_binding";

fn row_scope(row: &Row<'_>, first: usize) -> rusqlite::Result<Scope> {
    Ok(Scope {
        tenant: row.get(first)?,
        actor: row.get(first + 1)?,
        workspace: row.get(first + 2)?,
    })
}
fn job_row(row: &Row<'_>) -> rusqlite::Result<Job> {
    let checkpoint = match (row.get(11)?, row.get(12)?, row.get(13)?) {
        (Some(sequence), Some(reference), Some(sha256)) => Some(Checkpoint {
            sequence,
            artifact: ArtifactRef { reference, sha256 },
        }),
        (None, None, None) => None,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let receipt = match (row.get(14)?, row.get(15)?) {
        (Some(reference), Some(sha256)) => Some(ArtifactRef { reference, sha256 }),
        (None, None) => None,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(Job {
        scope: row_scope(row, 0)?,
        id: row.get(3)?,
        idempotency_key: row.get(4)?,
        request_sha256: row.get(5)?,
        policy_revision: row.get(6)?,
        state: JobState::parse(&row.get::<_, String>(7)?)?,
        fence: row.get(8)?,
        worker: row.get(9)?,
        lease_until_ms: row.get(10)?,
        checkpoint,
        receipt,
        retryable: row.get(16)?,
        error_code: row.get(17)?,
        created_ms: row.get(18)?,
        updated_ms: row.get(19)?,
        source_binding: row.get(20)?,
    })
}
fn audit_row(row: &Row<'_>) -> rusqlite::Result<AuditRecord> {
    Ok(AuditRecord {
        sequence: row.get(0)?,
        scope: row_scope(row, 1)?,
        time_ms: row.get(4)?,
        policy_revision: row.get(5)?,
        kind: AuditKind::parse(&row.get::<_, String>(6)?)?,
        outcome: AuditOutcome::parse(&row.get::<_, String>(7)?)?,
        resource: row.get(8)?,
        operation: row.get(9)?,
        correlation: row.get(10)?,
        worker: row.get(11)?,
        fence: row.get(12)?,
        digest: row.get(13)?,
        reason: row.get(14)?,
        previous_hash: row.get(15)?,
        hash: row.get(16)?,
        source_binding: row.get(17)?,
    })
}
fn load_job(db: &Connection, scope: &Scope, job: &str) -> Result<Option<Job>> {
    Ok(db.query_row(
        &format!("SELECT {JOB_FIELDS} FROM enterprise_jobs WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND job=?4"),
        params![scope.tenant, scope.actor, scope.workspace, job], job_row
    ).optional()?)
}
/// Approval adapters may verify the precise completed job named in a
/// server-created artifact after independently authorizing its approval.
/// This check returns no job contents and cannot enumerate another owner.
pub(crate) fn verify_approval_job_in_transaction(
    db: &Connection,
    context: &ExecutionContext,
    owner: &Scope,
    job_id: &str,
    request_sha256: &str,
    receipt: &ArtifactRef,
) -> Result<()> {
    if db.is_autocommit()
        || !matches!(context.action(), Action::Export | Action::ApproveOperation)
        || owner.tenant != context.scope().tenant
        || owner.workspace != context.scope().workspace
        || (context.action() == Action::Export) != (owner.actor == context.scope().actor)
    {
        return Err(StoreError::AuthorizationScope);
    }
    scope_valid(owner)?;
    id(job_id, "job id")?;
    sha(request_sha256)?;
    receipt.validate()?;
    context_live(db, context, wall_ms()?)?;
    let job = load_job(db, owner, job_id)?.ok_or(StoreError::NotFound)?;
    if job.policy_revision != context.policy_revision() {
        return Err(StoreError::PolicyChanged);
    }
    if job.source_binding != ordered_source_binding(context)?
        || job.request_sha256 != request_sha256
        || job.state != JobState::Completed
        || job.receipt.as_ref() != Some(receipt)
    {
        return Err(StoreError::AuthorizationScope);
    }
    context_live(db, context, wall_ms()?)
}

/// The completed child and the exact original owner's parent plan must both
/// remain valid. A search cancelled after completion cannot be released.
pub(crate) fn verify_approval_investigation_in_transaction(
    db: &Connection,
    context: &ExecutionContext,
    owner: &Scope,
    job_id: &str,
    job_hash: &str,
    receipt: &ArtifactRef,
    investigation: &str,
    parent_hash: &str,
) -> Result<()> {
    verify_approval_job_in_transaction(db, context, owner, job_id, job_hash, receipt)?;
    id(investigation, "investigation id")?;
    sha(parent_hash)?;
    let active: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM enterprise_investigations
         WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation=?4
         AND request_hash=?5 AND policy_revision=?6 AND source_binding=?7 AND cancelled=0)",
        params![owner.tenant, owner.actor, owner.workspace, investigation, parent_hash,
            revision(context.policy_revision())?, ordered_source_binding(context)?],
        |row| row.get(0),
    )?;
    if !active {
        return Err(StoreError::Conflict);
    }
    context_live(db, context, wall_ms()?)
}

/// A saved report may publish only the exact completed child job and receipt
/// owned by the still-authorized submitting actor.
pub(crate) fn verify_owned_job_in_transaction(
    db:&Connection, context:&ExecutionContext, job_id:&str, request_sha256:&str, receipt:&ArtifactRef,
)->Result<()>{
    if db.is_autocommit() || context.action()!=Action::SubmitJob{return Err(StoreError::AuthorizationScope);}
    id(job_id,"job id")?;sha(request_sha256)?;receipt.validate()?;
    context_live(db,context,wall_ms()?)?;
    let job=load_job(db,context.scope(),job_id)?.ok_or(StoreError::NotFound)?;
    if job.policy_revision!=context.policy_revision(){return Err(StoreError::PolicyChanged);}
    if job.source_binding!=ordered_source_binding(context)? || job.request_sha256!=request_sha256
        || job.state!=JobState::Completed || job.receipt.as_ref()!=Some(receipt){return Err(StoreError::AuthorizationScope);}
    context_live(db,context,wall_ms()?)
}
pub(crate) fn insert_audit(db: &Connection, mut event: AuditRecord) -> Result<AuditRecord> {
    // The caller holds an immediate transaction, so sequence assignment
    // and the per-scope predecessor cannot race another writer.
    let last: i64 = db.query_row(
        "SELECT COALESCE(max(seq),0) FROM enterprise_audit",
        [],
        |r| r.get(0),
    )?;
    event.sequence = last.checked_add(1).ok_or(StoreError::AuditIntegrity)?;
    event.previous_hash = db.query_row(
        "SELECT hash FROM enterprise_audit WHERE tenant=?1 AND actor=?2 AND workspace=?3 ORDER BY seq DESC LIMIT 1",
        params![event.scope.tenant,event.scope.actor,event.scope.workspace], |r| r.get(0)
    ).optional()?;
    event.hash = event.compute_hash();
    db.execute(
        "INSERT INTO enterprise_audit(seq,tenant,actor,workspace,time_ms,policy_revision,kind,outcome,
         resource,operation,correlation,worker,fence,digest,reason,previous_hash,hash,source_binding)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
        params![event.sequence,event.scope.tenant,event.scope.actor,event.scope.workspace,event.time_ms,
            revision(event.policy_revision)?,event.kind.code(),event.outcome.code(),event.resource,
            event.operation,event.correlation,event.worker,event.fence,event.digest,event.reason,
            event.previous_hash,event.hash,event.source_binding]
    )?;
    Ok(event)
}

struct Transition {
    kind: AuditKind,
    worker: Option<String>,
    digest: Option<String>,
    reason: Option<String>,
}
impl Transition {
    fn new(kind: AuditKind, worker: Option<String>) -> Self {
        Self {
            kind,
            worker,
            digest: None,
            reason: None,
        }
    }
    fn event(self, job: &Job) -> AuditRecord {
        AuditRecord {
            sequence: 0,
            scope: job.scope.clone(),
            time_ms: job.updated_ms,
            policy_revision: job.policy_revision,
            kind: self.kind,
            outcome: if self.kind == AuditKind::Failed {
                AuditOutcome::Failed
            } else {
                AuditOutcome::Succeeded
            },
            resource: job.id.clone(),
            operation: "job".into(),
            correlation: job.id.clone(),
            worker: self.worker,
            fence: Some(job.fence),
            digest: self.digest,
            reason: self.reason,
            previous_hash: None,
            hash: String::new(),
            source_binding: Some(job.source_binding.clone()),
        }
    }
}
fn save_job(db: &Connection, job: &Job) -> Result<()> {
    let checkpoint = job.checkpoint.as_ref();
    let receipt = job.receipt.as_ref();
    let changed = db.execute(
        "UPDATE enterprise_jobs SET state=?5,fence=?6,worker=?7,lease_until=?8,
         checkpoint_seq=?9,checkpoint_ref=?10,checkpoint_hash=?11,receipt_ref=?12,receipt_hash=?13,
         retryable=?14,error_code=?15,updated_ms=?16
         WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND job=?4",
        params![
            job.scope.tenant,
            job.scope.actor,
            job.scope.workspace,
            job.id,
            job.state.code(),
            job.fence,
            job.worker,
            job.lease_until_ms,
            checkpoint.map(|c| c.sequence),
            checkpoint.map(|c| &c.artifact.reference),
            checkpoint.map(|c| &c.artifact.sha256),
            receipt.map(|r| &r.reference),
            receipt.map(|r| &r.sha256),
            job.retryable,
            job.error_code,
            job.updated_ms
        ],
    )?;
    if changed != 1 {
        return Err(StoreError::Conflict);
    }
    Ok(())
}
fn stop_lease(job: &mut Job) {
    job.worker = None;
    job.lease_until_ms = None;
}

pub struct AuditStore {
    db: Connection,
}
impl AuditStore {
    /// The deployment must choose and protect the DB path, including its WAL
    /// and backup files. A local hash chain is not an external integrity anchor.
    pub fn open(path: &Path) -> Result<Self> {
        if path.symlink_metadata().is_ok_and(|meta| !meta.is_file()) {
            return Err(StoreError::Invalid("storage path"));
        }
        Self::initialize(Connection::open(path)?, true)
    }
    pub fn in_memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory()?, false)
    }
    fn initialize(db: Connection, persistent: bool) -> Result<Self> {
        db.busy_timeout(Duration::from_secs(5))?;
        if persistent {
            db.pragma_update(None, "journal_mode", "WAL")?;
        }
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// Bind a multi-step investigation to its authorized input before any
    /// child job is submitted. Only the digest is retained; typed child jobs
    /// own the calculation receipts, leases and transition records.
    pub(crate) fn bind_investigation(
        &mut self,
        context: &ExecutionContext,
        investigation: &str,
        request_hash: &str,
        cancel: bool,
    ) -> Result<()> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(investigation, "investigation id")?;
        sha(request_hash)?;
        let policy = context.policy_revision();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let previous: Option<(String, u64, String, bool)> = tx.query_row(
            "SELECT request_hash,policy_revision,source_binding,cancelled FROM enterprise_investigations
             WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation=?4",
            params![scope.tenant,scope.actor,scope.workspace,investigation],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
        ).optional()?;
        if let Some((previous_hash, previous_policy, previous_binding, cancelled)) = previous {
            if previous_policy != policy {
                return Err(StoreError::PolicyChanged);
            }
            if previous_hash != request_hash || previous_binding != binding {
                return Err(StoreError::Conflict);
            }
            if cancelled && !cancel {
                return Err(StoreError::Conflict);
            }
            if cancel && !cancelled {
                tx.execute(
                    "UPDATE enterprise_investigations SET cancelled=1
                     WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation=?4",
                    params![scope.tenant, scope.actor, scope.workspace, investigation],
                )?;
            }
        } else {
            tx.execute(
                "INSERT INTO enterprise_investigations VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    scope.tenant,
                    scope.actor,
                    scope.workspace,
                    investigation,
                    request_hash,
                    revision(policy)?,
                    binding,
                    cancel
                ],
            )?;
        }
        context_live(&tx, context, wall_ms()?)?;
        tx.commit()?;
        Ok(())
    }

    /// Called under the gateway's state lock before admitting each child and
    /// before returning the complete result. A cancelled parent cannot start
    /// another step, including when the client retries after a restart.
    pub(crate) fn require_active_investigation(
        &self,
        context: &ExecutionContext,
        investigation: &str,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        Self::require_active_investigation_in_transaction(&tx, context, investigation)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn require_active_investigation_in_transaction(
        db: &Connection,
        context: &ExecutionContext,
        investigation: &str,
    ) -> Result<()> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        context_live(db, context, wall_ms()?)?;
        let active: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM enterprise_investigations
             WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation=?4
             AND policy_revision=?5 AND source_binding=?6 AND cancelled=0)",
            params![
                scope.tenant,
                scope.actor,
                scope.workspace,
                investigation,
                revision(context.policy_revision())?,
                binding
            ],
            |row| row.get(0),
        )?;
        if !active {
            return Err(StoreError::Conflict);
        }
        Ok(())
    }

    pub(crate) fn investigation_cancelled(
        &self,
        context: &ExecutionContext,
        investigation: &str,
        request_hash: &str,
    ) -> Result<Option<bool>> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(investigation, "investigation id")?;
        sha(request_hash)?;
        let tx = self.db.unchecked_transaction()?;
        context_live(&tx, context, wall_ms()?)?;
        let found: Option<(String, u64, String, bool)> = tx.query_row(
            "SELECT request_hash,policy_revision,source_binding,cancelled FROM enterprise_investigations
             WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND investigation=?4",
            params![scope.tenant, scope.actor, scope.workspace, investigation],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).optional()?;
        if let Some((hash, policy, source_binding, _)) = &found {
            if *policy != context.policy_revision() {
                return Err(StoreError::PolicyChanged);
            }
            if hash != request_hash || *source_binding != binding {
                return Err(StoreError::Conflict);
            }
        }
        tx.commit()?;
        Ok(found.map(|(_, _, _, cancelled)| cancelled))
    }
    /// Record an authorization decision made by the trusted gateway. A denied
    /// user can be audited without an authorized execution context.
    pub fn append_access(&mut self, scope: &Scope, input: AccessEvent) -> Result<AuditRecord> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let event = Self::insert_access(&tx, scope, input)?;
        tx.commit()?;
        Ok(event)
    }
    /// Commit the access records for one bounded discovery page together.
    /// Each scope retains its own chain, but the page needs only one fsync.
    pub(crate) fn append_access_batch(&mut self, events: Vec<(Scope, AccessEvent)>) -> Result<()> {
        if events.len() > 100 {
            return Err(StoreError::Invalid("access event page"));
        }
        if events.is_empty() {
            return Ok(());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        for (scope, input) in events {
            Self::insert_access(&tx, &scope, input)?;
        }
        tx.commit()?;
        Ok(())
    }
    pub(crate) fn insert_access(db: &Connection, scope: &Scope, input: AccessEvent) -> Result<AuditRecord> {
        scope_valid(scope)?;
        input.validate()?;
        insert_audit(
            db,
            AuditRecord {
                sequence: 0,
                scope: scope.clone(),
                time_ms: input.time_ms,
                policy_revision: input.policy_revision,
                kind: AuditKind::Access,
                outcome: if input.allowed {
                    AuditOutcome::Allowed
                } else {
                    AuditOutcome::Denied
                },
                resource: input.resource,
                operation: operation_code(input.operation).into(),
                correlation: input.correlation,
                worker: None,
                fence: None,
                digest: None,
                reason: input.reason,
                previous_hash: None,
                hash: String::new(),
                source_binding: None,
            },
        )
    }
    /// A gateway must authorize the audit reader; this query is scoped to an actor.
    pub fn events(&self, scope: &Scope, after: i64, limit: u32) -> Result<Vec<AuditRecord>> {
        scope_valid(scope)?;
        if after < 0 || !(1..=1000).contains(&limit) {
            return Err(StoreError::Invalid("event page"));
        }
        let mut statement = self.db.prepare(&format!(
            "SELECT {AUDIT_FIELDS} FROM enterprise_audit WHERE tenant=?1 AND actor=?2 AND workspace=?3
             AND seq>?4 ORDER BY seq LIMIT ?5"
        ))?;
        let events = statement.query_map(
            params![scope.tenant, scope.actor, scope.workspace, after, limit],
            audit_row,
        )?;
        Ok(events.collect::<rusqlite::Result<Vec<_>>>()?)
    }
    /// A currently authorized workspace auditor can inspect that workspace's
    /// metadata events across actors. A fixed inclusive high-water sequence
    /// stops a paginated read from including its own later audit events.
    /// Retain the same tenant, workspace and actor filter for each page.
    pub fn workspace_events(
        &self,
        context: &ExecutionContext,
        after: i64,
        limit: u32,
        actor: Option<&str>,
        through: Option<i64>,
    ) -> Result<WorkspaceAuditPage> {
        if context.action() != Action::InspectAudit || !context.sources().is_empty() {
            return Err(StoreError::AuthorizationScope);
        }
        let scope = context.scope();
        scope_valid(scope)?;
        if after < 0 || !(1..=1000).contains(&limit) {
            return Err(StoreError::Invalid("event page"));
        }
        if let Some(actor) = actor {
            id(actor, "actor filter")?;
        }
        let tx = self.db.unchecked_transaction()?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let maximum: i64 = match actor {
            Some(actor) => tx.query_row(
                "SELECT COALESCE(max(seq),0) FROM enterprise_audit
                 WHERE tenant=?1 AND workspace=?2 AND actor=?3",
                params![scope.tenant, scope.workspace, actor],
                |r| r.get(0),
            )?,
            None => tx.query_row(
                "SELECT COALESCE(max(seq),0) FROM enterprise_audit
                 WHERE tenant=?1 AND workspace=?2",
                params![scope.tenant, scope.workspace],
                |r| r.get(0),
            )?,
        };
        let through = through.unwrap_or(maximum);
        if through < after || through > maximum {
            return Err(StoreError::Invalid("event page"));
        }
        let mut events = {
            let sql = match actor {
                Some(_) => format!("SELECT {AUDIT_FIELDS} FROM enterprise_audit
                    WHERE tenant=?1 AND workspace=?2 AND seq>?3 AND seq<=?4 AND actor=?6 ORDER BY seq LIMIT ?5"),
                None => format!("SELECT {AUDIT_FIELDS} FROM enterprise_audit
                    WHERE tenant=?1 AND workspace=?2 AND seq>?3 AND seq<=?4 ORDER BY seq LIMIT ?5"),
            };
            let mut statement = tx.prepare(&sql)?;
            let rows = match actor {
                Some(actor) => statement.query_map(
                    params![
                        scope.tenant,
                        scope.workspace,
                        after,
                        through,
                        limit + 1,
                        actor
                    ],
                    audit_row,
                )?,
                None => statement.query_map(
                    params![scope.tenant, scope.workspace, after, through, limit + 1],
                    audit_row,
                )?,
            };
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let next = if events.len() > limit as usize {
            events.pop();
            events.last().map(|event| event.sequence)
        } else {
            None
        };
        context_time(context, now)?;
        tx.commit()?;
        Ok(WorkspaceAuditPage {
            events,
            through,
            next,
        })
    }
    /// Verify the retained chain and return an anchor for independent retention.
    /// Without an external copy of the head, tail deletion cannot be detected.
    pub fn verify_chain(&self, scope: &Scope) -> Result<AuditHead> {
        scope_valid(scope)?;
        let mut statement = self.db.prepare(&format!(
            "SELECT {AUDIT_FIELDS} FROM enterprise_audit WHERE tenant=?1 AND actor=?2 AND workspace=?3 ORDER BY seq"
        ))?;
        let mut cursor = statement.query_map(
            params![scope.tenant, scope.actor, scope.workspace],
            audit_row,
        )?;
        let mut head = AuditHead {
            count: 0,
            sequence: 0,
            hash: None,
        };
        for event in &mut cursor {
            let event = event?;
            if event.previous_hash != head.hash
                || event.sequence <= head.sequence
                || event.compute_hash() != event.hash
            {
                return Err(StoreError::AuditIntegrity);
            }
            head.count += 1;
            head.sequence = event.sequence;
            head.hash = Some(event.hash);
        }
        Ok(head)
    }
    /// Idempotency is bound to the actor, workspace, tenant, policy revision and
    /// exact request digest. Replaying a submission returns the original job.
    pub fn submit(
        &mut self,
        context: &ExecutionContext,
        job_id: &str,
        idempotency_key: &str,
        request_sha256: &str,
        now: i64,
    ) -> Result<Job> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(job_id, "job id")?;
        id(idempotency_key, "idempotency key")?;
        sha(request_sha256)?;
        clock(now)?;
        let policy = context.policy_revision();
        let rev = revision(policy)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, now)?;
        let previous = tx.query_row(
            &format!("SELECT {JOB_FIELDS} FROM enterprise_jobs WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND idempotency=?4"),
            params![scope.tenant,scope.actor,scope.workspace,idempotency_key], job_row
        ).optional()?;
        if let Some(previous) = previous {
            if previous.policy_revision != policy {
                return Err(StoreError::PolicyChanged);
            }
            if previous.source_binding != binding || previous.request_sha256 != request_sha256 {
                return Err(StoreError::Conflict);
            }
            context_time(context, now)?;
            tx.commit()?;
            return Ok(previous);
        }
        if load_job(&tx, scope, job_id)?.is_some() {
            return Err(StoreError::Conflict);
        }
        tx.execute(
            "INSERT INTO enterprise_jobs(tenant,actor,workspace,job,idempotency,request_hash,policy_revision,
             state,fence,retryable,created_ms,updated_ms,source_binding) VALUES(?1,?2,?3,?4,?5,?6,?7,'queued',0,0,?8,?8,?9)",
            params![scope.tenant,scope.actor,scope.workspace,job_id,idempotency_key,request_sha256,rev,now,binding]
        )?;
        let job = load_job(&tx, scope, job_id)?.ok_or(StoreError::NotFound)?;
        let mut transition = Transition::new(AuditKind::Submitted, None);
        transition.digest = Some(request_sha256.into());
        insert_audit(&tx, transition.event(&job))?;
        context_time(context, now)?;
        tx.commit()?;
        Ok(job)
    }
    pub fn get(&self, context: &ExecutionContext, job_id: &str) -> Result<Job> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(job_id, "job id")?;
        let tx = self.db.unchecked_transaction()?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let job = load_job(&tx, scope, job_id)?.ok_or(StoreError::NotFound)?;
        if job.policy_revision != context.policy_revision() {
            return Err(StoreError::PolicyChanged);
        }
        if job.source_binding != binding {
            return Err(StoreError::AuthorizationScope);
        }
        context_time(context, now)?;
        tx.commit()?;
        Ok(job)
    }

    pub(crate) fn verify_approval_job(
        &self,
        context: &ExecutionContext,
        owner: &Scope,
        job_id: &str,
        request_sha256: &str,
        receipt: &ArtifactRef,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        verify_approval_job_in_transaction(&tx, context, owner, job_id, request_sha256, receipt)?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn verify_approval_investigation(
        &self,
        context: &ExecutionContext,
        owner: &Scope,
        job_id: &str,
        job_hash: &str,
        receipt: &ArtifactRef,
        investigation: &str,
        parent_hash: &str,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        verify_approval_investigation_in_transaction(
            &tx, context, owner, job_id, job_hash, receipt, investigation, parent_hash,
        )?;
        tx.commit()?;
        Ok(())
    }

    /// An authenticated owner can resolve an existing idempotency key before
    /// selecting the current execution runtime. The caller must still verify
    /// the exact original request digest and receipt before returning a result.
    pub(crate) fn find_idempotent(
        &self,
        context: &ExecutionContext,
        key: &str,
    ) -> Result<Option<Job>> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(key, "idempotency key")?;
        let tx = self.db.unchecked_transaction()?;
        let now = wall_ms()?;
        context_live(&tx, context, now)?;
        let job=tx.query_row(&format!("SELECT {JOB_FIELDS} FROM enterprise_jobs WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND idempotency=?4"),
            params![scope.tenant,scope.actor,scope.workspace,key],job_row).optional()?;
        if let Some(job) = &job {
            if job.policy_revision != context.policy_revision() {
                return Err(StoreError::PolicyChanged);
            }
            if job.source_binding != binding {
                return Err(StoreError::Conflict);
            }
        }
        context_time(context, now)?;
        tx.commit()?;
        Ok(job)
    }
    fn transition(
        &mut self,
        context: &ExecutionContext,
        job_id: &str,
        now: i64,
        mutate: impl FnOnce(&mut Job) -> Result<Option<Transition>>,
    ) -> Result<Job> {
        self.transition_with(context, job_id, now, |_, job| mutate(job))
    }

    fn transition_with(
        &mut self,
        context: &ExecutionContext,
        job_id: &str,
        now: i64,
        mutate: impl FnOnce(&Connection, &mut Job) -> Result<Option<Transition>>,
    ) -> Result<Job> {
        let scope = context.scope();
        let binding = job_binding(context)?;
        id(job_id, "job id")?;
        clock(now)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        context_live(&tx, context, now)?;
        let mut job = load_job(&tx, scope, job_id)?.ok_or(StoreError::NotFound)?;
        if job.policy_revision != context.policy_revision() {
            return Err(StoreError::PolicyChanged);
        }
        if job.source_binding != binding {
            return Err(StoreError::AuthorizationScope);
        }
        if now < job.updated_ms {
            return Err(StoreError::ClockRegression);
        }
        if let Some(change) = mutate(&tx, &mut job)? {
            job.updated_ms = now;
            save_job(&tx, &job)?;
            insert_audit(&tx, change.event(&job))?;
        }
        context_time(context, now)?;
        tx.commit()?;
        Ok(job)
    }
    /// Claim a queued job, or take over a previously expired lease. Every
    /// successful claim advances a durable fence even across process restarts.
    pub fn claim(
        &mut self,
        context: &ExecutionContext,
        job: &str,
        worker: &str,
        now: i64,
        ttl: i64,
    ) -> Result<Lease> {
        id(worker, "worker id")?;
        let until = expiry(now, ttl)?.min(context_deadline(context)?);
        let record = self.transition(context, job, now, |job| {
            if job.state != JobState::Queued
                && !(job.state == JobState::Running
                    && job.lease_until_ms.is_some_and(|old| old <= now))
            {
                return Err(StoreError::Conflict);
            }
            job.fence = job.fence.checked_add(1).ok_or(StoreError::Conflict)?;
            job.state = JobState::Running;
            job.worker = Some(worker.into());
            job.lease_until_ms = Some(until);
            Ok(Some(Transition::new(
                AuditKind::Claimed,
                job.worker.clone(),
            )))
        })?;
        Lease::from_job(&record)
    }
    pub fn renew(
        &mut self,
        context: &ExecutionContext,
        lease: &Lease,
        now: i64,
        ttl: i64,
    ) -> Result<Lease> {
        let horizon = context_deadline(context)?;
        let until = expiry(now, ttl)?;
        let record = self.transition(context, &lease.job, now, |job| {
            lease.authorize(job, now)?;
            let old = job.lease_until_ms.ok_or(StoreError::LeaseLost)?;
            let renewed = old.max(until).min(horizon);
            if renewed == old {
                return Ok(None);
            }
            job.lease_until_ms = Some(renewed);
            Ok(Some(Transition::new(
                AuditKind::Renewed,
                job.worker.clone(),
            )))
        })?;
        Lease::from_job(&record)
    }
    pub fn checkpoint(
        &mut self,
        context: &ExecutionContext,
        lease: &Lease,
        checkpoint: Checkpoint,
        now: i64,
    ) -> Result<Job> {
        checkpoint.validate()?;
        self.transition(context, &lease.job, now, |job| {
            lease.authorize(job, now)?;
            if let Some(saved) = &job.checkpoint {
                if saved == &checkpoint {
                    return Ok(None);
                }
                if checkpoint.sequence <= saved.sequence {
                    return Err(StoreError::Conflict);
                }
            }
            let mut change = Transition::new(AuditKind::Checkpointed, job.worker.clone());
            change.digest = Some(checkpoint.artifact.sha256.clone());
            job.checkpoint = Some(checkpoint);
            Ok(Some(change))
        })
    }
    pub fn pause(&mut self, context: &ExecutionContext, lease: &Lease, now: i64) -> Result<Job> {
        self.transition(context, &lease.job, now, |job| {
            lease.authorize(job, now)?;
            let change = Transition::new(AuditKind::Paused, job.worker.clone());
            job.state = JobState::Paused;
            stop_lease(job);
            Ok(Some(change))
        })
    }
    /// The gateway must verify this immutable receipt before completion.
    pub fn complete(
        &mut self,
        context: &ExecutionContext,
        lease: &Lease,
        receipt: ArtifactRef,
        now: i64,
    ) -> Result<Job> {
        self.complete_guarded(context, lease, receipt, now, |_| Ok(()))
    }

    /// Check additional trusted database dependencies in the same immediate
    /// transaction as job publication. The guard may inspect this connection's
    /// snapshot and must not initiate external effects or transaction control.
    pub(crate) fn complete_guarded(
        &mut self,
        context: &ExecutionContext,
        lease: &Lease,
        receipt: ArtifactRef,
        now: i64,
        guard: impl FnOnce(&Connection) -> Result<()>,
    ) -> Result<Job> {
        receipt.validate()?;
        self.transition_with(context, &lease.job, now, |db, job| {
            lease.authorize(job, now)?;
            guard(db)?;
            let mut change = Transition::new(AuditKind::Completed, job.worker.clone());
            change.digest = Some(receipt.sha256.clone());
            job.receipt = Some(receipt);
            job.state = JobState::Completed;
            stop_lease(job);
            Ok(Some(change))
        })
    }
    pub fn fail(
        &mut self,
        context: &ExecutionContext,
        lease: &Lease,
        code: &str,
        retryable: bool,
        now: i64,
    ) -> Result<Job> {
        id(code, "failure code")?;
        self.transition(context, &lease.job, now, |job| {
            lease.authorize(job, now)?;
            let mut change = Transition::new(AuditKind::Failed, job.worker.clone());
            change.reason = Some(code.into());
            job.state = JobState::Failed;
            job.retryable = retryable;
            job.error_code = Some(code.into());
            stop_lease(job);
            Ok(Some(change))
        })
    }
    /// Cancellation invalidates even a live worker lease. An old worker may
    /// still need an out-of-band process stop; it cannot publish to this store.
    pub fn cancel(&mut self, context: &ExecutionContext, job_id: &str, now: i64) -> Result<Job> {
        self.transition(context, job_id, now, |job| {
            if job.state == JobState::Cancelled {
                return Ok(None);
            }
            if job.state == JobState::Completed || job.state == JobState::Failed && !job.retryable {
                return Err(StoreError::Conflict);
            }
            let change = Transition::new(AuditKind::Cancelled, job.worker.clone());
            job.fence = job.fence.checked_add(1).ok_or(StoreError::Conflict)?;
            job.state = JobState::Cancelled;
            job.retryable = false;
            job.error_code = None;
            stop_lease(job);
            Ok(Some(change))
        })
    }
    /// Resume only a paused or explicitly retryable failed job with the same
    /// authorization revision. The next claim gets a newer fence.
    pub fn resume(&mut self, context: &ExecutionContext, job_id: &str, now: i64) -> Result<Job> {
        self.transition(context, job_id, now, |job| {
            if job.state == JobState::Queued {
                return Ok(None);
            }
            if job.state != JobState::Paused && !(job.state == JobState::Failed && job.retryable) {
                return Err(StoreError::Conflict);
            }
            job.state = JobState::Queued;
            job.retryable = false;
            job.error_code = None;
            Ok(Some(Transition::new(AuditKind::Resumed, None)))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::{now_seconds, Action, PolicyStore, Role, SourceAccess, SourceRef},
        identity::Principal,
    };
    use std::path::PathBuf;
    use tempfile::TempDir;

    fn hash(c: char) -> String {
        c.to_string().repeat(64)
    }
    fn artifact(name: &str, c: char) -> ArtifactRef {
        ArtifactRef {
            reference: name.into(),
            sha256: hash(c),
        }
    }
    fn source(id: &str) -> SourceRef {
        SourceRef {
            id: id.into(),
            version: "v1".into(),
            acl_revision: 1,
        }
    }
    fn grant(
        policy: &mut PolicyStore,
        tenant: &str,
        workspace: &str,
        subject: &str,
        sources: &[SourceRef],
    ) -> Principal {
        let principal = Principal::test("issuer", subject);
        let actor = policy.set_account(tenant, "issuer", subject, true).unwrap();
        assert_eq!(actor, principal.actor());
        let scope = Scope::new(tenant, actor, workspace).unwrap();
        policy.set_role(&scope, Role::Member, true).unwrap();
        for source in sources {
            policy
                .set_source(tenant, workspace, source, now_seconds().unwrap() + 600)
                .unwrap();
            policy
                .set_source_access(
                    &scope,
                    source,
                    SourceAccess {
                        read: true,
                        analyze: true,
                        export: false,
                    },
                )
                .unwrap();
        }
        principal
    }
    struct Fixture {
        path: PathBuf,
        policy: PolicyStore,
        principal: Principal,
        sources: Vec<SourceRef>,
        context: ExecutionContext,
        now: i64,
        _dir: TempDir,
    }
    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("enterprise.sqlite");
            let mut policy = PolicyStore::open(&path).unwrap();
            let sources = vec![source("first"), source("second")];
            let principal = grant(&mut policy, "tenant", "workspace", "alice", &sources);
            let context = policy
                .authorize(
                    &principal,
                    "tenant",
                    "workspace",
                    Action::SubmitJob,
                    &sources,
                )
                .unwrap();
            Self {
                _dir: dir,
                path,
                policy,
                principal,
                sources,
                context,
                now: wall_ms().unwrap(),
            }
        }
        fn audit(&self) -> AuditStore {
            AuditStore::open(&self.path).unwrap()
        }
    }
    #[test]
    fn lease_fencing_and_checkpoints_survive_reopen_and_recovery() {
        let f = Fixture::new();
        let ctx = &f.context;
        let n = f.now;
        let checkpoint = Checkpoint {
            sequence: 1,
            artifact: artifact("checkpoint-1", 'b'),
        };
        let old = {
            let mut db = f.audit();
            let job = db.submit(ctx, "job", "request", &hash('a'), n).unwrap();
            assert_eq!(job.state, JobState::Queued);
            // Retrying an identical submission cannot create a second job.
            assert_eq!(
                db.submit(ctx, "new-id", "request", &hash('a'), n + 1)
                    .unwrap()
                    .id,
                "job"
            );
            assert!(matches!(
                db.submit(ctx, "new-id", "request", &hash('b'), n + 1),
                Err(StoreError::Conflict)
            ));
            let lease = db.claim(ctx, "job", "worker-1", n + 2, 100).unwrap();
            assert!(matches!(
                db.claim(ctx, "job", "worker-2", n + 3, 100),
                Err(StoreError::Conflict)
            ));
            db.checkpoint(ctx, &lease, checkpoint.clone(), n + 4)
                .unwrap();
            db.checkpoint(ctx, &lease, checkpoint.clone(), n + 5)
                .unwrap();
            let conflicting = Checkpoint {
                sequence: 1,
                artifact: artifact("different", 'b'),
            };
            assert!(matches!(
                db.checkpoint(ctx, &lease, conflicting, n + 5),
                Err(StoreError::Conflict)
            ));
            assert_eq!(db.events(ctx.scope(), 0, 100).unwrap().len(), 3);
            lease
        };
        let mut db = f.audit();
        assert_eq!(
            db.get(ctx, "job").unwrap().checkpoint,
            Some(checkpoint.clone())
        );
        let newer = db.claim(ctx, "job", "worker-2", n + 102, 100).unwrap();
        assert!(newer.fence() > old.fence());
        assert!(matches!(
            db.complete(ctx, &old, artifact("wrong", 'c'), n + 103),
            Err(StoreError::LeaseLost)
        ));
        let renewed = db.renew(ctx, &newer, n + 104, 300).unwrap();
        assert_eq!(renewed.expires_ms(), n + 404);
        let failed = db
            .fail(ctx, &renewed, "worker_interrupted", true, n + 105)
            .unwrap();
        assert_eq!(failed.state, JobState::Failed);
        assert_eq!(failed.checkpoint, Some(checkpoint.clone()));
        db.resume(ctx, "job", n + 106).unwrap();
        let third = db.claim(ctx, "job", "worker-3", n + 107, 100).unwrap();
        assert!(third.fence() > renewed.fence());
        db.pause(ctx, &third, n + 108).unwrap();
        db.resume(ctx, "job", n + 109).unwrap();
        let fourth = db.claim(ctx, "job", "worker-4", n + 110, 100).unwrap();
        let finished = db
            .complete(ctx, &fourth, artifact("verified-receipt", 'd'), n + 111)
            .unwrap();
        assert_eq!(finished.state, JobState::Completed);
        assert_eq!(finished.checkpoint, Some(checkpoint));
        assert_eq!(finished.receipt, Some(artifact("verified-receipt", 'd')));
        assert!(matches!(
            db.resume(ctx, "job", n + 112),
            Err(StoreError::Conflict)
        ));
        assert!(matches!(
            db.complete(ctx, &fourth, artifact("wrong", 'e'), n + 112),
            Err(StoreError::LeaseLost)
        ));
        let events = db.events(ctx.scope(), 0, 100).unwrap();
        assert_eq!(
            events.iter().map(|e| e.kind).collect::<Vec<_>>(),
            vec![
                AuditKind::Submitted,
                AuditKind::Claimed,
                AuditKind::Checkpointed,
                AuditKind::Claimed,
                AuditKind::Renewed,
                AuditKind::Failed,
                AuditKind::Resumed,
                AuditKind::Claimed,
                AuditKind::Paused,
                AuditKind::Resumed,
                AuditKind::Claimed,
                AuditKind::Completed
            ]
        );
        let head = db.verify_chain(ctx.scope()).unwrap();
        assert_eq!(head.count, events.len() as u64);
        assert_eq!(head.hash, Some(events.last().unwrap().hash.clone()));
    }

    #[test]
    fn guarded_completion_checks_current_dependency_and_rolls_back_without_receipt() {
        let f = Fixture::new();
        let ctx = &f.context;
        let n = f.now;
        let mut db = f.audit();
        db.submit(ctx, "guard", "request", &hash('a'), n).unwrap();
        let lease = db.claim(ctx, "guard", "worker", n + 1, 100).unwrap();
        let separate = Connection::open(&f.path).unwrap();
        separate
            .execute_batch(
                "CREATE TABLE guard_fixture(active INTEGER NOT NULL);
            INSERT INTO guard_fixture VALUES(1); UPDATE guard_fixture SET active=0;",
            )
            .unwrap();
        let guard = |connection: &Connection| -> Result<()> {
            let active: bool =
                connection.query_row("SELECT active FROM guard_fixture", [], |r| r.get(0))?;
            if active {
                Ok(())
            } else {
                Err(StoreError::Conflict)
            }
        };
        assert!(matches!(
            db.complete_guarded(ctx, &lease, artifact("verified-receipt", 'd'), n + 2, guard),
            Err(StoreError::Conflict)
        ));
        let job = db.get(ctx, "guard").unwrap();
        assert_eq!(job.state, JobState::Running);
        assert_eq!(job.receipt, None);
        assert_eq!(db.events(ctx.scope(), 0, 10).unwrap().len(), 2);
        // A guarded completion must use the latest committed dependency,
        // and a later successful publication can use the original live fence.
        separate
            .execute("UPDATE guard_fixture SET active=1", [])
            .unwrap();
        separate.busy_timeout(Duration::ZERO).unwrap();
        let completed = db
            .complete_guarded(
                ctx,
                &lease,
                artifact("verified-receipt", 'd'),
                n + 3,
                |connection| {
                    guard(connection)?;
                    // A second connection cannot retire the dependency between
                    // this check and publication. The immediate write transaction
                    // must already own the writer lock.
                    let error = separate
                        .execute("UPDATE guard_fixture SET active=0", [])
                        .unwrap_err();
                    assert!(matches!(error, rusqlite::Error::SqliteFailure(code, _)
                    if code.code == rusqlite::ErrorCode::DatabaseBusy));
                    Ok(())
                },
            )
            .unwrap();
        separate
            .execute("UPDATE guard_fixture SET active=0", [])
            .unwrap();
        assert_eq!(completed.state, JobState::Completed);
        assert_eq!(completed.receipt, Some(artifact("verified-receipt", 'd')));
        assert_eq!(
            db.events(ctx.scope(), 0, 10).unwrap().last().unwrap().kind,
            AuditKind::Completed
        );
    }

    #[test]
    fn tenant_actor_workspace_and_ordered_source_authorization_are_exact() {
        let mut f = Fixture::new();
        let other = grant(&mut f.policy, "tenant", "workspace", "bob", &f.sources);
        let same_actor = grant(
            &mut f.policy,
            "tenant",
            "other-workspace",
            "alice",
            &f.sources,
        );
        let other_tenant = grant(
            &mut f.policy,
            "other-tenant",
            "workspace",
            "alice",
            &f.sources,
        );
        let ctx = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                &f.sources,
            )
            .unwrap();
        let wrong_actor = f
            .policy
            .authorize(&other, "tenant", "workspace", Action::SubmitJob, &f.sources)
            .unwrap();
        let wrong_workspace = f
            .policy
            .authorize(
                &same_actor,
                "tenant",
                "other-workspace",
                Action::SubmitJob,
                &f.sources,
            )
            .unwrap();
        let wrong_tenant = f
            .policy
            .authorize(
                &other_tenant,
                "other-tenant",
                "workspace",
                Action::SubmitJob,
                &f.sources,
            )
            .unwrap();
        let wrong_source = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                &f.sources[1..],
            )
            .unwrap();
        let reversed = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                &[f.sources[1].clone(), f.sources[0].clone()],
            )
            .unwrap();
        let read_only = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::Read,
                &f.sources,
            )
            .unwrap();
        let mut db = f.audit();
        db.submit(&ctx, "job", "request", &hash('a'), f.now)
            .unwrap();
        for denied in [&wrong_actor, &wrong_workspace, &wrong_tenant] {
            assert!(matches!(db.get(denied, "job"), Err(StoreError::NotFound)));
            assert!(matches!(
                db.claim(denied, "job", "worker", f.now + 1, 100),
                Err(StoreError::NotFound)
            ));
            assert!(db.events(denied.scope(), 0, 100).unwrap().is_empty());
        }
        for denied in [&wrong_source, &reversed, &read_only] {
            assert!(matches!(
                db.get(denied, "job"),
                Err(StoreError::AuthorizationScope)
            ));
            assert!(matches!(
                db.claim(denied, "job", "worker", f.now + 1, 100),
                Err(StoreError::AuthorizationScope)
            ));
        }
        let lease = db.claim(&ctx, "job", "worker", f.now + 2, 100).unwrap();
        db.cancel(&ctx, "job", f.now + 3).unwrap();
        assert!(matches!(
            db.checkpoint(
                &ctx,
                &lease,
                Checkpoint {
                    sequence: 1,
                    artifact: artifact("late", 'a')
                },
                f.now + 4
            ),
            Err(StoreError::LeaseLost)
        ));
        assert!(matches!(
            db.resume(&ctx, "job", f.now + 4),
            Err(StoreError::Conflict)
        ));
        let cancelled = db.get(&ctx, "job").unwrap();
        assert_eq!(cancelled.state, JobState::Cancelled);
        assert!(cancelled.fence > lease.fence());
        assert_eq!(db.events(ctx.scope(), 0, 100).unwrap().len(), 3);
    }

    #[test]
    fn workspace_auditor_reads_only_visible_actors_and_stable_pages() {
        let mut f = Fixture::new();
        let other = grant(&mut f.policy, "tenant", "workspace", "bob", &f.sources);
        let same_actor_other_workspace = grant(
            &mut f.policy,
            "tenant",
            "other-workspace",
            "alice",
            &f.sources,
        );
        let same_actor_other_tenant = grant(
            &mut f.policy,
            "other-tenant",
            "workspace",
            "alice",
            &f.sources,
        );
        let auditor = Principal::test("issuer", "auditor");
        let actor = f
            .policy
            .set_account("tenant", "issuer", "auditor", true)
            .unwrap();
        let auditor_scope = Scope::new("tenant", actor, "workspace").unwrap();
        f.policy
            .set_role(&auditor_scope, Role::Auditor, true)
            .unwrap();

        let a = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::Read,
                &f.sources,
            )
            .unwrap();
        let b = f
            .policy
            .authorize(&other, "tenant", "workspace", Action::Read, &f.sources)
            .unwrap();
        let outside_workspace = f
            .policy
            .authorize(
                &same_actor_other_workspace,
                "tenant",
                "other-workspace",
                Action::Read,
                &f.sources,
            )
            .unwrap();
        let outside_tenant = f
            .policy
            .authorize(
                &same_actor_other_tenant,
                "other-tenant",
                "workspace",
                Action::Read,
                &f.sources,
            )
            .unwrap();
        assert_eq!(a.scope().actor, outside_workspace.scope().actor);
        assert_eq!(a.scope().actor, outside_tenant.scope().actor);
        let ctx = f
            .policy
            .authorize(&auditor, "tenant", "workspace", Action::InspectAudit, &[])
            .unwrap();
        assert!(f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::InspectAudit,
                &[]
            )
            .is_err());
        assert!(f
            .policy
            .authorize(
                &auditor,
                "tenant",
                "other-workspace",
                Action::InspectAudit,
                &[]
            )
            .is_err());
        assert!(f
            .policy
            .authorize(
                &auditor,
                "other-tenant",
                "workspace",
                Action::InspectAudit,
                &[]
            )
            .is_err());

        let mut db = f.audit();
        let log = |db: &mut AuditStore, subject: &ExecutionContext| {
            db.append_access(
                subject.scope(),
                AccessEvent {
                    time_ms: wall_ms().unwrap(),
                    policy_revision: subject.policy_revision(),
                    resource: "identical-job".into(),
                    operation: subject.action(),
                    correlation: "identical-request".into(),
                    allowed: true,
                    reason: None,
                },
            )
            .unwrap()
        };
        let first = log(&mut db, &a);
        log(&mut db, &outside_workspace);
        let second = log(&mut db, &b);
        log(&mut db, &outside_tenant);
        let denied = f
            .policy
            .authorize(&f.principal, "tenant", "workspace", Action::InspectJob, &[])
            .unwrap();
        assert!(matches!(
            db.workspace_events(&denied, 0, 10, None, None),
            Err(StoreError::AuthorizationScope)
        ));
        assert!(matches!(
            db.workspace_events(&a, 0, 10, None, None),
            Err(StoreError::AuthorizationScope)
        ));

        let page = db.workspace_events(&ctx, 0, 1, None, None).unwrap();
        assert_eq!(page.through, second.sequence);
        assert_eq!(page.events.len(), 1);
        assert_eq!(page.events[0].sequence, first.sequence);
        assert_eq!(page.next, Some(first.sequence));
        // Simulate the gateway's independent audit-read event and another
        // new event after the snapshot. Neither enters the fixed pages.
        let later_audit = log(&mut db, &ctx);
        let later_b = log(&mut db, &b);
        let last = db
            .workspace_events(&ctx, page.next.unwrap(), 1, None, Some(page.through))
            .unwrap();
        assert_eq!(last.events.len(), 1);
        assert_eq!(last.events[0].sequence, second.sequence);
        assert_eq!(last.through, page.through);
        assert_eq!(last.next, None);
        let current = db.workspace_events(&ctx, 0, 100, None, None).unwrap();
        assert_eq!(
            current
                .events
                .iter()
                .map(|e| e.sequence)
                .collect::<Vec<_>>(),
            vec![
                first.sequence,
                second.sequence,
                later_audit.sequence,
                later_b.sequence
            ]
        );
        assert_eq!(current.through, later_b.sequence);
        assert!(current
            .events
            .iter()
            .all(|r| r.scope.tenant == "tenant" && r.scope.workspace == "workspace"));
        let filtered = db
            .workspace_events(&ctx, 0, 100, Some(&a.scope().actor), None)
            .unwrap();
        assert_eq!(filtered.through, first.sequence);
        assert_eq!(
            filtered
                .events
                .iter()
                .map(|e| e.sequence)
                .collect::<Vec<_>>(),
            vec![first.sequence]
        );
        let empty = db
            .workspace_events(&ctx, 0, 100, Some("unknown-actor"), None)
            .unwrap();
        assert!(empty.events.is_empty());
        assert_eq!((empty.through, empty.next), (0, None));
        assert!(matches!(
            db.workspace_events(&ctx, 0, 10, None, Some(later_b.sequence + 1)),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.workspace_events(&ctx, later_b.sequence, 10, None, Some(first.sequence)),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.workspace_events(&ctx, 0, 10, Some("../bad"), None),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.workspace_events(&ctx, 0, 0, None, None),
            Err(StoreError::Invalid(_))
        ));
        f.policy
            .set_role(&auditor_scope, Role::Auditor, false)
            .unwrap();
        assert!(matches!(
            db.workspace_events(&ctx, 0, 10, None, None),
            Err(StoreError::PolicyChanged)
        ));
        assert!(f
            .policy
            .authorize(&auditor, "tenant", "workspace", Action::InspectAudit, &[])
            .is_err());
    }

    #[test]
    fn workspace_reader_expiry_and_policy_store_identity_fail_closed() {
        let mut first = Fixture::new();
        let mut second = Fixture::new();
        let scope = first.context.scope().clone();
        for fixture in [&mut first, &mut second] {
            fixture
                .policy
                .set_role(&scope, Role::Auditor, true)
                .unwrap();
        }
        let now = now_seconds().unwrap();
        let short = Principal::test_at("issuer", "alice", now, now + 2);
        let ctx = first
            .policy
            .authorize(&short, "tenant", "workspace", Action::InspectAudit, &[])
            .unwrap();
        let other = second
            .policy
            .authorize(&short, "tenant", "workspace", Action::InspectAudit, &[])
            .unwrap();
        assert_eq!(ctx.policy_revision(), other.policy_revision());
        assert_ne!(ctx.store_id(), other.store_id());
        let db = first.audit();
        let foreign = second.audit();
        assert!(matches!(
            foreign.workspace_events(&ctx, 0, 10, None, None),
            Err(StoreError::PolicyChanged)
        ));
        assert_eq!(
            db.workspace_events(&ctx, 0, 10, None, None)
                .unwrap()
                .through,
            0
        );
        // Real host-clock expiration (no caller-supplied clock on read API).
        let start = std::time::Instant::now();
        while now_seconds().unwrap() < ctx.valid_until() {
            assert!(start.elapsed() < Duration::from_secs(4));
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(matches!(
            db.workspace_events(&ctx, 0, 10, None, None),
            Err(StoreError::PolicyChanged)
        ));
    }

    #[test]
    fn same_revision_and_scope_in_another_policy_database_cannot_authorize_jobs() {
        let a = Fixture::new();
        let b = Fixture::new();
        assert_eq!(a.context.scope(), b.context.scope());
        assert_eq!(a.context.policy_revision(), b.context.policy_revision());
        assert_ne!(a.context.store_id(), b.context.store_id());
        let mut db = b.audit();
        assert!(matches!(
            db.submit(&a.context, "job", "request", &hash('a'), b.now),
            Err(StoreError::PolicyChanged)
        ));
        db.submit(&b.context, "job", "request", &hash('a'), b.now)
            .unwrap();
        assert!(matches!(
            db.get(&a.context, "job"),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            db.claim(&a.context, "job", "worker", b.now + 1, 100),
            Err(StoreError::PolicyChanged)
        ));
        assert_eq!(db.verify_chain(b.context.scope()).unwrap().count, 1);
    }

    #[test]
    fn shared_policy_epoch_and_context_expiry_fence_even_an_old_authorized_context() {
        let mut f = Fixture::new();
        let mut db = f.audit();
        let ctx = &f.context;
        db.submit(ctx, "job", "request", &hash('a'), f.now).unwrap();
        let expired = i64::try_from(ctx.valid_until() * 1000).unwrap();
        let lease = db
            .claim(ctx, "job", "worker", f.now + 1, expired - f.now + 100)
            .unwrap();
        assert_eq!(lease.expires_ms(), expired);
        assert!(matches!(
            db.renew(ctx, &lease, expired, 100),
            Err(StoreError::PolicyChanged)
        ));
        f.policy
            .revoke_source("tenant", "workspace", &f.sources[0].id)
            .unwrap();
        assert!(matches!(db.get(ctx, "job"), Err(StoreError::PolicyChanged)));
        assert!(matches!(
            db.complete(ctx, &lease, artifact("receipt", 'b'), f.now + 2),
            Err(StoreError::PolicyChanged)
        ));
        assert!(matches!(
            db.submit(ctx, "job", "request", &hash('a'), f.now + 2),
            Err(StoreError::PolicyChanged)
        ));
        assert_eq!(db.events(ctx.scope(), 0, 100).unwrap().len(), 2);
        // A fresh context in the newer policy cannot revive the old job.
        let fresh = f
            .policy
            .authorize(
                &f.principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                &f.sources[1..],
            )
            .unwrap();
        assert!(matches!(
            db.claim(&fresh, "job", "worker", f.now + 102, 100),
            Err(StoreError::PolicyChanged)
        ));
    }

    #[test]
    fn audit_append_and_job_mutation_are_atomic_and_retained_chain_detects_edits() {
        let f = Fixture::new();
        let ctx = &f.context;
        let mut db = f.audit();
        db.submit(ctx, "job", "request", &hash('a'), f.now).unwrap();
        db.db
            .execute_batch(
                "CREATE TRIGGER fixture_fail BEFORE INSERT ON enterprise_audit
            WHEN NEW.kind='claimed' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;",
            )
            .unwrap();
        assert!(matches!(
            db.claim(ctx, "job", "worker", f.now + 1, 100),
            Err(StoreError::Database(_))
        ));
        let unchanged = db.get(ctx, "job").unwrap();
        assert_eq!((unchanged.state, unchanged.fence), (JobState::Queued, 0));
        assert_eq!(db.verify_chain(ctx.scope()).unwrap().count, 1);
        db.db.execute_batch("DROP TRIGGER fixture_fail").unwrap();
        db.claim(ctx, "job", "worker", f.now + 2, 100).unwrap();
        assert!(db
            .db
            .execute("UPDATE enterprise_audit SET reason='fake' WHERE seq=1", [])
            .is_err());
        assert!(db
            .db
            .execute("DELETE FROM enterprise_audit WHERE seq=1", [])
            .is_err());
        let denied = db
            .append_access(
                ctx.scope(),
                AccessEvent {
                    time_ms: f.now + 3,
                    policy_revision: ctx.policy_revision(),
                    resource: "requested-resource".into(),
                    operation: Action::Read,
                    correlation: "request-2".into(),
                    allowed: false,
                    reason: Some("denied".into()),
                },
            )
            .unwrap();
        assert_eq!(denied.outcome, AuditOutcome::Denied);
        assert_eq!(
            db.events(ctx.scope(), 1, 1).unwrap()[0].kind,
            AuditKind::Claimed
        );
        assert_eq!(db.verify_chain(ctx.scope()).unwrap().count, 3);
        assert!(serde_json::to_value(&denied)
            .unwrap()
            .get("outcome")
            .is_some());
        // Privileged direct storage mutation is beyond the append API. The
        // retained chain detects an altered event, but needs an external head
        // to detect deletion of the entire tail.
        db.db
            .execute_batch("DROP TRIGGER enterprise_audit_no_update")
            .unwrap();
        db.db
            .execute("UPDATE enterprise_audit SET reason='fake' WHERE seq=1", [])
            .unwrap();
        assert!(matches!(
            db.verify_chain(ctx.scope()),
            Err(StoreError::AuditIntegrity)
        ));
    }

    #[test]
    fn concurrent_connections_cannot_claim_the_same_queued_job() {
        let f = Fixture::new();
        let mut db = f.audit();
        db.submit(&f.context, "job", "request", &hash('a'), f.now)
            .unwrap();
        let sync = std::sync::Arc::new(std::sync::Barrier::new(2));
        let outcomes = std::thread::scope(|threads| {
            let workers: Vec<_> = ["worker-1", "worker-2"]
                .into_iter()
                .map(|worker| {
                    let sync = sync.clone();
                    let path = &f.path;
                    let ctx = &f.context;
                    let now = f.now + 1;
                    threads.spawn(move || {
                        let mut peer = AuditStore::open(path).unwrap();
                        sync.wait();
                        peer.claim(ctx, "job", worker, now, 100)
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|w| w.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1);
        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| matches!(outcome, Err(StoreError::Conflict)))
                .count(),
            1
        );
        assert_eq!(db.verify_chain(f.context.scope()).unwrap().count, 2);
        assert_eq!(db.get(&f.context, "job").unwrap().fence, 1);
    }

    #[test]
    fn bounds_and_clock_regressions_do_not_create_or_advance_jobs() {
        let f = Fixture::new();
        let mut db = f.audit();
        let ctx = &f.context;
        assert!(matches!(
            db.submit(ctx, "../path", "request", &hash('a'), f.now),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.submit(ctx, "job", "request", "not-a-hash", f.now),
            Err(StoreError::Invalid(_))
        ));
        db.submit(ctx, "job", "request", &hash('a'), f.now).unwrap();
        assert!(matches!(
            db.claim(ctx, "job", "worker", f.now + 1, 0),
            Err(StoreError::Invalid(_))
        ));
        assert!(matches!(
            db.claim(ctx, "job", "worker", f.now - 1, 100),
            Err(StoreError::ClockRegression)
        ));
        let lease = db.claim(ctx, "job", "worker", f.now + 1, 100).unwrap();
        assert!(matches!(
            db.checkpoint(
                ctx,
                &lease,
                Checkpoint {
                    sequence: 0,
                    artifact: artifact("invalid", 'a')
                },
                f.now + 2
            ),
            Err(StoreError::Invalid(_))
        ));
        db.checkpoint(
            ctx,
            &lease,
            Checkpoint {
                sequence: 2,
                artifact: artifact("valid", 'a'),
            },
            f.now + 2,
        )
        .unwrap();
        assert!(matches!(
            db.checkpoint(
                ctx,
                &lease,
                Checkpoint {
                    sequence: 1,
                    artifact: artifact("older", 'a')
                },
                f.now + 3
            ),
            Err(StoreError::Conflict)
        ));
        assert_eq!(db.verify_chain(ctx.scope()).unwrap().count, 3);
    }
}
