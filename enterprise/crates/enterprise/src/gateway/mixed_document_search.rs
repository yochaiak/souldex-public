//! One governed literal search over a mixed UTF-8 and PDF source scope.
use super::*;
use crate::document_reader::{self, DocumentSource, ReaderError, SearchReport};
use crate::pdf_reader::{self, PdfCoverage, PdfDocument, PdfSearchReport, PdfWitness};
use std::collections::HashSet;

pub(super) const MIXED_SEARCH_RECEIPT: &str = "mixed-document-literal-search-v1";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum MixedDocument {
    Text(DocumentSource),
    Pdf(PdfDocument),
}

impl MixedDocument {
    pub(super) fn source(&self) -> &SourceRef {
        match self {
            Self::Text(item) => &item.source,
            Self::Pdf(item) => &item.source,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MixedDocumentSearchRequest {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub search_id: String,
    pub documents: Vec<MixedDocument>,
    pub query: String,
    pub limit: usize,
}

#[derive(Debug, Serialize)]
pub struct MixedDocumentSearchView {
    pub search_id: String,
    pub policy_revision: u64,
    pub job_id: String,
    pub state: &'static str,
    pub retryable: bool,
    pub result: Option<MixedSearchReport>,
    pub receipt_sha256: Option<String>,
}

/// The two native evidence representations retain their original coordinate
/// semantics. Source order and the single quote budget are verified separately.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MixedSearchReport {
    pub query: String,
    pub text: SearchReport,
    pub pdf: PdfSearchReport,
    pub total_bytes: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub complete: bool,
    pub truncated: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredMixedSearch {
    pub(super) reader_sha256: String,
    pub(super) runtime_sha256: String,
    pub(super) objects: Vec<ObjectIdentity>,
    pub(super) report: MixedSearchReport,
}

impl MixedDocumentSearchRequest {
    pub(super) fn job(&self) -> Result<JobRequest> {
        let pdf_count = self
            .documents
            .iter()
            .filter(|d| matches!(d, MixedDocument::Pdf(_)))
            .count();
        if self.policy_revision == 0
            || !crate::auth::valid_id(&self.search_id)
            || !(2..=document_reader::MAX_SOURCES).contains(&self.documents.len())
            || !(1..=pdf_reader::MAX_SOURCES).contains(&pdf_count)
            || pdf_count == self.documents.len()
            || !(1..=document_reader::MAX_PASSAGES).contains(&self.limit)
            || !document_reader::valid_query(&self.query)
        {
            return Err(GatewayError::Invalid);
        }
        let mut ids = HashSet::with_capacity(self.documents.len());
        for source in self.documents.iter().map(MixedDocument::source) {
            source.validate()?;
            if !opaque_digest(&source.version) || !ids.insert(&source.id) {
                return Err(GatewayError::Invalid);
            }
        }
        let id = format!(
            "mixedsearch-{}",
            Gateway::request_hash(("mixed_document_search_job_v1", self))?
        );
        Ok(JobRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.documents[0].source().clone(),
            job_id: id.clone(),
            idempotency_key: id,
        })
    }

    pub(super) fn parent_hash(&self) -> Result<String> {
        Gateway::request_hash(("mixed_document_search_plan_v1", self))
    }

    fn empty(
        &self,
        job_id: String,
        state: &'static str,
        retryable: bool,
    ) -> MixedDocumentSearchView {
        MixedDocumentSearchView {
            search_id: self.search_id.clone(),
            policy_revision: self.policy_revision,
            job_id,
            state,
            retryable,
            result: None,
            receipt_sha256: None,
        }
    }

    fn text_plan(&self, limit: usize) -> DocumentSearchRequest {
        DocumentSearchRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            policy_revision: self.policy_revision,
            search_id: self.search_id.clone(),
            query: self.query.clone(),
            limit,
            documents: self
                .documents
                .iter()
                .filter_map(|d| match d {
                    MixedDocument::Text(item) => Some(item.clone()),
                    _ => None,
                })
                .collect(),
        }
    }

    fn pdf_plan(&self, limit: usize) -> PdfSearchRequest {
        PdfSearchRequest {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            policy_revision: self.policy_revision,
            search_id: self.search_id.clone(),
            query: self.query.clone(),
            limit,
            documents: self
                .documents
                .iter()
                .filter_map(|d| match d {
                    MixedDocument::Pdf(item) => Some(item.clone()),
                    _ => None,
                })
                .collect(),
        }
    }
}

impl MixedSearchReport {
    fn new(query: &str, text: SearchReport, pdf: PdfSearchReport) -> Result<Self> {
        let total_bytes = text
            .total_bytes
            .checked_add(pdf.total_bytes)
            .ok_or(GatewayError::InvalidDocument)?;
        let matching_lines = text
            .matching_lines
            .checked_add(pdf.matching_lines)
            .ok_or(GatewayError::InvalidDocument)?;
        let occurrences = text
            .occurrences
            .checked_add(pdf.occurrences)
            .ok_or(GatewayError::InvalidDocument)?;
        let truncated = matching_lines > (text.passages.len() + pdf.passages.len()) as u64;
        Ok(Self {
            query: query.into(),
            text,
            pdf,
            total_bytes,
            matching_lines,
            occurrences,
            complete: true,
            truncated,
        })
    }

    pub(super) fn validate(&self, request: &MixedDocumentSearchRequest) -> bool {
        let text = request.text_plan(self.text.passages.len());
        let pdf = request.pdf_plan(self.pdf.passages.len());
        let text_valid = if text.limit == 0 {
            self.text
                .validate_quota(&text.documents, &request.query, text.limit)
        } else {
            self.text
                .validate(&text.documents, &request.query, text.limit)
        }
        .is_ok();
        if self.query != request.query
            || !self.complete
            || !text_valid
            || !self
                .pdf
                .validate_quota(&pdf.documents, &request.query, pdf.limit)
            || self.total_bytes > document_reader::MAX_SCOPE_BYTES
            || self.text.total_bytes.checked_add(self.pdf.total_bytes) != Some(self.total_bytes)
            || self
                .text
                .matching_lines
                .checked_add(self.pdf.matching_lines)
                != Some(self.matching_lines)
            || self.text.occurrences.checked_add(self.pdf.occurrences) != Some(self.occurrences)
        {
            return false;
        }
        let mut text_sources = self.text.sources.iter();
        let mut pdf_sources = self.pdf.sources.iter();
        let mut remaining = request.limit;
        for document in &request.documents {
            let (matching, returned) = match document {
                MixedDocument::Text(_) => match text_sources.next() {
                    Some(coverage) => (coverage.matching_lines, coverage.returned_passages),
                    None => return false,
                },
                MixedDocument::Pdf(_) => match pdf_sources.next() {
                    Some(coverage) => (coverage.matching_lines, coverage.returned_passages),
                    None => return false,
                },
            };
            if returned as u64 != matching.min(remaining as u64) {
                return false;
            }
            remaining -= returned;
        }
        let returned = self.text.passages.len() + self.pdf.passages.len();
        text_sources.next().is_none()
            && pdf_sources.next().is_none()
            && returned == request.limit - remaining
            && self.truncated == (self.matching_lines > returned as u64)
    }
}

impl Gateway {
    fn mixed_search_context(
        &self,
        state: &mut State,
        token: &str,
        request: &MixedDocumentSearchRequest,
        job: &JobRequest,
        operation: Action,
    ) -> Result<ExecutionContext> {
        let sources: Vec<_> = request
            .documents
            .iter()
            .map(|d| d.source().clone())
            .collect();
        let context =
            self.authorize_sources(state, token, &JobLookup::from(job), &sources, operation)?;
        if context.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        Ok(context)
    }

    pub(super) fn mixed_search_objects(
        &self,
        request: &MixedDocumentSearchRequest,
    ) -> Result<Vec<ObjectIdentity>> {
        let mut objects = Vec::with_capacity(request.documents.len());
        let (mut text, mut pdf) = (0u64, 0u64);
        for document in &request.documents {
            let object = self.object_identity(&document.source().version)?;
            match document {
                MixedDocument::Text(_) => {
                    text = text
                        .checked_add(object.bytes)
                        .ok_or(GatewayError::InvalidDocument)?;
                    if object.bytes > document_reader::MAX_SOURCE_BYTES
                        || text > document_reader::MAX_SCOPE_BYTES
                    {
                        return Err(GatewayError::InvalidDocument);
                    }
                }
                MixedDocument::Pdf(_) => {
                    pdf = pdf
                        .checked_add(object.bytes)
                        .ok_or(GatewayError::InvalidDocument)?;
                    if object.bytes == 0
                        || object.bytes > pdf_reader::MAX_SOURCE_BYTES
                        || pdf > pdf_reader::MAX_SCOPE_BYTES
                    {
                        return Err(GatewayError::InvalidDocument);
                    }
                }
            }
            if text.checked_add(pdf).ok_or(GatewayError::InvalidDocument)?
                > document_reader::MAX_SCOPE_BYTES
            {
                return Err(GatewayError::InvalidDocument);
            }
            objects.push(object);
        }
        Ok(objects)
    }

    pub(super) fn mixed_search_hash(
        request: &MixedDocumentSearchRequest,
        reader: &str,
        runtime: &str,
    ) -> Result<String> {
        if !opaque_digest(reader) || !opaque_digest(runtime) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((MIXED_SEARCH_RECEIPT, request, reader, runtime))
    }

    fn mixed_search_live(
        state: &State,
        context: &ExecutionContext,
        request: &MixedDocumentSearchRequest,
    ) -> Result<()> {
        state.policy.revalidate(context)?;
        state
            .audit
            .require_active_investigation(context, &request.search_id)?;
        Ok(())
    }

    fn mixed_search_heartbeat(
        &self,
        context: &ExecutionContext,
        request: &MixedDocumentSearchRequest,
        id: &str,
        lease: &mut Lease,
        started: Instant,
    ) -> Result<()> {
        if started.elapsed() > self.quality_timeout {
            return Err(GatewayError::Unavailable);
        }
        self.heartbeat(context, id, lease)?;
        let state = self.state()?;
        Self::mixed_search_live(&state, context, request)
    }

    fn mixed_search_witnesses(
        &self,
        request: &MixedDocumentSearchRequest,
        objects: &[ObjectIdentity],
        report: &MixedSearchReport,
        mut recheck: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        if !report.validate(request) || objects.len() != request.documents.len() {
            return Err(GatewayError::SourceChanged);
        }
        let (mut text_objects, mut pdf_objects) = (Vec::new(), Vec::new());
        for (document, object) in request.documents.iter().zip(objects) {
            match document {
                MixedDocument::Text(_) => text_objects.push(object.clone()),
                MixedDocument::Pdf(_) => pdf_objects.push(object.clone()),
            }
        }
        let text = request.text_plan(report.text.passages.len());
        let pdf = request.pdf_plan(report.pdf.passages.len());
        self.document_witnesses(&text, &text_objects, &report.text, &mut recheck)?;
        self.verify_pdf_witnesses(&pdf, &pdf_objects, &report.pdf, &mut recheck)?;
        if self.mixed_search_objects(request)? != objects {
            return Err(GatewayError::SourceChanged);
        }
        recheck()
    }

    fn read_mixed_search(
        &self,
        request: &MixedDocumentSearchRequest,
        expected: &JobRequest,
        job: &Job,
    ) -> Result<StoredMixedSearch> {
        if job.state != JobState::Completed
            || job.id != expected.job_id
            || job.idempotency_key != expected.idempotency_key
            || job.policy_revision != request.policy_revision
        {
            return Err(GatewayError::Conflict);
        }
        let receipt = job.receipt.as_ref().ok_or(GatewayError::SourceChanged)?;
        if receipt.reference != MIXED_SEARCH_RECEIPT {
            return Err(GatewayError::Conflict);
        }
        let stored: StoredMixedSearch =
            serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        if job.request_sha256
            != Self::mixed_search_hash(request, &stored.reader_sha256, &stored.runtime_sha256)?
            || !stored.report.validate(request)
            || stored.objects != self.mixed_search_objects(request)?
        {
            return Err(GatewayError::SourceChanged);
        }
        Ok(stored)
    }

    fn mixed_search_complete(
        request: &MixedDocumentSearchRequest,
        job: Job,
        stored: StoredMixedSearch,
    ) -> Result<MixedDocumentSearchView> {
        let receipt = job.receipt.ok_or(GatewayError::SourceChanged)?;
        let mut view = request.empty(job.id, "completed", false);
        view.result = Some(stored.report);
        view.receipt_sha256 = Some(receipt.sha256);
        Ok(view)
    }

    fn replay_mixed_search(
        &self,
        context: ExecutionContext,
        request: &MixedDocumentSearchRequest,
        expected: &JobRequest,
        job: Job,
    ) -> Result<MixedDocumentSearchView> {
        let (stored, slot) = {
            let mut state = self.state()?;
            Self::mixed_search_live(&state, &context, request)?;
            self.pdf_runtime()?;
            let stored = self.read_mixed_search(request, expected, &job)?;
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
        let verified =
            self.mixed_search_witnesses(request, &stored.objects, &stored.report, || {
                if started.elapsed() > self.quality_timeout {
                    return Err(GatewayError::Unavailable);
                }
                let state = self.state()?;
                Self::mixed_search_live(&state, &context, request)
            });
        let mut state = self.state()?;
        state
            .admission
            .release(&context.scope().tenant, slot)
            .map_err(|_| GatewayError::Unavailable)?;
        let outcome = verified.and_then(|()| {
            Self::mixed_search_live(&state, &context, request)?;
            Self::mixed_search_complete(request, job, stored)
        });
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::InspectJob,
            outcome,
        )
    }

    pub fn run_mixed_document_search(
        &self,
        token: &str,
        request: &MixedDocumentSearchRequest,
    ) -> Result<MixedDocumentSearchView> {
        let expected = request.job()?;
        let (context, objects, start) = {
            let mut state = self.state()?;
            let context = self.mixed_search_context(
                &mut state,
                token,
                request,
                &expected,
                Action::SubmitJob,
            )?;
            let objects = self.mixed_search_objects(request)?;
            let hash = Self::mixed_search_hash(
                request,
                &document_reader::reader_sha256(),
                self.pdf_runtime()?,
            )?;
            state.audit.bind_investigation(
                &context,
                &request.search_id,
                &request.parent_hash()?,
                false,
            )?;
            Self::mixed_search_live(&state, &context, request)?;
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
                    "mixed-document-search-worker",
                    QUALITY_MEMORY,
                )?,
            };
            (context, objects, start)
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let job = match start {
            Start::Existing(_, job) if job.state == JobState::Completed => {
                return self.replay_mixed_search(context, request, &expected, job)
            }
            Start::Existing(_, job) => {
                let mut state = self.state()?;
                Self::mixed_search_live(&state, &context, request)?;
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(job.id, pdf_search::label(job.state), job.retryable)),
                );
            }
            Start::Running(ctx, job, mut lease, slot) => {
                let started = Instant::now();
                let result = (|| {
                    let mut text_sources = Vec::new();
                    let mut text_passages = Vec::new();
                    let mut pdf_sources = Vec::new();
                    let mut pdf_passages = Vec::new();
                    let mut pages = 0usize;
                    for (document, object) in request.documents.iter().zip(&objects) {
                        self.mixed_search_heartbeat(&ctx, request, &job.id, &mut lease, started)?;
                        let quota = request.limit - text_passages.len() - pdf_passages.len();
                        match document {
                            MixedDocument::Text(document) => {
                                let mut file = self.open_object(&document.source.version)?;
                                if ObjectIdentity::file(&file)? != *object {
                                    return Err(GatewayError::SourceChanged);
                                }
                                let scan = document_reader::scan(
                                    &mut file,
                                    document,
                                    text_sources.len(),
                                    &request.query,
                                    quota,
                                    || {
                                        self.mixed_search_heartbeat(
                                            &ctx, request, &job.id, &mut lease, started,
                                        )
                                    },
                                )
                                .map_err(|error| match error {
                                    ReaderError::Failure(error) => {
                                        document_search::reader_failure(error)
                                    }
                                    ReaderError::Interrupted(error) => error,
                                })?;
                                if scan.sha256 != document.source.version
                                    || scan.coverage.bytes != object.bytes
                                    || scan.passages.len() > quota
                                    || ObjectIdentity::file(&file)? != *object
                                    || self.object_identity(&document.source.version)? != *object
                                {
                                    return Err(GatewayError::SourceChanged);
                                }
                                text_sources.push(scan.coverage);
                                text_passages.extend(scan.passages);
                            }
                            MixedDocument::Pdf(document) => {
                                let (_, verified) =
                                    self.hash_object_control(&document.source.version, || {
                                        self.mixed_search_heartbeat(
                                            &ctx, request, &job.id, &mut lease, started,
                                        )
                                    })?;
                                if verified != *object {
                                    return Err(GatewayError::SourceChanged);
                                }
                                let source = self.pdf_source(&document.source, object)?;
                                let output = runner
                                    .execute_pdf(
                                        &source,
                                        &request.query,
                                        quota,
                                        None,
                                        self.quality_timeout,
                                        || {
                                            self.mixed_search_heartbeat(
                                                &ctx, request, &job.id, &mut lease, started,
                                            )
                                        },
                                    )
                                    .map_err(pdf_search::reader_error)?;
                                let (coverage, hits) = PdfCoverage::from_output(
                                    document.clone(),
                                    object.bytes,
                                    output,
                                )
                                .ok_or(GatewayError::InvalidDocument)?;
                                pages += coverage.page_count;
                                if pages > pdf_reader::MAX_SCOPE_PAGES || hits.len() > quota {
                                    return Err(GatewayError::InvalidDocument);
                                }
                                let source_index = pdf_sources.len();
                                pdf_sources.push(coverage);
                                pdf_passages.extend(hits.into_iter().map(|passage| PdfWitness {
                                    source_index,
                                    passage,
                                }));
                            }
                        }
                    }
                    let text =
                        SearchReport::from_scans(&request.query, text_sources, text_passages)
                            .map_err(document_search::reader_failure)?;
                    let pdf = PdfSearchReport::new(&request.query, pdf_sources, pdf_passages)
                        .ok_or(GatewayError::InvalidDocument)?;
                    let report = MixedSearchReport::new(&request.query, text, pdf)?;
                    if !report.validate(request) {
                        return Err(GatewayError::InvalidDocument);
                    }
                    self.mixed_search_witnesses(request, &objects, &report, || {
                        self.mixed_search_heartbeat(&ctx, request, &job.id, &mut lease, started)
                    })?;
                    let receipt = self.persist_receipt(
                        MIXED_SEARCH_RECEIPT,
                        &StoredMixedSearch {
                            reader_sha256: document_reader::reader_sha256(),
                            runtime_sha256: self.pdf_runtime()?.into(),
                            objects: objects.clone(),
                            report,
                        },
                    )?;
                    self.mixed_search_heartbeat(&ctx, request, &job.id, &mut lease, started)?;
                    if self.mixed_search_objects(request)? != objects {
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
        Self::mixed_search_live(&state, &context, request)?;
        let outcome = self
            .read_mixed_search(request, &expected, &job)
            .and_then(|stored| Self::mixed_search_complete(request, job, stored));
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::SubmitJob,
            outcome,
        )
    }

    pub fn mixed_document_search_status(
        &self,
        token: &str,
        request: &MixedDocumentSearchRequest,
    ) -> Result<MixedDocumentSearchView> {
        let expected = request.job()?;
        let (context, job) = {
            let mut state = self.state()?;
            let context = self.mixed_search_context(
                &mut state,
                token,
                request,
                &expected,
                Action::InspectJob,
            )?;
            let cancelled = state.audit.investigation_cancelled(
                &context,
                &request.search_id,
                &request.parent_hash()?,
            )?;
            if cancelled != Some(false) {
                let state_label = if cancelled == Some(true) {
                    "cancelled"
                } else {
                    "not_started"
                };
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(expected.job_id.clone(), state_label, false)),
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
                if job.receipt.is_some() {
                    return Err(GatewayError::Conflict);
                }
                return self.job_access(
                    &mut state,
                    &context,
                    &expected.job_id,
                    Action::InspectJob,
                    Ok(request.empty(job.id, pdf_search::label(job.state), job.retryable)),
                );
            }
            (context, job)
        };
        self.replay_mixed_search(context, request, &expected, job)
    }

    pub fn cancel_mixed_document_search(
        &self,
        token: &str,
        request: &MixedDocumentSearchRequest,
    ) -> Result<MixedDocumentSearchView> {
        let expected = request.job()?;
        let mut state = self.state()?;
        let context =
            self.mixed_search_context(&mut state, token, request, &expected, Action::CancelJob)?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_reader::TextFormat;
    use crate::pdf_reader::{PageCoverage, PdfFormat};

    #[test]
    fn quota_is_global_in_the_original_mixed_document_order() {
        let text_document = DocumentSource {
            source: SourceRef {
                id: "note".into(),
                version: "a".repeat(64),
                acl_revision: 1,
            },
            format: TextFormat::Text,
        };
        let pdf_document = PdfDocument {
            source: SourceRef {
                id: "circular".into(),
                version: "b".repeat(64),
                acl_revision: 1,
            },
            format: PdfFormat::Pdf,
        };
        let mut request = MixedDocumentSearchRequest {
            tenant: "tenant".into(),
            workspace: "workspace".into(),
            policy_revision: 1,
            search_id: "mixed".into(),
            documents: vec![
                MixedDocument::Text(text_document.clone()),
                MixedDocument::Pdf(pdf_document.clone()),
            ],
            query: "budget".into(),
            limit: 1,
        };
        assert!(request.job().is_ok());
        let scan = document_reader::scan(&b"budget"[..], &text_document, 0, "budget", 1, || {
            Ok::<(), ()>(())
        })
        .unwrap();
        let text = SearchReport::from_scans("budget", vec![scan.coverage], scan.passages).unwrap();
        let pdf = PdfSearchReport::new(
            "budget",
            vec![PdfCoverage {
                document: pdf_document,
                bytes: 100,
                page_count: 1,
                pages: vec![PageCoverage {
                    page: 1,
                    text_sha256: format!("{:x}", Sha256::digest(b"budget")),
                    has_text: true,
                    extracted_bytes: 6,
                    lines: 1,
                    matching_lines: 1,
                    occurrences: 1,
                    returned_passages: 0,
                }],
                extracted_bytes: 6,
                text_pages: 1,
                pages_without_text: 0,
                lines: 1,
                matching_lines: 1,
                occurrences: 1,
                returned_passages: 0,
            }],
            vec![],
        )
        .unwrap();
        let mut report = MixedSearchReport::new("budget", text, pdf).unwrap();
        assert!(report.validate(&request));
        assert!(!report
            .pdf
            .validate(&request.pdf_plan(0).documents, "budget", 0));
        request.documents.reverse();
        assert!(!report.validate(&request));
        request.documents.reverse();
        report.occurrences += 1;
        assert!(!report.validate(&request));
        request.limit = 0;
        assert!(request.job().is_err());
    }
}
