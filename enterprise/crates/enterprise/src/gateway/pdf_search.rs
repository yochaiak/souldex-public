//! Exact governed PDF text-layer retrieval through the pinned PDF worker.
use super::*;
use crate::pdf_reader::{self, PdfCoverage, PdfDocument, PdfSearchReport, PdfWitness};
use std::collections::HashSet;

pub(super) const PDF_SEARCH_RECEIPT: &str = "pdf-text-layer-search-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfSearchRequest {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub search_id: String,
    pub documents: Vec<PdfDocument>,
    pub query: String,
    pub limit: usize,
}

#[derive(Debug, Serialize)]
pub struct PdfSearchView {
    pub search_id: String,
    pub policy_revision: u64,
    pub job_id: String,
    pub state: &'static str,
    pub retryable: bool,
    pub result: Option<PdfSearchReport>,
    pub receipt_sha256: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredPdfSearch {
    pub(super) runtime_sha256: String,
    pub(super) objects: Vec<ObjectIdentity>,
    pub(super) report: PdfSearchReport,
}

impl PdfSearchRequest {
    pub(super) fn job(&self) -> Result<JobRequest> {
        if self.policy_revision == 0
            || !crate::auth::valid_id(&self.search_id)
            || !(1..=pdf_reader::MAX_SOURCES).contains(&self.documents.len())
            || !(1..=pdf_reader::MAX_PASSAGES).contains(&self.limit)
            || !crate::document_reader::valid_query(&self.query)
        {
            return Err(GatewayError::Invalid);
        }
        let mut ids = HashSet::with_capacity(self.documents.len());
        for document in &self.documents {
            document.source.validate()?;
            if !opaque_digest(&document.source.version) || !ids.insert(&document.source.id) {
                return Err(GatewayError::Invalid);
            }
        }
        let id = format!(
            "pdfsearch-{}",
            Gateway::request_hash(("pdf_search_job_v1", self))?
        );
        Ok(JobRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.documents[0].source.clone(),
            job_id: id.clone(),
            idempotency_key: id,
        })
    }
    pub(super) fn parent_hash(&self) -> Result<String> {
        Gateway::request_hash(("pdf_search_plan_v1", self))
    }
    fn empty(&self, job_id: String, state: &'static str, retryable: bool) -> PdfSearchView {
        PdfSearchView {
            search_id: self.search_id.clone(),
            policy_revision: self.policy_revision,
            job_id,
            state,
            retryable,
            result: None,
            receipt_sha256: None,
        }
    }
}
pub(super) fn label(state: JobState) -> &'static str {
    match state {
        JobState::Queued => "queued",
        JobState::Running => "running",
        JobState::Paused => "paused",
        JobState::Completed => "completed",
        JobState::Failed => "failed",
        JobState::Cancelled => "cancelled",
    }
}
pub(super) fn reader_error(error: RunnerError<GatewayError>) -> GatewayError {
    match error {
        RunnerError::Interrupted(error) => error,
        RunnerError::Failure(RunnerFailure::SourceChanged | RunnerFailure::RuntimeChanged) => {
            GatewayError::SourceChanged
        }
        RunnerError::Failure(
            RunnerFailure::InvalidOutput
            | RunnerFailure::InvalidSource
            | RunnerFailure::InvalidMetric,
        ) => GatewayError::InvalidDocument,
        RunnerError::Failure(_) => GatewayError::Unavailable,
    }
}

impl Gateway {
    fn pdf_context(
        &self,
        state: &mut State,
        token: &str,
        request: &PdfSearchRequest,
        job: &JobRequest,
        operation: Action,
    ) -> Result<ExecutionContext> {
        let sources: Vec<_> = request
            .documents
            .iter()
            .map(|document| document.source.clone())
            .collect();
        let context =
            self.authorize_sources(state, token, &JobLookup::from(job), &sources, operation)?;
        if context.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        Ok(context)
    }
    pub(super) fn pdf_runtime(&self) -> Result<&str> {
        self.runner
            .as_ref()
            .and_then(DataRunner::pdf_runtime_sha256)
            .ok_or(GatewayError::Unavailable)
    }
    pub(super) fn pdf_hash(request: &PdfSearchRequest, runtime: &str) -> Result<String> {
        if !opaque_digest(runtime) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((PDF_SEARCH_RECEIPT, request, runtime))
    }
    pub(super) fn pdf_objects(&self, request: &PdfSearchRequest) -> Result<Vec<ObjectIdentity>> {
        let mut objects = Vec::with_capacity(request.documents.len());
        let mut total = 0u64;
        for document in &request.documents {
            let object = self.object_identity(&document.source.version)?;
            total = total
                .checked_add(object.bytes)
                .ok_or(GatewayError::InvalidDocument)?;
            if object.bytes == 0
                || object.bytes > pdf_reader::MAX_SOURCE_BYTES
                || total > pdf_reader::MAX_SCOPE_BYTES
            {
                return Err(GatewayError::InvalidDocument);
            }
            objects.push(object);
        }
        Ok(objects)
    }
    pub(super) fn pdf_source(&self, source: &SourceRef, expected: &ObjectIdentity) -> Result<QualitySource> {
        let (path, file) = source_objects::resolve(&self.objects, &source.version)?;
        if ObjectIdentity::file(&file)? != *expected {
            return Err(GatewayError::SourceChanged);
        }
        Ok(QualitySource {
            path,
            id: source.id.clone(),
            version: source.version.clone(),
            bytes: expected.bytes,
            format: QualityFormat::Pdf,
            identity: Some(expected.clone()),
        })
    }
    fn pdf_parent_live(
        state: &State,
        context: &ExecutionContext,
        request: &PdfSearchRequest,
    ) -> Result<()> {
        state.policy.revalidate(context)?;
        state
            .audit
            .require_active_investigation(context, &request.search_id)?;
        Ok(())
    }
    fn pdf_heartbeat(
        &self,
        context: &ExecutionContext,
        request: &PdfSearchRequest,
        job_id: &str,
        lease: &mut Lease,
        started: Instant,
    ) -> Result<()> {
        if started.elapsed() > self.quality_timeout {
            return Err(GatewayError::Unavailable);
        }
        self.heartbeat(context, job_id, lease)?;
        let state = self.state()?;
        Self::pdf_parent_live(&state, context, request)
    }
    pub(super) fn verify_pdf_witnesses(
        &self,
        request: &PdfSearchRequest,
        objects: &[ObjectIdentity],
        report: &PdfSearchReport,
        mut recheck: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        if !report.validate_quota(&request.documents, &request.query, request.limit)
            || objects.len() != request.documents.len()
        {
            return Err(GatewayError::SourceChanged);
        }
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        for (index, (document, object)) in request.documents.iter().zip(objects).enumerate() {
            recheck()?;
            if report.sources[index].bytes != object.bytes {
                return Err(GatewayError::SourceChanged);
            }
            let source = self.pdf_source(&document.source, object)?;
            let pages = report.review(index);
            let verified = runner
                .execute_pdf(
                    &source,
                    &request.query,
                    0,
                    Some(&pages),
                    self.quality_timeout,
                    &mut recheck,
                )
                .map_err(reader_error)?;
            if !report.verify_review(index, &verified) {
                return Err(GatewayError::SourceChanged);
            }
        }
        if self.pdf_objects(request)? != objects {
            return Err(GatewayError::SourceChanged);
        }
        recheck()
    }
    fn read_pdf_stored(
        &self,
        request: &PdfSearchRequest,
        expected: &JobRequest,
        job: &Job,
    ) -> Result<StoredPdfSearch> {
        if job.state != JobState::Completed
            || job.id != expected.job_id
            || job.idempotency_key != expected.idempotency_key
            || job.policy_revision != request.policy_revision
        {
            return Err(GatewayError::Conflict);
        }
        let receipt = job.receipt.as_ref().ok_or(GatewayError::SourceChanged)?;
        if receipt.reference != PDF_SEARCH_RECEIPT {
            return Err(GatewayError::Conflict);
        }
        let stored: StoredPdfSearch = serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
            .map_err(|_| GatewayError::SourceChanged)?;
        if job.request_sha256 != Self::pdf_hash(request, &stored.runtime_sha256)?
            || !stored
                .report
                .validate(&request.documents, &request.query, request.limit)
            || stored.objects != self.pdf_objects(request)?
            || stored
                .report
                .sources
                .iter()
                .zip(&stored.objects)
                .any(|(source, object)| source.bytes != object.bytes)
        {
            return Err(GatewayError::SourceChanged);
        }
        Ok(stored)
    }
    fn complete_pdf_view(
        request: &PdfSearchRequest,
        job: Job,
        stored: StoredPdfSearch,
    ) -> Result<PdfSearchView> {
        let receipt = job.receipt.ok_or(GatewayError::SourceChanged)?;
        let mut view = request.empty(job.id, "completed", false);
        view.result = Some(stored.report);
        view.receipt_sha256 = Some(receipt.sha256);
        Ok(view)
    }
    /// Restart/replay uses the original receipt and does not claim a new job.
    /// The isolated page reread still reserves the real worker slot, releases
    /// it on error, and observes cancellation/current grants at every heartbeat.
    fn replay_pdf(
        &self,
        context: ExecutionContext,
        request: &PdfSearchRequest,
        expected: &JobRequest,
        job: Job,
    ) -> Result<PdfSearchView> {
        let (stored, slot) = {
            let mut state = self.state()?;
            Self::pdf_parent_live(&state, &context, request)?;
            self.pdf_runtime()?;
            let stored = self.read_pdf_stored(request, expected, &job)?;
            if state.admission.used().jobs != 0 {
                return Err(GatewayError::Unavailable);
            }
            let tenant = &context.scope().tenant;
            let slot = state
                .admission
                .submit(
                    tenant.clone(),
                    Demand {
                        memory_bytes: QUALITY_MEMORY,
                        cpu_millis: 1000,
                        threads: 1,
                    },
                )
                .map_err(|_| GatewayError::Unavailable)?;
            let Some(permit) = state.admission.next_ready() else {
                state
                    .admission
                    .cancel(tenant, slot)
                    .map_err(|_| GatewayError::Unavailable)?;
                return Err(GatewayError::Unavailable);
            };
            debug_assert_eq!(permit.id, slot);
            (stored, slot)
        };
        let started = Instant::now();
        let verified = self.verify_pdf_witnesses(request, &stored.objects, &stored.report, || {
            if started.elapsed() > self.quality_timeout {
                return Err(GatewayError::Unavailable);
            }
            let state = self.state()?;
            Self::pdf_parent_live(&state, &context, request)
        });
        let mut state = self.state()?;
        state
            .admission
            .release(&context.scope().tenant, slot)
            .map_err(|_| GatewayError::Unavailable)?;
        let outcome = verified.and_then(|()| {
            Self::pdf_parent_live(&state, &context, request)?;
            Self::complete_pdf_view(request, job, stored)
        });
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::InspectJob,
            outcome,
        )
    }
    pub fn run_pdf_search(&self, token: &str, request: &PdfSearchRequest) -> Result<PdfSearchView> {
        let expected = request.job()?;
        let (context, objects, start) = {
            let mut state = self.state()?;
            let context =
                self.pdf_context(&mut state, token, request, &expected, Action::SubmitJob)?;
            let objects = self.pdf_objects(request)?;
            let hash = Self::pdf_hash(request, self.pdf_runtime()?)?;
            state.audit.bind_investigation(
                &context,
                &request.search_id,
                &request.parent_hash()?,
                false,
            )?;
            Self::pdf_parent_live(&state, &context, request)?;
            let previous = state
                .audit
                .find_idempotent(&context, &expected.idempotency_key)?;
            let start = match previous {
                Some(job) if job.state == JobState::Completed => {
                    Start::Existing(context.clone(), job)
                }
                _ => self.begin_authorized_job(
                    &mut state,
                    context.clone(),
                    &expected,
                    &hash,
                    "pdf-text-search-worker",
                    QUALITY_MEMORY,
                )?,
            };
            (context, objects, start)
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let job = match start {
            Start::Existing(_, job) if job.state == JobState::Completed => {
                return self.replay_pdf(context, request, &expected, job)
            }
            Start::Existing(_, job) => {
                let mut state = self.state()?;
                Self::pdf_parent_live(&state, &context, request)?;
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(job.id, label(job.state), job.retryable)),
                )
            }
            Start::Running(ctx, job, mut lease, slot) => {
                let started = Instant::now();
                let result = (|| {
                    let mut sources = Vec::with_capacity(request.documents.len());
                    let mut passages = Vec::with_capacity(request.limit);
                    let mut pages = 0usize;
                    for (index, (document, object)) in
                        request.documents.iter().zip(&objects).enumerate()
                    {
                        let (_, verified) = self
                            .hash_object_control(&document.source.version, || {
                                self.pdf_heartbeat(&ctx, request, &job.id, &mut lease, started)
                            })?;
                        if verified != *object {
                            return Err(GatewayError::SourceChanged);
                        }
                        let source = self.pdf_source(&document.source, object)?;
                        let output = runner
                            .execute_pdf(
                                &source,
                                &request.query,
                                request.limit - passages.len(),
                                None,
                                self.quality_timeout,
                                || self.pdf_heartbeat(&ctx, request, &job.id, &mut lease, started),
                            )
                            .map_err(reader_error)?;
                        let (coverage, hits) =
                            PdfCoverage::from_output(document.clone(), object.bytes, output)
                                .ok_or(GatewayError::InvalidDocument)?;
                        pages += coverage.page_count;
                        if pages > pdf_reader::MAX_SCOPE_PAGES
                            || hits.len() > request.limit - passages.len()
                        {
                            return Err(GatewayError::InvalidDocument);
                        }
                        sources.push(coverage);
                        passages.extend(hits.into_iter().map(|passage| PdfWitness {
                            source_index: index,
                            passage,
                        }));
                    }
                    let report = PdfSearchReport::new(&request.query, sources, passages)
                        .ok_or(GatewayError::InvalidDocument)?;
                    if !report.validate(&request.documents, &request.query, request.limit) {
                        return Err(GatewayError::InvalidDocument);
                    }
                    self.verify_pdf_witnesses(request, &objects, &report, || {
                        self.pdf_heartbeat(&ctx, request, &job.id, &mut lease, started)
                    })?;
                    let receipt = self.persist_receipt(
                        PDF_SEARCH_RECEIPT,
                        &StoredPdfSearch {
                            runtime_sha256: self.pdf_runtime()?.into(),
                            objects: objects.clone(),
                            report,
                        },
                    )?;
                    self.pdf_heartbeat(&ctx, request, &job.id, &mut lease, started)?;
                    if self.pdf_objects(request)? != objects {
                        return Err(GatewayError::SourceChanged);
                    }
                    Ok(receipt)
                })();
                self.finish_job_guarded(&ctx, &lease, slot, result, |db| {
                    AuditStore::require_active_investigation_in_transaction(
                        db,
                        &ctx,
                        &request.search_id,
                    )
                })?
            }
        };
        let mut state = self.state()?;
        Self::pdf_parent_live(&state, &context, request)?;
        let outcome = self
            .read_pdf_stored(request, &expected, &job)
            .and_then(|stored| Self::complete_pdf_view(request, job, stored));
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::SubmitJob,
            outcome,
        )
    }
    pub fn pdf_search_status(
        &self,
        token: &str,
        request: &PdfSearchRequest,
    ) -> Result<PdfSearchView> {
        let expected = request.job()?;
        let (context, job) = {
            let mut state = self.state()?;
            let context =
                self.pdf_context(&mut state, token, request, &expected, Action::InspectJob)?;
            let cancelled = state.audit.investigation_cancelled(
                &context,
                &request.search_id,
                &request.parent_hash()?,
            )?;
            if cancelled != Some(false) {
                let label = if cancelled == Some(true) {
                    "cancelled"
                } else {
                    "not_started"
                };
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(expected.job_id.clone(), label, false)),
                );
            }
            let job = match state.audit.get(&context, &expected.job_id) {
                Ok(job) => job,
                Err(StoreError::NotFound) => {
                    return self.job_access(
                        &mut state,
                        &context,
                        &expected.job_id,
                        Action::InspectJob,
                        Ok(request.empty(expected.job_id.clone(), "incomplete", false)),
                    )
                }
                Err(error) => return Err(error.into()),
            };
            if job.state != JobState::Completed {
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(job.id, label(job.state), job.retryable)),
                );
            }
            (context, job)
        };
        self.replay_pdf(context, request, &expected, job)
    }
    pub fn cancel_pdf_search(
        &self,
        token: &str,
        request: &PdfSearchRequest,
    ) -> Result<PdfSearchView> {
        let expected = request.job()?;
        let mut state = self.state()?;
        let context = self.pdf_context(&mut state, token, request, &expected, Action::CancelJob)?;
        state.audit.bind_investigation(
            &context,
            &request.search_id,
            &request.parent_hash()?,
            true,
        )?;
        match state.audit.get(&context, &expected.job_id) {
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
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::CancelJob,
            Ok(request.empty(expected.job_id.clone(), "cancelled", false)),
        )
    }
}
