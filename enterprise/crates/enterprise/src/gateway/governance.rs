//! Source-scoped metric review and a formally approved artifact release.
use super::*;
use crate::{
    approvals::{ApprovalRecord, ConsumptionReceipt, PendingApproval, ProposedOperation},
    identity::Principal,
    metrics::{MetricDefinition, MetricDraftPage, MetricError, MetricVersion},
};

impl From<MetricError> for GatewayError {
    fn from(error: MetricError) -> Self {
        match error {
            MetricError::Invalid => Self::Invalid,
            MetricError::Conflict => Self::Conflict,
            MetricError::Storage => Self::Unavailable,
            MetricError::Denied | MetricError::Stale | MetricError::NotFound => Self::Forbidden,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricProposal {
    pub tenant: String,
    pub workspace: String,
    pub id: String,
    pub expected_version: Option<u64>,
    pub definition: MetricDefinition,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricReview {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub id: String,
    pub version: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricDecision {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub id: String,
    pub version: u64,
    pub definition_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MetricList {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub limit: u32,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewInboxRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub after: Option<String>,
    pub limit: u32,
}

#[derive(Debug, Serialize)]
pub struct MetricRetired {
    pub id: String,
    pub version: u64,
    pub retired: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityExportRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub job_id: String,
    pub header: bool,
    pub fields: Vec<String>,
    /// A stable client-generated 128-bit opaque idempotency key.
    pub approval_key: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalLookup {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub approval_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalRecovery {
    pub lookup: ApprovalLookup,
    pub expected_artifact_sha256: String,
    pub expected_consumption_receipt_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalDecisionRequest {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub approval_id: String,
    pub action_sha256: String,
}

#[derive(Debug, Serialize)]
pub struct ApprovalReview {
    pub approval: ApprovalRecord,
    pub report: QualityReport,
}
#[derive(Debug, Serialize)]
pub struct PendingReportApproval {
    #[serde(flatten)]
    pub item: PendingApproval,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
}
#[derive(Debug, Serialize)]
pub struct PendingReportApprovalPage {
    pub items: Vec<PendingReportApproval>,
    pub next_after: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct QualityRelease {
    pub filename: &'static str,
    pub media_type: &'static str,
    pub report: QualityReport,
    pub consumption: ConsumptionReceipt,
}

/// The caller may select a source or an opaque operation ID, never an actor.
pub(super) struct GovernedTarget<'a> {
    pub(super) tenant: &'a str,
    pub(super) workspace: &'a str,
    pub(super) source: &'a SourceRef,
    pub(super) resource: &'a str,
}

impl Gateway {
    // Every public governance action is authorized against the current source,
    // and the resulting access decision is recorded independently. Mutations
    // also have their own transactionally committed audit records in the store.
    pub(super) fn governed<T>(
        &self,
        token: &str,
        target: GovernedTarget<'_>,
        action: Action,
        apply: impl FnOnce(&mut State, &ExecutionContext, &Principal) -> Result<T>,
    ) -> Result<T> {
        self.governed_sources(token, target.tenant, target.workspace, std::slice::from_ref(target.source), target.resource, action, apply)
    }

    /// The same audited governance boundary also accepts an explicit ordered
    /// source set for an artifact that genuinely depends on multiple sources.
    pub(super) fn governed_sources<T>(
        &self,
        token: &str,
        tenant: &str,
        workspace: &str,
        sources: &[SourceRef],
        resource_id: &str,
        action: Action,
        apply: impl FnOnce(&mut State, &ExecutionContext, &Principal) -> Result<T>,
    ) -> Result<T> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        let scope = Scope::new(tenant, principal.actor(), workspace)?;
        if sources.is_empty() || sources.iter().any(|source| !opaque_digest(&source.version)) || !crate::auth::valid_id(resource_id) {
            return Err(GatewayError::Invalid);
        }
        // Never log human metric names, schema, or the source ID in the access event.
        let resource = Self::request_hash(("governance-v1", resource_id))?;
        let mut state = self.state()?;
        let authorization = state.policy.authorize(
            &principal,
            tenant,
            workspace,
            action,
            sources,
        );
        let result = match &authorization {
            Ok(ctx) => apply(&mut state, ctx, &principal),
            Err(error) => Err((*error).into()),
        };
        state.audit.append_access(
            &scope,
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: authorization
                    .as_ref()
                    .map_or(0, ExecutionContext::policy_revision),
                resource: resource.clone(),
                operation: action,
                correlation: resource,
                allowed: result.is_ok(),
                reason: Some(
                    if result.is_ok() {
                        "governance_access_granted"
                    } else {
                        "governance_access_denied"
                    }
                    .into(),
                ),
            },
        )?;
        if result.is_ok() {
            state
                .policy
                .revalidate(authorization.as_ref().map_err(|e| GatewayError::from(*e))?)?;
        }
        result
    }

    pub fn metric_propose(&self, token: &str, request: &MetricProposal) -> Result<MetricVersion> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.definition.source,
                resource: &request.id,
            },
            Action::SubmitJob,
            |state, ctx, _| {
                Ok(state.metrics.propose(
                    ctx,
                    &request.id,
                    request.expected_version,
                    request.definition.clone(),
                )?)
            },
        )
    }

    pub fn metric_list(&self, token: &str, request: &MetricList) -> Result<Vec<MetricVersion>> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: "metric-catalog",
            },
            Action::Read,
            |state, ctx, _| Ok(state.metrics.list_approved(ctx, request.limit)?),
        )
    }

    pub fn metric_review(&self, token: &str, request: &MetricReview) -> Result<MetricVersion> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.id,
            },
            Action::ApproveMetric,
            |state, ctx, _| {
                Ok(state
                    .metrics
                    .review_definition(ctx, &request.id, request.version)?)
            },
        )
    }

    pub fn metric_review_pending(
        &self,
        token: &str,
        request: &ReviewInboxRequest,
    ) -> Result<MetricDraftPage> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: "metric-review-inbox",
            },
            Action::ApproveMetric,
            |state, ctx, _| {
                Ok(state
                    .metrics
                    .review_pending(ctx, request.after.as_deref(), request.limit)?)
            },
        )
    }

    pub fn metric_owner_pending(
        &self,
        token: &str,
        request: &ReviewInboxRequest,
    ) -> Result<MetricDraftPage> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: "metric-owner-inbox",
            },
            Action::SubmitJob,
            |state, ctx, _| {
                Ok(state
                    .metrics
                    .owner_pending(ctx, request.after.as_deref(), request.limit)?)
            },
        )
    }

    pub fn metric_owner_draft(&self, token: &str, request: &MetricReview) -> Result<MetricVersion> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.id,
            },
            Action::SubmitJob,
            |state, ctx, _| {
                Ok(state
                    .metrics
                    .owner_draft(ctx, &request.id, request.version)?)
            },
        )
    }

    pub fn approval_review_pending(
        &self,
        token: &str,
        request: &ReviewInboxRequest,
    ) -> Result<PendingReportApprovalPage> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: "approval-review-inbox",
            },
            Action::ApproveOperation,
            |state, ctx, _| {
                let page = state.approvals.review_pending(ctx, request.after.as_deref(), request.limit)?;
                let items = page.items.into_iter().map(|item| {
                    let owner = Scope::new(&request.tenant, &item.requester, &request.workspace)?;
                    let kind = if item.destination_sha256 == Self::finance_export_destination(&owner)? {
                        Some("finance_export")
                    } else if item.destination_sha256 == Self::quality_destination(&owner)? {
                        None
                    } else {
                        return Err(GatewayError::SourceChanged);
                    };
                    Ok(PendingReportApproval { item, kind })
                }).collect::<Result<Vec<_>>>()?;
                Ok(PendingReportApprovalPage { items, next_after: page.next_after })
            },
        )
    }

    pub fn metric_approve(&self, token: &str, request: &MetricDecision) -> Result<MetricVersion> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.id,
            },
            Action::ApproveMetric,
            |state, ctx, _| {
                Ok(state.metrics.approve(
                    ctx,
                    &request.id,
                    request.version,
                    &request.definition_sha256,
                )?)
            },
        )
    }

    pub fn metric_retire(&self, token: &str, request: &MetricReview) -> Result<MetricRetired> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.id,
            },
            Action::ApproveMetric,
            |state, ctx, _| {
                state.metrics.retire(ctx, &request.id, request.version)?;
                Ok(MetricRetired {
                    id: request.id.clone(),
                    version: request.version,
                    retired: true,
                })
            },
        )
    }

    pub(super) fn quality_destination(scope: &Scope) -> Result<String> {
        Self::request_hash((
            "quality-report-release-v1",
            &scope.tenant,
            &scope.workspace,
            &scope.actor,
        ))
    }

    fn approval_id(ctx: &ExecutionContext, key: &str) -> Result<String> {
        if key.len() != 32
            || !key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        Self::request_hash(("quality-approval-id-v1", ctx.scope(), key))
    }

    // An approval can only release the precise verified quality receipt and
    // registered source used when it was requested. The reviewer sees the
    // report, never the internal file path, source inode, or stored wrapper.
    fn approval_report(
        &self,
        record: &ApprovalRecord,
        source: &SourceRef,
    ) -> Result<StoredQuality> {
        if record.operation.destination_sha256 != Self::quality_destination(&record.scope)? {
            return Err(GatewayError::Forbidden);
        }
        let bytes = self.receipt_bytes(&record.operation.artifact_sha256)?;
        let stored: StoredQuality =
            serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
        self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
        if !opaque_digest(&stored.runtime_sha256)
            || stored.object != self.object_identity(&source.version)?
        {
            return Err(GatewayError::SourceChanged);
        }
        stored
            .report
            .validate(&source.version)
            .map_err(|_| GatewayError::SourceChanged)?;
        Ok(stored)
    }

    pub fn request_quality_export(
        &self,
        token: &str,
        request: &QualityExportRequest,
    ) -> Result<ApprovalReview> {
        self.governed(
            token,
            GovernedTarget {
                tenant: &request.tenant,
                workspace: &request.workspace,
                source: &request.source,
                resource: &request.approval_key,
            },
            Action::Export,
            |state, ctx, principal| {
                let id = Self::approval_id(ctx, &request.approval_key)?;
                // Only the original job owner who can still read and analyze
                // this exact source may request the formal export.
                let job_ctx = state.policy.authorize(
                    principal,
                    &request.tenant,
                    &request.workspace,
                    Action::SubmitJob,
                    std::slice::from_ref(&request.source),
                )?;
                let lookup = QualityLookup {
                    tenant: request.tenant.clone(),
                    workspace: request.workspace.clone(),
                    source: request.source.clone(),
                    job_id: request.job_id.clone(),
                    header: request.header,
                    fields: request.fields.clone(),
                };
                self.runner.as_ref().ok_or(GatewayError::Unavailable)?;
                let job = state.audit.get(&job_ctx, &request.job_id)?;
                let view = self.read_quality(job, &lookup)?;
                state.policy.revalidate(&job_ctx)?;
                let report = view.result.ok_or(GatewayError::Conflict)?;
                let operation = ProposedOperation {
                    artifact_sha256: view.receipt_sha256.ok_or(GatewayError::Conflict)?,
                    destination_sha256: Self::quality_destination(ctx.scope())?,
                };
                let approval =
                    match state
                        .approvals
                        .request(ctx, &id, &operation, request.ttl_seconds)
                    {
                        Ok(record) => record,
                        Err(StoreError::Conflict) => {
                            let record = state.approvals.inspect(ctx, &id)?;
                            if record.operation != operation
                                || record.requested_ttl_seconds != request.ttl_seconds
                            {
                                return Err(GatewayError::Conflict);
                            }
                            record
                        }
                        Err(error) => return Err(error.into()),
                    };
                let current = self.approval_report(&approval, &request.source)?;
                if current.report != report {
                    return Err(GatewayError::SourceChanged);
                }
                Ok(ApprovalReview { approval, report })
            },
        )
    }

    pub fn quality_approval_status(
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
                if !opaque_digest(&request.approval_id) {
                    return Err(GatewayError::Invalid);
                }
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                self.approval_report(&approval, &request.source)?;
                Ok(approval)
            },
        )
    }

    pub fn quality_approval_review(
        &self,
        token: &str,
        request: &ApprovalLookup,
    ) -> Result<ApprovalReview> {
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
                if !opaque_digest(&request.approval_id) {
                    return Err(GatewayError::Invalid);
                }
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let report = self.approval_report(&approval, &request.source)?.report;
                Ok(ApprovalReview { approval, report })
            },
        )
    }

    pub fn quality_approval_approve(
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
                if !opaque_digest(&request.approval_id) {
                    return Err(GatewayError::Invalid);
                }
                let prior = state.approvals.inspect(ctx, &request.approval_id)?;
                self.approval_report(&prior, &request.source)?;
                let approval =
                    state
                        .approvals
                        .approve(ctx, &request.approval_id, &request.action_sha256)?;
                self.approval_report(&approval, &request.source)?;
                Ok(approval)
            },
        )
    }

    /// Release the bounded JSON report to its authenticated requester once.
    /// The consumption receipt has no implication of a write to an external
    /// system; this endpoint itself is the controlled delivery.
    pub fn release_quality_export(
        &self,
        token: &str,
        request: &ApprovalLookup,
    ) -> Result<QualityRelease> {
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
                if !opaque_digest(&request.approval_id) {
                    return Err(GatewayError::Invalid);
                }
                let approval = state.approvals.inspect(ctx, &request.approval_id)?;
                let stored = self.approval_report(&approval, &request.source)?;
                let consumption = state.approvals.consume_guarded(
                    ctx, &request.approval_id, &approval.operation,
                    |_| {
                        if self.object_identity(&request.source.version).map_err(|_| StoreError::Conflict)? != stored.object {
                            return Err(StoreError::Conflict);
                        }
                        Ok(())
                    },
                )?;
                if stored.object != self.object_identity(&request.source.version)? {
                    return Err(GatewayError::SourceChanged);
                }
                Ok(QualityRelease {
                    filename: "quality-report.json",
                    media_type: "application/json",
                    report: stored.report,
                    consumption,
                })
            },
        )
    }

    pub fn recover_quality_export(
        &self,
        token: &str,
        request: &ApprovalRecovery,
    ) -> Result<QualityRelease> {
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
                    || approval.consumption.as_ref().map(|receipt| receipt.receipt_sha256.as_str())
                        != Some(request.expected_consumption_receipt_sha256.as_str())
                {
                    return Err(GatewayError::Conflict);
                }
                let stored = self.approval_report(&approval, &lookup.source)?;
                let consumption = state.approvals.recover_consumed_guarded(
                    ctx,
                    &lookup.approval_id,
                    &approval.operation,
                    &request.expected_consumption_receipt_sha256,
                    |_| {
                        if self.object_identity(&lookup.source.version).map_err(|_| StoreError::Conflict)? != stored.object {
                            return Err(StoreError::Conflict);
                        }
                        Ok(())
                    },
                )?;
                if self.object_identity(&lookup.source.version)? != stored.object {
                    return Err(GatewayError::SourceChanged);
                }
                Ok(QualityRelease {
                    filename: "quality-report.json",
                    media_type: "application/json",
                    report: stored.report,
                    consumption,
                })
            },
        )
    }
}
