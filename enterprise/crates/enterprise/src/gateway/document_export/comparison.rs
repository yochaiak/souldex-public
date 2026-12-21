//! Independently approved release of two comparable, verified literal searches.
use super::*;

const KIND: &str = "document-search-comparison-export-v1";
const CSV_NAME: &str = "document-search-comparison.csv";
const JSON_NAME: &str = "document-search-comparison-evidence.json";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentComparisonExportRequest {
    pub locators: [DocumentSearchReopen; 2],
    pub approval_key: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentComparisonExportLookup {
    pub tenant: String,
    pub workspace: String,
    pub sources: Vec<SourceRef>,
    pub approval_id: String,
    pub expected_document_receipt_sha256: [String; 2],
}

impl DocumentComparisonExportLookup {
    fn validate(&self) -> Result<()> {
        let [first, second] = &self.expected_document_receipt_sha256;
        if !opaque_digest(&self.approval_id)
            || !opaque_digest(first)
            || !opaque_digest(second)
            || first == second
        {
            return Err(GatewayError::Invalid);
        }
        validate_document_export_sources(&self.sources)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentComparisonExportDecision {
    pub lookup: DocumentComparisonExportLookup,
    pub action_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentComparisonExportRecovery {
    pub lookup: DocumentComparisonExportLookup,
    pub expected_consumption_receipt_sha256: String,
}

#[derive(Debug, Serialize)]
pub struct DocumentComparisonExportProposal {
    pub approval: ApprovalRecord,
    files: [FileManifest; 2],
    pub document_receipt_sha256: [String; 2],
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ComparisonRow {
    source: SourceRef,
    format: String,
    bytes: u64,
    lines: u64,
    first_matching_lines: u64,
    first_occurrences: u64,
    first_returned_passages: usize,
    second_matching_lines: u64,
    second_occurrences: u64,
    second_returned_passages: usize,
    pdf_pages: Option<usize>,
    pdf_pages_without_text: Option<usize>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ComparisonEvidence {
    kind: String,
    owner: String,
    searches: [Evidence; 2],
    rows: Vec<ComparisonRow>,
}

fn comparison_sources(locators: &[DocumentSearchReopen; 2]) -> Result<Vec<SourceRef>> {
    let [first, second] = locators;
    let sources = first.sources()?;
    second.sources()?;
    // The approval investigation custody binds the ordered current source
    // list, not merely its membership. Each original has to match it.
    if first.tenant != second.tenant
        || first.workspace != second.workspace
        || first.policy_revision != second.policy_revision
        || first.documents != second.documents
        || first.search_id == second.search_id
        || first.job_id == second.job_id
        || first.receipt_sha256 == second.receipt_sha256
    {
        return Err(GatewayError::Conflict);
    }
    Ok(sources)
}

fn pdf_coverage_equal(a: &crate::pdf_reader::PdfCoverage, b: &crate::pdf_reader::PdfCoverage) -> bool {
    a.document == b.document
        && a.bytes == b.bytes
        && a.lines == b.lines
        && a.page_count == b.page_count
        && a.text_pages == b.text_pages
        && a.pages_without_text == b.pages_without_text
        && a.extracted_bytes == b.extracted_bytes
        && a.pages.len() == b.pages.len()
        && a.pages.iter().zip(&b.pages).all(|(a, b)| {
            a.page == b.page
                && a.text_sha256 == b.text_sha256
                && a.has_text == b.has_text
                && a.extracted_bytes == b.extracted_bytes
                && a.lines == b.lines
        })
}

fn comparison_rows(searches: &[Checked; 2]) -> Result<Vec<ComparisonRow>> {
    let [first, second] = searches;
    let (first_text, first_pdf) = first.report.parts();
    let (second_text, second_pdf) = second.report.parts();
    let mut rows = Vec::with_capacity(first.evidence.locator.documents.len());
    let (mut ti, mut pi) = (0, 0);
    for doc in &first.evidence.locator.documents {
        let source = doc.source().clone();
        let row = match doc {
            MixedDocument::Text(document) => {
                let a = first_text
                    .and_then(|report| report.sources.get(ti))
                    .ok_or(GatewayError::SourceChanged)?;
                let b = second_text
                    .and_then(|report| report.sources.get(ti))
                    .ok_or(GatewayError::SourceChanged)?;
                if a.document != *document || b.document != *document
                    || a.bytes != b.bytes || a.lines != b.lines
                {
                    return Err(GatewayError::SourceChanged);
                }
                ti += 1;
                ComparisonRow {
                    source,
                    format: match document.format {
                        TextFormat::Text => "text",
                        TextFormat::Markdown => "markdown",
                    }.into(),
                    bytes: a.bytes,
                    lines: a.lines,
                    first_matching_lines: a.matching_lines,
                    first_occurrences: a.occurrences,
                    first_returned_passages: a.returned_passages,
                    second_matching_lines: b.matching_lines,
                    second_occurrences: b.occurrences,
                    second_returned_passages: b.returned_passages,
                    pdf_pages: None,
                    pdf_pages_without_text: None,
                }
            }
            MixedDocument::Pdf(document) => {
                let a = first_pdf
                    .and_then(|report| report.sources.get(pi))
                    .ok_or(GatewayError::SourceChanged)?;
                let b = second_pdf
                    .and_then(|report| report.sources.get(pi))
                    .ok_or(GatewayError::SourceChanged)?;
                if a.document != *document || !pdf_coverage_equal(a, b) {
                    return Err(GatewayError::SourceChanged);
                }
                pi += 1;
                ComparisonRow {
                    source,
                    format: "pdf".into(),
                    bytes: a.bytes,
                    lines: a.lines,
                    first_matching_lines: a.matching_lines,
                    first_occurrences: a.occurrences,
                    first_returned_passages: a.returned_passages,
                    second_matching_lines: b.matching_lines,
                    second_occurrences: b.occurrences,
                    second_returned_passages: b.returned_passages,
                    pdf_pages: Some(a.page_count),
                    pdf_pages_without_text: Some(a.pages_without_text),
                }
            }
        };
        rows.push(row);
    }
    Ok(rows)
}

fn comparison_csv(rows: &[ComparisonRow]) -> String {
    let mut csv = [
        "source_id",
        "format",
        "source_version",
        "acl_revision",
        "bytes",
        "lines",
        "first_matching_lines",
        "first_occurrences",
        "first_returned_passages",
        "second_matching_lines",
        "second_occurrences",
        "second_returned_passages",
        "pdf_pages",
        "pdf_pages_without_text",
    ]
    .iter()
    .map(|column| csv_cell(column))
    .collect::<Vec<_>>()
    .join(",");
    csv.push_str("\r\n");
    for row in rows {
        let fields = [
            format!("text:{}", row.source.id),
            row.format.clone(),
            format!("sha256:{}", row.source.version),
            format!("integer:{}", row.source.acl_revision),
            format!("integer:{}", row.bytes),
            format!("integer:{}", row.lines),
            format!("integer:{}", row.first_matching_lines),
            format!("integer:{}", row.first_occurrences),
            format!("integer:{}", row.first_returned_passages),
            format!("integer:{}", row.second_matching_lines),
            format!("integer:{}", row.second_occurrences),
            format!("integer:{}", row.second_returned_passages),
            row.pdf_pages.map(|n| format!("integer:{n}")).unwrap_or_default(),
            row.pdf_pages_without_text.map(|n| format!("integer:{n}")).unwrap_or_default(),
        ];
        csv.push_str(&fields.iter().map(|value| csv_cell(value)).collect::<Vec<_>>().join(","));
        csv.push_str("\r\n");
    }
    csv
}

struct CheckedComparison {
    searches: [Checked; 2],
    artifact: Artifact,
    artifact_json: String,
}

impl CheckedComparison {
    fn receipt_sha256(&self) -> [String; 2] {
        self.searches.each_ref().map(|checked| checked.original.sha256.clone())
    }
}

impl Gateway {
    fn document_comparison_export_destination(scope: &Scope, sources: &[SourceRef]) -> Result<String> {
        let ordered = sources
            .iter()
            .map(|source| (&source.id, &source.version, source.acl_revision))
            .collect::<Vec<_>>();
        Self::request_hash((KIND, &scope.tenant, &scope.workspace, &scope.actor, ordered))
    }

    fn document_comparison_export_id(scope: &Scope, key: &str) -> Result<String> {
        Self::request_hash(("document-search-comparison-export-approval-v1", scope, key))
    }

    fn document_comparison_export_material(
        &self,
        state: &State,
        ctx: &ExecutionContext,
        owner: &Scope,
        locators: &[DocumentSearchReopen; 2],
    ) -> Result<CheckedComparison> {
        comparison_sources(locators)?;
        for locator in locators {
            self.check_document_export_scope(ctx, owner, locator)?;
        }
        let searches = [
            self.document_export_material(owner, &locators[0])?,
            self.document_export_material(owner, &locators[1])?,
        ];
        let (Some(first_query), Some(second_query)) = (
            searches[0].evidence.plan.get("query").and_then(serde_json::Value::as_str),
            searches[1].evidence.plan.get("query").and_then(serde_json::Value::as_str),
        ) else {
            return Err(GatewayError::SourceChanged);
        };
        if first_query == second_query {
            return Err(GatewayError::Conflict);
        }
        for checked in &searches {
            self.verify_document_export_job(state, ctx, owner, checked)?;
        }
        let evidence = ComparisonEvidence {
            kind: KIND.into(),
            owner: owner.actor.clone(),
            searches: searches.each_ref().map(|checked| checked.evidence.clone()),
            rows: comparison_rows(&searches)?,
        };
        let json =
            serde_json::to_string_pretty(&evidence).map_err(|_| GatewayError::Unavailable)? + "\n";
        let artifact = Artifact {
            kind: KIND.into(),
            files: [
                ExportFile::new(CSV_NAME, "text/csv; charset=utf-8", comparison_csv(&evidence.rows)),
                ExportFile::new(JSON_NAME, "application/json", json),
            ],
        };
        let artifact_json =
            serde_json::to_string(&artifact).map_err(|_| GatewayError::Unavailable)?;
        Ok(CheckedComparison { searches, artifact, artifact_json })
    }

    fn document_comparison_export_guard(
        &self,
        db: &rusqlite::Connection,
        ctx: &ExecutionContext,
        owner: &Scope,
        checked: &CheckedComparison,
    ) -> std::result::Result<(), StoreError> {
        // Both original completed investigations and their exact current
        // source identities must survive the same guarded transaction.
        for search in &checked.searches {
            self.document_export_job_guard(db, ctx, owner, search)?;
        }
        let artifact_digest = format!("{:x}", Sha256::digest(checked.artifact_json.as_bytes()));
        self.receipt_bytes(&artifact_digest)
            .map_err(|_| StoreError::Conflict)?;
        Ok(())
    }

    fn check_document_comparison_export(
        &self,
        state: &State,
        ctx: &ExecutionContext,
        approval: &ApprovalRecord,
    ) -> Result<CheckedComparison> {
        if approval.operation.destination_sha256
            != Self::document_comparison_export_destination(&approval.scope, ctx.sources())?
        {
            return Err(GatewayError::Conflict);
        }
        let artifact_json =
            String::from_utf8(self.receipt_bytes(&approval.operation.artifact_sha256)?)
                .map_err(|_| GatewayError::SourceChanged)?;
        let artifact: Artifact =
            serde_json::from_str(&artifact_json).map_err(|_| GatewayError::SourceChanged)?;
        let evidence: ComparisonEvidence = serde_json::from_str(&artifact.files[1].content)
            .map_err(|_| GatewayError::SourceChanged)?;
        if artifact.kind != KIND || evidence.kind != KIND
            || evidence.owner != approval.scope.actor
            || evidence.searches.iter().any(|search| {
                search.kind != super::KIND
                    || search.owner != approval.scope.actor
                    || search.locator.policy_revision != approval.policy_revision
            })
        {
            return Err(GatewayError::SourceChanged);
        }
        let locators = evidence.searches.map(|search| search.locator);
        let checked = self.document_comparison_export_material(state, ctx, &approval.scope, &locators)?;
        if checked.artifact != artifact || checked.artifact_json != artifact_json {
            return Err(GatewayError::SourceChanged);
        }
        Ok(checked)
    }

    pub fn request_document_comparison_export(
        &self,
        token: &str,
        request: &DocumentComparisonExportRequest,
    ) -> Result<DocumentComparisonExportProposal> {
        let sources = comparison_sources(&request.locators)?;
        if !(1..=86400).contains(&request.ttl_seconds)
            || request.approval_key.len() != 32
            || !request.approval_key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        // Reopen both already completed searches as the owner before
        // reconstructing the proposed exact export. Neither creates a job.
        let reopened = [
            serde_json::to_value(self.reopen_document_search(token, &request.locators[0])?)
                .map_err(|_| GatewayError::Unavailable)?,
            serde_json::to_value(self.reopen_document_search(token, &request.locators[1])?)
                .map_err(|_| GatewayError::Unavailable)?,
        ];
        self.governed_sources(
            token,
            &request.locators[0].tenant,
            &request.locators[0].workspace,
            &sources,
            &request.approval_key,
            Action::Export,
            |state, ctx, _| {
                let id = Self::document_comparison_export_id(ctx.scope(), &request.approval_key)?;
                let checked = self.document_comparison_export_material(state, ctx, ctx.scope(), &request.locators)?;
                for (original, search) in reopened.iter().zip(&checked.searches) {
                    if original.get("plan") != Some(&search.evidence.plan)
                        || original.get("view").and_then(|v| v.get("result")) != Some(&search.evidence.result)
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                }
                let persisted = self.persist_receipt(KIND, &checked.artifact)?;
                let operation = ProposedOperation {
                    artifact_sha256: persisted.sha256,
                    destination_sha256: Self::document_comparison_export_destination(ctx.scope(), ctx.sources())?,
                };
                let approval = match state.approvals.request_guarded(
                    ctx,
                    &id,
                    &operation,
                    request.ttl_seconds,
                    |db| self.document_comparison_export_guard(db, ctx, ctx.scope(), &checked),
                ) {
                    Ok(approval) => approval,
                    Err(StoreError::Conflict) => {
                        let approval = state.approvals.inspect(ctx, &id)?;
                        if approval.operation != operation || approval.requested_ttl_seconds != request.ttl_seconds {
                            return Err(GatewayError::Conflict);
                        }
                        approval
                    }
                    Err(error) => return Err(error.into()),
                };
                let current = self.check_document_comparison_export(state, ctx, &approval)?;
                let approval = state.approvals.inspect(ctx, &id)?;
                Ok(DocumentComparisonExportProposal {
                    approval,
                    files: current.artifact.files.each_ref().map(ExportFile::manifest),
                    document_receipt_sha256: current.receipt_sha256(),
                })
            },
        )
    }

    fn with_document_comparison_export<T>(
        &self,
        token: &str,
        lookup: &DocumentComparisonExportLookup,
        action: Action,
        apply: impl FnOnce(&mut State, &ExecutionContext, ApprovalRecord, CheckedComparison) -> Result<T>,
    ) -> Result<T> {
        lookup.validate()?;
        self.governed_sources(
            token,
            &lookup.tenant,
            &lookup.workspace,
            &lookup.sources,
            &lookup.approval_id,
            action,
            |state, ctx, _| {
                let approval = state.approvals.inspect(ctx, &lookup.approval_id)?;
                let checked = self.check_document_comparison_export(state, ctx, &approval)?;
                if lookup.expected_document_receipt_sha256 != checked.receipt_sha256() {
                    return Err(GatewayError::Conflict);
                }
                let approval = state.approvals.inspect(ctx, &lookup.approval_id)?;
                apply(state, ctx, approval, checked)
            },
        )
    }

    pub fn document_comparison_export_status(
        &self,
        token: &str,
        lookup: &DocumentComparisonExportLookup,
    ) -> Result<ApprovalRecord> {
        self.with_document_comparison_export(token, lookup, Action::Export, |_, _, approval, _| Ok(approval))
    }

    pub fn document_comparison_export_review(
        &self,
        token: &str,
        lookup: &DocumentComparisonExportLookup,
    ) -> Result<FinanceExportReview> {
        self.with_document_comparison_export(
            token,
            lookup,
            Action::ApproveOperation,
            |_, _, approval, checked| {
                Self::document_decision_live(&approval)?;
                Ok(FinanceExportReview { approval, artifact_json: checked.artifact_json })
            },
        )
    }

    pub fn document_comparison_export_approve(
        &self,
        token: &str,
        request: &DocumentComparisonExportDecision,
    ) -> Result<ApprovalRecord> {
        self.with_document_comparison_export(
            token,
            &request.lookup,
            Action::ApproveOperation,
            |state, ctx, before, checked| {
                let approval = state.approvals.approve_guarded(
                    ctx,
                    &request.lookup.approval_id,
                    &request.action_sha256,
                    |db| self.document_comparison_export_guard(db, ctx, &before.scope, &checked),
                )?;
                self.check_document_comparison_export(state, ctx, &approval)?;
                state.approvals.inspect(ctx, &request.lookup.approval_id).map_err(Into::into)
            },
        )
    }

    pub fn release_document_comparison_export(
        &self,
        token: &str,
        lookup: &DocumentComparisonExportLookup,
    ) -> Result<FinanceExportRelease> {
        self.with_document_comparison_export(
            token,
            lookup,
            Action::Export,
            |state, ctx, approval, checked| {
                let consumption = state.approvals.consume_guarded(
                    ctx,
                    &lookup.approval_id,
                    &approval.operation,
                    |db| self.document_comparison_export_guard(db, ctx, &approval.scope, &checked),
                )?;
                self.check_document_comparison_export(state, ctx, &approval)?;
                let current = state.approvals.inspect(ctx, &lookup.approval_id)?;
                Self::document_decision_live(&current)?;
                Ok(FinanceExportRelease { artifact_json: checked.artifact_json, consumption })
            },
        )
    }

    pub fn recover_document_comparison_export(
        &self,
        token: &str,
        request: &DocumentComparisonExportRecovery,
    ) -> Result<FinanceExportRelease> {
        self.with_document_comparison_export(
            token,
            &request.lookup,
            Action::Export,
            |state, ctx, approval, checked| {
                let consumption = state.approvals.recover_consumed_guarded(
                    ctx,
                    &request.lookup.approval_id,
                    &approval.operation,
                    &request.expected_consumption_receipt_sha256,
                    |db| self.document_comparison_export_guard(db, ctx, &approval.scope, &checked),
                )?;
                let current = state.approvals.inspect(ctx, &request.lookup.approval_id)?;
                Self::document_decision_live(&current)?;
                Ok(FinanceExportRelease { artifact_json: checked.artifact_json, consumption })
            },
        )
    }
}
