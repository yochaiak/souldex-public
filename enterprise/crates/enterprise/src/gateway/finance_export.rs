//! Deterministic, editable finance reports released through independent approval.
use super::{
    finance::{runner_failure, StoredFinance, FINANCE_RECEIPT},
    governance::GovernedTarget,
    *,
};
use crate::{
    approvals::{ApprovalRecord, ConsumptionReceipt, ProposedOperation},
    audit::{context_live, verify_approval_job_in_transaction, wall_ms},
    finance_runner::FinanceReport,
    metrics::{
        verify_artifact_metric_in_transaction, CurrencyScale, MetricDefinition, MetricVersion,
    },
};

const ARTIFACT_KIND: &str = "finance-report-export-v1";
const CSV_NAME: &str = "finance-report.csv";
const EVIDENCE_NAME: &str = "finance-evidence.json";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinanceExportRequest {
    pub lookup: FinanceLookup,
    pub approval_key: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FinanceEvidence {
    kind: String,
    lookup: FinanceLookup,
    owner: String,
    policy_revision: u64,
    finance_receipt_sha256: String,
    runtime_sha256: String,
    definition_sha256: String,
    metric_definition: MetricDefinition,
    report: FinanceReport,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ExportFile {
    pub(super) filename: String,
    pub(super) media_type: String,
    pub(super) sha256: String,
    pub(super) content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct FinanceArtifact {
    kind: String,
    files: [ExportFile; 2],
}

#[derive(Debug, Serialize)]
pub(super) struct FileManifest {
    filename: String,
    media_type: String,
    sha256: String,
    bytes: usize,
}

#[derive(Debug, Serialize)]
pub struct FinanceExportProposal {
    pub approval: ApprovalRecord,
    files: [FileManifest; 2],
    pub finance_receipt_sha256: String,
}

#[derive(Debug, Serialize)]
pub struct FinanceExportReview {
    pub approval: ApprovalRecord,
    /// The exact UTF-8 JSON whose digest is the approved artifact identity.
    pub artifact_json: String,
}

#[derive(Debug, Serialize)]
pub struct FinanceExportRelease {
    pub artifact_json: String,
    pub consumption: ConsumptionReceipt,
}

struct CheckedArtifact {
    evidence: FinanceEvidence,
    metric: MetricVersion,
    artifact: FinanceArtifact,
    artifact_json: String,
    object: ObjectIdentity,
}

fn bytes_digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// Both columns are quoted using RFC 4180 escaping. Every variable value
// starts with an explicit textual type prefix, even a negative amount,
// preventing a spreadsheet from evaluating a formula or rounding a decimal.
pub(super) fn csv_cell(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn finance_csv(evidence: &FinanceEvidence) -> String {
    let r = &evidence.report;
    let lookup = &evidence.lookup;
    let scale = match r.scale {
        CurrencyScale::Major => "major",
        CurrencyScale::Minor => "minor",
        CurrencyScale::Thousands => "thousands",
        CurrencyScale::Millions => "millions",
    };
    let rows = [
        (
            "metric_name",
            format!("text:{}", evidence.metric_definition.name),
        ),
        ("metric_id", format!("text:{}", lookup.metric_id)),
        (
            "metric_version",
            format!("integer:{}", lookup.metric_version),
        ),
        ("source_id", format!("text:{}", lookup.source.id)),
        (
            "source_version",
            format!("sha256:{}", lookup.source.version),
        ),
        (
            "source_acl_revision",
            format!("integer:{}", lookup.source.acl_revision),
        ),
        (
            "policy_revision",
            format!("integer:{}", evidence.policy_revision),
        ),
        ("period", format!("text:{}", r.period)),
        ("currency", format!("text:{}", r.currency)),
        ("source_units", format!("text:{scale}")),
        (
            "sum",
            r.sum
                .as_ref()
                .map_or_else(|| "null:no_matches".into(), |sum| format!("decimal:{sum}")),
        ),
        ("total_records", format!("integer:{}", r.total)),
        ("distinct_keys", format!("integer:{}", r.distinct_keys)),
        ("matched_records", format!("integer:{}", r.matched)),
        ("excluded_records", format!("integer:{}", r.excluded)),
        ("present_amounts", format!("integer:{}", r.present)),
        ("missing_amounts", format!("integer:{}", r.missing)),
        (
            "definition_sha256",
            format!("sha256:{}", evidence.definition_sha256),
        ),
        (
            "finance_receipt_sha256",
            format!("sha256:{}", evidence.finance_receipt_sha256),
        ),
        (
            "runtime_sha256",
            format!("sha256:{}", evidence.runtime_sha256),
        ),
    ];
    let mut csv = String::from("\"field\",\"exact_value\"\r\n");
    for (field, value) in rows {
        csv.push_str(&csv_cell(field));
        csv.push(',');
        csv.push_str(&csv_cell(&value));
        csv.push_str("\r\n");
    }
    csv
}

impl ExportFile {
    pub(super) fn new(filename: &str, media_type: &str, content: String) -> Self {
        Self {
            filename: filename.into(),
            media_type: media_type.into(),
            sha256: bytes_digest(content.as_bytes()),
            content,
        }
    }
    pub(super) fn manifest(&self) -> FileManifest {
        FileManifest {
            filename: self.filename.clone(),
            media_type: self.media_type.clone(),
            sha256: self.sha256.clone(),
            bytes: self.content.len(),
        }
    }
}

impl FinanceArtifact {
    fn new(evidence: &FinanceEvidence) -> Result<Self> {
        let json =
            serde_json::to_string_pretty(evidence).map_err(|_| GatewayError::Unavailable)? + "\n";
        Ok(Self {
            kind: ARTIFACT_KIND.into(),
            files: [
                ExportFile::new(CSV_NAME, "text/csv; charset=utf-8", finance_csv(evidence)),
                ExportFile::new(EVIDENCE_NAME, "application/json", json),
            ],
        })
    }
}

impl Gateway {
    pub(super) fn finance_export_destination(scope: &Scope) -> Result<String> {
        Self::request_hash((ARTIFACT_KIND, &scope.tenant, &scope.workspace, &scope.actor))
    }

    fn finance_export_id(scope: &Scope, key: &str) -> Result<String> {
        if key.len() != 32
            || !key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        Self::request_hash(("finance-export-approval-v1", scope, key))
    }

    fn finance_export_receipt(
        &self,
        lookup: &FinanceLookup,
        metric: &MetricVersion,
        digest: &str,
    ) -> Result<StoredFinance> {
        let receipt: StoredFinance = serde_json::from_slice(&self.receipt_bytes(digest)?)
            .map_err(|_| GatewayError::SourceChanged)?;
        Self::finance_request_hash(lookup, metric, &receipt.runtime_sha256)?;
        if receipt.object != self.object_identity(&lookup.source.version)?
            || receipt.metric_id != metric.id
            || receipt.metric_version != metric.version
            || receipt.definition_sha256 != metric.definition_sha256
        {
            return Err(GatewayError::SourceChanged);
        }
        receipt
            .report
            .validate(&metric.definition, &lookup.period)
            .map_err(runner_failure)?;
        if let Some(resources) = &receipt.resources {
            resources.validate()?;
        }
        Ok(receipt)
    }

    fn finance_artifact(
        &self,
        state: &mut State,
        ctx: &ExecutionContext,
        approval: &ApprovalRecord,
        source: &SourceRef,
    ) -> Result<CheckedArtifact> {
        self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        if approval.operation.destination_sha256
            != Self::finance_export_destination(&approval.scope)?
        {
            return Err(GatewayError::Forbidden);
        }
        let artifact_json =
            String::from_utf8(self.receipt_bytes(&approval.operation.artifact_sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        let artifact: FinanceArtifact =
            serde_json::from_str(&artifact_json).map_err(|_| GatewayError::SourceChanged)?;
        let evidence: FinanceEvidence = serde_json::from_str(&artifact.files[1].content)
            .map_err(|_| GatewayError::SourceChanged)?;
        let lookup = &evidence.lookup;
        if evidence.kind != ARTIFACT_KIND
            || evidence.owner != approval.scope.actor
            || lookup.tenant != approval.scope.tenant
            || lookup.workspace != approval.scope.workspace
            || &lookup.source != source
            || evidence.policy_revision != approval.policy_revision
        {
            return Err(GatewayError::SourceChanged);
        }
        let metric =
            state
                .metrics
                .artifact_definition(ctx, &lookup.metric_id, lookup.metric_version)?;
        let receipt =
            self.finance_export_receipt(lookup, &metric, &evidence.finance_receipt_sha256)?;
        if evidence.definition_sha256 != metric.definition_sha256
            || evidence.metric_definition != metric.definition
            || evidence.runtime_sha256 != receipt.runtime_sha256
            || evidence.report != receipt.report
            || artifact != FinanceArtifact::new(&evidence)?
        {
            return Err(GatewayError::SourceChanged);
        }
        let request_hash = Self::finance_request_hash(lookup, &metric, &receipt.runtime_sha256)?;
        state.audit.verify_approval_job(
            ctx,
            &approval.scope,
            &lookup.job_id,
            &request_hash,
            &ArtifactRef {
                reference: FINANCE_RECEIPT.into(),
                sha256: evidence.finance_receipt_sha256.clone(),
            },
        )?;
        state.policy.revalidate(ctx)?;
        Ok(CheckedArtifact {
            evidence,
            metric,
            artifact,
            artifact_json,
            object: receipt.object,
        })
    }

    fn finance_artifact_guard(
        &self,
        db: &rusqlite::Connection,
        ctx: &ExecutionContext,
        checked: &CheckedArtifact,
        owner: &Scope,
    ) -> std::result::Result<(), StoreError> {
        let evidence = &checked.evidence;
        let metric = &checked.metric;
        verify_artifact_metric_in_transaction(
            db,
            ctx,
            &metric.id,
            metric.version,
            &metric.definition,
        )
        .map_err(|_| StoreError::PolicyChanged)?;
        let hash = Self::finance_request_hash(&evidence.lookup, metric, &evidence.runtime_sha256)
            .map_err(|_| StoreError::AuditIntegrity)?;
        verify_approval_job_in_transaction(
            db,
            ctx,
            owner,
            &evidence.lookup.job_id,
            &hash,
            &ArtifactRef {
                reference: FINANCE_RECEIPT.into(),
                sha256: evidence.finance_receipt_sha256.clone(),
            },
        )?;
        if self
            .object_identity(&evidence.lookup.source.version)
            .map_err(|_| StoreError::Conflict)?
            != checked.object
        {
            return Err(StoreError::Conflict);
        }
        Ok(())
    }

    pub fn request_finance_export(
        &self,
        token: &str,
        request: &FinanceExportRequest,
    ) -> Result<FinanceExportProposal> {
        let lookup = &request.lookup;
        self.governed(
            token,
            GovernedTarget {
                tenant: &lookup.tenant,
                workspace: &lookup.workspace,
                source: &lookup.source,
                resource: &request.approval_key,
            },
            Action::Export,
            |state, ctx, principal| {
                let id = Self::finance_export_id(ctx.scope(), &request.approval_key)?;
                self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
                if !(1..=86400).contains(&request.ttl_seconds) {
                    return Err(GatewayError::Invalid);
                }
                let job_ctx = state.policy.authorize(
                    principal,
                    &lookup.tenant,
                    &lookup.workspace,
                    Action::SubmitJob,
                    std::slice::from_ref(&lookup.source),
                )?;
                let metric = state.metrics.execution_definition(
                    &job_ctx,
                    &lookup.metric_id,
                    lookup.metric_version,
                )?;
                let job = state.audit.get(&job_ctx, &lookup.job_id)?;
                let view = self.read_finance(job, lookup, &metric)?;
                let digest = view.receipt_sha256.ok_or(GatewayError::Conflict)?;
                let receipt = self.finance_export_receipt(lookup, &metric, &digest)?;
                if view.result.as_ref() != Some(&receipt.report) {
                    return Err(GatewayError::SourceChanged);
                }
                let evidence = FinanceEvidence {
                    kind: ARTIFACT_KIND.into(),
                    lookup: lookup.clone(),
                    owner: ctx.scope().actor.clone(),
                    policy_revision: ctx.policy_revision(),
                    finance_receipt_sha256: digest,
                    runtime_sha256: receipt.runtime_sha256,
                    definition_sha256: metric.definition_sha256.clone(),
                    metric_definition: metric.definition.clone(),
                    report: receipt.report,
                };
                let artifact = FinanceArtifact::new(&evidence)?;
                let artifact_json =
                    serde_json::to_string(&artifact).map_err(|_| GatewayError::Unavailable)?;
                let checked = CheckedArtifact {
                    evidence,
                    metric,
                    artifact,
                    artifact_json,
                    object: receipt.object,
                };
                let persisted = self.persist_receipt(ARTIFACT_KIND, &checked.artifact)?;
                let operation = ProposedOperation {
                    artifact_sha256: persisted.sha256,
                    destination_sha256: Self::finance_export_destination(ctx.scope())?,
                };
                let approval = match state.approvals.request_guarded(
                    ctx,
                    &id,
                    &operation,
                    request.ttl_seconds,
                    |db| {
                        context_live(db, &job_ctx, wall_ms()?)?;
                        self.finance_artifact_guard(db, ctx, &checked, ctx.scope())
                    },
                ) {
                    Ok(approval) => approval,
                    Err(StoreError::Conflict) => {
                        let approval = state.approvals.inspect(ctx, &id)?;
                        if approval.operation != operation
                            || approval.requested_ttl_seconds != request.ttl_seconds
                        {
                            return Err(GatewayError::Conflict);
                        }
                        approval
                    }
                    Err(error) => return Err(error.into()),
                };
                let current = self.finance_artifact(state, ctx, &approval, &lookup.source)?;
                state.policy.revalidate(&job_ctx)?;
                Ok(FinanceExportProposal {
                    approval,
                    files: current.artifact.files.each_ref().map(ExportFile::manifest),
                    finance_receipt_sha256: current.evidence.finance_receipt_sha256,
                })
            },
        )
    }

    pub fn finance_export_status(
        &self,
        token: &str,
        request: &ApprovalLookup,
    ) -> Result<ApprovalRecord> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.approval_id,
            },
            Action::Export,
            |state, ctx, _| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                self.finance_artifact(state, ctx, &approval, &request.source)?;
                Ok(approval)
            },
        )
    }

    pub fn finance_export_review(
        &self,
        token: &str,
        request: &ApprovalLookup,
    ) -> Result<FinanceExportReview> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.approval_id,
            },
            Action::ApproveOperation,
            |state, ctx, _| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.finance_artifact(state, ctx, &approval, &request.source)?;
                Ok(FinanceExportReview {
                    approval,
                    artifact_json: checked.artifact_json,
                })
            },
        )
    }

    pub fn finance_export_approve(
        &self,
        token: &str,
        request: &ApprovalDecisionRequest,
    ) -> Result<ApprovalRecord> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.approval_id,
            },
            Action::ApproveOperation,
            |state, ctx, _| {
                let prior = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.finance_artifact(state, ctx, &prior, &request.source)?;
                let approval = state.approvals.approve_guarded(
                    ctx,
                    &request.approval_id,
                    &request.action_sha256,
                    |db| self.finance_artifact_guard(db, ctx, &checked, &prior.scope),
                )?;
                self.finance_artifact(state, ctx, &approval, &request.source)?;
                Ok(approval)
            },
        )
    }

    pub fn release_finance_export(
        &self,
        token: &str,
        request: &ApprovalLookup,
    ) -> Result<FinanceExportRelease> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.approval_id,
            },
            Action::Export,
            |state, ctx, _| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.finance_artifact(state, ctx, &approval, &request.source)?;
                let consumption = state.approvals.consume_guarded(
                    ctx,
                    &request.approval_id,
                    &approval.operation,
                    |db| self.finance_artifact_guard(db, ctx, &checked, &approval.scope),
                )?;
                // The recorded consumption and exact file bytes are returned
                // once; any subsequent status returns only approval metadata.
                if checked.object != self.object_identity(&request.source.version)? {
                    return Err(GatewayError::SourceChanged);
                }
                state.metrics.artifact_definition(
                    ctx,
                    &checked.metric.id,
                    checked.metric.version,
                )?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }

    pub fn recover_finance_export(
        &self,
        token: &str,
        request: &ApprovalRecovery,
    ) -> Result<FinanceExportRelease> {
        let lookup = &request.lookup;
        self.governed(
            token,
            GovernedTarget {
                tenant: &lookup.tenant,
                workspace: &lookup.workspace,
                source: &lookup.source,
                resource: &lookup.approval_id,
            },
            Action::Export,
            |state, ctx, _| {
                let approval = state.approvals.inspect(ctx, &lookup.approval_id)?;
                if approval.operation.artifact_sha256 != request.expected_artifact_sha256
                    || approval
                        .consumption
                        .as_ref()
                        .map(|receipt| receipt.receipt_sha256.as_str())
                        != Some(request.expected_consumption_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let checked = self.finance_artifact(state, ctx, &approval, &lookup.source)?;
                let consumption = state.approvals.recover_consumed_guarded(
                    ctx,
                    &lookup.approval_id,
                    &approval.operation,
                    &request.expected_consumption_receipt_sha256,
                    |db| self.finance_artifact_guard(db, ctx, &checked, &approval.scope),
                )?;
                if checked.object != self.object_identity(&lookup.source.version)? {
                    return Err(GatewayError::SourceChanged);
                }
                state.metrics.artifact_definition(
                    ctx,
                    &checked.metric.id,
                    checked.metric.version,
                )?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }
}
