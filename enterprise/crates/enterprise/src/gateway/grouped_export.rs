//! Independently approved editable release of an exact grouped record result.
use super::{
    finance::runner_failure,
    finance_export::{
        csv_cell, ExportFile, FileManifest, FinanceExportRelease, FinanceExportReview,
    },
    reconciliation::difference,
    record_reconciliation::{StoredRecord, RECEIPT},
    *,
};
use crate::{
    approvals::{ApprovalRecord, ProposedOperation},
    audit::{context_live, verify_approval_job_in_transaction, wall_ms},
    identity::Principal,
    metrics::{verify_artifact_metric_in_transaction, MetricDefinition, MetricVersion},
    record_runner::RecordReport,
};

const KIND: &str = "grouped-record-report-export-v1";
const CSV_NAME: &str = "grouped-reconciliation.csv";
const JSON_NAME: &str = "grouped-reconciliation-evidence.json";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedExportRequest {
    pub plan: ReconciliationRequest,
    pub approval_key: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedExportLookup {
    pub tenant: String,
    pub workspace: String,
    pub sources: [SourceRef; 2],
    pub approval_id: String,
    #[serde(default)]
    pub expected_record_receipt_sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedExportDecision {
    pub lookup: GroupedExportLookup,
    pub action_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedExportRecovery {
    pub lookup: GroupedExportLookup,
    pub expected_consumption_receipt_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedExportInbox {
    pub tenant: String,
    pub workspace: String,
    pub sources: [SourceRef; 2],
    pub after: Option<String>,
    pub limit: u32,
}

#[derive(Debug, Serialize)]
pub struct GroupedExportProposal {
    pub approval: ApprovalRecord,
    files: [FileManifest; 2],
    pub record_receipt_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    kind: String,
    plan: ReconciliationRequest,
    owner: String,
    record_receipt_sha256: String,
    runtime_sha256: String,
    definitions: [MetricDefinition; 2],
    report: RecordReport,
    #[serde(deserialize_with = "Option::deserialize")]
    difference: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Artifact {
    kind: String,
    files: [ExportFile; 2],
}

struct Checked {
    evidence: Evidence,
    artifact: Artifact,
    artifact_json: String,
    metrics: [MetricVersion; 2],
    metric_contexts: [ExecutionContext; 2],
    objects: [ObjectIdentity; 2],
}

fn csv_row(csv: &mut String, field: &str, value: &str) {
    csv.push_str(&csv_cell(field));
    csv.push(',');
    csv.push_str(&csv_cell(value));
    csv.push_str("\r\n");
}

// The typed report serializes only exact strings, null sums and nested
// coverage objects. Prefix every value, preserving punctuation and precision
// in spreadsheets, including formula-like approved identifiers.
fn report_rows(csv: &mut String, prefix: &str, value: &serde_json::Value) -> Result<()> {
    match value {
        serde_json::Value::Object(fields) => {
            let mut names = fields.keys().collect::<Vec<_>>();
            names.sort_unstable();
            for field in names {
                let value = &fields[field];
                let next = if prefix.is_empty() {
                    field.clone()
                } else {
                    format!("{prefix}.{field}")
                };
                report_rows(csv, &next, value)?;
            }
        }
        serde_json::Value::String(value) => csv_row(csv, prefix, &format!("text:{value}")),
        serde_json::Value::Null => csv_row(csv, prefix, "null:no_matches"),
        _ => return Err(GatewayError::SourceChanged),
    }
    Ok(())
}

impl Artifact {
    fn new(e: &Evidence) -> Result<Self> {
        let mut csv = String::from("\"field\",\"exact_value\"\r\n");
        for (side, (operand, definition)) in ["baseline", "comparison"].into_iter().zip(
            [&e.plan.baseline, &e.plan.comparison]
                .into_iter()
                .zip(e.definitions.iter()),
        ) {
            for (label, value) in [
                ("metric_name", format!("text:{}", definition.name)),
                ("metric_id", format!("text:{}", operand.metric_id)),
                (
                    "metric_version",
                    format!("integer:{}", operand.metric_version),
                ),
                ("source_id", format!("text:{}", operand.source.id)),
                (
                    "source_version",
                    format!("sha256:{}", operand.source.version),
                ),
                (
                    "source_acl_revision",
                    format!("integer:{}", operand.source.acl_revision),
                ),
                (
                    "definition_sha256",
                    format!("sha256:{}", operand.definition_sha256),
                ),
                (
                    "approved_record_key",
                    format!("text:{}", definition.record_key),
                ),
            ] {
                csv_row(&mut csv, &format!("{side}.{label}"), &value);
            }
        }
        csv_row(&mut csv, "exact_period", &format!("text:{}", e.plan.period));
        csv_row(
            &mut csv,
            "policy_revision",
            &format!("integer:{}", e.plan.policy_revision),
        );
        csv_row(
            &mut csv,
            "record_receipt_sha256",
            &format!("sha256:{}", e.record_receipt_sha256),
        );
        csv_row(
            &mut csv,
            "runtime_sha256",
            &format!("sha256:{}", e.runtime_sha256),
        );
        let difference = e
            .difference
            .as_ref()
            .map_or_else(|| "null:no_matches".into(), |v| format!("decimal:{v}"));
        csv_row(&mut csv, "comparison_minus_baseline", &difference);
        report_rows(
            &mut csv,
            "verified",
            &serde_json::to_value(&e.report).map_err(|_| GatewayError::Unavailable)?,
        )?;
        let json = serde_json::to_string_pretty(e).map_err(|_| GatewayError::Unavailable)? + "\n";
        Ok(Self {
            kind: KIND.into(),
            files: [
                ExportFile::new(CSV_NAME, "text/csv; charset=utf-8", csv),
                ExportFile::new(JSON_NAME, "application/json", json),
            ],
        })
    }
}

impl Gateway {
    fn grouped_export_destination(scope: &Scope, sources: &[SourceRef]) -> Result<String> {
        let ordered = sources
            .iter()
            .map(|source| (&source.id, &source.version, source.acl_revision))
            .collect::<Vec<_>>();
        Self::request_hash((KIND, &scope.tenant, &scope.workspace, &scope.actor, ordered))
    }

    fn grouped_export_id(scope: &Scope, key: &str) -> Result<String> {
        if key.len() != 32
            || !key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        Self::request_hash(("grouped-record-export-approval-v1", scope, key))
    }

    fn grouped_metrics(
        &self,
        state: &mut State,
        principal: &Principal,
        combined: &ExecutionContext,
        plan: &ReconciliationRequest,
    ) -> Result<([MetricVersion; 2], [ExecutionContext; 2])> {
        plan.validate()?;
        if plan.comparison_group_key.is_none()
            || combined.sources() != plan.sources().as_slice()
            || combined.policy_revision() != plan.policy_revision
            || combined.scope().tenant != plan.tenant
            || combined.scope().workspace != plan.workspace
        {
            return Err(GatewayError::Conflict);
        }
        let mut resolve =
            |operand: &ReconciliationOperand| -> Result<(MetricVersion, ExecutionContext)> {
                let ctx = state.policy.authorize(
                    principal,
                    &plan.tenant,
                    &plan.workspace,
                    combined.action(),
                    std::slice::from_ref(&operand.source),
                )?;
                if ctx.scope() != combined.scope()
                    || ctx.policy_revision() != combined.policy_revision()
                {
                    return Err(GatewayError::PolicyStale);
                }
                let metric = state.metrics.artifact_definition(
                    &ctx,
                    &operand.metric_id,
                    operand.metric_version,
                )?;
                if metric.definition_sha256 != operand.definition_sha256
                    || metric.definition.source != operand.source
                {
                    return Err(GatewayError::InvalidMetric);
                }
                Ok((metric, ctx))
            };
        let (left, a) = resolve(&plan.baseline)?;
        let (right, b) = resolve(&plan.comparison)?;
        Ok(([left, right], [a, b]))
    }

    fn grouped_record_receipt(
        &self,
        plan: &ReconciliationRequest,
        metrics: &[MetricVersion; 2],
        digest: &str,
    ) -> Result<StoredRecord> {
        let stored: StoredRecord = serde_json::from_slice(&self.receipt_bytes(digest)?)
            .map_err(|_| GatewayError::SourceChanged)?;
        Self::record_request_hash(plan, &stored.runtime_sha256)?;
        if stored.objects[0] != self.object_identity(&plan.baseline.source.version)?
            || stored.objects[1] != self.object_identity(&plan.comparison.source.version)?
        {
            return Err(GatewayError::SourceChanged);
        }
        stored
            .report
            .validate(
                &metrics[0].definition,
                &metrics[1].definition,
                &plan.period,
                plan.comparison_group_key.as_deref(),
            )
            .map_err(runner_failure)?;
        if let Some(resources) = &stored.resources {
            resources.validate()?;
        }
        Ok(stored)
    }

    fn grouped_export_check(
        &self,
        state: &mut State,
        ctx: &ExecutionContext,
        principal: &Principal,
        approval: &ApprovalRecord,
    ) -> Result<Checked> {
        self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        if approval.operation.destination_sha256
            != Self::grouped_export_destination(&approval.scope, ctx.sources())?
        {
            return Err(GatewayError::Conflict);
        }
        let artifact_json =
            String::from_utf8(self.receipt_bytes(&approval.operation.artifact_sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        let artifact: Artifact =
            serde_json::from_str(&artifact_json).map_err(|_| GatewayError::SourceChanged)?;
        let evidence: Evidence = serde_json::from_str(&artifact.files[1].content)
            .map_err(|_| GatewayError::SourceChanged)?;
        if evidence.kind != KIND
            || evidence.owner != approval.scope.actor
            || evidence.plan.tenant != approval.scope.tenant
            || evidence.plan.workspace != approval.scope.workspace
            || evidence.plan.policy_revision != approval.policy_revision
        {
            return Err(GatewayError::SourceChanged);
        }
        let (metrics, metric_contexts) =
            self.grouped_metrics(state, principal, ctx, &evidence.plan)?;
        let stored =
            self.grouped_record_receipt(&evidence.plan, &metrics, &evidence.record_receipt_sha256)?;
        if evidence.definitions != metrics.each_ref().map(|m| m.definition.clone())
            || evidence.runtime_sha256 != stored.runtime_sha256
            || evidence.report != stored.report
            || evidence.difference
                != difference(
                    stored.report.comparison.sum.as_deref(),
                    stored.report.baseline.sum.as_deref(),
                )?
            || artifact != Artifact::new(&evidence)?
        {
            return Err(GatewayError::SourceChanged);
        }
        let job_id = Self::record_job(&evidence.plan)?.job_id;
        let hash = Self::record_request_hash(&evidence.plan, &stored.runtime_sha256)?;
        state.audit.verify_approval_job(
            ctx,
            &approval.scope,
            &job_id,
            &hash,
            &ArtifactRef {
                reference: RECEIPT.into(),
                sha256: evidence.record_receipt_sha256.clone(),
            },
        )?;
        state.policy.revalidate(ctx)?;
        Ok(Checked {
            evidence,
            artifact,
            artifact_json,
            metrics,
            metric_contexts,
            objects: stored.objects,
        })
    }

    fn grouped_export_guard(
        &self,
        db: &rusqlite::Connection,
        ctx: &ExecutionContext,
        checked: &Checked,
        owner: &Scope,
    ) -> std::result::Result<(), StoreError> {
        for (metric, context) in checked.metrics.iter().zip(&checked.metric_contexts) {
            verify_artifact_metric_in_transaction(
                db,
                context,
                &metric.id,
                metric.version,
                &metric.definition,
            )
            .map_err(|_| StoreError::PolicyChanged)?;
        }
        let e = &checked.evidence;
        let job_id = Self::record_job(&e.plan)
            .map_err(|_| StoreError::AuditIntegrity)?
            .job_id;
        let hash = Self::record_request_hash(&e.plan, &e.runtime_sha256)
            .map_err(|_| StoreError::AuditIntegrity)?;
        verify_approval_job_in_transaction(
            db,
            ctx,
            owner,
            &job_id,
            &hash,
            &ArtifactRef {
                reference: RECEIPT.into(),
                sha256: e.record_receipt_sha256.clone(),
            },
        )?;
        for (source, object) in e.plan.sources().iter().zip(&checked.objects) {
            if self
                .object_identity(&source.version)
                .map_err(|_| StoreError::Conflict)?
                != *object
            {
                return Err(StoreError::Conflict);
            }
        }
        Ok(())
    }

    pub fn request_grouped_export(
        &self,
        token: &str,
        request: &GroupedExportRequest,
    ) -> Result<GroupedExportProposal> {
        let plan = &request.plan;
        self.governed_sources(
            token,
            &plan.tenant,
            &plan.workspace,
            &plan.sources(),
            &request.approval_key,
            Action::Export,
            |state, ctx, principal| {
                self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
                let id = Self::grouped_export_id(ctx.scope(), &request.approval_key)?;
                if !(1..=86400).contains(&request.ttl_seconds) {
                    return Err(GatewayError::Invalid);
                }
                let job_ctx = state.policy.authorize(
                    principal,
                    &plan.tenant,
                    &plan.workspace,
                    Action::SubmitJob,
                    &plan.sources(),
                )?;
                if job_ctx.policy_revision() != ctx.policy_revision() {
                    return Err(GatewayError::PolicyStale);
                }
                let (metrics, metric_contexts) =
                    self.grouped_metrics(state, principal, ctx, plan)?;
                let job_id = Self::record_job(plan)?.job_id;
                let job = state.audit.get(&job_ctx, &job_id)?;
                if job.state != JobState::Completed {
                    return Err(GatewayError::Conflict);
                }
                let original = job.receipt.ok_or(GatewayError::Conflict)?;
                if original.reference != RECEIPT {
                    return Err(GatewayError::Conflict);
                }
                let stored = self.grouped_record_receipt(plan, &metrics, &original.sha256)?;
                let hash = Self::record_request_hash(plan, &stored.runtime_sha256)?;
                state
                    .audit
                    .verify_approval_job(ctx, ctx.scope(), &job_id, &hash, &original)?;
                let evidence = Evidence {
                    kind: KIND.into(),
                    plan: plan.clone(),
                    owner: ctx.scope().actor.clone(),
                    record_receipt_sha256: original.sha256,
                    runtime_sha256: stored.runtime_sha256,
                    definitions: metrics.each_ref().map(|m| m.definition.clone()),
                    difference: difference(
                        stored.report.comparison.sum.as_deref(),
                        stored.report.baseline.sum.as_deref(),
                    )?,
                    report: stored.report,
                };
                let artifact = Artifact::new(&evidence)?;
                let artifact_json =
                    serde_json::to_string(&artifact).map_err(|_| GatewayError::Unavailable)?;
                let checked = Checked {
                    evidence,
                    artifact,
                    artifact_json,
                    metrics,
                    metric_contexts,
                    objects: stored.objects,
                };
                let persisted = self.persist_receipt(KIND, &checked.artifact)?;
                let operation = ProposedOperation {
                    artifact_sha256: persisted.sha256,
                    destination_sha256: Self::grouped_export_destination(
                        ctx.scope(),
                        ctx.sources(),
                    )?,
                };
                let approval = match state.approvals.request_guarded(
                    ctx,
                    &id,
                    &operation,
                    request.ttl_seconds,
                    |db| {
                        context_live(db, &job_ctx, wall_ms()?)?;
                        self.grouped_export_guard(db, ctx, &checked, ctx.scope())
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
                let current = self.grouped_export_check(state, ctx, principal, &approval)?;
                state.policy.revalidate(&job_ctx)?;
                Ok(GroupedExportProposal {
                    approval,
                    files: current.artifact.files.each_ref().map(ExportFile::manifest),
                    record_receipt_sha256: current.evidence.record_receipt_sha256,
                })
            },
        )
    }

    pub fn grouped_export_status(
        &self,
        token: &str,
        request: &GroupedExportLookup,
    ) -> Result<ApprovalRecord> {
        self.governed_sources(
            token,
            &request.tenant,
            &request.workspace,
            &request.sources,
            &request.approval_id,
            Action::Export,
            |state, ctx, principal| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.grouped_export_check(state, ctx, principal, &approval)?;
                if request.expected_record_receipt_sha256.as_deref()
                    != Some(checked.evidence.record_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                Ok(approval)
            },
        )
    }

    pub fn grouped_export_pending(
        &self,
        token: &str,
        request: &GroupedExportInbox,
    ) -> Result<PendingReportApprovalPage> {
        self.governed_sources(
            token,
            &request.tenant,
            &request.workspace,
            &request.sources,
            "grouped-review-inbox",
            Action::ApproveOperation,
            |state, ctx, _| {
                let page =
                    state
                        .approvals
                        .review_pending(ctx, request.after.as_deref(), request.limit)?;
                let mut items = Vec::new();
                for item in page.items {
                    let owner = Scope::new(&request.tenant, &item.requester, &request.workspace)?;
                    if item.destination_sha256
                        == Self::grouped_export_destination(&owner, ctx.sources())?
                    {
                        items.push(PendingReportApproval {
                            item,
                            kind: Some("grouped_export"),
                        });
                    }
                }
                Ok(PendingReportApprovalPage {
                    items,
                    next_after: page.next_after,
                })
            },
        )
    }

    pub fn grouped_export_review(
        &self,
        token: &str,
        request: &GroupedExportLookup,
    ) -> Result<FinanceExportReview> {
        self.governed_sources(
            token,
            &request.tenant,
            &request.workspace,
            &request.sources,
            &request.approval_id,
            Action::ApproveOperation,
            |state, ctx, principal| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.grouped_export_check(state, ctx, principal, &approval)?;
                if request
                    .expected_record_receipt_sha256
                    .as_deref()
                    .is_some_and(|digest| digest != checked.evidence.record_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                Ok(FinanceExportReview {
                    approval,
                    artifact_json: checked.artifact_json,
                })
            },
        )
    }

    pub fn grouped_export_approve(
        &self,
        token: &str,
        request: &GroupedExportDecision,
    ) -> Result<ApprovalRecord> {
        let lookup = &request.lookup;
        self.governed_sources(
            token,
            &lookup.tenant,
            &lookup.workspace,
            &lookup.sources,
            &lookup.approval_id,
            Action::ApproveOperation,
            |state, ctx, principal| {
                let before = state.approvals.inspect(ctx, &lookup.approval_id)?;
                let checked = self.grouped_export_check(state, ctx, principal, &before)?;
                if lookup
                    .expected_record_receipt_sha256
                    .as_deref()
                    .is_some_and(|digest| digest != checked.evidence.record_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let approval = state.approvals.approve_guarded(
                    ctx,
                    &lookup.approval_id,
                    &request.action_sha256,
                    |db| self.grouped_export_guard(db, ctx, &checked, &before.scope),
                )?;
                self.grouped_export_check(state, ctx, principal, &approval)?;
                Ok(approval)
            },
        )
    }

    pub fn release_grouped_export(
        &self,
        token: &str,
        request: &GroupedExportLookup,
    ) -> Result<FinanceExportRelease> {
        self.governed_sources(
            token,
            &request.tenant,
            &request.workspace,
            &request.sources,
            &request.approval_id,
            Action::Export,
            |state, ctx, principal| {
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let checked = self.grouped_export_check(state, ctx, principal, &approval)?;
                if request.expected_record_receipt_sha256.as_deref()
                    != Some(checked.evidence.record_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let consumption = state.approvals.consume_guarded(
                    ctx,
                    &request.approval_id,
                    &approval.operation,
                    |db| self.grouped_export_guard(db, ctx, &checked, &approval.scope),
                )?;
                self.grouped_export_check(state, ctx, principal, &approval)?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }

    /// Re-read the already consumed, unchanged artifact after delivery was
    /// interrupted. The exact owner, current authority and consumed receipt
    /// are required. No second approval consumption or new artifact is made.
    pub fn recover_grouped_export(
        &self,
        token: &str,
        request: &GroupedExportRecovery,
    ) -> Result<FinanceExportRelease> {
        let lookup = &request.lookup;
        self.governed_sources(
            token,
            &lookup.tenant,
            &lookup.workspace,
            &lookup.sources,
            &lookup.approval_id,
            Action::Export,
            |state, ctx, principal| {
                let approval = state.approvals.inspect(ctx, &lookup.approval_id)?;
                if approval
                    .consumption
                    .as_ref()
                    .map(|receipt| receipt.receipt_sha256.as_str())
                    != Some(request.expected_consumption_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let checked = self.grouped_export_check(state, ctx, principal, &approval)?;
                if lookup.expected_record_receipt_sha256.as_deref()
                    != Some(checked.evidence.record_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let consumption = state.approvals.recover_consumed_guarded(
                    ctx,
                    &lookup.approval_id,
                    &approval.operation,
                    &request.expected_consumption_receipt_sha256,
                    |db| self.grouped_export_guard(db, ctx, &checked, &approval.scope),
                )?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }
}
