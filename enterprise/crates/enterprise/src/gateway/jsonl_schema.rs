//! Governed native JSON Lines schema inspection, separate from CSV inference.
use super::*;
use crate::jsonl_schema::{self, JsonlSchemaReport, ScanError, ScanFailure};

const JSONL_SCHEMA_RECEIPT: &str = "schema-jsonl-v1";

#[derive(Debug, Serialize)]
pub struct JsonlSchemaView {
    pub kind: &'static str,
    pub job_id: String,
    pub state: JobState,
    pub policy_revision: u64,
    pub result: Option<JsonlSchemaReport>,
    pub receipt_sha256: Option<String>,
    pub retryable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonlSchemaReopen {
    pub lookup: JobLookup,
    pub receipt_sha256: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonlSchemaComparisonRequest {
    pub baseline: JsonlSchemaReopen,
    pub comparison: JsonlSchemaReopen,
}

#[derive(Debug, Serialize)]
pub struct JsonlSchemaComparisonView {
    pub policy_revision: u64,
    pub baseline: JsonlSchemaView,
    pub comparison: JsonlSchemaView,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredJsonlSchema {
    reader_sha256: String,
    object: ObjectIdentity,
    report: JsonlSchemaReport,
}

impl Gateway {
    fn jsonl_schema_request_hash(source: &SourceRef, reader: &str) -> Result<String> {
        if !opaque_digest(reader) || !opaque_digest(&source.version) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((JSONL_SCHEMA_RECEIPT, reader, source))
    }

    fn read_jsonl_schema(&self, job: Job, source: &SourceRef) -> Result<JsonlSchemaView> {
        let (result, receipt_sha256) = if let Some(receipt) = job.receipt {
            if receipt.reference != JSONL_SCHEMA_RECEIPT {
                return Err(GatewayError::Forbidden);
            }
            if job.state != JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            let stored: StoredJsonlSchema =
                serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                    .map_err(|_| GatewayError::SourceChanged)?;
            if job.request_sha256 != Self::jsonl_schema_request_hash(source, &stored.reader_sha256)? {
                return Err(GatewayError::Forbidden);
            }
            if stored.object != self.object_identity(&source.version)?
                || !stored.report.validate(&source.version, stored.object.bytes)
            {
                return Err(GatewayError::SourceChanged);
            }
            (Some(stored.report), Some(receipt.sha256))
        } else {
            if job.state == JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            if job.request_sha256 != Self::jsonl_schema_request_hash(source, &jsonl_schema::reader_sha256())? {
                return Err(GatewayError::Forbidden);
            }
            (None, None)
        };
        Ok(JsonlSchemaView {
            kind: "jsonl_schema_job",
            job_id: job.id,
            state: job.state,
            policy_revision: job.policy_revision,
            result,
            receipt_sha256,
            retryable: job.retryable,
        })
    }

    pub fn jsonl_schema_status(&self, token: &str, request: &JobLookup) -> Result<JsonlSchemaView> {
        let mut state = self.state()?;
        let ctx = self.authorize(&mut state, token, request, Action::InspectJob)?;
        let outcome = (|| {
            let job = state.audit.get(&ctx, &request.job_id)?;
            let view = self.read_jsonl_schema(job, &request.source)?;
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

    /// Reopen two independently completed, owner-bound schemas under the same
    /// current policy. This reads existing receipts without starting a job.
    pub fn compare_jsonl_schemas(
        &self,
        token: &str,
        request: &JsonlSchemaComparisonRequest,
    ) -> Result<JsonlSchemaComparisonView> {
        let left = &request.baseline;
        let right = &request.comparison;
        if left.lookup.tenant != right.lookup.tenant
            || left.lookup.workspace != right.lookup.workspace
            || left.lookup.source.id == right.lookup.source.id
            || left.lookup.job_id == right.lookup.job_id
            || !opaque_digest(&left.receipt_sha256)
            || !opaque_digest(&right.receipt_sha256)
        {
            return Err(GatewayError::Invalid);
        }
        let mut state = self.state()?;
        let left_context = self.authorize(&mut state, token, &left.lookup, Action::InspectJob)?;
        let right_context = self.authorize(&mut state, token, &right.lookup, Action::InspectJob)?;
        let reopen = |state: &mut State, context: &ExecutionContext, side: &JsonlSchemaReopen| {
            let outcome = (|| {
                let job = state.audit.get(context, &side.lookup.job_id)?;
                let view = self.read_jsonl_schema(job, &side.lookup.source)?;
                if view.state != JobState::Completed
                    || view.receipt_sha256.as_deref() != Some(side.receipt_sha256.as_str())
                    || view.result.is_none()
                {
                    return Err(GatewayError::Conflict);
                }
                Ok(view)
            })();
            self.job_access(state, context, &side.lookup.job_id, Action::InspectJob, outcome)
        };
        let first_object = self.object_identity(&left.lookup.source.version)?;
        let second_object = self.object_identity(&right.lookup.source.version)?;
        let baseline = reopen(&mut state, &left_context, left)?;
        let comparison = reopen(&mut state, &right_context, right)?;
        if first_object != self.object_identity(&left.lookup.source.version)?
            || second_object != self.object_identity(&right.lookup.source.version)?
        {
            return Err(GatewayError::SourceChanged);
        }
        state.policy.revalidate(&left_context)?;
        state.policy.revalidate(&right_context)?;
        if left_context.policy_revision() != right_context.policy_revision() {
            return Err(GatewayError::PolicyStale);
        }
        Ok(JsonlSchemaComparisonView {
            policy_revision: left_context.policy_revision(),
            baseline,
            comparison,
        })
    }

    pub fn schema_jsonl(&self, token: &str, request: &JobRequest) -> Result<JsonlSchemaView> {
        let reader_sha256 = jsonl_schema::reader_sha256();
        let start = {
            let mut state = self.state()?;
            let ctx = self.authorize(
                &mut state,
                token,
                &JobLookup::from(request),
                Action::SubmitJob,
            )?;
            if let Some(previous) = state.audit.find_idempotent(&ctx, &request.idempotency_key)? {
                if previous.id != request.job_id {
                    return Err(GatewayError::Conflict);
                }
                if previous.state == JobState::Completed {
                    let outcome = self.read_jsonl_schema(previous, &request.source).map_err(|error| {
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
            let hash = Self::jsonl_schema_request_hash(&request.source, &reader_sha256)?;
            self.begin_authorized_job(&mut state, ctx, request, &hash, "jsonl-schema-reader", NATIVE_MEMORY)?
        };
        let (ctx, job) = match start {
            Start::Existing(ctx, job) => (ctx, job),
            Start::Running(ctx, job, mut lease, slot) => {
                let started = Instant::now();
                let mut checked = None;
                let result = (|| {
                    let mut file = self.open_object(&request.source.version)?;
                    let object = ObjectIdentity::file(&file)?;
                    if object.bytes > crate::document_reader::MAX_SOURCE_BYTES {
                        return Err(GatewayError::InvalidDocument);
                    }
                    let report = jsonl_schema::scan(&mut file, || {
                        if started.elapsed() > self.quality_timeout {
                            return Err(GatewayError::Unavailable);
                        }
                        self.heartbeat(&ctx, &job.id, &mut lease)
                    })
                    .map_err(|error| match error {
                        ScanError::Interrupted(error) => error,
                        ScanError::Failure(ScanFailure::Io) => GatewayError::SourceChanged,
                        ScanError::Failure(ScanFailure::Invalid | ScanFailure::Limit) =>
                            GatewayError::InvalidDocument,
                    })?;
                    if !report.validate(&request.source.version, object.bytes)
                        || object != ObjectIdentity::file(&file)?
                        || object != self.object_identity(&request.source.version)?
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                    let receipt = self.persist_receipt(
                        JSONL_SCHEMA_RECEIPT,
                        &StoredJsonlSchema {
                            reader_sha256,
                            object: object.clone(),
                            report,
                        },
                    )?;
                    self.heartbeat(&ctx, &job.id, &mut lease)?;
                    if object != self.object_identity(&request.source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    checked = Some((object, receipt.sha256.clone()));
                    Ok(receipt)
                })();
                let job = self.finish_job_guarded(&ctx, &lease, slot, result, |_| {
                    let (expected, receipt) = checked.ok_or(StoreError::Conflict)?;
                    if self.object_identity(&request.source.version)
                        .map_err(|_| StoreError::Conflict)? != expected
                    {
                        return Err(StoreError::Conflict);
                    }
                    self.receipt_bytes(&receipt).map_err(|_| StoreError::Conflict)?;
                    Ok(())
                })?;
                (ctx, job)
            }
        };
        let view = self.read_jsonl_schema(job, &request.source)?;
        self.state()?.policy.revalidate(&ctx)?;
        Ok(view)
    }
}
