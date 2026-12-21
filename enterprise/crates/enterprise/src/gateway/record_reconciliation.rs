//! One supervised job and immutable receipt for both authorized record sets.
use super::{
    finance::{finish_finance_spill, runner_failure},
    reconciliation::{difference, ReconciliationGuard},
    *,
};
use crate::record_runner::{validate_pair, RecordReport};

pub(super) const RECEIPT: &str = "finance-record-reconciliation-csv-v1";

#[derive(Debug, Serialize)]
pub struct RecordReconciliationView {
    pub reconciliation_id: String,
    pub policy_revision: u64,
    pub job_id: String,
    pub state: &'static str,
    pub retryable: bool,
    pub baseline: ReconciliationOperand,
    pub comparison: ReconciliationOperand,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comparison_group_key: Option<String>,
    pub result: Option<RecordReport>,
    pub difference: Option<String>,
    pub receipt_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resources: Option<FinanceResources>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredRecord {
    pub(super) runtime_sha256: String,
    pub(super) objects: [ObjectIdentity; 2],
    pub(super) report: RecordReport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) resources: Option<FinanceResources>,
}

fn state_label(state: JobState) -> &'static str {
    match state {
        JobState::Queued => "queued",
        JobState::Running => "running",
        JobState::Paused => "paused",
        JobState::Completed => "completed",
        JobState::Failed => "failed",
        JobState::Cancelled => "cancelled",
    }
}

impl RecordReconciliationView {
    fn empty(
        request: &ReconciliationRequest,
        job_id: String,
        state: &'static str,
        retryable: bool,
    ) -> Self {
        Self {
            reconciliation_id: request.reconciliation_id.clone(),
            policy_revision: request.policy_revision,
            job_id,
            state,
            retryable,
            baseline: request.baseline.clone(),
            comparison: request.comparison.clone(),
            comparison_group_key: request.comparison_group_key.clone(),
            result: None,
            difference: None,
            receipt_sha256: None,
            resources: None,
        }
    }
}

impl Gateway {
    fn record_parent_hash(request: &ReconciliationRequest) -> Result<String> {
        Self::request_hash(("record_reconciliation_v1", request))
    }

    pub(super) fn record_job(request: &ReconciliationRequest) -> Result<JobRequest> {
        let id = format!(
            "record-{}",
            Self::request_hash(("record_reconciliation_step_v1", request))?
        );
        Ok(JobRequest {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.baseline.source.clone(),
            job_id: id.clone(),
            idempotency_key: id,
        })
    }

    fn configured_record_runtime(&self) -> Result<&str> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        Ok(if self.spill.is_some() {
            runner.record_spill_runtime_sha256()
        } else {
            runner.record_runtime_sha256()
        })
    }

    pub(super) fn record_request_hash(request: &ReconciliationRequest, runtime: &str) -> Result<String> {
        if !opaque_digest(runtime) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((RECEIPT, request, runtime))
    }

    fn prepare_record<'a>(
        &self,
        state: &mut State,
        token: &str,
        request: &'a ReconciliationRequest,
        operation: Action,
    ) -> Result<ReconciliationGuard<'a>> {
        let guard = self.prepare_reconciliation(state, token, request, operation)?;
        validate_pair(
            &guard.operands[0].metric.definition,
            &guard.operands[1].metric.definition,
            &request.period,
            request.comparison_group_key.as_deref(),
        )
        .map_err(runner_failure)?;
        Ok(guard)
    }

    fn record_heartbeat(
        &self,
        guard: &ReconciliationGuard<'_>,
        job_id: &str,
        lease: &mut Lease,
    ) -> Result<()> {
        self.heartbeat(&guard.parent, job_id, lease)?;
        let mut state = self.state()?;
        guard.check(self, &mut state, None)
    }

    fn read_record(
        &self,
        guard: &ReconciliationGuard<'_>,
        expected: &JobRequest,
        job: Job,
    ) -> Result<RecordReconciliationView> {
        let request = guard.request;
        if job.id != expected.job_id
            || job.idempotency_key != expected.idempotency_key
            || job.policy_revision != request.policy_revision
        {
            return Err(GatewayError::Conflict);
        }
        let mut view = RecordReconciliationView::empty(
            request,
            job.id.clone(),
            state_label(job.state),
            job.retryable,
        );
        if job.state != JobState::Completed {
            if job.receipt.is_some() {
                return Err(GatewayError::SourceChanged);
            }
            // Unfinished jobs retain the runtime binding under which they
            // were submitted. A new runtime requires a fresh plan ID.
            if job.request_sha256
                != Self::record_request_hash(request, self.configured_record_runtime()?)?
            {
                return Err(GatewayError::Conflict);
            }
            return Ok(view);
        }
        let receipt = job.receipt.ok_or(GatewayError::SourceChanged)?;
        if receipt.reference != RECEIPT {
            return Err(GatewayError::Conflict);
        }
        let stored: StoredRecord = serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
            .map_err(|_| GatewayError::SourceChanged)?;
        if job.request_sha256 != Self::record_request_hash(request, &stored.runtime_sha256)?
            || stored.objects[0] != guard.operands[0].object
            || stored.objects[1] != guard.operands[1].object
        {
            return Err(GatewayError::SourceChanged);
        }
        stored
            .report
            .validate(
                &guard.operands[0].metric.definition,
                &guard.operands[1].metric.definition,
                &request.period,
                request.comparison_group_key.as_deref(),
            )
            .map_err(runner_failure)?;
        if let Some(resources) = &stored.resources {
            resources.validate()?;
        }
        view.difference = difference(
            stored.report.comparison.sum.as_deref(),
            stored.report.baseline.sum.as_deref(),
        )?;
        view.result = Some(stored.report);
        view.receipt_sha256 = Some(receipt.sha256);
        view.resources = stored.resources;
        Ok(view)
    }

    pub fn run_record_reconciliation(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<RecordReconciliationView> {
        let expected = Self::record_job(request)?;
        let (guard, start) = {
            let mut state = self.state()?;
            let guard = self.prepare_record(&mut state, token, request, Action::SubmitJob)?;
            state.audit.bind_investigation(
                &guard.parent,
                &request.reconciliation_id,
                &Self::record_parent_hash(request)?,
                false,
            )?;
            guard.check(self, &mut state, None)?;
            if let Some(previous) = state
                .audit
                .find_idempotent(&guard.parent, &expected.idempotency_key)?
            {
                if previous.state == JobState::Completed {
                    let outcome = self
                        .read_record(&guard, &expected, previous)
                        .and_then(|view| {
                            guard.check(self, &mut state, None)?;
                            Ok(view)
                        });
                    return self.job_access(
                        &mut state,
                        &guard.parent,
                        &expected.job_id,
                        Action::SubmitJob,
                        outcome,
                    );
                }
            }
            let hash = Self::record_request_hash(request, self.configured_record_runtime()?)?;
            let start = self.begin_authorized_job(
                &mut state,
                guard.parent.clone(),
                &expected,
                &hash,
                "record-reconciliation-worker",
                QUALITY_MEMORY,
            )?;
            (guard, start)
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let job = match start {
            Start::Existing(_, job) => job,
            Start::Running(ctx, job, mut lease, slot) => {
                let result = (|| {
                    let mut sources = Vec::with_capacity(2);
                    for operand in &guard.operands {
                        let source = &operand.metric.definition.source;
                        let (_, verified) = self.hash_object_control(&source.version, || {
                            self.record_heartbeat(&guard, &job.id, &mut lease)
                        })?;
                        if verified != operand.object {
                            return Err(GatewayError::SourceChanged);
                        }
                        sources.push(self.csv_source(source, &verified)?);
                    }
                    self.record_heartbeat(&guard, &job.id, &mut lease)?;
                    let allocation = self
                        .spill
                        .as_ref()
                        .map(|pool| pool.allocate(ctx.scope(), &job.id, lease.fence()))
                        .transpose()
                        .map_err(|_| GatewayError::Unavailable)?;
                    let report = runner.reconcile_records(
                        [&sources[0], &sources[1]],
                        [
                            &guard.operands[0].metric.definition,
                            &guard.operands[1].metric.definition,
                        ],
                        &request.period,
                        request.comparison_group_key.as_deref(),
                        allocation.as_ref(),
                        self.quality_timeout,
                        || self.record_heartbeat(&guard, &job.id, &mut lease),
                    );
                    let cleanup = finish_finance_spill(allocation);
                    let report = report.map_err(|error| match error {
                        RunnerError::Interrupted(error) => error,
                        RunnerError::Failure(failure) => runner_failure(failure),
                    })?;
                    let resources = cleanup?;
                    self.record_heartbeat(&guard, &job.id, &mut lease)?;
                    let receipt = self.persist_receipt(
                        RECEIPT,
                        &StoredRecord {
                            runtime_sha256: self.configured_record_runtime()?.into(),
                            objects: guard
                                .operands
                                .each_ref()
                                .map(|operand| operand.object.clone()),
                            report,
                            resources,
                        },
                    )?;
                    self.record_heartbeat(&guard, &job.id, &mut lease)?;
                    Ok(receipt)
                })();
                self.finish_job_guarded(&ctx, &lease, slot, result, |db| guard.completion(db))?
            }
        };
        let mut state = self.state()?;
        let outcome = (|| {
            guard.check(self, &mut state, None)?;
            let view = self.read_record(&guard, &expected, job)?;
            guard.check(self, &mut state, None)?;
            Ok(view)
        })();
        self.job_access(
            &mut state,
            &guard.parent,
            &expected.job_id,
            Action::SubmitJob,
            outcome,
        )
    }

    pub fn record_reconciliation_status(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<RecordReconciliationView> {
        let expected = Self::record_job(request)?;
        let mut state = self.state()?;
        let parent = self.reconciliation_parent(&mut state, token, request, Action::InspectJob)?;
        let cancelled = state.audit.investigation_cancelled(
            &parent,
            &request.reconciliation_id,
            &Self::record_parent_hash(request)?,
        )?;
        let job = match state.audit.get(&parent, &expected.job_id) {
            Ok(job) => Some(job),
            Err(StoreError::NotFound) => None,
            Err(error) => return Err(error.into()),
        };
        let outcome = (|| {
            if cancelled != Some(false)
                || !job
                    .as_ref()
                    .is_some_and(|job| job.state == JobState::Completed)
            {
                let label = if cancelled == Some(true) {
                    "cancelled"
                } else if cancelled.is_none() {
                    "not_started"
                } else if let Some(job) = &job {
                    state_label(job.state)
                } else {
                    "incomplete"
                };
                return Ok(RecordReconciliationView::empty(
                    request,
                    expected.job_id.clone(),
                    label,
                    cancelled == Some(false) && job.is_some_and(|job| job.retryable),
                ));
            }
            let guard = self.prepare_record(&mut state, token, request, Action::InspectJob)?;
            guard.check(self, &mut state, None)?;
            let view = self.read_record(&guard, &expected, job.ok_or(GatewayError::Conflict)?)?;
            guard.check(self, &mut state, None)?;
            Ok(view)
        })();
        self.job_access(
            &mut state,
            &parent,
            &expected.job_id,
            Action::InspectJob,
            outcome,
        )
    }

    pub fn cancel_record_reconciliation(
        &self,
        token: &str,
        request: &ReconciliationRequest,
    ) -> Result<RecordReconciliationView> {
        let expected = Self::record_job(request)?;
        let mut state = self.state()?;
        let parent = self.reconciliation_parent(&mut state, token, request, Action::CancelJob)?;
        state.audit.bind_investigation(
            &parent,
            &request.reconciliation_id,
            &Self::record_parent_hash(request)?,
            true,
        )?;
        match state.audit.get(&parent, &expected.job_id) {
            Ok(job)
                if matches!(
                    job.state,
                    JobState::Queued | JobState::Running | JobState::Paused
                ) || (job.state == JobState::Failed && job.retryable) =>
            {
                state.audit.cancel(&parent, &job.id, now_ms()?)?;
            }
            Ok(_) | Err(StoreError::NotFound) => {}
            Err(error) => return Err(error.into()),
        }
        self.job_access(
            &mut state,
            &parent,
            &expected.job_id,
            Action::CancelJob,
            Ok(RecordReconciliationView::empty(
                request,
                expected.job_id.clone(),
                "cancelled",
                false,
            )),
        )
    }
}
