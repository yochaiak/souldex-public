//! Governed comparison of two independently approved, source-bound totals.
use super::*;
use crate::{finance_runner::validate_input, metrics::MetricVersion};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReconciliationOperand {
    pub source: SourceRef,
    pub metric_id: String,
    pub metric_version: u64,
    pub definition_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReconciliationRequest {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub reconciliation_id: String,
    pub period: String,
    pub baseline: ReconciliationOperand,
    pub comparison: ReconciliationOperand,
    /// Optional exact comparison-side foreign key for the record worker.
    /// Omission preserves the original request and receipt identities.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison_group_key: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ReconciliationEvidence {
    pub source: SourceRef,
    pub metric_name: String,
    pub receipt: FinanceView,
}

#[derive(Debug, Serialize)]
pub struct ReconciliationChild {
    pub job_id: String,
    pub state: Option<JobState>,
    pub retryable: bool,
}

#[derive(Debug, Serialize)]
pub struct ReconciliationView {
    pub reconciliation_id: String,
    pub policy_revision: u64,
    pub state: &'static str,
    pub children: Vec<ReconciliationChild>,
    pub baseline: Option<ReconciliationEvidence>,
    pub comparison: Option<ReconciliationEvidence>,
    pub difference: Option<String>,
}

impl ReconciliationRequest {
    fn operands(&self) -> [&ReconciliationOperand; 2] {
        [&self.baseline, &self.comparison]
    }

    pub(super) fn sources(&self) -> [SourceRef; 2] {
        [self.baseline.source.clone(), self.comparison.source.clone()]
    }

    pub(super) fn validate(&self) -> Result<()> {
        if !crate::auth::valid_id(&self.reconciliation_id)
            || self.policy_revision == 0
            || self.baseline.source.id == self.comparison.source.id
            || self.period.is_empty()
            || self.period.len() > 256
            || self.period.trim() != self.period
            || self.period.chars().any(char::is_control)
            || self.comparison_group_key.as_ref().is_some_and(|key| {
                key.is_empty() || key.len() > 256 || key.trim() != key
                    || key.chars().any(char::is_control)
            })
        {
            return Err(GatewayError::Invalid);
        }
        for operand in self.operands() {
            operand.source.validate()?;
            if !opaque_digest(&operand.source.version)
                || !opaque_digest(&operand.definition_sha256)
                || !crate::auth::valid_id(&operand.metric_id)
                || operand.metric_version == 0
                || operand.metric_version > i64::MAX as u64
            {
                return Err(GatewayError::Invalid);
            }
        }
        Ok(())
    }

    pub(super) fn lookup(&self) -> JobLookup {
        JobLookup {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.baseline.source.clone(),
            job_id: self.reconciliation_id.clone(),
        }
    }

    fn hash(&self) -> Result<String> {
        Gateway::request_hash(("reconciliation_v1", self))
    }

    fn child(&self, index: usize) -> Result<FinanceRequest> {
        let operand = self.operands()[index];
        let digest = Gateway::request_hash(("reconciliation_step_v1", self, index))?;
        let id = format!("rec-{digest}");
        Ok(FinanceRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: operand.source.clone(),
            metric_id: operand.metric_id.clone(),
            metric_version: operand.metric_version,
            period: self.period.clone(),
            job_id: id.clone(),
            idempotency_key: id,
        })
    }

    fn view(&self, state: &'static str, children: Vec<ReconciliationChild>) -> ReconciliationView {
        ReconciliationView {
            reconciliation_id: self.reconciliation_id.clone(),
            policy_revision: self.policy_revision,
            state,
            children,
            baseline: None,
            comparison: None,
            difference: None,
        }
    }
}

pub(super) struct AuthorizedMetric {
    pub(super) context: ExecutionContext,
    pub(super) metric: MetricVersion,
    pub(super) object: ObjectIdentity,
}

pub(super) struct ReconciliationGuard<'a> {
    pub(super) request: &'a ReconciliationRequest,
    pub(super) parent: ExecutionContext,
    pub(super) operands: [AuthorizedMetric; 2],
}

impl ReconciliationGuard<'_> {
    pub(super) fn check(
        &self,
        gateway: &Gateway,
        state: &mut State,
        child: Option<&ExecutionContext>,
    ) -> Result<()> {
        if let Some(child) = child {
            if child.scope() != self.parent.scope()
                || child.store_id() != self.parent.store_id()
                || child.policy_revision() != self.parent.policy_revision()
                || !self
                    .operands
                    .iter()
                    .any(|operand| operand.context.sources() == child.sources())
            {
                return Err(GatewayError::Forbidden);
            }
        }
        state.policy.revalidate(&self.parent)?;
        state
            .audit
            .require_active_investigation(&self.parent, &self.request.reconciliation_id)?;
        for operand in &self.operands {
            Gateway::current_metric(state, &operand.context, &operand.metric).map_err(|error| {
                match error {
                    GatewayError::Forbidden | GatewayError::Conflict => GatewayError::InvalidMetric,
                    other => other,
                }
            })?;
            if operand.object
                != gateway.object_identity(&operand.metric.definition.source.version)?
            {
                return Err(GatewayError::SourceChanged);
            }
        }
        Ok(())
    }

    /// The child's receipt completion transaction also fences the complete
    /// parent scope, even if the other source's role expires or metric retires.
    pub(super) fn completion(
        &self,
        db: &rusqlite::Connection,
    ) -> std::result::Result<(), StoreError> {
        AuditStore::require_active_investigation_in_transaction(
            db,
            &self.parent,
            &self.request.reconciliation_id,
        )?;
        for operand in &self.operands {
            super::finance::verify_metric_guard(db, &operand.context, &operand.metric)?;
        }
        Ok(())
    }
}

// Both worker sums are validated fixed-point decimals. Each absolute scaled
// magnitude is below 10^38; their largest difference fits u128 even when it
// would overflow signed i128. Form the exact signed decimal without floats.
pub(super) fn difference(comparison: Option<&str>, baseline: Option<&str>) -> Result<Option<String>> {
    let (Some(comparison), Some(baseline)) = (comparison, baseline) else {
        return Ok(None);
    };
    fn parts(value: &str) -> Result<(bool, u128)> {
        let negative = value.starts_with('-');
        let unsigned = value.strip_prefix('-').unwrap_or(value);
        let (whole, fraction) = unsigned
            .split_once('.')
            .ok_or(GatewayError::SourceChanged)?;
        if whole.is_empty()
            || whole.len() > 26
            || fraction.len() != 12
            || !whole
                .bytes()
                .chain(fraction.bytes())
                .all(|byte| byte.is_ascii_digit())
        {
            return Err(GatewayError::SourceChanged);
        }
        let magnitude = format!("{whole}{fraction}")
            .parse()
            .map_err(|_| GatewayError::SourceChanged)?;
        Ok((negative, magnitude))
    }
    let (comparison_negative, comparison) = parts(comparison)?;
    let (baseline_negative, baseline) = parts(baseline)?;
    let (negative, magnitude) = if comparison_negative != baseline_negative {
        (
            comparison_negative,
            comparison
                .checked_add(baseline)
                .ok_or(GatewayError::SourceChanged)?,
        )
    } else if comparison >= baseline {
        (comparison_negative, comparison - baseline)
    } else {
        (!comparison_negative, baseline - comparison)
    };
    let sign = if magnitude == 0 {
        ""
    } else if negative {
        "-"
    } else {
        "+"
    };
    Ok(Some(format!(
        "{sign}{}.{:012}",
        magnitude / 1_000_000_000_000,
        magnitude % 1_000_000_000_000
    )))
}

impl Gateway {
    pub(super) fn reconciliation_parent(
        &self,
        state: &mut State,
        token: &str,
        request: &ReconciliationRequest,
        operation: Action,
    ) -> Result<ExecutionContext> {
        request.validate()?;
        let parent = self.authorize_sources(
            state,
            token,
            &request.lookup(),
            &request.sources(),
            operation,
        )?;
        if parent.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        Ok(parent)
    }

    fn reconciliation_contexts(
        &self,
        state: &mut State,
        token: &str,
        request: &ReconciliationRequest,
        operation: Action,
    ) -> Result<[ExecutionContext; 2]> {
        let first = JobLookup::from(&FinanceLookup::from(&request.child(0)?));
        let second = JobLookup::from(&FinanceLookup::from(&request.child(1)?));
        let first = self.authorize(state, token, &first, operation)?;
        let second = self.authorize(state, token, &second, operation)?;
        if first.policy_revision() != request.policy_revision
            || second.policy_revision() != request.policy_revision
        {
            return Err(GatewayError::PolicyStale);
        }
        Ok([first, second])
    }

    pub(super) fn prepare_reconciliation<'a>(
        &self,
        state: &mut State,
        token: &str,
        request: &'a ReconciliationRequest,
        operation: Action,
    ) -> Result<ReconciliationGuard<'a>> {
        let parent = self.reconciliation_parent(state, token, request, operation)?;
        if self.runner.is_none() {
            return Err(GatewayError::Unavailable);
        }
        let [first, second] = self.reconciliation_contexts(state, token, request, operation)?;
        let resolve = |state: &mut State,
                       context: ExecutionContext,
                       operand: &ReconciliationOperand|
         -> Result<AuthorizedMetric> {
            let metric = state.metrics.execution_definition(
                &context,
                &operand.metric_id,
                operand.metric_version,
            )?;
            if metric.definition_sha256 != operand.definition_sha256
                || metric.definition.source != operand.source
            {
                return Err(GatewayError::InvalidMetric);
            }
            validate_input(&metric.definition, &request.period)
                .map_err(super::finance::runner_failure)?;
            let object = self.object_identity(&operand.source.version)?;
            Ok(AuthorizedMetric {
                context,
                metric,
                object,
            })
        };
        let baseline = resolve(state, first, &request.baseline)?;
        let comparison = resolve(state, second, &request.comparison)?;
        let left = &baseline.metric.definition;
        let right = &comparison.metric.definition;
        if left.currency.code != right.currency.code
            || left.currency.scale != right.currency.scale
            || left.period.grain != right.period.grain
            || left.period.value_type != right.period.value_type
        {
            return Err(GatewayError::InvalidMetric);
        }
        state.policy.revalidate(&parent)?;
        Ok(ReconciliationGuard {
            request,
            parent,
            operands: [baseline, comparison],
        })
    }

    fn reconciliation_children(
        state: &State,
        request: &ReconciliationRequest,
        contexts: [&ExecutionContext; 2],
    ) -> Result<Vec<ReconciliationChild>> {
        let mut children = Vec::with_capacity(2);
        for (index, context) in contexts.into_iter().enumerate() {
            let job_id = request.child(index)?.job_id;
            let job = match state.audit.get(context, &job_id) {
                Ok(job) => Some(job),
                Err(StoreError::NotFound) => None,
                Err(error) => return Err(error.into()),
            };
            children.push(ReconciliationChild {
                job_id,
                state: job.as_ref().map(|job| job.state),
                retryable: job.is_some_and(|job| job.retryable),
            });
        }
        Ok(children)
    }

    fn reconciliation_evidence(
        &self,
        token: &str,
        guard: &ReconciliationGuard<'_>,
    ) -> Result<ReconciliationView> {
        let mut evidence = Vec::with_capacity(2);
        let mut children = Vec::with_capacity(2);
        let request = guard.request;
        for (index, operand) in guard.operands.iter().enumerate() {
            {
                let mut state = self.state()?;
                guard.check(self, &mut state, None)?;
            }
            let lookup = FinanceLookup::from(&request.child(index)?);
            let view = self.finance_status(token, &lookup)?;
            super::investigation::completed(
                view.state,
                view.policy_revision,
                request.policy_revision,
                view.receipt_sha256.as_deref(),
                view.retryable,
            )?;
            if view.metric_id != operand.metric.id
                || view.metric_version != operand.metric.version
                || view.definition_sha256 != operand.metric.definition_sha256
                || view.job_id != lookup.job_id
            {
                return Err(GatewayError::SourceChanged);
            }
            children.push(ReconciliationChild {
                job_id: view.job_id.clone(),
                state: Some(view.state),
                retryable: false,
            });
            evidence.push(ReconciliationEvidence {
                source: lookup.source,
                metric_name: operand.metric.definition.name.clone(),
                receipt: view,
            });
        }
        let comparison = evidence.pop().ok_or(GatewayError::SourceChanged)?;
        let baseline = evidence.pop().ok_or(GatewayError::SourceChanged)?;
        let delta = difference(
            comparison
                .receipt
                .result
                .as_ref()
                .ok_or(GatewayError::SourceChanged)?
                .sum
                .as_deref(),
            baseline
                .receipt
                .result
                .as_ref()
                .ok_or(GatewayError::SourceChanged)?
                .sum
                .as_deref(),
        )?;
        let mut state = self.state()?;
        guard.check(self, &mut state, None)?;
        let mut result = request.view("completed", children);
        result.baseline = Some(baseline);
        result.comparison = Some(comparison);
        result.difference = delta;
        self.job_access(
            &mut state,
            &guard.parent,
            &request.reconciliation_id,
            Action::InspectJob,
            Ok(result),
        )
    }

    pub fn run_reconciliation(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<ReconciliationView> {
        if request.comparison_group_key.is_some() {
            return Err(GatewayError::Invalid);
        }
        let guard = {
            let mut state = self.state()?;
            let guard =
                self.prepare_reconciliation(&mut state, token, request, Action::SubmitJob)?;
            state.audit.bind_investigation(
                &guard.parent,
                &request.reconciliation_id,
                &request.hash()?,
                false,
            )?;
            guard.check(self, &mut state, None)?;
            guard
        };
        for index in 0..2 {
            let child = request.child(index)?;
            let view = self.finance_run_with_parent(
                token,
                &child,
                Some(super::finance::FinanceParent::Reconciliation(&guard)),
            )?;
            super::investigation::completed(
                view.state,
                view.policy_revision,
                request.policy_revision,
                view.receipt_sha256.as_deref(),
                view.retryable,
            )?;
        }
        self.reconciliation_evidence(token, &guard)
    }

    pub fn reconciliation_status(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<ReconciliationView> {
        if request.comparison_group_key.is_some() {
            return Err(GatewayError::Invalid);
        }
        let guard = {
            let mut state = self.state()?;
            // Status can expose the states of failed/cancelled children even
            // when a definition has since become inactive, but it must still
            // enforce the exact combined source and policy authorization.
            let parent =
                self.reconciliation_parent(&mut state, token, request, Action::InspectJob)?;
            let contexts =
                self.reconciliation_contexts(&mut state, token, request, Action::InspectJob)?;
            let cancelled = state.audit.investigation_cancelled(
                &parent,
                &request.reconciliation_id,
                &request.hash()?,
            )?;
            let children = Self::reconciliation_children(&state, request, contexts.each_ref())?;
            let complete = children
                .iter()
                .all(|child| child.state == Some(JobState::Completed));
            if cancelled != Some(false) || !complete {
                let status = if cancelled == Some(true) {
                    "cancelled"
                } else if cancelled.is_none() {
                    "not_started"
                } else if children
                    .iter()
                    .any(|child| child.state == Some(JobState::Cancelled))
                {
                    "cancelled"
                } else if children
                    .iter()
                    .any(|child| child.state == Some(JobState::Running))
                {
                    "running"
                } else if children
                    .iter()
                    .any(|child| child.state == Some(JobState::Failed))
                {
                    "failed"
                } else {
                    "incomplete"
                };
                state.policy.revalidate(&parent)?;
                return self.job_access(
                    &mut state,
                    &parent,
                    &request.reconciliation_id,
                    Action::InspectJob,
                    Ok(request.view(status, children)),
                );
            }
            let guard =
                self.prepare_reconciliation(&mut state, token, request, Action::InspectJob)?;
            guard.check(self, &mut state, None)?;
            guard
        };
        self.reconciliation_evidence(token, &guard)
    }

    pub fn cancel_reconciliation(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<ReconciliationView> {
        if request.comparison_group_key.is_some() {
            return Err(GatewayError::Invalid);
        }
        let mut state = self.state()?;
        let parent = self.reconciliation_parent(&mut state, token, request, Action::CancelJob)?;
        let contexts =
            self.reconciliation_contexts(&mut state, token, request, Action::CancelJob)?;
        state.audit.bind_investigation(
            &parent,
            &request.reconciliation_id,
            &request.hash()?,
            true,
        )?;
        for (index, context) in contexts.iter().enumerate() {
            let id = request.child(index)?.job_id;
            let job = match state.audit.get(context, &id) {
                Ok(job) => job,
                Err(StoreError::NotFound) => continue,
                Err(error) => return Err(error.into()),
            };
            if matches!(
                job.state,
                JobState::Queued | JobState::Running | JobState::Paused
            ) || (job.state == JobState::Failed && job.retryable)
            {
                state.audit.cancel(context, &id, now_ms()?)?;
            }
        }
        let children = Self::reconciliation_children(&state, request, contexts.each_ref())?;
        state.policy.revalidate(&parent)?;
        self.job_access(
            &mut state,
            &parent,
            &request.reconciliation_id,
            Action::CancelJob,
            Ok(request.view("cancelled", children)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_signed_differences_and_absent_operand() {
        let delta = |left, right| difference(Some(left), Some(right)).unwrap().unwrap();
        assert_eq!(
            delta("2.750000000000", "-1.250000000000"),
            "+4.000000000000"
        );
        assert_eq!(
            delta("-3.100000000000", "-1.100000000000"),
            "-2.000000000000"
        );
        assert_eq!(delta("0.000000000000", "0.000000000000"), "0.000000000000");
        assert_eq!(
            delta(
                "99999999999999999999999999.999999999999",
                "-99999999999999999999999999.999999999999"
            ),
            "+199999999999999999999999999.999999999998"
        );
        assert_eq!(difference(None, Some("0.000000000000")).unwrap(), None);
    }
}
