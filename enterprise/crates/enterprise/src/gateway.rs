//! Single-host enterprise gateway. All workers consume explicitly granted immutable
//! source objects. Caller requests can neither pass file paths nor execute code.
use crate::{
    admission::{Admission, Budget, Demand, JobId},
    approvals::ApprovalStore,
    connector_schedule::ScheduleStore,
    audit::{
        AccessEvent, ArtifactRef, AuditStore, Job, JobState, Lease, StoreError, WorkspaceAuditPage,
    },
    auth::{Action, AuthError, ExecutionContext, PolicyStore, Scope, SourceRef},
    data_runner::{
        DataRunner, QualityFormat, QualityReport, QualitySource, RunnerError, RunnerFailure,
    },
    identity::{ObservedKeyset, TokenVerifier},
    identity_keys::IdentityKeyStore,
    metrics::MetricStore,
    source_objects::{self, ObjectError, ObjectIdentity},
    spill::{SpillConfig, SpillPool},
};

mod finance;
mod document_search;
mod document_reopen;
mod document_export;
mod document_detect;
mod mixed_document_search;
mod finance_batch;
mod finance_export;
mod governance;
mod grouped_export;
mod investigation;
mod pdf_search;
mod reconciliation;
mod record_reconciliation;
mod schema;
mod jsonl_schema;
mod session;
mod planning;
mod saved_tasks;
pub use finance::*;
pub use finance_export::*;
pub use document_search::*;
pub use document_reopen::*;
pub use document_export::*;
pub use document_detect::*;
pub use mixed_document_search::*;
pub use governance::*;
pub use grouped_export::*;
pub use investigation::*;
pub use pdf_search::*;
pub use reconciliation::*;
pub use record_reconciliation::*;
pub use schema::*;
pub use jsonl_schema::*;
use serde::{Deserialize, Serialize};
pub use session::*;
pub use planning::*;
pub use saved_tasks::*;
pub use crate::saved_comparison::{SavedQueueLimitEvent, SavedQueueLimitStatus};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const LEASE_MS: i64 = 30_000;
const CHUNK: usize = 128 * 1024;
const NATIVE_MEMORY: u64 = 8 * 1024 * 1024;
const QUALITY_MEMORY: u64 = 1024 * 1024 * 1024;
const INTEGRITY_RECEIPT: &str = "verified-source-sha256";
const QUALITY_RECEIPT: &str = "quality-csv-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GatewayError {
    Unauthenticated,
    Forbidden,
    Invalid,
    Conflict,
    Unavailable,
    SourceChanged,
    SchemaMismatch,
    InvalidMetric,
    InvalidDocument,
    PolicyStale,
}
impl From<AuthError> for GatewayError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::Invalid => Self::Invalid,
            AuthError::Denied | AuthError::Stale => Self::Forbidden,
            AuthError::Storage => Self::Unavailable,
        }
    }
}
impl From<StoreError> for GatewayError {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::Invalid(_) => Self::Invalid,
            StoreError::Conflict | StoreError::LeaseLost | StoreError::ClockRegression => {
                Self::Conflict
            }
            StoreError::Database(_) | StoreError::AuditIntegrity | StoreError::QueueFull => {
                Self::Unavailable
            }
            _ => Self::Forbidden,
        }
    }
}
impl From<ObjectError> for GatewayError {
    fn from(error: ObjectError) -> Self {
        match error {
            ObjectError::Invalid => Self::Invalid,
            ObjectError::Changed => Self::SourceChanged,
            ObjectError::Unavailable | ObjectError::Busy => Self::Unavailable,
        }
    }
}
type Result<T> = std::result::Result<T, GatewayError>;

fn now_ms() -> Result<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|t| i64::try_from(t.as_millis()).ok())
        .ok_or(GatewayError::Unavailable)
}
fn opaque_digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn private_dir(path: &Path) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let metadata = path.symlink_metadata()?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "private directory required",
        ));
    }
    Ok(())
}

/// The host administrator selects a dedicated private service directory. Its
/// immutable objects directory is populated by trusted ingestion only.
pub fn storage_path(root: &Path) -> io::Result<PathBuf> {
    private_dir(root)?;
    private_dir(&root.join("objects"))?;
    private_dir(&root.join("receipts"))?;
    let db = root.join("enterprise.sqlite");
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&db)
    {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let metadata = db.symlink_metadata()?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "private database required",
        ));
    }
    Ok(db)
}

/// Local OS-administrator operation on the same protected service directory.
/// No gateway HTTP route may mutate or inspect this configuration.
pub fn configure_saved_queue_limit(
    root: &Path,
    pending_per_tenant: Option<u8>,
) -> std::result::Result<SavedQueueLimitStatus, StoreError> {
    let path = storage_path(root).map_err(|_| StoreError::Invalid("private service directory"))?;
    crate::saved_comparison::SavedTaskStore::open(&path)?.configure_queue_limit(pending_per_tenant)
}

pub fn saved_queue_limit_status(
    root: &Path,
) -> std::result::Result<SavedQueueLimitStatus, StoreError> {
    let path = storage_path(root).map_err(|_| StoreError::Invalid("private service directory"))?;
    crate::saved_comparison::SavedTaskStore::open(&path)?.queue_limit_status()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub job_id: String,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobLookup {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub job_id: String,
}

impl From<&JobRequest> for JobLookup {
    fn from(request: &JobRequest) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: request.job_id.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct JobView {
    pub job_id: String,
    pub state: JobState,
    pub policy_revision: u64,
    pub verified_sha256: Option<String>,
    pub retryable: bool,
}
impl From<Job> for JobView {
    fn from(job: Job) -> Self {
        Self {
            job_id: job.id,
            state: job.state,
            policy_revision: job.policy_revision,
            verified_sha256: job
                .receipt
                .filter(|r| r.reference == INTEGRITY_RECEIPT)
                .map(|r| r.sha256),
            retryable: job.retryable,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub job_id: String,
    pub idempotency_key: String,
    pub header: bool,
    pub fields: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityLookup {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub job_id: String,
    pub header: bool,
    pub fields: Vec<String>,
}
impl From<&QualityRequest> for QualityLookup {
    fn from(request: &QualityRequest) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: request.job_id.clone(),
            header: request.header,
            fields: request.fields.clone(),
        }
    }
}
impl From<&QualityLookup> for JobLookup {
    fn from(request: &QualityLookup) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: request.job_id.clone(),
        }
    }
}
impl From<&QualityRequest> for JobRequest {
    fn from(request: &QualityRequest) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: request.job_id.clone(),
            idempotency_key: request.idempotency_key.clone(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct QualityView {
    pub kind: &'static str,
    pub job_id: String,
    pub state: JobState,
    pub policy_revision: u64,
    pub result: Option<QualityReport>,
    pub receipt_sha256: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuditRequest {
    pub tenant: String,
    pub workspace: String,
    pub after: i64,
    pub limit: u32,
    pub actor: Option<String>,
    pub through: Option<i64>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredQuality {
    runtime_sha256: String,
    object: ObjectIdentity,
    report: QualityReport,
}

enum Start {
    Existing(ExecutionContext, Job),
    Running(ExecutionContext, Job, Lease, JobId),
}

struct State {
    policy: PolicyStore,
    audit: AuditStore,
    metrics: MetricStore,
    approvals: ApprovalStore,
    identity_keys: IdentityKeyStore,
    schedules:ScheduleStore,
    admission: Admission<String>,
    saved_tasks: crate::saved_comparison::SavedTaskStore,
    saved_pending: std::collections::VecDeque<saved_tasks::PendingComparison>,
}

pub struct Gateway {
    verifier: TokenVerifier,
    state: Mutex<State>,
    objects: PathBuf,
    receipts: PathBuf,
    runner: Option<DataRunner>,
    spill: Option<SpillPool>,
    quality_timeout: Duration,
    planner: Option<crate::model_planner::ModelPlanner>,
    planning_slot: Mutex<Option<planning::ActivePlanning>>,
    saved_notify: tokio::sync::Notify,
    _process_lock: File,
}
impl Gateway {
    /// Server-side browser session authentication uses the same signed
    /// access-token verifier, with the registered OAuth client additionally bound.
    pub fn authenticate_browser_token(
        &self,
        token: &str,
        client_id: &str,
    ) -> crate::auth::Result<crate::identity::Principal> {
        self.verifier.authenticate_for_client(token, client_id)
    }
    pub fn open(
        root: &Path,
        verifier: TokenVerifier,
        runtime: Option<&Path>,
        quality_timeout: Duration,
    ) -> Result<Self> {
        Self::open_with_spill(root, verifier, runtime, quality_timeout, None)
    }

    pub fn open_with_spill(
        root: &Path,
        verifier: TokenVerifier,
        runtime: Option<&Path>,
        quality_timeout: Duration,
        spill_config: Option<SpillConfig>,
    ) -> Result<Self> {
        Self::open_runtime_with_spill(root, verifier, runtime, None, quality_timeout, spill_config)
    }

    pub fn open_standalone_with_spill(
        root: &Path,
        verifier: TokenVerifier,
        runtime: &Path,
        expected_manifest_sha256: &str,
        quality_timeout: Duration,
        spill_config: Option<SpillConfig>,
    ) -> Result<Self> {
        Self::open_runtime_with_spill(root, verifier, Some(runtime), Some(expected_manifest_sha256), quality_timeout, spill_config)
    }

    fn open_runtime_with_spill(
        root: &Path,
        verifier: TokenVerifier,
        runtime: Option<&Path>,
        standalone: Option<&str>,
        quality_timeout: Duration,
        spill_config: Option<SpillConfig>,
    ) -> Result<Self> {
        if quality_timeout.is_zero() || quality_timeout > Duration::from_secs(3600) {
            return Err(GatewayError::Invalid);
        }
        if runtime.is_none() && spill_config.is_some() {
            return Err(GatewayError::Invalid);
        }
        private_dir(root).map_err(|_| GatewayError::Unavailable)?;
        let root = root.canonicalize().map_err(|_| GatewayError::Unavailable)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(root.join("gateway.lock"))
            .map_err(|_| GatewayError::Unavailable)?;
        if !lock
            .metadata()
            .map_err(|_| GatewayError::Unavailable)?
            .is_file()
        {
            return Err(GatewayError::Unavailable);
        }
        // Prevent two processes on this host from admitting separate worker pools.
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(GatewayError::Unavailable);
        }
        // A refused runtime must leave the stopped service's data untouched.
        let runner = runtime
            .map(|path| if let Some(digest) = standalone { DataRunner::open_standalone(path, digest) } else { DataRunner::open(path) })
            .transpose()
            .map_err(|_| GatewayError::Unavailable)?;
        let db = storage_path(&root).map_err(|_| GatewayError::Unavailable)?;
        let policy = PolicyStore::open(&db)?;
        let schedules=ScheduleStore::open(&db)?;
        let mut identity_keys = IdentityKeyStore::open(&db)?;
        let audit = AuditStore::open(&db)?;
        let mut saved_tasks=crate::saved_comparison::SavedTaskStore::open(&db)?;
        saved_tasks.recover()?;
        let metrics = MetricStore::open(&db).map_err(|_| GatewayError::Unavailable)?;
        let approvals = ApprovalStore::open(&db)?;
        let spill = if let Some(config) = spill_config {
            Some(SpillPool::open(config, &policy.store_identity()?)
                .map_err(|_| GatewayError::Unavailable)?)
        } else {
            None
        };
        // One active job. The native budget accommodates complete JSONL inspection;
        // the managed budget also accommodates the external data worker.
        let budget = Budget {
            memory_bytes: if runner.is_some() {
                QUALITY_MEMORY
            } else {
                NATIVE_MEMORY
            },
            cpu_millis: 1000,
            threads: 1,
            jobs: 1,
        };
        let admission =
            Admission::new(budget, budget, 1, 1).map_err(|_| GatewayError::Unavailable)?;
        verifier.bind_initial(&mut identity_keys)?;
        Ok(Self {
            verifier,
            state: Mutex::new(State {
                policy,
                audit,
                metrics,
                approvals,
                identity_keys,
                schedules,
                admission,
                saved_tasks,
                saved_pending: std::collections::VecDeque::new(),
            }),
            objects: root.join("objects"),
            receipts: root.join("receipts"),
            runner,
            spill,
            quality_timeout,
            planner: None,
            planning_slot: Mutex::new(None),
            saved_notify: tokio::sync::Notify::new(),
            _process_lock: lock,
        })
    }
    fn state(&self) -> Result<MutexGuard<'_, State>> {
        self.state.lock().map_err(|_| GatewayError::Unavailable)
    }
    /// Serialize key withdrawal with job and approval publication. A retained
    /// key lease can renew; a removed lease is irrevocably fenced.
    pub fn rotate_identity_keys(&self, observed: ObservedKeyset) -> Result<()> {
        let mut state = self.state()?;
        self.verifier.rotate(&mut state.identity_keys, observed)?;
        Ok(())
    }

    fn authorize(
        &self,
        state: &mut State,
        token: &str,
        request: &JobLookup,
        operation: Action,
    ) -> Result<ExecutionContext> {
        self.authorize_sources(state, token, request, std::slice::from_ref(&request.source), operation)
    }

    fn authorize_sources(
        &self,
        state: &mut State,
        token: &str,
        request: &JobLookup,
        sources: &[SourceRef],
        operation: Action,
    ) -> Result<ExecutionContext> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        let scope = Scope::new(&request.tenant, principal.actor(), &request.workspace)?;
        if sources.is_empty() || sources.iter().any(|source| !opaque_digest(&source.version))
            || !crate::auth::valid_id(&request.job_id) {
            return Err(GatewayError::Invalid);
        }
        let decision = state.policy.authorize(
            &principal,
            &request.tenant,
            &request.workspace,
            Action::SubmitJob,
            sources,
        );
        let allowed = decision.is_ok();
        // Only opaque IDs and a generic denial reason enter the independent log.
        // Failure to write a required audit event fails the entire request.
        state.audit.append_access(
            &scope,
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: decision
                    .as_ref()
                    .map_or(0, ExecutionContext::policy_revision),
                resource: request.job_id.clone(),
                operation,
                correlation: request.job_id.clone(),
                allowed,
                reason: Some(
                    if allowed {
                        "source_permission_granted"
                    } else {
                        "source_permission_denied"
                    }
                    .into(),
                ),
            },
        )?;
        let context = decision?;
        state.policy.revalidate(&context)?;
        Ok(context)
    }

    fn job_access<T>(
        &self,
        state: &mut State,
        ctx: &ExecutionContext,
        job_id: &str,
        operation: Action,
        result: Result<T>,
    ) -> Result<T> {
        // Record the final outcome separately from the source-authorization phase.
        state.audit.append_access(
            ctx.scope(),
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: ctx.policy_revision(),
                resource: job_id.into(),
                operation,
                correlation: job_id.into(),
                allowed: result.is_ok(),
                reason: Some(
                    if result.is_ok() {
                        "job_access_granted"
                    } else {
                        "job_access_denied"
                    }
                    .into(),
                ),
            },
        )?;
        if result.is_ok() {
            state.policy.revalidate(ctx)?;
        }
        result
    }

    pub fn status(&self, token: &str, request: &JobLookup) -> Result<JobView> {
        let mut state = self.state()?;
        let ctx = self.authorize(&mut state, token, request, Action::InspectJob)?;
        let outcome = (|| {
            let job = state.audit.get(&ctx, &request.job_id)?;
            if job.receipt.as_ref().is_some_and(|receipt| receipt.reference == INTEGRITY_RECEIPT) {
                // A referenced file must still have the imported physical identity.
                self.open_object(&request.source.version)?;
            }
            state.policy.revalidate(&ctx)?;
            Ok(job.into())
        })();
        self.job_access(
            &mut state,
            &ctx,
            &request.job_id,
            Action::InspectJob,
            outcome,
        )
    }
    pub fn cancel(&self, token: &str, request: &JobLookup) -> Result<JobView> {
        let mut state = self.state()?;
        let ctx = self.authorize(&mut state, token, request, Action::CancelJob)?;
        let outcome = (|| {
            let job = state.audit.cancel(&ctx, &request.job_id, now_ms()?)?;
            state.policy.revalidate(&ctx)?;
            Ok(job.into())
        })();
        self.job_access(
            &mut state,
            &ctx,
            &request.job_id,
            Action::CancelJob,
            outcome,
        )
    }

    /// Explicit auditor role, scoped by authenticated principal, tenant and
    /// workspace. No content grants or source access are implied by the role.
    pub fn read_audit(&self, token: &str, request: &AuditRequest) -> Result<WorkspaceAuditPage> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        let scope = Scope::new(&request.tenant, principal.actor(), &request.workspace)?;
        let correlation = Self::request_hash((
            "workspace-audit-v1",
            &request.actor,
            request.after,
            request.limit,
            request.through,
        ))?;
        let mut state = self.state()?;
        let auth = state.policy.authorize(
            &principal,
            &request.tenant,
            &request.workspace,
            Action::InspectAudit,
            &[],
        );
        let result = match &auth {
            Ok(ctx) => state
                .audit
                .workspace_events(
                    ctx,
                    request.after,
                    request.limit,
                    request.actor.as_deref(),
                    request.through,
                )
                .map_err(Into::into),
            Err(error) => Err((*error).into()),
        };
        // Log the read after taking the snapshot so pagination cannot chase its own read events.
        state.audit.append_access(
            &scope,
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: auth.as_ref().map_or(0, ExecutionContext::policy_revision),
                resource: "workspace-audit".into(),
                operation: Action::InspectAudit,
                correlation,
                allowed: result.is_ok(),
                reason: Some(
                    if result.is_ok() {
                        "audit_read_granted"
                    } else {
                        "audit_read_denied"
                    }
                    .into(),
                ),
            },
        )?;
        if result.is_ok() {
            state
                .policy
                .revalidate(auth.as_ref().map_err(|error| GatewayError::from(*error))?)?;
        }
        result
    }

    fn begin_job(
        &self,
        token: &str,
        request: &JobRequest,
        request_hash: &str,
        worker: &str,
        memory: u64,
        investigation: Option<&InvestigationRequest>,
    ) -> Result<Start> {
        let mut state = self.state()?;
        let ctx = self.authorize(
            &mut state,
            token,
            &JobLookup::from(request),
            Action::SubmitJob,
        )?;
        Self::check_investigation(&state, &ctx, investigation)?;
        self.begin_authorized_job(&mut state, ctx, request, request_hash, worker, memory)
    }

    fn begin_authorized_job(
        &self,
        state: &mut State,
        ctx: ExecutionContext,
        request: &JobRequest,
        request_hash: &str,
        worker: &str,
        memory: u64,
    ) -> Result<Start> {
        state.policy.revalidate(&ctx)?;
        // Refuse new work while the single worker is busy. Durable requests
        // survive a process exit and expired leases can be claimed again.
        if state.admission.used().jobs != 0 {
            return Err(GatewayError::Unavailable);
        }
        let now = now_ms()?;
        let mut job = state.audit.submit(
            &ctx,
            &request.job_id,
            &request.idempotency_key,
            request_hash,
            now,
        )?;
        if job.state == JobState::Failed && job.retryable {
            job = state.audit.resume(&ctx, &job.id, now)?;
        }
        if job.state != JobState::Queued
            && !(job.state == JobState::Running && job.lease_until_ms.is_some_and(|t| t <= now))
        {
            state.policy.revalidate(&ctx)?;
            return Ok(Start::Existing(ctx, job));
        }
        let tenant = &ctx.scope().tenant;
        let slot = state
            .admission
            .submit(
                tenant.clone(),
                Demand {
                    memory_bytes: memory,
                    cpu_millis: 1000,
                    threads: 1,
                },
            )
            .map_err(|_| GatewayError::Unavailable)?;
        let Some(grant) = state.admission.next_ready() else {
            state
                .admission
                .cancel(tenant, slot)
                .map_err(|_| GatewayError::Unavailable)?;
            return Err(GatewayError::Unavailable);
        };
        debug_assert_eq!(slot, grant.id);
        let lease = match state.audit.claim(&ctx, &job.id, worker, now, LEASE_MS) {
            Ok(lease) => lease,
            Err(error) => {
                state
                    .admission
                    .release(tenant, slot)
                    .map_err(|_| GatewayError::Unavailable)?;
                return Err(error.into());
            }
        };
        Ok(Start::Running(ctx, job, lease, slot))
    }

    fn finish_job(
        &self,
        ctx: &ExecutionContext,
        lease: &Lease,
        slot: JobId,
        result: Result<ArtifactRef>,
    ) -> Result<Job> {
        self.finish_job_guarded(ctx, lease, slot, result, |_| Ok(()))
    }

    fn finish_job_guarded(
        &self,
        ctx: &ExecutionContext,
        lease: &Lease,
        slot: JobId,
        result: Result<ArtifactRef>,
        guard: impl FnOnce(&rusqlite::Connection) -> std::result::Result<(), StoreError>,
    ) -> Result<Job> {
        let mut state = self.state()?;
        // Reservation lasts until the supervised computation has exited.
        state
            .admission
            .release(&ctx.scope().tenant, slot)
            .map_err(|_| GatewayError::Unavailable)?;
        state.policy.revalidate(ctx)?;
        let now = now_ms()?;
        match result {
            Ok(receipt) => {
                let job = match state
                    .audit
                    .complete_guarded(ctx, lease, receipt, now, guard)
                {
                    Ok(job) => job,
                    Err(StoreError::AuthorizationScope) => {
                        // An independently changed metric may revoke execution without
                        // changing the source grant. No receipt is published.
                        state
                            .audit
                            .fail(ctx, lease, "operation_inactive", false, now_ms()?)?;
                        return Err(GatewayError::Forbidden);
                    }
                    Err(error) => return Err(error.into()),
                };
                state.policy.revalidate(ctx)?;
                Ok(job)
            }
            Err(error) => {
                let code = match error {
                    GatewayError::SourceChanged => Some("source_unverified"),
                    GatewayError::SchemaMismatch => Some("schema_mismatch"),
                    GatewayError::InvalidMetric => Some("metric_unverified"),
                    GatewayError::InvalidDocument => Some("document_unverified"),
                    GatewayError::Unavailable => Some("worker_unavailable"),
                    _ => None,
                };
                // Revoked/cancelled jobs are already fenced. No invalid output is published.
                if let Some(code) = code {
                    state
                        .audit
                        .fail(ctx, lease, code, error == GatewayError::Unavailable, now)?;
                }
                Err(error)
            }
        }
    }

    fn request_hash<T: Serialize>(value: T) -> Result<String> {
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&value).map_err(|_| GatewayError::Invalid)?)
        ))
    }

    /// Verify the entire registered byte stream with bounded memory.
    pub fn verify_source(&self, token: &str, request: &JobRequest) -> Result<JobView> {
        let hash = Self::request_hash(("verify_source_v1", &request.source))?;
        match self.begin_job(token, request, &hash, "integrity-worker", 4 * 1024 * 1024, None)? {
            Start::Existing(ctx, job) => {
                if job.receipt.as_ref().is_some_and(|receipt| receipt.reference == INTEGRITY_RECEIPT) {
                    self.open_object(&request.source.version)?;
                }
                self.state()?.policy.revalidate(&ctx)?;
                Ok(job.into())
            }
            Start::Running(ctx, job, mut lease, slot) => {
                let result = self
                    .hash_object(&ctx, &job.id, &mut lease, &request.source.version)
                    .map(|(sha, _)| ArtifactRef {
                        reference: INTEGRITY_RECEIPT.into(),
                        sha256: sha,
                    });
                self.finish_job(&ctx, &lease, slot, result).map(Into::into)
            }
        }
    }

    fn quality_hash(&self, request: &QualityLookup) -> Result<String> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        Self::quality_request_hash(request, runner.runtime_sha256())
    }

    fn quality_request_hash(request: &QualityLookup, runtime_sha256: &str) -> Result<String> {
        if !opaque_digest(runtime_sha256) {
            return Err(GatewayError::SourceChanged);
        }
        let unique: std::collections::HashSet<_> = request.fields.iter().collect();
        if !(1..=128).contains(&request.fields.len())
            || unique.len() != request.fields.len()
            || request
                .fields
                .iter()
                .any(|n| n.is_empty() || n.len() > 256 || n.chars().any(char::is_control))
        {
            return Err(GatewayError::Invalid);
        }
        Self::request_hash((
            QUALITY_RECEIPT,
            runtime_sha256,
            &request.source,
            request.header,
            &request.fields,
        ))
    }

    fn validate_report(report: &QualityReport, request: &QualityLookup) -> Result<()> {
        report
            .validate(&request.source.version)
            .map_err(|_| GatewayError::SourceChanged)?;
        if report.header != request.header
            || !report
                .fields
                .iter()
                .map(|f| &f.name)
                .eq(request.fields.iter())
        {
            return Err(GatewayError::SchemaMismatch);
        }
        Ok(())
    }

    fn open_object(&self, version: &str) -> Result<File> {
        Ok(source_objects::resolve(&self.objects,version)?.1)
    }
    fn object_identity(&self, version: &str) -> Result<ObjectIdentity> {
        Ok(ObjectIdentity::file(&self.open_object(version)?)?)
    }

    fn csv_source(&self, source: &SourceRef, expected: &ObjectIdentity) -> Result<QualitySource> {
        let (path,file) = source_objects::resolve(&self.objects,&source.version)?;
        if ObjectIdentity::file(&file)? != *expected {
            return Err(GatewayError::SourceChanged);
        }
        Ok(QualitySource {
            path,
            id: source.id.clone(),
            version: source.version.clone(),
            bytes: expected.bytes,
            format: QualityFormat::Csv,
            identity: Some(expected.clone()),
        })
    }

    fn read_quality(&self, job: Job, request: &QualityLookup) -> Result<QualityView> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (result, receipt_sha256) = if let Some(receipt) = job.receipt {
            if receipt.reference != QUALITY_RECEIPT {
                return Err(GatewayError::Forbidden);
            }
            if job.state != JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            let bytes = self.receipt_bytes(&receipt.sha256)?;
            let stored: StoredQuality =
                serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
            // The original request and immutable receipt bind the runtime
            // that verified this completed quality report.
            if job.request_sha256 != Self::quality_request_hash(request, &stored.runtime_sha256)? {
                return Err(GatewayError::Forbidden);
            }
            if stored.object != self.object_identity(&request.source.version)? {
                return Err(GatewayError::SourceChanged);
            }
            Self::validate_report(&stored.report, request)?;
            (Some(stored.report), Some(receipt.sha256))
        } else {
            if job.state == JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            if job.request_sha256 != Self::quality_request_hash(request, runner.runtime_sha256())? {
                return Err(GatewayError::Forbidden);
            }
            (None, None)
        };
        Ok(QualityView {
            kind: "quality_job",
            job_id: job.id,
            state: job.state,
            policy_revision: job.policy_revision,
            result,
            receipt_sha256,
            retryable: job.retryable,
        })
    }

    fn receipt_bytes(&self, digest: &str) -> Result<Vec<u8>> {
        if !opaque_digest(digest) {
            return Err(GatewayError::SourceChanged);
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.receipts.join(format!("{digest}.json")))
            .map_err(|_| GatewayError::SourceChanged)?;
        if !file
            .metadata()
            .map_err(|_| GatewayError::SourceChanged)?
            .is_file()
        {
            return Err(GatewayError::SourceChanged);
        }
        let mut bytes = Vec::new();
        file.take(512 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| GatewayError::SourceChanged)?;
        if bytes.len() > 512 * 1024 || format!("{:x}", Sha256::digest(&bytes)) != digest {
            return Err(GatewayError::SourceChanged);
        }
        Ok(bytes)
    }

    fn persist_quality(&self, stored: StoredQuality) -> Result<ArtifactRef> {
        self.persist_receipt(QUALITY_RECEIPT, &stored)
    }

    fn persist_receipt(&self, reference: &str, stored: &impl Serialize) -> Result<ArtifactRef> {
        let bytes = serde_json::to_vec(stored).map_err(|_| GatewayError::Unavailable)?;
        if bytes.len() > 512 * 1024 {
            return Err(GatewayError::Unavailable);
        }
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let path = self.receipts.join(format!("{digest}.json"));
        let mut tmp = tempfile::NamedTempFile::new_in(&self.receipts)
            .map_err(|_| GatewayError::Unavailable)?;
        tmp.write_all(&bytes)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| GatewayError::Unavailable)?;
        match tmp.persist_noclobber(&path) {
            Ok(_) => {}
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                self.receipt_bytes(&digest)?;
                // A previous interrupted publication may have left a valid but
                // not yet durable directory entry. Sync on reuse as well.
                OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(&path)
                    .and_then(|file| file.sync_all())
                    .map_err(|_| GatewayError::Unavailable)?;
            }
            Err(_) => return Err(GatewayError::Unavailable),
        }
        File::open(&self.receipts)
            .and_then(|file| file.sync_all())
            .map_err(|_| GatewayError::Unavailable)?;
        Ok(ArtifactRef {
            reference: reference.into(),
            sha256: digest,
        })
    }

    pub fn quality_status(&self, token: &str, request: &QualityLookup) -> Result<QualityView> {
        let mut state = self.state()?;
        let lookup = JobLookup::from(request);
        let ctx = self.authorize(&mut state, token, &lookup, Action::InspectJob)?;
        let outcome = (|| {
            let job = state.audit.get(&ctx, &request.job_id)?;
            let view = self.read_quality(job, request)?;
            state.policy.revalidate(&ctx)?;
            Ok(view)
        })();
        self.job_access(
            &mut state,
            &ctx,
            &request.job_id,
            Action::InspectJob,
            outcome,
        )
    }

    /// Execute the existing production DuckDB quality worker. No SQL, path or
    /// arbitrary model-generated instruction enters the managed worker.
    pub fn quality_csv(&self, token: &str, request: &QualityRequest) -> Result<QualityView> {
        self.quality_csv_for_investigation(token, request, None)
    }

    fn quality_csv_for_investigation(&self, token: &str, request: &QualityRequest, investigation: Option<&InvestigationRequest>) -> Result<QualityView> {
        let lookup = QualityLookup::from(request);
        let basic = JobRequest::from(request);
        let start = {
            let mut state = self.state()?;
            let ctx = self.authorize(
                &mut state,
                token,
                &JobLookup::from(&lookup),
                Action::SubmitJob,
            )?;
            Self::check_investigation(&state, &ctx, investigation)?;
            if let Some(previous) = state.audit.find_idempotent(&ctx, &request.idempotency_key)? {
                if previous.state == JobState::Completed {
                    let outcome = self.read_quality(previous, &lookup).map_err(|error| {
                        if error == GatewayError::Forbidden {
                            GatewayError::Conflict
                        } else {
                            error
                        }
                    });
                    return self.job_access(
                        &mut state,
                        &ctx,
                        &request.job_id,
                        Action::SubmitJob,
                        outcome,
                    );
                }
            }
            let hash = self.quality_hash(&lookup)?;
            self.begin_authorized_job(
                &mut state,
                ctx,
                &basic,
                &hash,
                "quality-worker",
                QUALITY_MEMORY,
            )?
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (ctx, job) =
            match start {
                Start::Existing(ctx, job) => (ctx, job),
                Start::Running(ctx, job, mut lease, slot) => {
                    let result = (|| {
                        let (_, object) =
                            self.hash_object(&ctx, &job.id, &mut lease, &request.source.version)?;
                        let source = self.csv_source(&request.source,&object)?;
                        let report = runner
                            .quality(&source, self.quality_timeout, || {
                                self.heartbeat(&ctx, &job.id, &mut lease)
                            })
                            .map_err(|error| match error {
                                RunnerError::Interrupted(error) => error,
                                RunnerError::Failure(
                                    RunnerFailure::InvalidSource
                                    | RunnerFailure::SourceChanged
                                    | RunnerFailure::InvalidOutput
                                    | RunnerFailure::Worker(_),
                                ) => GatewayError::SourceChanged,
                                RunnerError::Failure(_) => GatewayError::Unavailable,
                            })?;
                        Self::validate_report(&report, &lookup)?;
                        if object != self.object_identity(&request.source.version)? {
                            return Err(GatewayError::SourceChanged);
                        }
                        self.heartbeat(&ctx, &job.id, &mut lease)?;
                        let receipt = self.persist_quality(StoredQuality {
                            runtime_sha256: runner.runtime_sha256().into(),
                            object: object.clone(),
                            report,
                        })?;
                        if object != self.object_identity(&request.source.version)? {
                            return Err(GatewayError::SourceChanged);
                        }
                        self.heartbeat(&ctx, &job.id, &mut lease)?;
                        Ok(receipt)
                    })();
                    let job = self.finish_job(&ctx, &lease, slot, result)?;
                    (ctx, job)
                }
            };
        let view = self.read_quality(job, &lookup)?;
        self.state()?.policy.revalidate(&ctx)?;
        Ok(view)
    }

    fn heartbeat(&self, ctx: &ExecutionContext, job_id: &str, lease: &mut Lease) -> Result<()> {
        let mut state = self.state()?;
        state.policy.revalidate(ctx)?;
        let current = state.audit.get(ctx, job_id)?;
        if current.state != JobState::Running || current.fence != lease.fence() {
            return Err(GatewayError::Conflict);
        }
        let now = now_ms()?;
        if lease.expires_ms().saturating_sub(now) < LEASE_MS / 2 {
            *lease = state.audit.renew(ctx, lease, now, LEASE_MS)?;
        }
        Ok(())
    }

    fn hash_object(
        &self,
        ctx: &ExecutionContext,
        job_id: &str,
        lease: &mut Lease,
        expected: &str,
    ) -> Result<(String, ObjectIdentity)> {
        self.hash_object_control(expected, || self.heartbeat(ctx, job_id, lease))
    }

    fn hash_object_control(
        &self,
        expected: &str,
        mut heartbeat: impl FnMut() -> Result<()>,
    ) -> Result<(String, ObjectIdentity)> {
        let mut file = self.open_object(expected)?;
        let object = ObjectIdentity::file(&file)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; CHUNK];
        let mut last = Instant::now();
        heartbeat()?;
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|_| GatewayError::Unavailable)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
            if last.elapsed() >= Duration::from_millis(250) {
                heartbeat()?;
                last = Instant::now();
            }
        }
        let actual = format!("{:x}", hash.finalize());
        if actual != expected
            || object != ObjectIdentity::file(&file)?
            || object != self.object_identity(expected)?
        {
            return Err(GatewayError::SourceChanged);
        }
        heartbeat()?;
        Ok((actual, object))
    }
}
