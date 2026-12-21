//! Authenticated workspace and source discovery. Returned permissions are a
//! snapshot; every operational request continues to enforce fresh authority.
use super::*;
use crate::{
    auth::{now_seconds, MembershipCursor, MembershipPage, SourcePage},
    data_runner::{
        MANAGED_ENGINE_MEMORY_BYTES, MANAGED_FINANCE_SPILL_MEMORY_BYTES,
        MANAGED_INTERNAL_RESERVE_BYTES, MANAGED_WORKER_RSS_LIMIT_BYTES,
    },
};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkspaceRequest {
    pub after: Option<MembershipCursor>,
    pub limit: u32,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceRequest {
    pub tenant: String,
    pub workspace: String,
    pub expected_revision: u64,
    pub after: Option<String>,
    pub limit: u32,
}

/// Only configuration and actual implementation availability are disclosed.
/// Other tenants' active jobs, memory and queue contents are never reported.
#[derive(Debug, Serialize)]
pub struct SessionCapabilities {
    pub service_version: &'static str,
    pub runtime_configured: bool,
    pub source_integrity: bool,
    pub csv_quality: bool,
    pub csv_schema_discovery: bool,
    pub jsonl_schema_discovery: bool,
    pub jsonl_schema_comparison: bool,
    pub investigations: bool,
    pub saved_comparison_tasks:bool,
    pub reconciliations: bool,
    pub record_reconciliations: bool,
    pub grouped_record_reconciliations: bool,
    pub document_search: bool,
    pub pdf_search: bool,
    pub mixed_document_search: bool,
    pub document_search_reopen: bool,
    pub document_report_exports: bool,
    pub document_comparison_exports: bool,
    pub document_format_detection: bool,
    pub finance_metrics: bool,
    pub quality_approvals: bool,
    pub finance_exports: bool,
    pub grouped_report_exports: bool,
    pub workspace_audit: bool,
    pub metric_catalog: bool,
    pub directory_role_resolution: bool,
    pub connector_scheduling:bool,
    pub model_inference: bool,
    pub model_planning: bool,
    pub job_slots: u32,
    pub threads: u32,
    pub reservation_bytes: u64,
    pub worker_rss_limit_bytes: Option<u64>,
    pub duckdb_memory_bytes: Option<u64>,
    pub finance_spill_configured: bool,
    pub finance_spill_max_job_bytes: Option<u64>,
    pub finance_spill_memory_bytes: Option<u64>,
    pub internal_disk_reserve_bytes: Option<u64>,
    pub worker_timeout_seconds: Option<u64>,
}
#[derive(Debug, Serialize)]
pub struct SessionWorkspacePage {
    #[serde(flatten)]
    pub page: MembershipPage,
    pub capabilities: SessionCapabilities,
}

impl Gateway {
    fn service_capabilities(&self, state: &State) -> SessionCapabilities {
        let managed = self.runner.is_some();
        let budget = state.admission.capacity();
        SessionCapabilities {
            service_version: env!("CARGO_PKG_VERSION"),
            runtime_configured: managed,
            source_integrity: true,
            csv_quality: managed,
            csv_schema_discovery: managed,
            jsonl_schema_discovery: true,
            jsonl_schema_comparison: true,
            investigations: managed,
            saved_comparison_tasks:managed,
            reconciliations: managed,
            record_reconciliations: managed,
            grouped_record_reconciliations: managed,
            document_search: true,
            pdf_search: self.runner.as_ref().and_then(DataRunner::pdf_runtime_sha256).is_some(),
            mixed_document_search: self.runner.as_ref().and_then(DataRunner::pdf_runtime_sha256).is_some(),
            document_search_reopen: true,
            document_report_exports: true,
            document_comparison_exports: true,
            document_format_detection: true,
            finance_metrics: managed,
            quality_approvals: managed,
            finance_exports: managed,
            grouped_report_exports: managed,
            workspace_audit: true,
            metric_catalog: true,
            directory_role_resolution: true,
            connector_scheduling:true,
            model_inference: false,
            model_planning: self.planner.is_some(),
            job_slots: budget.jobs,
            threads: budget.threads,
            reservation_bytes: budget.memory_bytes,
            worker_rss_limit_bytes: managed.then_some(MANAGED_WORKER_RSS_LIMIT_BYTES),
            duckdb_memory_bytes: managed.then_some(MANAGED_ENGINE_MEMORY_BYTES),
            finance_spill_configured: self.spill.is_some(),
            finance_spill_max_job_bytes: self
                .spill
                .as_ref()
                .map(crate::spill::SpillPool::max_job_bytes),
            finance_spill_memory_bytes: self
                .spill
                .as_ref()
                .map(|_| MANAGED_FINANCE_SPILL_MEMORY_BYTES),
            internal_disk_reserve_bytes: managed.then_some(MANAGED_INTERNAL_RESERVE_BYTES),
            worker_timeout_seconds: managed.then_some(self.quality_timeout.as_secs()),
        }
    }

    pub fn session_workspaces(
        &self,
        token: &str,
        request: &WorkspaceRequest,
    ) -> Result<SessionWorkspacePage> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        let mut state = self.state()?;
        let mut page = state
            .policy
            .memberships(&principal, request.after.as_ref(), request.limit)?;
        // No fake tenant is created for an empty page. Log each real authorized
        // workspace and verify its authority again after the batched audit.
        let mut contexts = Vec::with_capacity(page.memberships.len());
        let mut events = Vec::with_capacity(page.memberships.len());
        for membership in &mut page.memberships {
            let ctx = state.policy.authorize(
                &principal,
                &membership.tenant,
                &membership.workspace,
                Action::DiscoverWorkspace,
                &[],
            )?;
            if ctx.policy_revision() != membership.policy_revision {
                return Err(GatewayError::PolicyStale);
            }
            membership.directory_refresh=state.schedules.directory_summaries(
                &membership.tenant,&membership.workspace,principal.actor())?;
            events.push((
                ctx.scope().clone(),
                AccessEvent {
                    time_ms: now_ms()?,
                    policy_revision: ctx.policy_revision(),
                    resource: "workspace-membership".into(),
                    operation: Action::DiscoverWorkspace,
                    correlation: "workspace-page".into(),
                    allowed: true,
                    reason: Some("workspace_discovered".into()),
                },
            ));
            contexts.push(ctx);
        }
        state.audit.append_access_batch(events)?;
        for ctx in &contexts {
            state.policy.revalidate(ctx)?;
        }
        let now = now_seconds()?;
        if principal.expires_at() <= now {
            return Err(GatewayError::Unauthenticated);
        }
        if page.memberships.iter().any(|membership| membership.valid_until <= now) {
            return Err(GatewayError::PolicyStale);
        }
        Ok(SessionWorkspacePage {
            page,
            capabilities: self.service_capabilities(&state),
        })
    }

    pub fn session_sources(&self, token: &str, request: &SourceRequest) -> Result<SourcePage> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        let scope = Scope::new(&request.tenant, principal.actor(), &request.workspace)?;
        let mut state = self.state()?;
        let authorization = state.policy.authorize(
            &principal,
            &request.tenant,
            &request.workspace,
            Action::DiscoverSources,
            &[],
        );
        let result = match &authorization {
            Ok(ctx) if ctx.policy_revision() != request.expected_revision => {
                Err(GatewayError::PolicyStale)
            }
            Ok(_) => state
                .policy
                .workspace_sources(
                    &principal,
                    &request.tenant,
                    &request.workspace,
                    request.expected_revision,
                    request.after.as_deref(),
                    request.limit,
                )
                .map_err(|error| {
                    if error == AuthError::Stale {
                        GatewayError::PolicyStale
                    } else {
                        error.into()
                    }
                }),
            Err(error) => Err((*error).into()),
        };
        state.audit.append_access(
            &scope,
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: authorization
                    .as_ref()
                    .map_or(0, ExecutionContext::policy_revision),
                resource: "workspace-sources".into(),
                operation: Action::DiscoverSources,
                correlation: "source-page".into(),
                allowed: result.is_ok(),
                reason: Some(
                    if result.is_ok() {
                        "sources_discovered"
                    } else {
                        "source_discovery_denied"
                    }
                    .into(),
                ),
            },
        )?;
        let mut page = result?;
        for source in &mut page.sources{
            source.connector_refresh=state.schedules.source_summary(&request.tenant,&request.workspace,&source.source.id)?;
        }
        state.policy.revalidate(
            authorization
                .as_ref()
                .map_err(|error| GatewayError::from(*error))?,
        )?;
        if page.valid_until <= now_seconds()? {
            return Err(GatewayError::PolicyStale);
        }
        Ok(page)
    }
}
