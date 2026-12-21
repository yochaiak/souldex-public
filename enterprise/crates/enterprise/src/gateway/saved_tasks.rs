//! Confirmed, recoverable approved-metric comparison tasks and immutable reports.
use super::{
    finance::{runner_failure, verify_metric_guard},
    finance_batch::{StoredComparison, COMPARISON_RECEIPT},
    *,
};
use crate::{
    finance_runner::{validate_batch_input, FinanceReport},
    metrics::MetricVersion,
    saved_comparison::{SavedSpec, SavedState, SavedTask, SavedTaskPage, SavedTaskSummary, MAX_SAVED_PENDING},
};
use std::sync::Arc;

const REPORT_KIND: &str = "saved-comparison-report-v1";

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedTaskLookup {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub policy_revision: u64,
    pub task_id: String,
}
impl SavedTaskLookup {
    fn from_request(request: &InvestigationRequest) -> Self {
        Self {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            policy_revision: request.policy_revision,
            task_id: request.investigation_id.clone(),
        }
    }
    fn lookup(&self) -> Result<JobLookup> {
        if self.task_id.len() != 32
            || !self
                .task_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || self.policy_revision == 0
        {
            return Err(GatewayError::Invalid);
        }
        Ok(JobLookup {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.source.clone(),
            job_id: self.task_id.clone(),
        })
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedTaskList {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub policy_revision: u64,
    pub after: Option<String>,
    pub limit: u32,
}
#[derive(Serialize)]
pub struct SavedTaskStatus {
    pub task: SavedTaskSummary,
    pub child_state: Option<JobState>,
}
#[derive(Serialize)]
pub struct SavedReportView {
    pub task: SavedTaskSummary,
    pub report_sha256: String,
    pub child_receipt_sha256: String,
    pub investigation: InvestigationView,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredTaskReport {
    kind: String,
    spec_sha256: String,
    owner: Scope,
    request: InvestigationRequest,
    internal_investigation_id: String,
    definition_sha256: String,
    runtime_sha256: String,
    object: ObjectIdentity,
    child_job_id: String,
    child_request_sha256: String,
    child_receipt_sha256: String,
    reports: Vec<FinanceReport>,
}

pub(super) struct PendingComparison {
    scope: Scope,
    id: String,
    generation: u64,
    token: String,
}
struct VerifiedChild {
    job: Job,
    receipt: ArtifactRef,
    stored: StoredComparison,
    views: Vec<FinanceView>,
}
fn compare(request: &InvestigationRequest) -> Result<(&str, u64, &[String])> {
    request.validate()?;
    match &request.plan {
        InvestigationPlan::CompareMetric {
            metric_id,
            metric_version,
            periods,
        } => Ok((metric_id, *metric_version, periods)),
        _ => Err(GatewayError::Invalid),
    }
}
fn task_error(error: GatewayError) -> (SavedState, &'static str) {
    match error {
        GatewayError::Unauthenticated => (SavedState::Interrupted, "authorization_required"),
        GatewayError::Unavailable | GatewayError::Conflict => {
            (SavedState::Interrupted, "worker_unavailable")
        }
        GatewayError::SourceChanged => (SavedState::Failed, "source_unverified"),
        GatewayError::InvalidMetric | GatewayError::SchemaMismatch => {
            (SavedState::Failed, "metric_unverified")
        }
        GatewayError::PolicyStale | GatewayError::Forbidden => {
            (SavedState::Failed, "authority_changed")
        }
        _ => (SavedState::Failed, "invalid_task"),
    }
}
impl Gateway {
    fn task_context(
        &self,
        state: &mut State,
        token: &str,
        lookup: &SavedTaskLookup,
        action: Action,
    ) -> Result<ExecutionContext> {
        let context = self.authorize(state, token, &lookup.lookup()?, action)?;
        if context.policy_revision() != lookup.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        Ok(context)
    }
    fn task_metric(
        state: &mut State,
        context: &ExecutionContext,
        request: &InvestigationRequest,
    ) -> Result<MetricVersion> {
        let (id, version, periods) = compare(request)?;
        let metric = state.metrics.execution_definition(context, id, version)?;
        validate_batch_input(&metric.definition, periods).map_err(runner_failure)?;
        Ok(metric)
    }
    fn checked_task_metric(
        &self,
        state: &mut State,
        context: &ExecutionContext,
        task: &SavedTask,
    ) -> Result<MetricVersion> {
        let metric = Self::task_metric(state, context, &task.spec.request)?;
        if metric.definition_sha256 != task.spec.definition_sha256 {
            return Err(GatewayError::InvalidMetric);
        }
        if self.object_identity(&task.spec.request.source.version)? != task.spec.object {
            return Err(GatewayError::SourceChanged);
        }
        Ok(metric)
    }
    fn queue_task(&self, state: &mut State, task: &SavedTask, token: &str) {
        state.saved_pending.push_back(PendingComparison {
            scope: task.spec.owner.clone(),
            id: task.spec.request.investigation_id.clone(),
            generation: task.generation,
            token: token.into(),
        });
        self.saved_notify.notify_one();
    }
    pub fn submit_saved_task(
        &self,
        token: &str,
        request: &InvestigationRequest,
    ) -> Result<SavedTaskSummary> {
        compare(request)?;
        let lookup = SavedTaskLookup::from_request(request);
        let mut state = self.state()?;
        let context = self.task_context(&mut state, token, &lookup, Action::SubmitTask)?;
        if let Some(current) = state.saved_tasks.submit_replay(&context, request)? {
            return Ok(current.summary());
        }
        if state.saved_pending.len() >= usize::from(MAX_SAVED_PENDING) {
            return Err(GatewayError::Unavailable);
        }
        let metric = Self::task_metric(&mut state, &context, request)?;
        let runtime = self.configured_comparison_runtime()?.to_owned();
        let object = self.object_identity(&request.source.version)?;
        let internal = format!(
            "saved-{}",
            Self::request_hash(("saved-comparison-v1", context.scope(), request))?
        );
        let spec = SavedSpec {
            owner: context.scope().clone(),
            policy_store_id: context.store_id().into(),
            request: request.clone(),
            investigation_id: internal,
            original_key_lease: context.signing_key_lease().map(str::to_owned),
            original_dynamic: context.dynamic_keys(),
            definition_sha256: metric.definition_sha256.clone(),
            runtime_sha256: runtime,
            object,
        };
        let task = state.saved_tasks.insert(&context, spec, |db| {
            verify_metric_guard(db, &context, &metric)
        })?;
        self.queue_task(&mut state, &task, token);
        Ok(task.summary())
    }
    pub fn resume_saved_task(
        &self,
        token: &str,
        request: &SavedTaskLookup,
    ) -> Result<SavedTaskSummary> {
        let mut state = self.state()?;
        let context = self.task_context(&mut state, token, request, Action::ResumeTask)?;
        let task = state.saved_tasks.get(&context, &request.task_id)?;
        if task.state == SavedState::Queued
            || task.state == SavedState::Running
            || task.state == SavedState::Completed
        {
            return Ok(task.summary());
        }
        if task.state != SavedState::Interrupted {
            return Err(GatewayError::Conflict);
        }
        if state.saved_pending.len() >= usize::from(MAX_SAVED_PENDING) {
            return Err(GatewayError::Unavailable);
        }
        let metric = self.checked_task_metric(&mut state, &context, &task)?;
        self.ensure_task_runtime(&mut state, &context, &task, &metric)?;
        let task = state.saved_tasks.transition(
            &task,
            Some(&context),
            SavedState::Queued,
            None,
            None,
            |db| verify_metric_guard(db, &context, &metric),
        )?;
        self.queue_task(&mut state, &task, token);
        Ok(task.summary())
    }
    pub fn list_saved_tasks(&self, token: &str, request: &SavedTaskList) -> Result<SavedTaskPage> {
        if !(1..=100).contains(&request.limit)
            || request.after.as_ref().is_some_and(|id| {
                id.len() != 32
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
        {
            return Err(GatewayError::Invalid);
        }
        let mut state = self.state()?;
        let lookup = JobLookup {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.source.clone(),
            job_id: "saved-comparisons".into(),
        };
        let context = self.authorize(&mut state, token, &lookup, Action::InspectTask)?;
        if context.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        let page = state
            .saved_tasks
            .page(&context, request.after.as_deref(), request.limit)?;
        state.policy.revalidate(&context)?;
        Ok(page)
    }
    pub fn saved_task_status(
        &self,
        token: &str,
        request: &SavedTaskLookup,
    ) -> Result<SavedTaskStatus> {
        let mut state = self.state()?;
        let context = self.task_context(&mut state, token, request, Action::InspectTask)?;
        let task = state.saved_tasks.get(&context, &request.task_id)?;
        let internal = task.spec.internal_request();
        let (_, _, periods) = compare(&internal)?;
        let child = internal.step(periods.len())?;
        let child_state = match state.audit.get(&context, &child.job_id) {
            Ok(job) => Some(job.state),
            Err(StoreError::NotFound) => None,
            Err(error) => return Err(error.into()),
        };
        state.policy.revalidate(&context)?;
        Ok(SavedTaskStatus {
            task: task.summary(),
            child_state,
        })
    }
    pub fn cancel_saved_task(
        &self,
        token: &str,
        request: &SavedTaskLookup,
    ) -> Result<SavedTaskSummary> {
        let mut state = self.state()?;
        let context = self.task_context(&mut state, token, request, Action::CancelTask)?;
        let task = state.saved_tasks.get(&context, &request.task_id)?;
        if task.state == SavedState::Cancelled {
            return Ok(task.summary());
        }
        let task = state.saved_tasks.transition(
            &task,
            Some(&context),
            SavedState::Cancelled,
            Some("user_cancelled"),
            None,
            |_| Ok(()),
        )?;
        state
            .saved_pending
            .retain(|pending| pending.scope != task.spec.owner || pending.id != request.task_id);
        let internal = task.spec.internal_request();
        let (_, _, periods) = compare(&internal)?;
        let hash = Self::request_hash(("investigation_v1", &internal))?;
        state
            .audit
            .bind_investigation(&context, &internal.investigation_id, &hash, true)?;
        let child = internal.step(periods.len())?;
        match state.audit.get(&context, &child.job_id) {
            Ok(job)
                if matches!(
                    job.state,
                    JobState::Queued | JobState::Running | JobState::Paused
                ) || (job.state == JobState::Failed && job.retryable) =>
            {
                state.audit.cancel(&context, &job.id, now_ms()?)?;
            }
            Ok(_) | Err(StoreError::NotFound) => {}
            Err(error) => return Err(error.into()),
        }
        state.policy.revalidate(&context)?;
        Ok(task.summary())
    }
    fn verify_task_child(
        &self,
        state: &mut State,
        context: &ExecutionContext,
        task: &SavedTask,
        metric: &MetricVersion,
    ) -> Result<VerifiedChild> {
        let internal = task.spec.internal_request();
        let (_, _, periods) = compare(&internal)?;
        let expected = internal.step(periods.len())?;
        let job = state.audit.get(context, &expected.job_id)?;
        let receipt = job.receipt.clone().ok_or(GatewayError::Unavailable)?;
        if receipt.reference != COMPARISON_RECEIPT {
            return Err(GatewayError::SourceChanged);
        }
        let views = self.read_comparison(job.clone(), &internal, metric, periods, &expected)?;
        let stored: StoredComparison =
            serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        if stored.runtime_sha256 != task.spec.runtime_sha256
            || stored.object != task.spec.object
            || stored.definition_sha256 != task.spec.definition_sha256
        {
            return Err(GatewayError::SourceChanged);
        }
        Ok(VerifiedChild {
            job,
            receipt,
            stored,
            views,
        })
    }
    fn ensure_task_runtime(
        &self,
        state: &mut State,
        context: &ExecutionContext,
        task: &SavedTask,
        metric: &MetricVersion,
    ) -> Result<()> {
        if self.configured_comparison_runtime()? == task.spec.runtime_sha256 {
            return Ok(());
        }
        self.verify_task_child(state, context, task, metric)
            .map(|_| ())
    }
    fn report_material(task: &SavedTask, child: &VerifiedChild) -> StoredTaskReport {
        StoredTaskReport {
            kind: REPORT_KIND.into(),
            spec_sha256: task.spec_sha256.clone(),
            owner: task.spec.owner.clone(),
            request: task.spec.request.clone(),
            internal_investigation_id: task.spec.investigation_id.clone(),
            definition_sha256: task.spec.definition_sha256.clone(),
            runtime_sha256: task.spec.runtime_sha256.clone(),
            object: task.spec.object.clone(),
            child_job_id: child.job.id.clone(),
            child_request_sha256: child.job.request_sha256.clone(),
            child_receipt_sha256: child.receipt.sha256.clone(),
            reports: child.stored.reports.clone(),
        }
    }
    fn finalize_task_report(&self, token: &str, expected: &SavedTask) -> Result<()> {
        let mut state = self.state()?;
        let lookup = SavedTaskLookup::from_request(&expected.spec.request);
        let context = self.task_context(&mut state, token, &lookup, Action::InspectTask)?;
        let task = state.saved_tasks.get(&context, &lookup.task_id)?;
        if task.state != SavedState::Running || task.generation != expected.generation {
            return Err(GatewayError::Conflict);
        }
        let metric = self.checked_task_metric(&mut state, &context, &task)?;
        let child = self.verify_task_child(&mut state, &context, &task, &metric)?;
        let material = Self::report_material(&task, &child);
        let report = self.persist_receipt(REPORT_KIND, &material)?;
        if self.object_identity(&task.spec.request.source.version)? != task.spec.object {
            return Err(GatewayError::SourceChanged);
        }
        state.saved_tasks.transition(
            &task,
            Some(&context),
            SavedState::Completed,
            None,
            Some(&report.sha256),
            |db| {
                verify_metric_guard(db, &context, &metric)?;
                AuditStore::require_active_investigation_in_transaction(
                    db,
                    &context,
                    &task.spec.investigation_id,
                )?;
                crate::audit::verify_owned_job_in_transaction(
                    db,
                    &context,
                    &child.job.id,
                    &child.job.request_sha256,
                    &child.receipt,
                )
            },
        )?;
        Ok(())
    }
    pub fn saved_task_report(
        &self,
        token: &str,
        request: &SavedTaskLookup,
    ) -> Result<SavedReportView> {
        let mut state = self.state()?;
        let context = self.task_context(&mut state, token, request, Action::InspectTask)?;
        let task = state.saved_tasks.get(&context, &request.task_id)?;
        if task.state != SavedState::Completed {
            return Err(GatewayError::Conflict);
        }
        let digest = task
            .report_sha256
            .clone()
            .ok_or(GatewayError::SourceChanged)?;
        let report: StoredTaskReport = serde_json::from_slice(&self.receipt_bytes(&digest)?)
            .map_err(|_| GatewayError::SourceChanged)?;
        let metric = self.checked_task_metric(&mut state, &context, &task)?;
        let child = self.verify_task_child(&mut state, &context, &task, &metric)?;
        if report != Self::report_material(&task, &child) {
            return Err(GatewayError::SourceChanged);
        }
        let mut investigation = task.spec.request.view("compare_metric");
        investigation.finance = Some(child.views);
        Self::current_metric(&mut state, &context, &metric)?;
        state.saved_tasks.get(&context, &request.task_id)?;
        state.policy.revalidate(&context)?;
        self.job_access(
            &mut state,
            &context,
            &request.task_id,
            Action::InspectTask,
            Ok(SavedReportView {
                task: task.summary(),
                report_sha256: digest,
                child_receipt_sha256: child.receipt.sha256,
                investigation,
            }),
        )
    }
    fn mark_task_error(&self, task: &SavedTask, error: GatewayError, token: &str) {
        if let Ok(mut state) = self.state() {
            // A user-confirmed task may outlast its transient access token.
            // A fresh authenticated resume must still pass the original
            // policy/source/key binding; no credential is stored to renew it.
            let error = if self.verifier.authenticate(token).is_err() {
                GatewayError::Unauthenticated
            } else {
                error
            };
            let (next, reason) = task_error(error);
            let _ = state
                .saved_tasks
                .transition(task, None, next, Some(reason), None, |_| Ok(()));
        }
    }
    fn dispatch_one(&self) -> bool {
        let pending = {
            let Ok(mut state) = self.state() else {
                return false;
            };
            state.saved_pending.pop_front()
        };
        let Some(pending) = pending else {
            return false;
        };
        let task = {
            let Ok(state) = self.state() else {
                return true;
            };
            match state.saved_tasks.pending(&pending.scope, &pending.id) {
                Ok(Some(task))
                    if task.generation == pending.generation
                        && task.state == SavedState::Queued =>
                {
                    task
                }
                _ => return true,
            }
        };
        let claimed = (|| {
            let mut state = self.state()?;
            let lookup = SavedTaskLookup::from_request(&task.spec.request);
            let context =
                self.task_context(&mut state, &pending.token, &lookup, Action::SubmitTask)?;
            let current = state.saved_tasks.get(&context, &lookup.task_id)?;
            if current.generation != task.generation || current.state != SavedState::Queued {
                return Err(GatewayError::Conflict);
            }
            let metric = self.checked_task_metric(&mut state, &context, &current)?;
            self.ensure_task_runtime(&mut state, &context, &current, &metric)?;
            let running = state.saved_tasks.transition(
                &current,
                Some(&context),
                SavedState::Running,
                None,
                None,
                |db| verify_metric_guard(db, &context, &metric),
            )?;
            Ok(running)
        })();
        let running = match claimed {
            Ok(task) => task,
            Err(error) => {
                self.mark_task_error(&task, error, &pending.token);
                return true;
            }
        };
        // A previously completed child is reopened read-only. A live child
        // lease from an interrupted process is allowed to expire before retry.
        let result = (|| {
            let internal = running.spec.internal_request();
            let (_, _, periods) = compare(&internal)?;
            let deadline = Instant::now() + Duration::from_millis((LEASE_MS + 1000) as u64);
            loop {
                let child_state = {
                    let mut state = self.state()?;
                    let lookup = SavedTaskLookup::from_request(&running.spec.request);
                    let ctx =
                        self.task_context(&mut state, &pending.token, &lookup, Action::SubmitTask)?;
                    let current = state.saved_tasks.get(&ctx, &pending.id)?;
                    if current.state != SavedState::Running
                        || current.generation != running.generation
                    {
                        return Err(GatewayError::Conflict);
                    }
                    let child = internal.step(periods.len())?;
                    match state.audit.get(&ctx, &child.job_id) {
                        Ok(job) => Some(job),
                        Err(StoreError::NotFound) => None,
                        Err(error) => return Err(error.into()),
                    }
                };
                if child_state
                    .as_ref()
                    .is_some_and(|job| job.state == JobState::Completed)
                {
                    return self.finalize_task_report(&pending.token, &running);
                }
                if child_state.as_ref().is_some_and(|job| {
                    job.state == JobState::Running
                        && job
                            .lease_until_ms
                            .is_some_and(|until| until > now_ms().unwrap_or(i64::MAX))
                }) {
                    if Instant::now() >= deadline {
                        return Err(GatewayError::Unavailable);
                    }
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
                self.run_investigation(&pending.token, &internal)?;
                return self.finalize_task_report(&pending.token, &running);
            }
        })();
        if let Err(error) = result {
            self.mark_task_error(&running, error, &pending.token);
        }
        true
    }
    pub async fn run_saved_tasks(self: Arc<Self>) {
        loop {
            self.saved_notify.notified().await;
            loop {
                let gateway = Arc::clone(&self);
                if !tokio::task::spawn_blocking(move || gateway.dispatch_one())
                    .await
                    .unwrap_or(false)
                {
                    break;
                }
            }
        }
    }
}
