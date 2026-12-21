//! Execution and replay of independently approved, versioned finance metrics.
use super::*;
use crate::{
    data_runner::MANAGED_FINANCE_SPILL_MEMORY_BYTES,
    finance_runner::{validate_input, FinanceReport},
    metrics::{verify_active_in_transaction, MetricError, MetricVersion},
    spill::SpillAllocation,
};

pub(super) const FINANCE_RECEIPT: &str = "finance-sum-csv-v1";

#[derive(Clone, Copy)]
pub(super) enum FinanceParent<'a> {
    Investigation(&'a InvestigationRequest),
    Reconciliation(&'a super::reconciliation::ReconciliationGuard<'a>),
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinanceRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub metric_id: String,
    pub metric_version: u64,
    pub period: String,
    pub job_id: String,
    pub idempotency_key: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinanceLookup {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub metric_id: String,
    pub metric_version: u64,
    pub period: String,
    pub job_id: String,
}
impl From<&FinanceRequest> for FinanceLookup {
    fn from(request: &FinanceRequest) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            metric_id: request.metric_id.clone(),
            metric_version: request.metric_version,
            period: request.period.clone(),
            job_id: request.job_id.clone(),
        }
    }
}
impl From<&FinanceLookup> for JobLookup {
    fn from(request: &FinanceLookup) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: request.job_id.clone(),
        }
    }
}
impl From<&FinanceRequest> for JobRequest {
    fn from(request: &FinanceRequest) -> Self {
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
pub struct FinanceView {
    pub kind: &'static str,
    pub job_id: String,
    pub state: JobState,
    pub policy_revision: u64,
    pub metric_id: String,
    pub metric_version: u64,
    pub definition_sha256: String,
    pub result: Option<FinanceReport>,
    pub receipt_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resources: Option<FinanceResources>,
    pub retryable: bool,
}

/// Measured, bounded resource usage for the completed managed spill job.
/// Peaks are sampled by the supervisor and are not an exact I/O accounting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinanceResources {
    pub engine_memory_bytes: u64,
    pub spill_budget_bytes: u64,
    pub sampled_peak_spill_logical_bytes: u64,
    pub sampled_peak_spill_allocated_bytes: u64,
}

impl FinanceResources {
    pub(super) fn validate(&self) -> Result<()> {
        if self.engine_memory_bytes == 0
            || self.spill_budget_bytes == 0
            || self.sampled_peak_spill_logical_bytes > self.spill_budget_bytes
            || self.sampled_peak_spill_allocated_bytes > self.spill_budget_bytes
        {
            return Err(GatewayError::SourceChanged);
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredFinance {
    pub(super) runtime_sha256: String,
    pub(super) object: ObjectIdentity,
    pub(super) metric_id: String,
    pub(super) metric_version: u64,
    pub(super) definition_sha256: String,
    pub(super) report: FinanceReport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) resources: Option<FinanceResources>,
}

pub(super) fn runner_failure(failure: RunnerFailure) -> GatewayError {
    match failure {
        RunnerFailure::SchemaMismatch => GatewayError::SchemaMismatch,
        RunnerFailure::InvalidMetric => GatewayError::InvalidMetric,
        RunnerFailure::InvalidSource
        | RunnerFailure::SourceChanged
        | RunnerFailure::InvalidOutput
        | RunnerFailure::Worker(_) => GatewayError::SourceChanged,
        _ => GatewayError::Unavailable,
    }
}
pub(super) fn verify_metric_guard(
    db: &rusqlite::Connection,
    ctx: &ExecutionContext,
    metric: &MetricVersion,
) -> std::result::Result<(), StoreError> {
    verify_active_in_transaction(db, ctx, &metric.id, metric.version, &metric.definition).map_err(
        |error| match error {
            MetricError::Stale => StoreError::PolicyChanged,
            MetricError::Storage => StoreError::AuditIntegrity,
            _ => StoreError::AuthorizationScope,
        },
    )
}

pub(super) fn finish_finance_spill(
    allocation: Option<SpillAllocation>,
) -> Result<Option<FinanceResources>> {
    let resources = allocation
        .map(|allocation| {
            let spill_budget_bytes = allocation.max_bytes();
            allocation.finish().map(|usage| FinanceResources {
                engine_memory_bytes: MANAGED_FINANCE_SPILL_MEMORY_BYTES,
                spill_budget_bytes,
                sampled_peak_spill_logical_bytes: usage.peak_logical_bytes,
                sampled_peak_spill_allocated_bytes: usage.peak_allocated_bytes,
            })
        })
        .transpose()
        .map_err(|_| GatewayError::Unavailable)?;
    if let Some(resources) = &resources {
        resources.validate()?;
    }
    Ok(resources)
}

impl Gateway {
    fn check_finance_parent(&self, state: &mut State, context: &ExecutionContext, parent: Option<FinanceParent<'_>>) -> Result<()> {
        match parent {
            Some(FinanceParent::Investigation(investigation)) => Self::check_investigation(state, context, Some(investigation)),
            Some(FinanceParent::Reconciliation(guard)) => guard.check(self, state, Some(context)),
            None => Ok(()),
        }
    }

    fn configured_finance_runtime(&self) -> Result<&str> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        Ok(if self.spill.is_some() {
            runner.finance_spill_runtime_sha256()
        } else {
            runner.finance_runtime_sha256()
        })
    }

    fn finance_hash(&self, request: &FinanceLookup, metric: &MetricVersion) -> Result<String> {
        Self::finance_request_hash(request, metric, self.configured_finance_runtime()?)
    }

    pub(super) fn finance_request_hash(
        request: &FinanceLookup,
        metric: &MetricVersion,
        runtime_sha256: &str,
    ) -> Result<String> {
        if !opaque_digest(runtime_sha256) {
            return Err(GatewayError::SourceChanged);
        }
        if metric.definition.source != request.source {
            return Err(GatewayError::Forbidden);
        }
        validate_input(&metric.definition, &request.period).map_err(runner_failure)?;
        Self::request_hash((
            FINANCE_RECEIPT,
            runtime_sha256,
            &request.source,
            &metric.id,
            metric.version,
            &metric.definition_sha256,
            &request.period,
        ))
    }

    pub(super) fn current_metric(
        state: &mut State,
        ctx: &ExecutionContext,
        expected: &MetricVersion,
    ) -> Result<()> {
        let actual = state
            .metrics
            .execution_definition(ctx, &expected.id, expected.version)?;
        if actual.definition != expected.definition
            || actual.definition_sha256 != expected.definition_sha256
        {
            return Err(GatewayError::Forbidden);
        }
        Ok(())
    }

    pub(super) fn finance_heartbeat(
        &self,
        ctx: &ExecutionContext,
        job_id: &str,
        lease: &mut Lease,
        metric: &MetricVersion,
        parent: Option<FinanceParent<'_>>,
    ) -> Result<()> {
        self.heartbeat(ctx, job_id, lease)?;
        // An active definition can be retired without changing the source
        // permissions. Stop work promptly rather than wasting the full scan.
        let mut state = self.state()?;
        self.check_finance_parent(&mut state, ctx, parent)?;
        match Self::current_metric(&mut state, ctx, metric) {
            Err(GatewayError::Forbidden) | Err(GatewayError::Conflict) => {
                Err(GatewayError::InvalidMetric)
            }
            result => result,
        }
    }

    pub(super) fn read_finance(
        &self,
        job: Job,
        request: &FinanceLookup,
        metric: &MetricVersion,
    ) -> Result<FinanceView> {
        let (result, receipt_sha256, resources) = if let Some(receipt) = job.receipt {
            if receipt.reference != FINANCE_RECEIPT {
                return Err(GatewayError::Forbidden);
            }
            if job.state != JobState::Completed || !opaque_digest(&receipt.sha256) {
                return Err(GatewayError::SourceChanged);
            }
            let bytes = self.receipt_bytes(&receipt.sha256)?;
            let stored: StoredFinance =
                serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
            // A completed result was verified by the recorded runtime. Its
            // immutable receipt hash and original request digest bind that
            // runtime and calculation, even after a software upgrade.
            if job.request_sha256
                != Self::finance_request_hash(request, metric, &stored.runtime_sha256)?
            {
                return Err(GatewayError::Forbidden);
            }
            if stored.object != self.object_identity(&request.source.version)?
                || stored.metric_id != metric.id
                || stored.metric_version != metric.version
                || stored.definition_sha256 != metric.definition_sha256
            {
                return Err(GatewayError::SourceChanged);
            }
            stored
                .report
                .validate(&metric.definition, &request.period)
                .map_err(runner_failure)?;
            if let Some(resources) = &stored.resources {
                resources.validate()?;
            }
            (Some(stored.report), Some(receipt.sha256), stored.resources)
        } else {
            if job.state == JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            if job.request_sha256 != self.finance_hash(request, metric)? {
                return Err(GatewayError::Forbidden);
            }
            (None, None, None)
        };
        Ok(FinanceView {
            kind: "finance_job",
            job_id: job.id,
            state: job.state,
            policy_revision: job.policy_revision,
            metric_id: metric.id.clone(),
            metric_version: metric.version,
            definition_sha256: metric.definition_sha256.clone(),
            result,
            receipt_sha256,
            resources,
            retryable: job.retryable,
        })
    }

    pub fn finance_status(&self, token: &str, request: &FinanceLookup) -> Result<FinanceView> {
        let mut state = self.state()?;
        let ctx = self.authorize(
            &mut state,
            token,
            &JobLookup::from(request),
            Action::InspectJob,
        )?;
        let result = (|| {
            let metric = state.metrics.execution_definition(
                &ctx,
                &request.metric_id,
                request.metric_version,
            )?;
            let job = state.audit.get(&ctx, &request.job_id)?;
            let view = self.read_finance(job, request, &metric)?;
            Self::current_metric(&mut state, &ctx, &metric)?;
            state.policy.revalidate(&ctx)?;
            Ok(view)
        })();
        self.job_access(
            &mut state,
            &ctx,
            &request.job_id,
            Action::InspectJob,
            result,
        )
    }

    pub fn finance_run(&self, token: &str, request: &FinanceRequest) -> Result<FinanceView> {
        self.finance_run_for_investigation(token, request, None)
    }

    pub(super) fn finance_run_for_investigation(
        &self,
        token: &str,
        request: &FinanceRequest,
        investigation: Option<&InvestigationRequest>,
    ) -> Result<FinanceView> {
        self.finance_run_with_parent(token, request, investigation.map(FinanceParent::Investigation))
    }

    pub(super) fn finance_run_with_parent(
        &self,
        token: &str,
        request: &FinanceRequest,
        parent: Option<FinanceParent<'_>>,
    ) -> Result<FinanceView> {
        let lookup = FinanceLookup::from(request);
        let basic = JobRequest::from(request);
        // Resolve the approved exact definition before creating a durable job.
        // The mutex orders in-process catalog changes with admission.
        let (metric, start) = {
            let mut state = self.state()?;
            let ctx = self.authorize(
                &mut state,
                token,
                &JobLookup::from(&lookup),
                Action::SubmitJob,
            )?;
            self.check_finance_parent(&mut state, &ctx, parent)?;
            let metric = state.metrics.execution_definition(
                &ctx,
                &request.metric_id,
                request.metric_version,
            )?;
            if let Some(previous) = state
                .audit
                .find_idempotent(&ctx, &request.idempotency_key)?
            {
                if previous.state == JobState::Completed {
                    let outcome = self
                        .read_finance(previous, &lookup, &metric)
                        .map_err(|error| {
                            if error == GatewayError::Forbidden {
                                GatewayError::Conflict
                            } else {
                                error
                            }
                        })
                        .and_then(|view| {
                            self.check_finance_parent(&mut state, &ctx, parent)?;
                            Self::current_metric(&mut state, &ctx, &metric)?;
                            state.policy.revalidate(&ctx)?;
                            Ok(view)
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
            let hash = self.finance_hash(&lookup, &metric)?;
            let start = self.begin_authorized_job(
                &mut state,
                ctx,
                &basic,
                &hash,
                "finance-worker",
                QUALITY_MEMORY,
            )?;
            (metric, start)
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (ctx, job) = match start {
            Start::Existing(ctx, job) => (ctx, job),
            Start::Running(ctx, job, mut lease, slot) => {
                let result = (|| {
                    let (_, object) = self.hash_object_control(&request.source.version, || {
                        self.finance_heartbeat(&ctx, &job.id, &mut lease, &metric, parent)
                    })?;
                    let source = self.csv_source(&request.source, &object)?;
                    // Allocate only after the exact source hash and live lease
                    // have been checked. The worker never receives a caller path.
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, &metric, parent)?;
                    let allocation = self
                        .spill
                        .as_ref()
                        .map(|pool| pool.allocate(ctx.scope(), &job.id, lease.fence()))
                        .transpose()
                        .map_err(|_| GatewayError::Unavailable)?;
                    let result = runner.finance_with_spill(
                        &source,
                        &metric.definition,
                        &request.period,
                        allocation.as_ref(),
                        self.quality_timeout,
                        || self.finance_heartbeat(&ctx, &job.id, &mut lease, &metric, parent),
                    );
                    // The runner always reaps its process before returning. Clean
                    // only the exact allocation, even after a failed calculation.
                    // A cleanup error on success prevents receipt publication.
                    let cleanup = finish_finance_spill(allocation);
                    let report = result.map_err(|error| match error {
                        RunnerError::Interrupted(error) => error,
                        RunnerError::Failure(failure) => runner_failure(failure),
                    })?;
                    let resources = cleanup?;
                    report
                        .validate(&metric.definition, &request.period)
                        .map_err(runner_failure)?;
                    if object != self.object_identity(&request.source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, &metric, parent)?;
                    let receipt = self.persist_receipt(
                        FINANCE_RECEIPT,
                        &StoredFinance {
                            runtime_sha256: self.configured_finance_runtime()?.into(),
                            object: object.clone(),
                            metric_id: metric.id.clone(),
                            metric_version: metric.version,
                            definition_sha256: metric.definition_sha256.clone(),
                            report,
                            resources,
                        },
                    )?;
                    if object != self.object_identity(&request.source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, &metric, parent)?;
                    Ok(receipt)
                })();
                // Active definition and lease are both checked in the same
                // transaction that commits the receipt and completion audit.
                let completed = self.finish_job_guarded(&ctx, &lease, slot, result, |db| {
                    verify_metric_guard(db, &ctx, &metric)?;
                    if let Some(FinanceParent::Reconciliation(guard)) = parent {
                        guard.completion(db)?;
                    }
                    Ok(())
                })?;
                (ctx, completed)
            }
        };
        let mut state = self.state()?;
        self.check_finance_parent(&mut state, &ctx, parent)?;
        Self::current_metric(&mut state, &ctx, &metric)?;
        let view = self.read_finance(job, &lookup, &metric)?;
        Self::current_metric(&mut state, &ctx, &metric)?;
        state.policy.revalidate(&ctx)?;
        Ok(view)
    }
}
