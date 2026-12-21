//! Authenticated, complete bounded text retrieval with durable exact witnesses.
use super::*;
use crate::document_reader::{
    self, DocumentSource, ReaderError, ReaderFailure, SearchReport, MAX_PASSAGES, MAX_SCOPE_BYTES,
    MAX_SOURCES, MAX_SOURCE_BYTES,
};
use std::collections::HashSet;

pub(super) const DOCUMENT_SEARCH_RECEIPT: &str = "document-literal-search-v1";
const MEMORY: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentSearchRequest {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub search_id: String,
    pub documents: Vec<DocumentSource>,
    pub query: String,
    pub limit: usize,
}

#[derive(Debug, Serialize)]
pub struct DocumentSearchView {
    pub search_id: String,
    pub policy_revision: u64,
    pub job_id: String,
    pub state: &'static str,
    pub retryable: bool,
    pub result: Option<SearchReport>,
    pub receipt_sha256: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StoredDocumentSearch {
    pub(super) reader_sha256: String,
    pub(super) objects: Vec<ObjectIdentity>,
    pub(super) report: SearchReport,
}

impl DocumentSearchRequest {
    fn validate(&self) -> Result<()> {
        if self.policy_revision == 0
            || !crate::auth::valid_id(&self.search_id)
            || !(1..=MAX_SOURCES).contains(&self.documents.len())
            || !(1..=MAX_PASSAGES).contains(&self.limit)
            || !document_reader::valid_query(&self.query)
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
        Ok(())
    }
    pub(super) fn job(&self) -> Result<JobRequest> {
        self.validate()?;
        let id = format!(
            "docsearch-{}",
            Gateway::request_hash(("document_search_job_v1", self))?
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
        Gateway::request_hash(("document_search_plan_v1", self))
    }
    fn empty(&self, job_id: String, state: &'static str, retryable: bool) -> DocumentSearchView {
        DocumentSearchView {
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

fn label(state: JobState) -> &'static str {
    match state {
        JobState::Queued => "queued",
        JobState::Running => "running",
        JobState::Paused => "paused",
        JobState::Completed => "completed",
        JobState::Failed => "failed",
        JobState::Cancelled => "cancelled",
    }
}

pub(super) fn reader_failure(error: ReaderFailure) -> GatewayError {
    match error {
        ReaderFailure::Io => GatewayError::SourceChanged,
        ReaderFailure::Invalid | ReaderFailure::Limit => GatewayError::InvalidDocument,
    }
}

impl Gateway {
    fn document_context(
        &self,
        state: &mut State,
        token: &str,
        request: &DocumentSearchRequest,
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

    pub(super) fn document_input_objects(
        &self,
        request: &DocumentSearchRequest,
    ) -> Result<Vec<ObjectIdentity>> {
        let mut objects = Vec::with_capacity(request.documents.len());
        let mut total = 0u64;
        for document in &request.documents {
            let object = self.object_identity(&document.source.version)?;
            total = total
                .checked_add(object.bytes)
                .ok_or(GatewayError::InvalidDocument)?;
            if object.bytes > MAX_SOURCE_BYTES || total > MAX_SCOPE_BYTES {
                return Err(GatewayError::InvalidDocument);
            }
            objects.push(object);
        }
        Ok(objects)
    }

    pub(super) fn document_hash(request: &DocumentSearchRequest, reader: &str) -> Result<String> {
        if !opaque_digest(reader) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((DOCUMENT_SEARCH_RECEIPT, request, reader))
    }

    fn document_parent_live(
        state: &State,
        context: &ExecutionContext,
        request: &DocumentSearchRequest,
    ) -> Result<()> {
        state.policy.revalidate(context)?;
        state
            .audit
            .require_active_investigation(context, &request.search_id)?;
        Ok(())
    }

    fn search_heartbeat(
        &self,
        context: &ExecutionContext,
        request: &DocumentSearchRequest,
        job_id: &str,
        lease: &mut Lease,
        started: Instant,
    ) -> Result<()> {
        if started.elapsed() > self.quality_timeout {
            return Err(GatewayError::Unavailable);
        }
        self.heartbeat(context, job_id, lease)?;
        let state = self.state()?;
        Self::document_parent_live(&state, context, request)
    }

    /// A direct physical-line reread checks the bounded quotations against the
    /// exact source descriptors after the full scan and again on every replay.
    pub(super) fn document_witnesses(
        &self,
        request: &DocumentSearchRequest,
        objects: &[ObjectIdentity],
        report: &SearchReport,
        mut recheck: impl FnMut() -> Result<()>,
    ) -> Result<()> {
        report
            .validate_quota(&request.documents, &request.query, request.limit)
            .map_err(|_| GatewayError::SourceChanged)?;
        if objects.len() != request.documents.len() {
            return Err(GatewayError::SourceChanged);
        }
        for (index, (expected, coverage)) in objects.iter().zip(&report.sources).enumerate() {
            recheck()?;
            let version = &coverage.document.source.version;
            let mut file = self.open_object(version)?;
            if expected.bytes != coverage.bytes || ObjectIdentity::file(&file)? != *expected {
                return Err(GatewayError::SourceChanged);
            }
            for passage in report
                .passages
                .iter()
                .filter(|passage| passage.source_index == index)
            {
                document_reader::verify_witness(&mut file, passage, &request.query, coverage.bytes)
                    .map_err(|_| GatewayError::SourceChanged)?;
                recheck()?;
            }
            if ObjectIdentity::file(&file)? != *expected
                || self.object_identity(version)? != *expected
            {
                return Err(GatewayError::SourceChanged);
            }
        }
        if self.document_input_objects(request)? != objects {
            return Err(GatewayError::SourceChanged);
        }
        recheck()
    }

    fn read_document_search(
        &self,
        state: &mut State,
        context: &ExecutionContext,
        request: &DocumentSearchRequest,
        expected: &JobRequest,
        job: Job,
    ) -> Result<DocumentSearchView> {
        if job.id != expected.job_id
            || job.idempotency_key != expected.idempotency_key
            || job.policy_revision != request.policy_revision
        {
            return Err(GatewayError::Conflict);
        }
        let mut view = request.empty(job.id, label(job.state), job.retryable);
        if job.state != JobState::Completed {
            if job.receipt.is_some()
                || job.request_sha256
                    != Self::document_hash(request, &document_reader::reader_sha256())?
            {
                return Err(GatewayError::Conflict);
            }
            return Ok(view);
        }
        let receipt = job.receipt.ok_or(GatewayError::SourceChanged)?;
        if receipt.reference != DOCUMENT_SEARCH_RECEIPT {
            return Err(GatewayError::Conflict);
        }
        let stored: StoredDocumentSearch =
            serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        if job.request_sha256 != Self::document_hash(request, &stored.reader_sha256)? {
            return Err(GatewayError::SourceChanged);
        }
        Self::document_parent_live(state, context, request)?;
        self.document_witnesses(request, &stored.objects, &stored.report, || {
            Self::document_parent_live(state, context, request)
        })?;
        view.result = Some(stored.report);
        view.receipt_sha256 = Some(receipt.sha256);
        Ok(view)
    }

    pub fn run_document_search(
        &self,
        token: &str,
        request: &DocumentSearchRequest,
    ) -> Result<DocumentSearchView> {
        let expected = request.job()?;
        let (context, objects, start) = {
            let mut state = self.state()?;
            let context =
                self.document_context(&mut state, token, request, &expected, Action::SubmitJob)?;
            let objects = self.document_input_objects(request)?;
            state.audit.bind_investigation(
                &context,
                &request.search_id,
                &request.parent_hash()?,
                false,
            )?;
            Self::document_parent_live(&state, &context, request)?;
            if let Some(previous) = state
                .audit
                .find_idempotent(&context, &expected.idempotency_key)?
            {
                if previous.state == JobState::Completed {
                    let outcome = self
                        .read_document_search(&mut state, &context, request, &expected, previous);
                    return self.job_access(
                        &mut state,
                        &context,
                        &expected.job_id,
                        Action::SubmitJob,
                        outcome,
                    );
                }
            }
            let hash = Self::document_hash(request, &document_reader::reader_sha256())?;
            let start = self.begin_authorized_job(
                &mut state,
                context.clone(),
                &expected,
                &hash,
                "document-search-reader",
                MEMORY,
            )?;
            (context, objects, start)
        };
        let job = match start {
            Start::Existing(_, job) => job,
            Start::Running(ctx, job, mut lease, slot) => {
                let started = Instant::now();
                let result = (|| {
                    let mut sources = Vec::with_capacity(request.documents.len());
                    let mut passages = Vec::with_capacity(request.limit);
                    for (index, (document, expected_object)) in
                        request.documents.iter().zip(&objects).enumerate()
                    {
                        self.search_heartbeat(&ctx, request, &job.id, &mut lease, started)?;
                        let mut file = self.open_object(&document.source.version)?;
                        if ObjectIdentity::file(&file)? != *expected_object {
                            return Err(GatewayError::SourceChanged);
                        }
                        let scan = document_reader::scan(
                            &mut file,
                            document,
                            index,
                            &request.query,
                            request.limit - passages.len(),
                            || self.search_heartbeat(&ctx, request, &job.id, &mut lease, started),
                        )
                        .map_err(|error| match error {
                            ReaderError::Failure(error) => reader_failure(error),
                            ReaderError::Interrupted(error) => error,
                        })?;
                        if scan.sha256 != document.source.version
                            || scan.coverage.bytes != expected_object.bytes
                            || ObjectIdentity::file(&file)? != *expected_object
                            || self.object_identity(&document.source.version)? != *expected_object
                        {
                            return Err(GatewayError::SourceChanged);
                        }
                        sources.push(scan.coverage);
                        passages.extend(scan.passages);
                    }
                    let report = SearchReport::from_scans(&request.query, sources, passages)
                        .map_err(reader_failure)?;
                    self.document_witnesses(request, &objects, &report, || {
                        self.search_heartbeat(&ctx, request, &job.id, &mut lease, started)
                    })?;
                    let receipt = self.persist_receipt(
                        DOCUMENT_SEARCH_RECEIPT,
                        &StoredDocumentSearch {
                            reader_sha256: document_reader::reader_sha256(),
                            objects: objects.clone(),
                            report,
                        },
                    )?;
                    self.search_heartbeat(&ctx, request, &job.id, &mut lease, started)?;
                    if self.document_input_objects(request)? != objects {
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
        Self::document_parent_live(&state, &context, request)?;
        let outcome = self.read_document_search(&mut state, &context, request, &expected, job);
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::SubmitJob,
            outcome,
        )
    }

    pub fn document_search_status(
        &self,
        token: &str,
        request: &DocumentSearchRequest,
    ) -> Result<DocumentSearchView> {
        let expected = request.job()?;
        let mut state = self.state()?;
        let context =
            self.document_context(&mut state, token, request, &expected, Action::InspectJob)?;
        let cancelled = state.audit.investigation_cancelled(
            &context,
            &request.search_id,
            &request.parent_hash()?,
        )?;
        let outcome = if cancelled == Some(true) {
            Ok(request.empty(expected.job_id.clone(), "cancelled", false))
        } else if cancelled.is_none() {
            Ok(request.empty(expected.job_id.clone(), "not_started", false))
        } else {
            match state.audit.get(&context, &expected.job_id) {
                Ok(job) => self.read_document_search(&mut state, &context, request, &expected, job),
                Err(StoreError::NotFound) => {
                    Ok(request.empty(expected.job_id.clone(), "incomplete", false))
                }
                Err(error) => Err(error.into()),
            }
        };
        self.job_access(
            &mut state,
            &context,
            &expected.job_id,
            Action::InspectJob,
            outcome,
        )
    }

    pub fn cancel_document_search(
        &self,
        token: &str,
        request: &DocumentSearchRequest,
    ) -> Result<DocumentSearchView> {
        let expected = request.job()?;
        let mut state = self.state()?;
        let context =
            self.document_context(&mut state, token, request, &expected, Action::CancelJob)?;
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
