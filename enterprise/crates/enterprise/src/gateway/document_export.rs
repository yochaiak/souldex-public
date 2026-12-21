//! Independently approved release of an immutable, verified document result.
use super::{
    document_reopen::SearchPlan,
    document_search::StoredDocumentSearch,
    finance_export::{
        csv_cell, ExportFile, FileManifest, FinanceExportRelease, FinanceExportReview,
    },
    mixed_document_search::StoredMixedSearch,
    pdf_search::StoredPdfSearch,
    *,
};
use crate::{
    approvals::{ApprovalRecord, ProposedOperation},
    audit::{verify_approval_investigation_in_transaction, wall_ms},
    document_reader::{SearchReport, TextFormat},
    pdf_reader::PdfSearchReport,
};
use std::collections::HashSet;

mod comparison;
pub use comparison::*;

const KIND: &str = "document-search-report-export-v1";
const CSV_NAME: &str = "document-search-citations.csv";
const JSON_NAME: &str = "document-search-evidence.json";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentExportRequest {
    pub locator: DocumentSearchReopen,
    pub approval_key: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentExportLookup {
    pub tenant: String,
    pub workspace: String,
    pub sources: Vec<SourceRef>,
    pub approval_id: String,
    pub expected_document_receipt_sha256: String,
}

fn validate_document_export_sources(sources: &[SourceRef]) -> Result<()> {
    if !(1..=crate::document_reader::MAX_SOURCES).contains(&sources.len()) {
        return Err(GatewayError::Invalid);
    }
    let mut ids = HashSet::with_capacity(sources.len());
    for source in sources {
        source.validate()?;
        if !opaque_digest(&source.version) || !ids.insert(&source.id) {
            return Err(GatewayError::Invalid);
        }
    }
    Ok(())
}

impl DocumentExportLookup {
    fn validate(&self) -> Result<()> {
        if !opaque_digest(&self.approval_id)
            || !opaque_digest(&self.expected_document_receipt_sha256)
        {
            return Err(GatewayError::Invalid);
        }
        validate_document_export_sources(&self.sources)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentExportDecision {
    pub lookup: DocumentExportLookup,
    pub action_sha256: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentExportRecovery {
    pub lookup: DocumentExportLookup,
    pub expected_consumption_receipt_sha256: String,
}

#[derive(Debug, Serialize)]
pub struct DocumentExportProposal {
    pub approval: ApprovalRecord,
    files: [FileManifest; 2],
    pub document_receipt_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    kind: String,
    owner: String,
    locator: DocumentSearchReopen,
    plan: serde_json::Value,
    result: serde_json::Value,
    reader_sha256: Option<String>,
    runtime_sha256: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Artifact {
    kind: String,
    files: [ExportFile; 2],
}

enum Report {
    Text(SearchReport),
    Pdf(PdfSearchReport),
    Mixed(MixedSearchReport),
}

impl Report {
    fn parts(&self) -> (Option<&SearchReport>, Option<&PdfSearchReport>) {
        match self {
            Self::Text(text) => (Some(text), None),
            Self::Pdf(pdf) => (None, Some(pdf)),
            Self::Mixed(mixed) => (Some(&mixed.text), Some(&mixed.pdf)),
        }
    }

    fn value(&self) -> Result<serde_json::Value> {
        match self {
            Self::Text(report) => serde_json::to_value(report),
            Self::Pdf(report) => serde_json::to_value(report),
            Self::Mixed(report) => serde_json::to_value(report),
        }
        .map_err(|_| GatewayError::Unavailable)
    }
}

#[derive(Default)]
struct CitationRow<'a> {
    kind: &'static str,
    source: Option<&'a SourceRef>,
    format: &'static str,
    page: Option<u64>,
    line: Option<u64>,
    line_start_byte: Option<u64>,
    quote_start_byte: Option<u64>,
    match_start_byte: Option<u64>,
    matching_lines: Option<u64>,
    occurrences: Option<u64>,
    returned_passages: Option<u64>,
    pages_without_text: Option<u64>,
    exact_quote: Option<&'a str>,
}

impl CitationRow<'_> {
    fn write(self, csv: &mut String) {
        let integer =
            |value: Option<u64>| value.map(|n| format!("integer:{n}")).unwrap_or_default();
        let fields = [
            self.kind.to_owned(),
            self.source
                .map(|s| format!("text:{}", s.id))
                .unwrap_or_default(),
            self.format.to_owned(),
            self.source
                .map(|s| format!("sha256:{}", s.version))
                .unwrap_or_default(),
            integer(self.page),
            integer(self.line),
            integer(self.line_start_byte),
            integer(self.quote_start_byte),
            integer(self.match_start_byte),
            integer(self.matching_lines),
            integer(self.occurrences),
            integer(self.returned_passages),
            integer(self.pages_without_text),
            self.exact_quote
                .map(|text| format!("text:{text}"))
                .unwrap_or_default(),
        ];
        for (index, field) in fields.iter().enumerate() {
            if index != 0 {
                csv.push(',');
            }
            csv.push_str(&csv_cell(field));
        }
        csv.push_str("\r\n");
    }
}

fn document_csv(locator: &DocumentSearchReopen, report: &Report) -> Result<String> {
    let (text, pdf) = report.parts();
    let mut csv = [
        "record_type",
        "source_id",
        "format",
        "source_version",
        "page",
        "line",
        "line_start_byte",
        "quote_start_byte",
        "match_start_byte",
        "matching_lines",
        "occurrences",
        "returned_passages",
        "pages_without_text",
        "exact_quote",
    ]
    .iter()
    .map(|column| csv_cell(column))
    .collect::<Vec<_>>()
    .join(",");
    csv.push_str("\r\n");
    let query = text
        .map(|r| r.query.as_str())
        .or_else(|| pdf.map(|r| r.query.as_str()))
        .ok_or(GatewayError::SourceChanged)?;
    CitationRow {
        kind: "summary",
        exact_quote: Some(query),
        matching_lines: Some(
            text.map_or(0, |r| r.matching_lines) + pdf.map_or(0, |r| r.matching_lines),
        ),
        occurrences: Some(text.map_or(0, |r| r.occurrences) + pdf.map_or(0, |r| r.occurrences)),
        returned_passages: Some(
            text.map_or(0, |r| r.passages.len() as u64)
                + pdf.map_or(0, |r| r.passages.len() as u64),
        ),
        pages_without_text: Some(pdf.map_or(0, |r| r.pages_without_text as u64)),
        ..Default::default()
    }
    .write(&mut csv);
    let (mut text_index, mut pdf_index) = (0, 0);
    for document in &locator.documents {
        let source = Some(document.source());
        match document {
            MixedDocument::Text(document) => {
                let report = text.ok_or(GatewayError::SourceChanged)?;
                let coverage = report
                    .sources
                    .get(text_index)
                    .ok_or(GatewayError::SourceChanged)?;
                let format = match document.format {
                    TextFormat::Text => "text",
                    TextFormat::Markdown => "markdown",
                };
                CitationRow {
                    kind: "source",
                    source,
                    format,
                    matching_lines: Some(coverage.matching_lines),
                    occurrences: Some(coverage.occurrences),
                    returned_passages: Some(coverage.returned_passages as u64),
                    pages_without_text: Some(0),
                    ..Default::default()
                }
                .write(&mut csv);
                for passage in report
                    .passages
                    .iter()
                    .filter(|p| p.source_index == text_index)
                {
                    CitationRow {
                        kind: "quote",
                        source,
                        format,
                        line: Some(passage.line),
                        line_start_byte: Some(passage.line_start_byte),
                        quote_start_byte: Some(passage.quote_start_byte),
                        match_start_byte: Some(passage.match_start_byte),
                        occurrences: Some(passage.line_occurrences),
                        exact_quote: Some(&passage.quote),
                        ..Default::default()
                    }
                    .write(&mut csv);
                }
                text_index += 1;
            }
            MixedDocument::Pdf(_) => {
                let report = pdf.ok_or(GatewayError::SourceChanged)?;
                let coverage = report
                    .sources
                    .get(pdf_index)
                    .ok_or(GatewayError::SourceChanged)?;
                CitationRow {
                    kind: "source",
                    source,
                    format: "pdf",
                    matching_lines: Some(coverage.matching_lines),
                    occurrences: Some(coverage.occurrences),
                    returned_passages: Some(coverage.returned_passages as u64),
                    pages_without_text: Some(coverage.pages_without_text as u64),
                    ..Default::default()
                }
                .write(&mut csv);
                for witness in report
                    .passages
                    .iter()
                    .filter(|p| p.source_index == pdf_index)
                {
                    let passage = &witness.passage;
                    CitationRow {
                        kind: "quote",
                        source,
                        format: "pdf",
                        page: Some(passage.page as u64),
                        line: Some(passage.line),
                        quote_start_byte: Some(passage.quote_start_byte),
                        match_start_byte: Some(passage.match_start_byte),
                        occurrences: Some(passage.line_occurrences),
                        exact_quote: Some(&passage.quote),
                        ..Default::default()
                    }
                    .write(&mut csv);
                }
                pdf_index += 1;
            }
        }
    }
    Ok(csv)
}

impl Artifact {
    fn new(evidence: &Evidence, report: &Report) -> Result<Self> {
        let json =
            serde_json::to_string_pretty(evidence).map_err(|_| GatewayError::Unavailable)? + "\n";
        Ok(Self {
            kind: KIND.into(),
            files: [
                ExportFile::new(
                    CSV_NAME,
                    "text/csv; charset=utf-8",
                    document_csv(&evidence.locator, report)?,
                ),
                ExportFile::new(JSON_NAME, "application/json", json),
            ],
        })
    }
}

struct Checked {
    evidence: Evidence,
    report: Report,
    artifact: Artifact,
    artifact_json: String,
    original: ArtifactRef,
    job_hash: String,
    parent_hash: String,
    objects: Vec<ObjectIdentity>,
}

impl Gateway {
    fn document_export_destination(scope: &Scope, sources: &[SourceRef]) -> Result<String> {
        let ordered = sources
            .iter()
            .map(|s| (&s.id, &s.version, s.acl_revision))
            .collect::<Vec<_>>();
        Self::request_hash((KIND, &scope.tenant, &scope.workspace, &scope.actor, ordered))
    }

    fn document_export_id(scope: &Scope, key: &str) -> Result<String> {
        Self::request_hash(("document-search-export-approval-v1", scope, key))
    }

    // Read the exact immutable result, verify its typed coverage, and bind
    // it to the original current source object identities and hashed plan.
    fn document_export_material(
        &self,
        owner: &Scope,
        locator: &DocumentSearchReopen,
    ) -> Result<Checked> {
        let original = ArtifactRef {
            reference: locator.receipt_kind()?.into(),
            sha256: locator.receipt_sha256.clone(),
        };
        let bytes = self.receipt_bytes(&original.sha256)?;
        let plan = locator.plan_from_receipt(&original.reference, &bytes)?;
        let (plan_value, report, reader_sha256, runtime_sha256, objects, job_hash, parent_hash) =
            match plan {
                SearchPlan::Text(plan) => {
                    let stored: StoredDocumentSearch =
                        serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
                    stored
                        .report
                        .validate(&plan.documents, &plan.query, plan.limit)
                        .map_err(|_| GatewayError::SourceChanged)?;
                    if stored.objects != self.document_input_objects(&plan)?
                        || stored
                            .report
                            .sources
                            .iter()
                            .zip(&stored.objects)
                            .any(|(s, o)| s.bytes != o.bytes)
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                    let job_hash = Self::document_hash(&plan, &stored.reader_sha256)?;
                    (
                        serde_json::to_value(&plan),
                        Report::Text(stored.report),
                        Some(stored.reader_sha256),
                        None,
                        stored.objects,
                        job_hash,
                        plan.parent_hash()?,
                    )
                }
                SearchPlan::Pdf(plan) => {
                    let stored: StoredPdfSearch =
                        serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
                    if !stored
                        .report
                        .validate(&plan.documents, &plan.query, plan.limit)
                        || stored.objects != self.pdf_objects(&plan)?
                        || stored
                            .report
                            .sources
                            .iter()
                            .zip(&stored.objects)
                            .any(|(s, o)| s.bytes != o.bytes)
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                    let job_hash = Self::pdf_hash(&plan, &stored.runtime_sha256)?;
                    (
                        serde_json::to_value(&plan),
                        Report::Pdf(stored.report),
                        None,
                        Some(stored.runtime_sha256),
                        stored.objects,
                        job_hash,
                        plan.parent_hash()?,
                    )
                }
                SearchPlan::Mixed(plan) => {
                    let stored: StoredMixedSearch =
                        serde_json::from_slice(&bytes).map_err(|_| GatewayError::SourceChanged)?;
                    if !stored.report.validate(&plan)
                        || stored.objects != self.mixed_search_objects(&plan)?
                    {
                        return Err(GatewayError::SourceChanged);
                    }
                    let (mut text, mut pdf) = (
                        stored.report.text.sources.iter(),
                        stored.report.pdf.sources.iter(),
                    );
                    for (doc, object) in plan.documents.iter().zip(&stored.objects) {
                        let bytes = match doc {
                            MixedDocument::Text(_) => text.next().map(|s| s.bytes),
                            MixedDocument::Pdf(_) => pdf.next().map(|s| s.bytes),
                        };
                        if bytes != Some(object.bytes) {
                            return Err(GatewayError::SourceChanged);
                        }
                    }
                    let job_hash = Self::mixed_search_hash(
                        &plan,
                        &stored.reader_sha256,
                        &stored.runtime_sha256,
                    )?;
                    (
                        serde_json::to_value(&plan),
                        Report::Mixed(stored.report),
                        Some(stored.reader_sha256),
                        Some(stored.runtime_sha256),
                        stored.objects,
                        job_hash,
                        plan.parent_hash()?,
                    )
                }
            };
        let evidence = Evidence {
            kind: KIND.into(),
            owner: owner.actor.clone(),
            locator: locator.clone(),
            plan: plan_value.map_err(|_| GatewayError::Unavailable)?,
            result: report.value()?,
            reader_sha256,
            runtime_sha256,
        };
        let artifact = Artifact::new(&evidence, &report)?;
        let artifact_json =
            serde_json::to_string(&artifact).map_err(|_| GatewayError::Unavailable)?;
        Ok(Checked {
            evidence,
            report,
            artifact,
            artifact_json,
            original,
            job_hash,
            parent_hash,
            objects,
        })
    }

    fn check_document_export_scope(
        &self,
        ctx: &ExecutionContext,
        owner: &Scope,
        locator: &DocumentSearchReopen,
    ) -> Result<()> {
        if owner.tenant != locator.tenant
            || owner.workspace != locator.workspace
            || locator.tenant != ctx.scope().tenant
            || locator.workspace != ctx.scope().workspace
            || locator.policy_revision != ctx.policy_revision()
            || locator.sources()?.as_slice() != ctx.sources()
        {
            return Err(GatewayError::Conflict);
        }
        Ok(())
    }

    fn verify_document_export_job(
        &self,
        state: &State,
        ctx: &ExecutionContext,
        owner: &Scope,
        checked: &Checked,
    ) -> Result<()> {
        let locator = &checked.evidence.locator;
        state.audit.verify_approval_investigation(
            ctx,
            owner,
            &locator.job_id,
            &checked.job_hash,
            &checked.original,
            &locator.search_id,
            &checked.parent_hash,
        )?;
        Ok(())
    }

    fn document_export_job_guard(
        &self,
        db: &rusqlite::Connection,
        ctx: &ExecutionContext,
        owner: &Scope,
        checked: &Checked,
    ) -> std::result::Result<(), StoreError> {
        let locator = &checked.evidence.locator;
        verify_approval_investigation_in_transaction(
            db,
            ctx,
            owner,
            &locator.job_id,
            &checked.job_hash,
            &checked.original,
            &locator.search_id,
            &checked.parent_hash,
        )?;
        self.receipt_bytes(&checked.original.sha256)
            .map_err(|_| StoreError::Conflict)?;
        for (document, object) in locator.documents.iter().zip(&checked.objects) {
            if self
                .object_identity(&document.source().version)
                .map_err(|_| StoreError::Conflict)?
                != *object
            {
                return Err(StoreError::Conflict);
            }
        }
        Ok(())
    }

    fn document_export_guard(
        &self,
        db: &rusqlite::Connection,
        ctx: &ExecutionContext,
        owner: &Scope,
        checked: &Checked,
    ) -> std::result::Result<(), StoreError> {
        self.document_export_job_guard(db, ctx, owner, checked)?;
        let artifact_digest = format!("{:x}", Sha256::digest(checked.artifact_json.as_bytes()));
        self.receipt_bytes(&artifact_digest)
            .map_err(|_| StoreError::Conflict)?;
        Ok(())
    }

    fn check_document_export(
        &self,
        state: &State,
        ctx: &ExecutionContext,
        approval: &ApprovalRecord,
    ) -> Result<Checked> {
        if approval.operation.destination_sha256
            != Self::document_export_destination(&approval.scope, ctx.sources())?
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
            || evidence.locator.policy_revision != approval.policy_revision
        {
            return Err(GatewayError::SourceChanged);
        }
        self.check_document_export_scope(ctx, &approval.scope, &evidence.locator)?;
        let checked = self.document_export_material(&approval.scope, &evidence.locator)?;
        if checked.evidence != evidence
            || checked.artifact != artifact
            || checked.artifact_json != artifact_json
        {
            return Err(GatewayError::SourceChanged);
        }
        self.verify_document_export_job(state, ctx, &approval.scope, &checked)?;
        Ok(checked)
    }

    pub fn request_document_export(
        &self,
        token: &str,
        request: &DocumentExportRequest,
    ) -> Result<DocumentExportProposal> {
        let locator = &request.locator;
        let sources = locator.sources()?;
        if !(1..=86400).contains(&request.ttl_seconds)
            || request.approval_key.len() != 32
            || !request
                .approval_key
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        // Owner's ordinary status replay verifies all current exact text/PDF
        // witnesses before the immutable release is proposed. No second job.
        let reopened = serde_json::to_value(self.reopen_document_search(token, locator)?)
            .map_err(|_| GatewayError::Unavailable)?;
        self.governed_sources(
            token,
            &locator.tenant,
            &locator.workspace,
            &sources,
            &request.approval_key,
            Action::Export,
            |state, ctx, _| {
                let id = Self::document_export_id(ctx.scope(), &request.approval_key)?;
                self.check_document_export_scope(ctx, ctx.scope(), locator)?;
                let checked = self.document_export_material(ctx.scope(), locator)?;
                if reopened.get("plan") != Some(&checked.evidence.plan)
                    || reopened.get("view").and_then(|v| v.get("result"))
                        != Some(&checked.evidence.result)
                {
                    return Err(GatewayError::SourceChanged);
                }
                self.verify_document_export_job(state, ctx, ctx.scope(), &checked)?;
                let persisted = self.persist_receipt(KIND, &checked.artifact)?;
                let operation = ProposedOperation {
                    artifact_sha256: persisted.sha256,
                    destination_sha256: Self::document_export_destination(
                        ctx.scope(),
                        ctx.sources(),
                    )?,
                };
                let approval = match state.approvals.request_guarded(
                    ctx,
                    &id,
                    &operation,
                    request.ttl_seconds,
                    |db| self.document_export_guard(db, ctx, ctx.scope(), &checked),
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
                let current = self.check_document_export(state, ctx, &approval)?;
                let approval = state.approvals.inspect(ctx, &id)?;
                Ok(DocumentExportProposal {
                    approval,
                    files: current.artifact.files.each_ref().map(ExportFile::manifest),
                    document_receipt_sha256: current.original.sha256,
                })
            },
        )
    }

    fn with_document_export<T>(
        &self,
        token: &str,
        lookup: &DocumentExportLookup,
        action: Action,
        apply: impl FnOnce(&mut State, &ExecutionContext, ApprovalRecord, Checked) -> Result<T>,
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
                let checked = self.check_document_export(state, ctx, &approval)?;
                if lookup.expected_document_receipt_sha256 != checked.original.sha256 {
                    return Err(GatewayError::Conflict);
                }
                // Material reconstruction can take time. Recheck the live
                // approval and signing-key deadline before returning or acting.
                let approval = state.approvals.inspect(ctx, &lookup.approval_id)?;
                apply(state, ctx, approval, checked)
            },
        )
    }

    pub fn document_export_status(
        &self,
        token: &str,
        lookup: &DocumentExportLookup,
    ) -> Result<ApprovalRecord> {
        self.with_document_export(token, lookup, Action::Export, |_, _, approval, _| {
            Ok(approval)
        })
    }

    pub fn document_export_review(
        &self,
        token: &str,
        lookup: &DocumentExportLookup,
    ) -> Result<FinanceExportReview> {
        self.with_document_export(
            token,
            lookup,
            Action::ApproveOperation,
            |_, _, approval, checked| {
                Self::document_decision_live(&approval)?;
                Ok(FinanceExportReview {
                    approval,
                    artifact_json: checked.artifact_json,
                })
            },
        )
    }

    pub fn document_export_approve(
        &self,
        token: &str,
        request: &DocumentExportDecision,
    ) -> Result<ApprovalRecord> {
        self.with_document_export(
            token,
            &request.lookup,
            Action::ApproveOperation,
            |state, ctx, before, checked| {
                let approval = state.approvals.approve_guarded(
                    ctx,
                    &request.lookup.approval_id,
                    &request.action_sha256,
                    |db| self.document_export_guard(db, ctx, &before.scope, &checked),
                )?;
                self.check_document_export(state, ctx, &approval)?;
                state
                    .approvals
                    .inspect(ctx, &request.lookup.approval_id)
                    .map_err(Into::into)
            },
        )
    }

    pub fn release_document_export(
        &self,
        token: &str,
        lookup: &DocumentExportLookup,
    ) -> Result<FinanceExportRelease> {
        self.with_document_export(
            token,
            lookup,
            Action::Export,
            |state, ctx, approval, checked| {
                let consumption = state.approvals.consume_guarded(
                    ctx,
                    &lookup.approval_id,
                    &approval.operation,
                    |db| self.document_export_guard(db, ctx, &approval.scope, &checked),
                )?;
                self.check_document_export(state, ctx, &approval)?;
                let current = state.approvals.inspect(ctx, &lookup.approval_id)?;
                Self::document_decision_live(&current)?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }

    pub fn recover_document_export(
        &self,
        token: &str,
        request: &DocumentExportRecovery,
    ) -> Result<FinanceExportRelease> {
        self.with_document_export(
            token,
            &request.lookup,
            Action::Export,
            |state, ctx, approval, checked| {
                let consumption = state.approvals.recover_consumed_guarded(
                    ctx,
                    &request.lookup.approval_id,
                    &approval.operation,
                    &request.expected_consumption_receipt_sha256,
                    |db| self.document_export_guard(db, ctx, &approval.scope, &checked),
                )?;
                let current = state.approvals.inspect(ctx, &request.lookup.approval_id)?;
                Self::document_decision_live(&current)?;
                Ok(FinanceExportRelease {
                    artifact_json: checked.artifact_json,
                    consumption,
                })
            },
        )
    }

    fn document_decision_live(approval: &ApprovalRecord) -> Result<()> {
        let now = wall_ms()?;
        if approval
            .decision
            .as_ref()
            .is_some_and(|decision| now >= decision.expires_ms)
        {
            return Err(GatewayError::PolicyStale);
        }
        Ok(())
    }
}
