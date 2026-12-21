//! A comparison is one governed calculation with a single immutable receipt.
use super::{
    finance::{finish_finance_spill, runner_failure, verify_metric_guard, FinanceParent},
    investigation::completed,
    *,
};
use crate::{
    finance_runner::{validate_batch_input, validate_batch_reports, FinanceReport},
    metrics::MetricVersion,
};

pub(super) const COMPARISON_RECEIPT: &str = "finance-comparison-csv-v1";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredComparison {
    pub(super) runtime_sha256: String,
    pub(super) object: ObjectIdentity,
    pub(super) metric_id: String,
    pub(super) metric_version: u64,
    pub(super) definition_sha256: String,
    pub(super) reports: Vec<FinanceReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resources: Option<FinanceResources>,
}

impl Gateway {
    pub(super) fn configured_comparison_runtime(&self) -> Result<&str> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        Ok(if self.spill.is_some() {
            runner.finance_batch_spill_runtime_sha256()
        } else {
            runner.finance_batch_runtime_sha256()
        })
    }

    pub(super) fn comparison_request_hash(
        investigation: &InvestigationRequest,
        metric: &MetricVersion,
        periods: &[String],
        runtime_sha256: &str,
    ) -> Result<String> {
        if !opaque_digest(runtime_sha256) {
            return Err(GatewayError::SourceChanged);
        }
        if metric.definition.source != investigation.source {
            return Err(GatewayError::Forbidden);
        }
        validate_batch_input(&metric.definition, periods).map_err(runner_failure)?;
        Self::request_hash((
            COMPARISON_RECEIPT,
            runtime_sha256,
            investigation,
            &metric.definition_sha256,
        ))
    }

    pub(super) fn read_comparison(
        &self,
        job: Job,
        investigation: &InvestigationRequest,
        metric: &MetricVersion,
        periods: &[String],
        expected: &JobRequest,
    ) -> Result<Vec<FinanceView>> {
        if job.id != expected.job_id || job.idempotency_key != expected.idempotency_key {
            return Err(GatewayError::Conflict);
        }
        if job.receipt.is_none()
            && job.state != JobState::Completed
            && job.request_sha256
                != Self::comparison_request_hash(
                    investigation,
                    metric,
                    periods,
                    self.configured_comparison_runtime()?,
                )?
        {
            return Err(GatewayError::Conflict);
        }
        completed(
            job.state,
            job.policy_revision,
            investigation.policy_revision,
            job.receipt.as_ref().map(|receipt| receipt.sha256.as_str()),
            job.retryable,
        )?;
        let receipt = job.receipt.ok_or(GatewayError::SourceChanged)?;
        if receipt.reference != COMPARISON_RECEIPT {
            return Err(GatewayError::Conflict);
        }
        let stored: StoredComparison =
            serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        // Bind the verified historical runtime to the exact original plan,
        // even when the currently installed worker has changed.
        if job.request_sha256
            != Self::comparison_request_hash(
                investigation,
                metric,
                periods,
                &stored.runtime_sha256,
            )?
        {
            return Err(GatewayError::Conflict);
        }
        if stored.object != self.object_identity(&investigation.source.version)?
            || stored.metric_id != metric.id
            || stored.metric_version != metric.version
            || stored.definition_sha256 != metric.definition_sha256
        {
            return Err(GatewayError::SourceChanged);
        }
        validate_batch_reports(&metric.definition, periods, &stored.reports)
            .map_err(runner_failure)?;
        let mut resources = stored.resources;
        if let Some(resources) = &resources {
            resources.validate()?;
        }
        // All views reference the same job and receipt. Include the shared
        // worker usage once so callers can aggregate costs across evidence.
        Ok(stored
            .reports
            .into_iter()
            .map(|report| FinanceView {
                kind: "finance_comparison_job",
                job_id: job.id.clone(),
                state: job.state,
                policy_revision: job.policy_revision,
                metric_id: metric.id.clone(),
                metric_version: metric.version,
                definition_sha256: metric.definition_sha256.clone(),
                result: Some(report),
                receipt_sha256: Some(receipt.sha256.clone()),
                resources: resources.take(),
                retryable: job.retryable,
            })
            .collect())
    }

    pub(super) fn finance_batch_for_investigation(
        &self,
        token: &str,
        investigation: &InvestigationRequest,
        metric: &MetricVersion,
        periods: &[String],
    ) -> Result<Vec<FinanceView>> {
        // The new child occupies an unused index after all legacy children.
        let request = investigation.step(periods.len())?;
        let start = {
            let mut state = self.state()?;
            let ctx = self.authorize(
                &mut state,
                token,
                &JobLookup::from(&request),
                Action::SubmitJob,
            )?;
            Self::check_investigation(&state, &ctx, Some(investigation))?;
            Self::current_metric(&mut state, &ctx, metric)?;
            let previous = state
                .audit
                .find_idempotent(&ctx, &request.idempotency_key)?;
            if previous
                .as_ref()
                .is_some_and(|job| job.id != request.job_id)
            {
                return Err(GatewayError::Conflict);
            }
            if let Some(previous) = previous.filter(|job| job.state == JobState::Completed) {
                Start::Existing(ctx, previous)
            } else {
                let hash = Self::comparison_request_hash(
                    investigation,
                    metric,
                    periods,
                    self.configured_comparison_runtime()?,
                )?;
                self.begin_authorized_job(
                    &mut state,
                    ctx,
                    &request,
                    &hash,
                    "finance-comparison-worker",
                    QUALITY_MEMORY,
                )?
            }
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (ctx, job) = match start {
            Start::Existing(ctx, job) => (ctx, job),
            Start::Running(ctx, job, mut lease, slot) => {
                let result = (|| {
                    let (_, object) = self.hash_object_control(&request.source.version, || {
                        self.finance_heartbeat(
                            &ctx,
                            &job.id,
                            &mut lease,
                            metric,
                            Some(FinanceParent::Investigation(investigation)),
                        )
                    })?;
                    let source = self.csv_source(&request.source, &object)?;
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, metric, Some(FinanceParent::Investigation(investigation)))?;
                    let allocation = self
                        .spill
                        .as_ref()
                        .map(|pool| pool.allocate(ctx.scope(), &job.id, lease.fence()))
                        .transpose()
                        .map_err(|_| GatewayError::Unavailable)?;
                    let result = runner.finance_batch_with_spill(
                        &source,
                        &metric.definition,
                        periods,
                        allocation.as_ref(),
                        self.quality_timeout,
                        || {
                            self.finance_heartbeat(
                                &ctx,
                                &job.id,
                                &mut lease,
                                metric,
                                Some(FinanceParent::Investigation(investigation)),
                            )
                        },
                    );
                    let cleanup = finish_finance_spill(allocation);
                    let reports = result.map_err(|error| match error {
                        RunnerError::Interrupted(error) => error,
                        RunnerError::Failure(failure) => runner_failure(failure),
                    })?;
                    let resources = cleanup?;
                    validate_batch_reports(&metric.definition, periods, &reports)
                        .map_err(runner_failure)?;
                    if object != self.object_identity(&request.source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, metric, Some(FinanceParent::Investigation(investigation)))?;
                    let receipt = self.persist_receipt(
                        COMPARISON_RECEIPT,
                        &StoredComparison {
                            runtime_sha256: self.configured_comparison_runtime()?.into(),
                            object: object.clone(),
                            metric_id: metric.id.clone(),
                            metric_version: metric.version,
                            definition_sha256: metric.definition_sha256.clone(),
                            reports,
                            resources,
                        },
                    )?;
                    if object != self.object_identity(&request.source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.finance_heartbeat(&ctx, &job.id, &mut lease, metric, Some(FinanceParent::Investigation(investigation)))?;
                    Ok(receipt)
                })();
                let completed = self.finish_job_guarded(&ctx, &lease, slot, result, |db| {
                    AuditStore::require_active_investigation_in_transaction(db,&ctx,&investigation.investigation_id)?;
                    crate::saved_comparison::SavedTaskStore::require_running_if_saved(db,&ctx,&investigation.investigation_id)?;
                    verify_metric_guard(db, &ctx, metric)
                })?;
                (ctx, completed)
            }
        };
        let mut state = self.state()?;
        let outcome = (|| {
            Self::check_investigation(&state, &ctx, Some(investigation))?;
            Self::current_metric(&mut state, &ctx, metric)?;
            let evidence = self.read_comparison(job, investigation, metric, periods, &request)?;
            Self::current_metric(&mut state, &ctx, metric)?;
            state.policy.revalidate(&ctx)?;
            Ok(evidence)
        })();
        self.job_access(
            &mut state,
            &ctx,
            &request.job_id,
            Action::SubmitJob,
            outcome,
        )
    }
}
