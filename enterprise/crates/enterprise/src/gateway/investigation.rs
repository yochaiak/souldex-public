//! Composable, source-scoped investigations with governed, verified receipts.
use super::*;
use crate::{
    finance_runner::validate_input,
    metrics::{ColumnType, MetricVersion},
};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum InvestigationPlan {
    Profile {},
    CompareMetric {
        metric_id: String,
        metric_version: u64,
        periods: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InvestigationRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub policy_revision: u64,
    pub investigation_id: String,
    pub plan: InvestigationPlan,
}

#[derive(Debug, Serialize)]
pub struct InvestigationView {
    pub investigation_id: String,
    pub policy_revision: u64,
    pub source: SourceRef,
    pub kind: &'static str,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<SchemaView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality: Option<QualityView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finance: Option<Vec<FinanceView>>,
}

#[derive(Debug, Serialize)]
pub struct InvestigationCancellation {
    pub investigation_id: String,
    pub policy_revision: u64,
    pub state: &'static str,
}

impl InvestigationRequest {
    pub(super) fn validate(&self) -> Result<()> {
        if !crate::auth::valid_id(&self.investigation_id) || self.policy_revision == 0 {
            return Err(GatewayError::Invalid);
        }
        if let InvestigationPlan::CompareMetric {
            metric_id,
            metric_version,
            periods,
        } = &self.plan
        {
            let unique: HashSet<_> = periods.iter().collect();
            if !crate::auth::valid_id(metric_id)
                || *metric_version == 0
                || *metric_version > i64::MAX as u64
                || !(2..=12).contains(&periods.len())
                || unique.len() != periods.len()
                || periods.iter().any(|period| {
                    period.is_empty()
                        || period.len() > 256
                        || period.trim() != period
                        || period.chars().any(char::is_control)
                })
            {
                return Err(GatewayError::Invalid);
            }
        }
        Ok(())
    }

    pub(super) fn step(&self, index: usize) -> Result<JobRequest> {
        let digest = Gateway::request_hash(("investigation_step_v1", self, index))?;
        let job = format!("inv-{digest}");
        Ok(JobRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.source.clone(),
            job_id: job.clone(),
            idempotency_key: job,
        })
    }

    pub(super) fn lookup(&self) -> JobLookup {
        JobLookup {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.source.clone(),
            job_id: self.investigation_id.clone(),
        }
    }

    pub(super) fn view(&self, kind: &'static str) -> InvestigationView {
        InvestigationView {
            investigation_id: self.investigation_id.clone(),
            policy_revision: self.policy_revision,
            source: self.source.clone(),
            kind,
            state: "completed",
            schema: None,
            quality: None,
            finance: None,
        }
    }
}

/// Never turn a queued, unavailable, cancelled or unverified step into an
/// analytical assertion. Retrying the identical plan reuses completed jobs.
pub(super) fn completed(
    state: JobState,
    revision: u64,
    expected: u64,
    receipt: Option<&str>,
    retryable: bool,
) -> Result<()> {
    if revision != expected {
        return Err(GatewayError::PolicyStale);
    }
    match state {
        JobState::Completed if receipt.is_some_and(opaque_digest) => Ok(()),
        JobState::Completed => Err(GatewayError::SourceChanged),
        JobState::Queued | JobState::Running => Err(GatewayError::Unavailable),
        JobState::Failed if retryable => Err(GatewayError::Unavailable),
        _ => Err(GatewayError::Conflict),
    }
}

impl Gateway {
    pub(super) fn check_investigation(
        state: &State,
        context: &ExecutionContext,
        request: Option<&InvestigationRequest>,
    ) -> Result<()> {
        if let Some(request) = request {
            if context.policy_revision() != request.policy_revision {
                return Err(GatewayError::PolicyStale);
            }
            state
                .audit
                .require_active_investigation(context, &request.investigation_id)?;
            state.saved_tasks.guard_investigation(context,&request.investigation_id)?;
        }
        Ok(())
    }

    pub fn cancel_investigation(
        &self,
        token: &str,
        request: &InvestigationRequest,
    ) -> Result<InvestigationCancellation> {
        request.validate()?;
        let mut state = self.state()?;
        let context = self.authorize(&mut state, token, &request.lookup(), Action::CancelJob)?;
        if context.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        let hash = Self::request_hash(("investigation_v1", request))?;
        // Mark the exact plan first. No child can be admitted under this state
        // lock after the durable cancellation, even before its lease is fenced.
        state
            .audit
            .bind_investigation(&context, &request.investigation_id, &hash, true)?;
        let steps = match &request.plan {
            InvestigationPlan::Profile {} => 2,
            InvestigationPlan::CompareMetric { periods, .. } => periods.len() + 1,
        };
        for index in 0..steps {
            let job_id = request.step(index)?.job_id;
            let job = match state.audit.get(&context, &job_id) {
                Ok(job) => job,
                Err(StoreError::NotFound) => continue,
                Err(error) => return Err(error.into()),
            };
            if matches!(
                job.state,
                JobState::Queued | JobState::Running | JobState::Paused
            ) || (job.state == JobState::Failed && job.retryable)
            {
                state.audit.cancel(&context, &job_id, now_ms()?)?;
            }
        }
        self.job_access(
            &mut state,
            &context,
            &request.investigation_id,
            Action::CancelJob,
            Ok(InvestigationCancellation {
                investigation_id: request.investigation_id.clone(),
                policy_revision: request.policy_revision,
                state: "cancelled",
            }),
        )
    }

    pub fn run_investigation(
        &self,
        token: &str,
        request: &InvestigationRequest,
    ) -> Result<InvestigationView> {
        request.validate()?;
        let (context, metric, object, legacy_comparison) = {
            let mut state = self.state()?;
            let ctx = self.authorize(&mut state, token, &request.lookup(), Action::SubmitJob)?;
            if ctx.policy_revision() != request.policy_revision {
                return Err(GatewayError::PolicyStale);
            }
            if self.runner.is_none() {
                return Err(GatewayError::Unavailable);
            }
            // Validate all literal periods and the approved definition before
            // submitting even the first financial job.
            let metric = match &request.plan {
                InvestigationPlan::Profile {} => None,
                InvestigationPlan::CompareMetric {
                    metric_id,
                    metric_version,
                    periods,
                } => {
                    let metric =
                        state
                            .metrics
                            .execution_definition(&ctx, metric_id, *metric_version)?;
                    for period in periods {
                        validate_input(&metric.definition, period)
                            .map_err(|_| GatewayError::InvalidMetric)?;
                    }
                    // Decimal period aliases such as `1` and `1.0` address
                    // the same records and cannot be distinct comparison periods.
                    if matches!(
                        metric.definition.period.value_type,
                        ColumnType::Decimal { .. }
                    ) {
                        let keys: HashSet<_> = periods
                            .iter()
                            .map(|period| {
                                if period.contains('.') {
                                    period.trim_end_matches('0').trim_end_matches('.')
                                } else {
                                    period.as_str()
                                }
                            })
                            .collect();
                        if keys.len() != periods.len() {
                            return Err(GatewayError::Invalid);
                        }
                    }
                    Some(metric)
                }
            };
            let object = self.object_identity(&request.source.version)?;
            let hash = Self::request_hash(("investigation_v1", request))?;
            state
                .audit
                .bind_investigation(&ctx, &request.investigation_id, &hash, false)?;
            // Preserve investigations admitted before the shared comparison
            // worker was introduced, including incomplete sequential runs.
            let legacy_comparison = match &request.plan {
                InvestigationPlan::Profile {} => false,
                InvestigationPlan::CompareMetric { .. } => {
                    match state.audit.get(&ctx, &request.step(0)?.job_id) {
                        Ok(_) => true,
                        Err(StoreError::NotFound) => false,
                        Err(error) => return Err(error.into()),
                    }
                }
            };
            (ctx, metric, object, legacy_comparison)
        };

        let result = match &request.plan {
            InvestigationPlan::Profile {} => self.investigate_profile(token, request),
            InvestigationPlan::CompareMetric { periods, .. } => {
                let metric = metric.as_ref().ok_or(GatewayError::Invalid)?;
                if legacy_comparison {
                    self.investigate_legacy_comparison(token, request, metric, periods)
                } else {
                    let mut result = request.view("compare_metric");
                    result.finance = Some(self.finance_batch_for_investigation(
                        token, request, metric, periods,
                    )?);
                    Ok(result)
                }
            }
        }?;
        // Recheck physical identity and original authorization after every
        // constituent receipt has been reread, before disclosing the result.
        let mut state = self.state()?;
        Self::check_investigation(&state, &context, Some(request))?;
        if let Some(metric) = metric {
            let current =
                state
                    .metrics
                    .execution_definition(&context, &metric.id, metric.version)?;
            if current.definition_sha256 != metric.definition_sha256
                || current.definition != metric.definition
            {
                return Err(GatewayError::InvalidMetric);
            }
        }
        if object != self.object_identity(&request.source.version)? {
            return Err(GatewayError::SourceChanged);
        }
        state.policy.revalidate(&context)?;
        self.job_access(
            &mut state,
            &context,
            &request.investigation_id,
            Action::InspectJob,
            Ok(result),
        )
    }

    fn investigate_profile(
        &self,
        token: &str,
        request: &InvestigationRequest,
    ) -> Result<InvestigationView> {
        let revision = request.policy_revision;
        let schema_job = request.step(0)?;
        let schema = self.schema_csv_for_investigation(token, &schema_job, Some(request))?;
        completed(
            schema.state,
            schema.policy_revision,
            revision,
            schema.receipt_sha256.as_deref(),
            schema.retryable,
        )?;
        let report = schema.result.as_ref().ok_or(GatewayError::SourceChanged)?;
        let mut result = request.view("profile");
        // The inferred reader layout is sufficient only when it can be
        // checked by the strict, exact-count quality worker.
        if report.fields.len() > 128 || (report.header && !report.exact_header) {
            result.state = "needs_schema";
        } else {
            let job = request.step(1)?;
            let quality_request = QualityRequest {
                tenant: job.tenant,
                workspace: job.workspace,
                source: job.source,
                job_id: job.job_id,
                idempotency_key: job.idempotency_key,
                header: report.header,
                fields: report
                    .fields
                    .iter()
                    .map(|field| field.name.clone())
                    .collect(),
            };
            let quality =
                self.quality_csv_for_investigation(token, &quality_request, Some(request))?;
            completed(
                quality.state,
                quality.policy_revision,
                revision,
                quality.receipt_sha256.as_deref(),
                quality.retryable,
            )?;
            // The status API repeats source, receipt, runtime and schema
            // verification in exactly the same way as a standalone result.
            let verified = self.quality_status(token, &QualityLookup::from(&quality_request))?;
            completed(
                verified.state,
                verified.policy_revision,
                revision,
                verified.receipt_sha256.as_deref(),
                verified.retryable,
            )?;
            result.quality = Some(verified);
        }
        let verified = self.schema_status(token, &JobLookup::from(&schema_job))?;
        completed(
            verified.state,
            verified.policy_revision,
            revision,
            verified.receipt_sha256.as_deref(),
            verified.retryable,
        )?;
        result.schema = Some(verified);
        Ok(result)
    }

    fn investigate_legacy_comparison(
        &self,
        token: &str,
        request: &InvestigationRequest,
        metric: &MetricVersion,
        periods: &[String],
    ) -> Result<InvestigationView> {
        let revision = request.policy_revision;
        let mut lookups = Vec::with_capacity(periods.len());
        for (index, period) in periods.iter().enumerate() {
            let job = request.step(index)?;
            let finance = FinanceRequest {
                tenant: job.tenant,
                workspace: job.workspace,
                source: job.source,
                job_id: job.job_id,
                idempotency_key: job.idempotency_key,
                metric_id: metric.id.clone(),
                metric_version: metric.version,
                period: period.clone(),
            };
            let view = self.finance_run_for_investigation(token, &finance, Some(request))?;
            completed(
                view.state,
                view.policy_revision,
                revision,
                view.receipt_sha256.as_deref(),
                view.retryable,
            )?;
            lookups.push(FinanceLookup::from(&finance));
        }
        // No partial comparison is returned. Revalidate every completed
        // result against the still-active catalog definition and source.
        let mut evidence = Vec::with_capacity(periods.len());
        for lookup in &lookups {
            let view = self.finance_status(token, lookup)?;
            completed(
                view.state,
                view.policy_revision,
                revision,
                view.receipt_sha256.as_deref(),
                view.retryable,
            )?;
            if view.definition_sha256 != metric.definition_sha256
                || view.metric_id != metric.id
                || view.metric_version != metric.version
            {
                return Err(GatewayError::InvalidMetric);
            }
            evidence.push(view);
        }
        let mut result = request.view("compare_metric");
        result.finance = Some(evidence);
        Ok(result)
    }
}
