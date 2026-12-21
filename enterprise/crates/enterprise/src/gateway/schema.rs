//! A governed schema inspection maps an immutable source to the detected
//! reader schema. The same authorization and lease protect it as CSV quality.
use super::*;
use crate::schema_runner::CsvSchemaReport;

const SCHEMA_RECEIPT: &str = "schema-csv-v1";

#[derive(Debug, Serialize)]
pub struct SchemaView {
    pub kind: &'static str,
    pub job_id: String,
    pub state: JobState,
    pub policy_revision: u64,
    pub result: Option<CsvSchemaReport>,
    pub receipt_sha256: Option<String>,
    pub retryable: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct StoredSchema {
    runtime_sha256: String,
    object: ObjectIdentity,
    report: CsvSchemaReport,
}

impl Gateway {
    fn schema_hash(&self, source: &SourceRef) -> Result<String> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        Self::schema_request_hash(source, runner.schema_runtime_sha256())
    }

    fn schema_request_hash(source: &SourceRef, runtime_sha256: &str) -> Result<String> {
        if !opaque_digest(runtime_sha256) {
            return Err(GatewayError::SourceChanged);
        }
        Self::request_hash((SCHEMA_RECEIPT, runtime_sha256, source))
    }

    fn read_schema(&self, job: Job, source: &SourceRef) -> Result<SchemaView> {
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (result, receipt_sha256) = if let Some(receipt) = job.receipt {
            if receipt.reference != SCHEMA_RECEIPT {
                return Err(GatewayError::Forbidden);
            }
            if job.state != JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            let stored: StoredSchema =
                serde_json::from_slice(&self.receipt_bytes(&receipt.sha256)?)
                    .map_err(|_| GatewayError::SourceChanged)?;
            if job.request_sha256 != Self::schema_request_hash(source, &stored.runtime_sha256)? {
                return Err(GatewayError::Forbidden);
            }
            if stored.object != self.object_identity(&source.version)?
                || !stored.report.validate(&source.version)
            {
                return Err(GatewayError::SourceChanged);
            }
            (Some(stored.report), Some(receipt.sha256))
        } else {
            if job.state == JobState::Completed {
                return Err(GatewayError::SourceChanged);
            }
            if job.request_sha256 != Self::schema_request_hash(source, runner.schema_runtime_sha256())? {
                return Err(GatewayError::Forbidden);
            }
            (None, None)
        };
        Ok(SchemaView {
            kind: "schema_job",
            job_id: job.id,
            state: job.state,
            policy_revision: job.policy_revision,
            result,
            receipt_sha256,
            retryable: job.retryable,
        })
    }

    pub fn schema_status(&self, token: &str, request: &JobLookup) -> Result<SchemaView> {
        let mut state = self.state()?;
        let ctx = self.authorize(&mut state, token, request, Action::InspectJob)?;
        let outcome = (|| {
            let job = state.audit.get(&ctx, &request.job_id)?;
            let view = self.read_schema(job, &request.source)?;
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

    pub fn schema_csv(&self, token: &str, request: &JobRequest) -> Result<SchemaView> {
        self.schema_csv_for_investigation(token, request, None)
    }

    pub(super) fn schema_csv_for_investigation(
        &self,
        token: &str,
        request: &JobRequest,
        investigation: Option<&InvestigationRequest>,
    ) -> Result<SchemaView> {
        let start = {
            let mut state = self.state()?;
            let ctx = self.authorize(
                &mut state,
                token,
                &JobLookup::from(request),
                Action::SubmitJob,
            )?;
            Self::check_investigation(&state, &ctx, investigation)?;
            if let Some(previous) = state.audit.find_idempotent(&ctx, &request.idempotency_key)? {
                if previous.state == JobState::Completed {
                    let outcome = self.read_schema(previous, &request.source).map_err(|error| {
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
            let hash = self.schema_hash(&request.source)?;
            self.begin_authorized_job(
                &mut state,
                ctx,
                request,
                &hash,
                "schema-worker",
                QUALITY_MEMORY,
            )?
        };
        let runner = self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        let (ctx, job) = match start {
            Start::Existing(ctx, job) => (ctx, job),
            Start::Running(ctx, job, mut lease, slot) => {
                let result = (|| {
                    let (_, object) =
                        self.hash_object(&ctx, &job.id, &mut lease, &request.source.version)?;
                    let source = self.csv_source(&request.source, &object)?;
                    let report = runner
                        .csv_schema(&source, self.quality_timeout, || {
                            self.heartbeat(&ctx, &job.id, &mut lease)
                        })
                        .map_err(|error| match error {
                            RunnerError::Interrupted(error) => error,
                            RunnerError::Failure(
                                RunnerFailure::InvalidSource
                                | RunnerFailure::SourceChanged
                                | RunnerFailure::InvalidOutput
                                | RunnerFailure::Worker(_),
                            ) => GatewayError::SourceChanged,
                            RunnerError::Failure(_) => GatewayError::Unavailable,
                        })?;
                    if !report.validate(&source.version)
                        || object != self.object_identity(&source.version)?
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.heartbeat(&ctx, &job.id, &mut lease)?;
                    let receipt = self.persist_receipt(
                        SCHEMA_RECEIPT,
                        &StoredSchema {
                            runtime_sha256: runner.schema_runtime_sha256().into(),
                            object: object.clone(),
                            report,
                        },
                    )?;
                    if object != self.object_identity(&source.version)? {
                        return Err(GatewayError::SourceChanged);
                    }
                    self.heartbeat(&ctx, &job.id, &mut lease)?;
                    Ok(receipt)
                })();
                let job = self.finish_job(&ctx, &lease, slot, result)?;
                (ctx, job)
            }
        };
        let view = self.read_schema(job, &request.source)?;
        self.state()?.policy.revalidate(&ctx)?;
        Ok(view)
    }
}
