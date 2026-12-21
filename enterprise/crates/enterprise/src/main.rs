//! Loopback-only pilot API and local administrative provisioning.
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use souldex_enterprise::{
    audit::AuditStore,
    auth::{
        directory::{DirectoryConfig, DirectoryRoleMapping, DirectorySnapshot, MAX_DIRECTORY_SNAPSHOT_BYTES},
        source_acl::SourceAclSnapshot,
        AuthError, PolicyStore, Role, Scope, SourceAccess, SourceRef,
    },
    browser_auth::{BrowserAuth, BrowserConfig},
    connector_schedule::{self,RunCursor,ScheduleConfig,ScheduleStore},
    gateway::{
        configure_saved_queue_limit, saved_queue_limit_status, storage_path, ApprovalDecisionRequest, ApprovalLookup, ApprovalRecovery, AuditRequest, DocumentSearchReopen, DocumentSearchRequest, DocumentExportRequest, DocumentExportLookup, DocumentExportDecision, DocumentExportRecovery, DocumentComparisonExportRequest, DocumentComparisonExportLookup, DocumentComparisonExportDecision, DocumentComparisonExportRecovery, DocumentFormatRequest, FinanceLookup,
        FinanceRequest, FinanceExportRequest, Gateway, GatewayError, GroupedExportRequest, GroupedExportLookup, GroupedExportDecision, GroupedExportInbox, GroupedExportRecovery, InvestigationRequest, JobLookup, JobRequest, JsonlSchemaComparisonRequest, MetricDecision, MetricList,
        MetricProposal, MetricReview, MixedDocumentSearchRequest, PdfSearchRequest, PlanningRequest, PlanningScope, QualityExportRequest, QualityLookup, QualityRequest,
        ReconciliationRequest, ReviewInboxRequest, SavedTaskList, SavedTaskLookup, SourceRequest, WorkspaceRequest,
    },
    identity::{IdentityConfig, JwksRefresher, TokenVerifier},
    identity_keys::IdentityKeyStore,
    model_planner::{ModelPlanner, ModelPlannerConfig},
    runtime_probe::{probe_managed_runtime, probe_standalone_runtime},
    scim_directory::{self, ScimConfig},
    source_connector::{self, SourceConnectorConfig},
    source_objects::{ObjectError, PreparedReference},
    spill::SpillConfig,
};
use std::{
    fs::OpenOptions,
    io::{self, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;

mod browser_http;

#[derive(Clone)]
struct App {
    gateway: Arc<Gateway>,
    requests: Arc<Semaphore>,
    browser: Option<Arc<BrowserAuth>>,
}

fn response<T: Serialize>(result: Result<T, GatewayError>) -> Response {
    let mut reply = match result {
        Ok(view) => (StatusCode::OK, Json(view)).into_response(),
        Err(error) => {
            let (status, code) = match error {
                GatewayError::Unauthenticated => {
                    (StatusCode::UNAUTHORIZED, "authentication_required")
                }
                GatewayError::Forbidden => (StatusCode::FORBIDDEN, "authorization_denied"),
                GatewayError::Invalid => (StatusCode::BAD_REQUEST, "invalid_request"),
                GatewayError::Conflict => (StatusCode::CONFLICT, "job_conflict"),
                GatewayError::Unavailable => {
                    (StatusCode::SERVICE_UNAVAILABLE, "service_unavailable")
                }
                GatewayError::SourceChanged => (StatusCode::CONFLICT, "source_unverified"),
                GatewayError::SchemaMismatch => (StatusCode::CONFLICT, "schema_mismatch"),
                GatewayError::InvalidMetric => (StatusCode::CONFLICT, "metric_unverified"),
                GatewayError::InvalidDocument => (StatusCode::CONFLICT, "document_unverified"),
                GatewayError::PolicyStale => (StatusCode::CONFLICT, "policy_stale"),
            };
            (status, Json(json!({"error":code}))).into_response()
        }
    };
    reply.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    reply.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    reply
}
fn bearer(headers: &HeaderMap) -> Result<String, GatewayError> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let value = values
        .next()
        .and_then(|v| v.to_str().ok())
        .ok_or(GatewayError::Unauthenticated)?;
    if values.next().is_some() {
        return Err(GatewayError::Unauthenticated);
    }
    let (scheme, token) = value.split_once(' ').ok_or(GatewayError::Unauthenticated)?;
    if !scheme.eq_ignore_ascii_case("bearer")
        || token.is_empty()
        || token.len() > 16 * 1024
        || token.chars().any(char::is_whitespace)
    {
        return Err(GatewayError::Unauthenticated);
    }
    Ok(token.into())
}
async fn execute<T: Send + 'static, R: Serialize + Send + 'static>(
    app: App,
    headers: HeaderMap,
    request: T,
    operation: fn(&Gateway, &str, &T) -> Result<R, GatewayError>,
) -> Response {
    let credential = if headers.contains_key(header::AUTHORIZATION) {
        if app.browser.is_some()
            && (headers.contains_key(header::COOKIE) || headers.contains_key("x-souldex-csrf"))
        {
            Err(GatewayError::Forbidden)
        } else {
            bearer(&headers)
        }
    } else if let Some(browser) = &app.browser {
        browser
            .authorize_session(&headers)
            .map(|token| token.secret().to_owned())
            .map_err(browser_http::auth_error)
    } else {
        Err(GatewayError::Unauthenticated)
    };
    let token = match credential {
        Ok(token) => token,
        Err(error) => return response::<R>(Err(error)),
    };
    let permit = match app.requests.try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => return response::<R>(Err(GatewayError::Unavailable)),
    };
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        operation(&app.gateway, &token, &request)
    })
    .await
    .unwrap_or(Err(GatewayError::Unavailable));
    response(result)
}
async fn verify(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobRequest>,
) -> Response {
    execute(app, headers, request, Gateway::verify_source).await
}
async fn status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobLookup>,
) -> Response {
    execute(app, headers, request, Gateway::status).await
}
async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobLookup>,
) -> Response {
    execute(app, headers, request, Gateway::cancel).await
}
async fn quality(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<QualityRequest>,
) -> Response {
    execute(app, headers, request, Gateway::quality_csv).await
}
async fn quality_status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<QualityLookup>,
) -> Response {
    execute(app, headers, request, Gateway::quality_status).await
}
async fn schema_csv(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobRequest>,
) -> Response {
    execute(app, headers, request, Gateway::schema_csv).await
}
async fn schema_status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobLookup>,
) -> Response {
    execute(app, headers, request, Gateway::schema_status).await
}
async fn schema_jsonl(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobRequest>,
) -> Response {
    execute(app, headers, request, Gateway::schema_jsonl).await
}
async fn jsonl_schema_status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JobLookup>,
) -> Response {
    execute(app, headers, request, Gateway::jsonl_schema_status).await
}
async fn compare_jsonl_schemas(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<JsonlSchemaComparisonRequest>,
) -> Response {
    execute(app, headers, request, Gateway::compare_jsonl_schemas).await
}
async fn investigation_run(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<InvestigationRequest>,
) -> Response {
    execute(app, headers, request, Gateway::run_investigation).await
}
async fn investigation_cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<InvestigationRequest>,
) -> Response {
    execute(app, headers, request, Gateway::cancel_investigation).await
}
async fn planning_preview(State(app):State<App>,headers:HeaderMap,Json(request):Json<PlanningRequest>)->Response{
    execute(app,headers,request,Gateway::preview_plan).await
}
async fn planning_cancel(State(app):State<App>,headers:HeaderMap,Json(request):Json<PlanningScope>)->Response{
    execute(app,headers,request,Gateway::cancel_plan).await
}
async fn saved_task_submit(State(app):State<App>,headers:HeaderMap,Json(request):Json<InvestigationRequest>)->Response{
    execute(app,headers,request,Gateway::submit_saved_task).await
}
async fn saved_task_resume(State(app):State<App>,headers:HeaderMap,Json(request):Json<SavedTaskLookup>)->Response{
    execute(app,headers,request,Gateway::resume_saved_task).await
}
async fn saved_task_status(State(app):State<App>,headers:HeaderMap,Json(request):Json<SavedTaskLookup>)->Response{
    execute(app,headers,request,Gateway::saved_task_status).await
}
async fn saved_task_report(State(app):State<App>,headers:HeaderMap,Json(request):Json<SavedTaskLookup>)->Response{
    execute(app,headers,request,Gateway::saved_task_report).await
}
async fn saved_task_cancel(State(app):State<App>,headers:HeaderMap,Json(request):Json<SavedTaskLookup>)->Response{
    execute(app,headers,request,Gateway::cancel_saved_task).await
}
async fn saved_task_list(State(app):State<App>,headers:HeaderMap,Json(request):Json<SavedTaskList>)->Response{
    execute(app,headers,request,Gateway::list_saved_tasks).await
}
async fn reconciliation_run(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::run_reconciliation).await
}
async fn reconciliation_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::reconciliation_status).await
}
async fn reconciliation_cancel(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::cancel_reconciliation).await
}
async fn record_reconciliation_run(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::run_record_reconciliation).await
}
async fn record_reconciliation_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::record_reconciliation_status).await
}
async fn record_reconciliation_cancel(State(app): State<App>, headers: HeaderMap, Json(request): Json<ReconciliationRequest>) -> Response {
    execute(app, headers, request, Gateway::cancel_record_reconciliation).await
}
async fn document_search_run(State(app): State<App>,headers: HeaderMap,Json(request): Json<DocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::run_document_search).await
}
async fn document_search_status(State(app): State<App>,headers: HeaderMap,Json(request): Json<DocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::document_search_status).await
}
async fn document_search_cancel(State(app): State<App>,headers: HeaderMap,Json(request): Json<DocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::cancel_document_search).await
}
async fn document_search_reopen(State(app): State<App>,headers: HeaderMap,Json(request): Json<DocumentSearchReopen>)->Response {
    execute(app,headers,request,Gateway::reopen_document_search).await
}
async fn document_format_detect(State(app): State<App>,headers: HeaderMap,Json(request): Json<DocumentFormatRequest>)->Response {
    execute(app,headers,request,Gateway::detect_document_formats).await
}
async fn pdf_search_run(State(app): State<App>,headers: HeaderMap,Json(request): Json<PdfSearchRequest>)->Response {
    execute(app,headers,request,Gateway::run_pdf_search).await
}
async fn pdf_search_status(State(app): State<App>,headers: HeaderMap,Json(request): Json<PdfSearchRequest>)->Response {
    execute(app,headers,request,Gateway::pdf_search_status).await
}
async fn pdf_search_cancel(State(app): State<App>,headers: HeaderMap,Json(request): Json<PdfSearchRequest>)->Response {
    execute(app,headers,request,Gateway::cancel_pdf_search).await
}
async fn mixed_document_search_run(State(app): State<App>,headers: HeaderMap,Json(request): Json<MixedDocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::run_mixed_document_search).await
}
async fn mixed_document_search_status(State(app): State<App>,headers: HeaderMap,Json(request): Json<MixedDocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::mixed_document_search_status).await
}
async fn mixed_document_search_cancel(State(app): State<App>,headers: HeaderMap,Json(request): Json<MixedDocumentSearchRequest>)->Response {
    execute(app,headers,request,Gateway::cancel_mixed_document_search).await
}
async fn audit_events(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<AuditRequest>,
) -> Response {
    execute(app, headers, request, Gateway::read_audit).await
}

async fn metric_propose(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricProposal>,
) -> Response {
    execute(app, headers, request, Gateway::metric_propose).await
}
async fn session_workspaces(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<WorkspaceRequest>,
) -> Response {
    execute(app, headers, request, Gateway::session_workspaces).await
}
async fn session_sources(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<SourceRequest>,
) -> Response {
    execute(app, headers, request, Gateway::session_sources).await
}

async fn metric_review(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricReview>,
) -> Response {
    execute(app, headers, request, Gateway::metric_review).await
}

async fn metric_approve(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricDecision>,
) -> Response {
    execute(app, headers, request, Gateway::metric_approve).await
}

async fn metric_retire(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricReview>,
) -> Response {
    execute(app, headers, request, Gateway::metric_retire).await
}

async fn metric_list(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricList>,
) -> Response {
    execute(app, headers, request, Gateway::metric_list).await
}

async fn metric_review_pending(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ReviewInboxRequest>,
) -> Response {
    execute(app, headers, request, Gateway::metric_review_pending).await
}

async fn metric_owner_pending(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ReviewInboxRequest>,
) -> Response {
    execute(app, headers, request, Gateway::metric_owner_pending).await
}

async fn metric_owner_draft(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<MetricReview>,
) -> Response {
    execute(app, headers, request, Gateway::metric_owner_draft).await
}

async fn approval_review_pending(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ReviewInboxRequest>,
) -> Response {
    execute(app, headers, request, Gateway::approval_review_pending).await
}

async fn finance_run(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<FinanceRequest>,
) -> Response {
    execute(app, headers, request, Gateway::finance_run).await
}

async fn finance_status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<FinanceLookup>,
) -> Response {
    execute(app, headers, request, Gateway::finance_status).await
}

async fn request_quality_export(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<QualityExportRequest>,
) -> Response {
    execute(app, headers, request, Gateway::request_quality_export).await
}

async fn quality_approval_review(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ApprovalLookup>,
) -> Response {
    execute(app, headers, request, Gateway::quality_approval_review).await
}

async fn quality_approval_status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ApprovalLookup>,
) -> Response {
    execute(app, headers, request, Gateway::quality_approval_status).await
}

async fn quality_approval_approve(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ApprovalDecisionRequest>,
) -> Response {
    execute(app, headers, request, Gateway::quality_approval_approve).await
}

async fn release_quality_export(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<ApprovalLookup>,
) -> Response {
    execute(app, headers, request, Gateway::release_quality_export).await
}
async fn recover_quality_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalRecovery>) -> Response {
    execute(app, headers, request, Gateway::recover_quality_export).await
}

async fn request_finance_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<FinanceExportRequest>) -> Response {
    execute(app, headers, request, Gateway::request_finance_export).await
}
async fn finance_export_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalLookup>) -> Response {
    execute(app, headers, request, Gateway::finance_export_status).await
}
async fn finance_export_review(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalLookup>) -> Response {
    execute(app, headers, request, Gateway::finance_export_review).await
}
async fn finance_export_approve(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalDecisionRequest>) -> Response {
    execute(app, headers, request, Gateway::finance_export_approve).await
}
async fn release_finance_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalLookup>) -> Response {
    execute(app, headers, request, Gateway::release_finance_export).await
}
async fn recover_finance_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<ApprovalRecovery>) -> Response {
    execute(app, headers, request, Gateway::recover_finance_export).await
}
async fn request_grouped_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportRequest>) -> Response {
    execute(app, headers, request, Gateway::request_grouped_export).await
}
async fn grouped_export_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportLookup>) -> Response {
    execute(app, headers, request, Gateway::grouped_export_status).await
}
async fn grouped_export_pending(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportInbox>) -> Response {
    execute(app, headers, request, Gateway::grouped_export_pending).await
}
async fn grouped_export_review(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportLookup>) -> Response {
    execute(app, headers, request, Gateway::grouped_export_review).await
}
async fn grouped_export_approve(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportDecision>) -> Response {
    execute(app, headers, request, Gateway::grouped_export_approve).await
}
async fn request_document_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportRequest>) -> Response {
    execute(app, headers, request, Gateway::request_document_export).await
}
async fn document_export_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportLookup>) -> Response {
    execute(app, headers, request, Gateway::document_export_status).await
}
async fn document_export_review(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportLookup>) -> Response {
    execute(app, headers, request, Gateway::document_export_review).await
}
async fn document_export_approve(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportDecision>) -> Response {
    execute(app, headers, request, Gateway::document_export_approve).await
}
async fn release_document_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportLookup>) -> Response {
    execute(app, headers, request, Gateway::release_document_export).await
}
async fn recover_document_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentExportRecovery>) -> Response {
    execute(app, headers, request, Gateway::recover_document_export).await
}
async fn request_document_comparison_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportRequest>) -> Response {
    execute(app, headers, request, Gateway::request_document_comparison_export).await
}
async fn document_comparison_export_status(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportLookup>) -> Response {
    execute(app, headers, request, Gateway::document_comparison_export_status).await
}
async fn document_comparison_export_review(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportLookup>) -> Response {
    execute(app, headers, request, Gateway::document_comparison_export_review).await
}
async fn document_comparison_export_approve(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportDecision>) -> Response {
    execute(app, headers, request, Gateway::document_comparison_export_approve).await
}
async fn release_document_comparison_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportLookup>) -> Response {
    execute(app, headers, request, Gateway::release_document_comparison_export).await
}
async fn recover_document_comparison_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<DocumentComparisonExportRecovery>) -> Response {
    execute(app, headers, request, Gateway::recover_document_comparison_export).await
}
async fn release_grouped_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportLookup>) -> Response {
    execute(app, headers, request, Gateway::release_grouped_export).await
}
async fn recover_grouped_export(State(app): State<App>, headers: HeaderMap, Json(request): Json<GroupedExportRecovery>) -> Response {
    execute(app, headers, request, Gateway::recover_grouped_export).await
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Admin {
    SavedQueueLimitSet { pending_per_tenant: u8 },
    SavedQueueLimitClear,
    SavedQueueLimitStatus,
    ConnectorScheduleConfigure {schedule:ScheduleConfig},
    ConnectorScheduleDisable {id:String},
    ConnectorScheduleStatus {after:Option<String>,limit:u32},
    ConnectorScheduleRuns {id:String,after:Option<RunCursor>,limit:u32},
    Account {
        tenant: String,
        issuer: String,
        subject: String,
        enabled: bool,
    },
    Role {
        scope: Scope,
        role: Role,
        enabled: bool,
    },
    Source {
        tenant: String,
        workspace: String,
        source: SourceRef,
        valid_until: u64,
    },
    ImportReference {
        tenant: String,
        workspace: String,
        source_id: String,
        path: PathBuf,
        acl_revision: u64,
        valid_until: u64,
        #[serde(default)]
        restore: bool,
    },
    Grant {
        scope: Scope,
        source: SourceRef,
        read: bool,
        analyze: bool,
        export: bool,
    },
    Revoke {
        tenant: String,
        workspace: String,
        id: String,
    },
    Audit {
        scope: Scope,
        after: i64,
        limit: u32,
    },
    PolicyAudit {
        tenant: String,
        after: i64,
        limit: u32,
    },
    DirectoryConfigure {
        tenant: String,
        config: DirectoryConfig,
    },
    DirectoryRoleMapping {
        tenant: String,
        mapping: DirectoryRoleMapping,
    },
    DirectorySnapshot {
        tenant: String,
        snapshot: DirectorySnapshot,
    },
    DirectoryStatus {
        tenant: String,
        directory_id: String,
    },
    IdentityKeysStatus,
    SourceAclStatus {
        tenant: String,
        workspace: String,
        source_id: String,
    },
    SourceConnectorStatus {tenant:String,workspace:String,source_id:String},
    SourceAclSnapshot {
        tenant: String,
        workspace: String,
        snapshot: SourceAclSnapshot,
    },
}
fn read_bounded(mut input: impl Read, limit: u64) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    input.by_ref().take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "input too large",
        ));
    }
    Ok(data)
}

/// Identity keys and OAuth endpoint pins are administrator configuration.
/// Do not follow a writable, symlinked or non-regular configuration input.
fn read_admin_config(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    let owner = metadata.uid();
    // SAFETY: geteuid takes no arguments and does not dereference memory.
    let service_user = unsafe { libc::geteuid() };
    if !metadata.is_file()
        || metadata.mode() & 0o022 != 0
        || (owner != 0 && owner != service_user)
        || metadata.len() > limit
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "administrator-owned regular configuration required",
        ));
    }
    read_bounded(file, limit)
}

// Administrative changes are permitted only to the OS identity with access to
// the private service directory. No HTTP API accepts a caller-provided actor.
fn provision(root: &Path) -> Result<Value, Box<dyn std::error::Error>> {
    let file = storage_path(root)?;
    let mut store = PolicyStore::open(&file)?;
    let bytes = read_bounded(io::stdin().lock(), MAX_DIRECTORY_SNAPSHOT_BYTES as u64)?;
    let action: Admin = serde_json::from_slice(&bytes).map_err(|_| "invalid administrative operation")?;
    if bytes.len() > 64 * 1024 && !matches!(&action, Admin::DirectorySnapshot { .. } | Admin::SourceAclSnapshot { .. }) {
        return Err("administrative input too large".into());
    }
    match action {
        Admin::SavedQueueLimitSet { pending_per_tenant } => Ok(serde_json::to_value(configure_saved_queue_limit(root, Some(pending_per_tenant))?)?),
        Admin::SavedQueueLimitClear => Ok(serde_json::to_value(configure_saved_queue_limit(root, None)?)?),
        Admin::SavedQueueLimitStatus => Ok(serde_json::to_value(saved_queue_limit_status(root)?)?),
        Admin::ConnectorScheduleConfigure {schedule}=>Ok(serde_json::to_value(ScheduleStore::open(&file)?.configure(schedule)?)?),
        Admin::ConnectorScheduleDisable {id}=>Ok(serde_json::to_value(ScheduleStore::open(&file)?.disable(&id)?)?),
        Admin::ConnectorScheduleStatus {after,limit}=>Ok(serde_json::to_value(ScheduleStore::open(&file)?.page(after.as_deref(),limit)?)?),
        Admin::ConnectorScheduleRuns {id,after,limit}=>Ok(serde_json::to_value(ScheduleStore::open(&file)?.runs(&id,after.as_ref(),limit)?)?),
        Admin::Account {
            tenant,
            issuer,
            subject,
            enabled,
        } => Ok(json!({"actor":store.set_account(&tenant,&issuer,&subject,enabled)?})),
        Admin::Role {
            scope,
            role,
            enabled,
        } => {
            store.set_role(&scope, role, enabled)?;
            Ok(json!({"ok":true}))
        }
        Admin::Source {
            tenant,
            workspace,
            source,
            valid_until,
        } => {
            store.set_source(&tenant, &workspace, &source, valid_until)?;
            Ok(json!({"ok":true}))
        }
        Admin::ImportReference { tenant, workspace, source_id, path, acl_revision, valid_until, restore } => {
            Scope::new(&tenant,"operator",&workspace)?;
            let mut source = SourceRef { id:source_id, version:"0".repeat(64),acl_revision };
            source.validate()?;
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs();
            let exact_managed_restore=restore&&store.source_connector_status(&tenant,&workspace,&source.id)
                .is_ok_and(|status|status.connector.is_some()&&status.source.is_some_and(|old|
                    old.source.acl_revision==acl_revision&&old.valid_until==valid_until));
            if (!exact_managed_restore&&valid_until <= now) || valid_until > i64::MAX as u64 {
                return Err("invalid source authorization deadline".into());
            }
            let prepared = PreparedReference::prepare(root, &path, restore)?;
            source.version = prepared.version().into();
            let mut reference_changed = false;
            let policy_changed = store.register_imported_source(&tenant,&workspace,&source,valid_until,|| {
                reference_changed = prepared.publish().map_err(|error| match error {
                    ObjectError::Invalid => AuthError::Invalid,
                    ObjectError::Changed => AuthError::Stale,
                    ObjectError::Unavailable | ObjectError::Busy => AuthError::Storage,
                })?;
                Ok(reference_changed)
            })?;
            Ok(json!({"source":source,"bytes":prepared.bytes(),"storage":prepared.storage(),
                      "reference_changed":reference_changed,"policy_changed":policy_changed}))
        }
        Admin::Grant {
            scope,
            source,
            read,
            analyze,
            export,
        } => {
            store.set_source_access(
                &scope,
                &source,
                SourceAccess {
                    read,
                    analyze,
                    export,
                },
            )?;
            Ok(json!({"ok":true}))
        }
        Admin::Revoke {
            tenant,
            workspace,
            id,
        } => {
            store.revoke_source(&tenant, &workspace, &id)?;
            Ok(json!({"ok":true}))
        }
        Admin::Audit {
            scope,
            after,
            limit,
        } => {
            let audit = AuditStore::open(&file)?;
            let events = audit.events(&scope, after, limit)?;
            let head = audit.verify_chain(&scope)?;
            Ok(json!({"events":events,"head":head}))
        }
        Admin::PolicyAudit {
            tenant,
            after,
            limit,
        } => Ok(json!({"events":store.policy_events(&tenant,after,limit)?})),
        Admin::DirectoryConfigure { tenant, config } => {
            Ok(serde_json::to_value(store.configure_directory(&tenant, &config)?)?)
        }
        Admin::DirectoryRoleMapping { tenant, mapping } => {
            Ok(serde_json::to_value(store.set_directory_role(&tenant, &mapping)?)?)
        }
        Admin::DirectorySnapshot { tenant, snapshot } => {
            Ok(serde_json::to_value(store.import_directory_snapshot(&tenant, &snapshot)?)?)
        }
        Admin::DirectoryStatus { tenant, directory_id } => {
            Ok(serde_json::to_value(store.directory_status(&tenant, &directory_id)?)?)
        }
        Admin::IdentityKeysStatus => Ok(serde_json::to_value(IdentityKeyStore::open(&file)?.status()?)?),
        Admin::SourceAclStatus { tenant, workspace, source_id } => {
            Ok(serde_json::to_value(store.source_acl_status(&tenant, &workspace, &source_id)?)?)
        }
        Admin::SourceConnectorStatus {tenant,workspace,source_id}=>Ok(serde_json::to_value(
            store.source_connector_status(&tenant,&workspace,&source_id)?)?),
        Admin::SourceAclSnapshot { tenant, workspace, snapshot } => {
            Ok(serde_json::to_value(store.import_source_acl(&tenant, &workspace, &snapshot)?)?)
        }
    }
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match args.first().and_then(|s| s.to_str()) {
        Some("--version") if args.len()==1=>println!("{}",env!("CARGO_PKG_VERSION")),
        Some("verify-runtime") if args.len()==2 => {
            let report = probe_managed_runtime(Path::new(&args[1]));
            println!("{}", serde_json::to_string(&report)?);
            if !report.is_ready() {
                return Err("managed runtime check failed".into());
            }
        }
        Some("verify-standalone-runtime") if args.len()==3 => {
            let digest=args[2].to_str().ok_or("invalid trusted runtime digest")?;
            let report = probe_standalone_runtime(Path::new(&args[1]), digest);
            println!("{}", serde_json::to_string(&report)?);
            if !report.is_ready() {
                return Err("managed runtime check failed".into());
            }
        }
        Some("admin") if args.len() == 2 => {
            println!("{}", provision(&PathBuf::from(&args[1]))?);
        }
        Some("sync-scim") if args.len() == 3 => {
            let config: ScimConfig = serde_json::from_slice(&read_admin_config(
                Path::new(&args[2]), 64 * 1024,
            )?).map_err(|_| "invalid SCIM connector configuration")?;
            let root=Path::new(&args[1]);
            let mut store = PolicyStore::open(&storage_path(root)?)?;
            let result = scim_directory::synchronize(root,&mut store, config).await?;
            println!("{}", serde_json::to_string(&result)?);
        }
        Some("sync-source") if args.len()==3=>{
            let config:SourceConnectorConfig=serde_json::from_slice(&read_admin_config(Path::new(&args[2]),64*1024)?)
                .map_err(|_|"invalid source connector configuration")?;
            let root=Path::new(&args[1]);
            let mut store=PolicyStore::open(&storage_path(root)?)?;
            let result=source_connector::synchronize(root,&mut store,config).await?;
            println!("{}",serde_json::to_string(&result)?);
        }
        Some(command @ ("serve" | "serve-standalone")) if
            (command=="serve" && (4..=9).contains(&args.len())) ||
            (command=="serve-standalone" && (6..=10).contains(&args.len())) => {
            let root = PathBuf::from(&args[1]);
            let mut config: IdentityConfig = serde_json::from_slice(&read_admin_config(
                Path::new(&args[2]), 1024 * 1024,
            )?).map_err(|_|"invalid identity configuration")?;
            let configured_issuer = config.issuer.clone();
            let (verifier, refresher) = if let Some(refresh) = config.jwks_refresh.take() {
                if config.jwks.is_some() || config.keys_valid_until.is_some() {
                    return Err("choose static or dynamic identity keys".into());
                }
                let refresher=JwksRefresher::new(refresh)?;
                // Dynamic deployments obtain a current complete keyset before
                // listening; restart cannot resurrect a withdrawn bootstrap key.
                let observed=refresher.fetch().await?;
                (TokenVerifier::dynamic(config,observed)?,Some(refresher))
            } else {
                (TokenVerifier::new(config)?,None)
            };
            let port: u16 = args[3].to_str().ok_or("invalid port")?.parse()?;
            let standalone=command=="serve-standalone";
            let offset=usize::from(standalone);
            let runtime=if standalone { Some(PathBuf::from(&args[4])) } else {
                args.get(4).filter(|value|value.as_os_str()!="-")
                    .map(std::fs::canonicalize).transpose()?
            };
            let quality_timeout=Duration::from_secs(args.get(5+offset).map(|arg|arg.to_str().ok_or("invalid timeout").and_then(|s|s.parse::<u64>().map_err(|_|"invalid timeout"))).transpose()?.unwrap_or(120));
            let mode=if runtime.is_some(){"managed_quality_pilot"}else{"source_integrity_pilot"};
            let spill_config: Option<SpillConfig> = if let Some(path) = args.get(7+offset).filter(|value|value.as_os_str()!="-") {
                Some(serde_json::from_slice(&read_admin_config(Path::new(path), 64 * 1024)?)?)
            } else {
                None
            };
            let mut gateway = if standalone {
                let digest = args[5].to_str().ok_or("invalid trusted runtime digest")?;
                let path = runtime.as_deref().ok_or("standalone runtime required")?;
                Gateway::open_standalone_with_spill(&root, verifier, path, digest, quality_timeout, spill_config)
            } else {
                Gateway::open_with_spill(&root, verifier, runtime.as_deref(), quality_timeout, spill_config)
            }.map_err(|_| "gateway startup failed")?;
            if let Some(path)=args.get(8+offset).filter(|value|value.as_os_str()!="-"){
                let config:ModelPlannerConfig=serde_json::from_slice(&read_admin_config(Path::new(path),64*1024)?)
                    .map_err(|_|"invalid model planner configuration")?;
                let planner=ModelPlanner::new(config).map_err(|_|"invalid model planner configuration")?;
                gateway=gateway.with_model_planner(planner).map_err(|_|"model planner requires managed runtime")?;
            }
            let gateway=Arc::new(gateway);
            let browser = if let Some(path) = args.get(6+offset).filter(|value| value.as_os_str() != "-") {
                let config: BrowserConfig = serde_json::from_slice(&read_admin_config(
                    Path::new(path), 64 * 1024,
                )?)?;
                if config.issuer != configured_issuer {
                    return Err("browser and resource issuer must match".into());
                }
                if config.allow_loopback_http && url::Url::parse(&config.public_origin)?.port() != Some(port) {
                    return Err("loopback browser origin must use the fixed service port".into());
                }
                Some(Arc::new(BrowserAuth::new(config)?))
            } else {
                None
            };
            if let Some(refresher)=refresher {
                let gateway=Arc::clone(&gateway);
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(refresher.interval()).await;
                        if let Ok(observation)=refresher.fetch().await {
                            let gateway=Arc::clone(&gateway);
                            let _=tokio::task::spawn_blocking(move ||gateway.rotate_identity_keys(observation)).await;
                        }
                    }
                });
            }
            let scheduler_root=root.clone();
            let scheduler_db=storage_path(&scheduler_root)?;
            tokio::spawn(connector_schedule::run_scheduler(scheduler_root,scheduler_db));
            tokio::spawn(Arc::clone(&gateway).run_saved_tasks());
            let router = Router::new()
                .route("/source", get(|| async {
                    let mut rsp = include_bytes!(concat!(env!("OUT_DIR"),"/source.zip")).as_slice().into_response();
                    rsp.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_static("application/zip"));
                    rsp.headers_mut().insert(header::CONTENT_DISPOSITION, header::HeaderValue::from_static("attachment; filename=\"souldex-enterprise-source.zip\""));
                    rsp.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
                    rsp
                }))
                .route(
                    "/health",
                    get(move || async move { Json(json!({"ready":true,"mode":mode})) }),
                )
                .route("/v1/jobs/verify-source", post(verify))
                .route("/v1/jobs/status", post(status))
                .route("/v1/jobs/cancel", post(cancel))
                .route("/v1/jobs/quality-csv",post(quality))
                .route("/v1/jobs/quality-csv/status",post(quality_status))
                .route("/v1/jobs/schema-csv",post(schema_csv))
                .route("/v1/jobs/schema-csv/status",post(schema_status))
                .route("/v1/jobs/schema-jsonl",post(schema_jsonl))
                .route("/v1/jobs/schema-jsonl/status",post(jsonl_schema_status))
                .route("/v1/jobs/schema-jsonl/compare",post(compare_jsonl_schemas))
                .route("/v1/investigations/run",post(investigation_run))
                .route("/v1/comparison-tasks/submit",post(saved_task_submit))
                .route("/v1/comparison-tasks/resume",post(saved_task_resume))
                .route("/v1/comparison-tasks/status",post(saved_task_status))
                .route("/v1/comparison-tasks/report",post(saved_task_report))
                .route("/v1/comparison-tasks/cancel",post(saved_task_cancel))
                .route("/v1/comparison-tasks/list",post(saved_task_list))
                .route("/v1/planning/preview",post(planning_preview))
                .route("/v1/planning/cancel",post(planning_cancel))
                .route("/v1/investigations/cancel",post(investigation_cancel))
                .route("/v1/reconciliations/run",post(reconciliation_run))
                .route("/v1/reconciliations/status",post(reconciliation_status))
                .route("/v1/reconciliations/cancel",post(reconciliation_cancel))
                .route("/v1/record-reconciliations/run",post(record_reconciliation_run))
                .route("/v1/record-reconciliations/status",post(record_reconciliation_status))
                .route("/v1/record-reconciliations/cancel",post(record_reconciliation_cancel))
                .route("/v1/document-search/run",post(document_search_run))
                .route("/v1/document-search/status",post(document_search_status))
                .route("/v1/document-search/cancel",post(document_search_cancel))
                .route("/v1/document-search/reopen",post(document_search_reopen))
                .route("/v1/document-search/detect-formats",post(document_format_detect))
                .route("/v1/pdf-search/run",post(pdf_search_run))
                .route("/v1/pdf-search/status",post(pdf_search_status))
                .route("/v1/pdf-search/cancel",post(pdf_search_cancel))
                .route("/v1/mixed-document-search/run",post(mixed_document_search_run))
                .route("/v1/mixed-document-search/status",post(mixed_document_search_status))
                .route("/v1/mixed-document-search/cancel",post(mixed_document_search_cancel))
                .route("/v1/audit/events",post(audit_events))
                .route("/v1/session/workspaces",post(session_workspaces))
                .route("/v1/session/sources",post(session_sources))
                .route("/v1/metrics/propose",post(metric_propose))
                .route("/v1/metrics/review",post(metric_review))
                .route("/v1/metrics/approve",post(metric_approve))
                .route("/v1/metrics/retire",post(metric_retire))
                .route("/v1/metrics/list",post(metric_list))
                .route("/v1/metrics/review-pending",post(metric_review_pending))
                .route("/v1/metrics/my-pending",post(metric_owner_pending))
                .route("/v1/metrics/my-draft",post(metric_owner_draft))
                .route("/v1/metrics/run",post(finance_run))
                .route("/v1/metrics/status",post(finance_status))
                .route("/v1/approvals/request-quality",post(request_quality_export))
                .route("/v1/approvals/review-pending",post(approval_review_pending))
                .route("/v1/approvals/review-quality",post(quality_approval_review))
                .route("/v1/approvals/status-quality",post(quality_approval_status))
                .route("/v1/approvals/approve-quality",post(quality_approval_approve))
                .route("/v1/approvals/release-quality",post(release_quality_export))
                .route("/v1/approvals/recover-quality",post(recover_quality_export))
                .route("/v1/approvals/request-finance",post(request_finance_export))
                .route("/v1/approvals/status-finance",post(finance_export_status))
                .route("/v1/approvals/review-finance",post(finance_export_review))
                .route("/v1/approvals/approve-finance",post(finance_export_approve))
                .route("/v1/approvals/release-finance",post(release_finance_export))
                .route("/v1/approvals/recover-finance",post(recover_finance_export))
                .route("/v1/approvals/request-grouped",post(request_grouped_export))
                .route("/v1/approvals/status-grouped",post(grouped_export_status))
                .route("/v1/approvals/pending-grouped",post(grouped_export_pending))
                .route("/v1/approvals/review-grouped",post(grouped_export_review))
                .route("/v1/approvals/approve-grouped",post(grouped_export_approve))
                .route("/v1/approvals/release-grouped",post(release_grouped_export))
                .route("/v1/approvals/recover-grouped",post(recover_grouped_export))
                .route("/v1/approvals/request-document",post(request_document_export))
                .route("/v1/approvals/status-document",post(document_export_status))
                .route("/v1/approvals/review-document",post(document_export_review))
                .route("/v1/approvals/approve-document",post(document_export_approve))
                .route("/v1/approvals/release-document",post(release_document_export))
                .route("/v1/approvals/recover-document",post(recover_document_export))
                .route("/v1/approvals/request-document-comparison",post(request_document_comparison_export))
                .route("/v1/approvals/status-document-comparison",post(document_comparison_export_status))
                .route("/v1/approvals/review-document-comparison",post(document_comparison_export_review))
                .route("/v1/approvals/approve-document-comparison",post(document_comparison_export_approve))
                .route("/v1/approvals/release-document-comparison",post(release_document_comparison_export))
                .route("/v1/approvals/recover-document-comparison",post(recover_document_comparison_export))
                .route("/workspace",get(browser_http::workspace))
                .route("/workspace/workspace.css",get(browser_http::stylesheet))
                .route("/workspace/workspace.js",get(browser_http::script))
                .route("/auth/login",post(browser_http::login))
                .route("/auth/callback",get(browser_http::callback))
                .route("/auth/logout",post(browser_http::logout))
                .route("/v1/browser/session",get(browser_http::session))
                .layer(DefaultBodyLimit::max(64 * 1024))
                .with_state(App {
                    gateway,
                    requests: Arc::new(Semaphore::new(16)),
                    browser,
                });
            // The pilot may be accessed on the service host. Production network
            // access requires a separately configured authenticated TLS boundary.
            let listener =
                tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
            println!("{}", listener.local_addr()?);
            axum::serve(listener, router).await?;
        }
        _ => return Err(
            "usage: souldex-enterprise verify-runtime DATA_RUNTIME | verify-standalone-runtime RUNTIME_ROOT TRUSTED_MANIFEST_SHA256 | admin PRIVATE_DIR | sync-scim PRIVATE_DIR SCIM_CONFIG | sync-source PRIVATE_DIR SOURCE_CONFIG | serve PRIVATE_DIR IDENTITY_CONFIG PORT [DATA_RUNTIME|- [JOB_TIMEOUT_SECONDS [BROWSER_CONFIG|- [SPILL_CONFIG|- [MODEL_PLANNER_CONFIG]]]]] | serve-standalone PRIVATE_DIR IDENTITY_CONFIG PORT RUNTIME_ROOT TRUSTED_MANIFEST_SHA256 [JOB_TIMEOUT_SECONDS [BROWSER_CONFIG|- [SPILL_CONFIG|- [MODEL_PLANNER_CONFIG]]]]"
                .into(),
        ),
    }
    Ok(())
}

#[cfg(test)]
mod config_tests {
    use super::{read_admin_config, Admin};
    use std::{fs, os::unix::fs::{symlink, PermissionsExt}};

    #[test]
    fn admin_config_is_regular_protected_and_bounded() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("identity.json");
        fs::write(&file, b"{}").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(read_admin_config(&file, 2).unwrap(), b"{}");
        assert!(read_admin_config(&file, 1).is_err());
        let alias = directory.path().join("alias.json");
        symlink(&file, &alias).unwrap();
        assert!(read_admin_config(&alias, 2).is_err());
        assert!(read_admin_config(directory.path(), 2).is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o660)).unwrap();
        assert!(read_admin_config(&file, 2).is_err());
    }

    #[test]
    fn queue_limit_admin_requires_integer_and_explicit_clear() {
        let parse = |json: &str| serde_json::from_str::<Admin>(json);
        assert!(matches!(parse(r#"{"operation":"saved_queue_limit_set","pending_per_tenant":3}"#), Ok(Admin::SavedQueueLimitSet {pending_per_tenant: 3})));
        for value in ["true", "null", "3.0", "\"3\"", "-1", "256"] {
            assert!(parse(&format!(r#"{{"operation":"saved_queue_limit_set","pending_per_tenant":{value}}}"#)).is_err());
        }
        assert!(parse(r#"{"operation":"saved_queue_limit_set"}"#).is_err());
        assert!(matches!(parse(r#"{"operation":"saved_queue_limit_clear"}"#), Ok(Admin::SavedQueueLimitClear)));
        assert!(matches!(parse(r#"{"operation":"saved_queue_limit_status"}"#), Ok(Admin::SavedQueueLimitStatus)));
    }
}
