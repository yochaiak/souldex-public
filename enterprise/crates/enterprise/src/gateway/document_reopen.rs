//! Recover the exact confirmed document plan from a completed, owner-scoped receipt.
use super::{
    document_search::DOCUMENT_SEARCH_RECEIPT, mixed_document_search::MIXED_SEARCH_RECEIPT,
    pdf_search::PDF_SEARCH_RECEIPT, *,
};
use std::collections::HashSet;

/// A caller retains only the scope, ordered formats and immutable identifiers.
/// Search wording and passages are obtained from the verified receipt after
/// authorization. The existing receipt format and older status routes are unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentSearchReopen {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub search_id: String,
    pub documents: Vec<MixedDocument>,
    pub limit: usize,
    pub job_id: String,
    pub receipt_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ReopenedDocumentSearch {
    Text {
        plan: DocumentSearchRequest,
        view: DocumentSearchView,
    },
    Pdf {
        plan: PdfSearchRequest,
        view: PdfSearchView,
    },
    Mixed {
        plan: MixedDocumentSearchRequest,
        view: MixedDocumentSearchView,
    },
}

pub(super) enum SearchPlan {
    Text(DocumentSearchRequest),
    Pdf(PdfSearchRequest),
    Mixed(MixedDocumentSearchRequest),
}

#[derive(Deserialize)]
struct ReceiptQuery {
    report: Query,
}

#[derive(Deserialize)]
struct Query {
    query: String,
}

impl DocumentSearchReopen {
    pub(super) fn sources(&self) -> Result<Vec<SourceRef>> {
        if self.policy_revision == 0
            || !crate::auth::valid_id(&self.search_id)
            || !crate::auth::valid_id(&self.job_id)
            || !opaque_digest(&self.receipt_sha256)
            || !(1..=crate::document_reader::MAX_SOURCES).contains(&self.documents.len())
            || !(1..=crate::document_reader::MAX_PASSAGES).contains(&self.limit)
        {
            return Err(GatewayError::Invalid);
        }
        let mut ids = HashSet::with_capacity(self.documents.len());
        let mut sources = Vec::with_capacity(self.documents.len());
        for document in &self.documents {
            let source = document.source();
            source.validate()?;
            if !opaque_digest(&source.version) || !ids.insert(&source.id) {
                return Err(GatewayError::Invalid);
            }
            sources.push(source.clone());
        }
        Ok(sources)
    }

    fn verify_plan(&self, plan: SearchPlan) -> Result<SearchPlan> {
        let job = match &plan {
            SearchPlan::Text(request) => request.job()?,
            SearchPlan::Pdf(request) => request.job()?,
            SearchPlan::Mixed(request) => request.job()?,
        };
        if job.job_id != self.job_id || job.idempotency_key != self.job_id {
            return Err(GatewayError::Conflict);
        }
        Ok(plan)
    }

    fn verify_view(&self, job: &str, state: &str, receipt: Option<&str>) -> Result<()> {
        if job != self.job_id
            || state != "completed"
            || receipt != Some(self.receipt_sha256.as_str())
        {
            return Err(GatewayError::Conflict);
        }
        Ok(())
    }

    pub(super) fn receipt_kind(&self) -> Result<&'static str> {
        let pdfs = self
            .documents
            .iter()
            .filter(|doc| matches!(doc, MixedDocument::Pdf(_)))
            .count();
        if pdfs > crate::pdf_reader::MAX_SOURCES {
            return Err(GatewayError::Invalid);
        }
        Ok(if pdfs == 0 {
            DOCUMENT_SEARCH_RECEIPT
        } else if pdfs == self.documents.len() {
            PDF_SEARCH_RECEIPT
        } else {
            MIXED_SEARCH_RECEIPT
        })
    }

    pub(super) fn plan_from_receipt(&self, receipt_kind: &str, bytes: &[u8]) -> Result<SearchPlan> {
        let stored: ReceiptQuery =
            serde_json::from_slice(bytes).map_err(|_| GatewayError::SourceChanged)?;
        self.plan(receipt_kind, stored.report.query)
    }

    fn plan(&self, receipt_kind: &str, query: String) -> Result<SearchPlan> {
        let plan = match receipt_kind {
            DOCUMENT_SEARCH_RECEIPT => {
                let documents = self
                    .documents
                    .iter()
                    .filter_map(|doc| match doc {
                        MixedDocument::Text(text) => Some(text.clone()),
                        MixedDocument::Pdf(_) => None,
                    })
                    .collect();
                SearchPlan::Text(DocumentSearchRequest {
                    tenant: self.tenant.clone(),
                    workspace: self.workspace.clone(),
                    policy_revision: self.policy_revision,
                    search_id: self.search_id.clone(),
                    documents,
                    query,
                    limit: self.limit,
                })
            }
            PDF_SEARCH_RECEIPT => {
                let documents = self
                    .documents
                    .iter()
                    .filter_map(|doc| match doc {
                        MixedDocument::Pdf(pdf) => Some(pdf.clone()),
                        MixedDocument::Text(_) => None,
                    })
                    .collect();
                SearchPlan::Pdf(PdfSearchRequest {
                    tenant: self.tenant.clone(),
                    workspace: self.workspace.clone(),
                    policy_revision: self.policy_revision,
                    search_id: self.search_id.clone(),
                    documents,
                    query,
                    limit: self.limit,
                })
            }
            _ => SearchPlan::Mixed(MixedDocumentSearchRequest {
                tenant: self.tenant.clone(),
                workspace: self.workspace.clone(),
                policy_revision: self.policy_revision,
                search_id: self.search_id.clone(),
                documents: self.documents.clone(),
                query,
                limit: self.limit,
            }),
        };
        self.verify_plan(plan)
    }
}

impl Gateway {
    pub fn reopen_document_search(
        &self,
        token: &str,
        request: &DocumentSearchReopen,
    ) -> Result<ReopenedDocumentSearch> {
        let sources = request.sources()?;
        let lookup = JobLookup {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: sources[0].clone(),
            job_id: request.job_id.clone(),
        };
        let receipt_kind = request.receipt_kind()?;

        // Authorize the full ordered source scope and owner before any receipt
        // read. A receipt SHA or job ID alone gives no access to its contents.
        let plan = {
            let mut state = self.state()?;
            let context =
                self.authorize_sources(&mut state, token, &lookup, &sources, Action::InspectJob)?;
            let checked = (|| -> Result<SearchPlan> {
                if context.policy_revision() != request.policy_revision {
                    return Err(GatewayError::PolicyStale);
                }
                let job = state.audit.get(&context, &request.job_id)?;
                let receipt = job.receipt.as_ref().ok_or(GatewayError::Conflict)?;
                if job.state != JobState::Completed
                    || receipt.reference != receipt_kind
                    || receipt.sha256 != request.receipt_sha256
                    || job.idempotency_key != request.job_id
                {
                    return Err(GatewayError::Conflict);
                }
                request.plan_from_receipt(receipt_kind, &self.receipt_bytes(&receipt.sha256)?)
            })();
            self.job_access(
                &mut state,
                &context,
                &request.job_id,
                Action::InspectJob,
                checked,
            )?
        };

        // Recover the complete original hashed plan, then use precisely the
        // existing receipt replay path, including its current object, witness,
        // policy, cancellation and final authorization checks.
        match plan {
            SearchPlan::Text(plan) => {
                let view = self.document_search_status(token, &plan)?;
                request.verify_view(&view.job_id, view.state, view.receipt_sha256.as_deref())?;
                Ok(ReopenedDocumentSearch::Text { plan, view })
            }
            SearchPlan::Pdf(plan) => {
                let view = self.pdf_search_status(token, &plan)?;
                request.verify_view(&view.job_id, view.state, view.receipt_sha256.as_deref())?;
                Ok(ReopenedDocumentSearch::Pdf { plan, view })
            }
            SearchPlan::Mixed(plan) => {
                let view = self.mixed_document_search_status(token, &plan)?;
                request.verify_view(&view.job_id, view.state, view.receipt_sha256.as_deref())?;
                Ok(ReopenedDocumentSearch::Mixed { plan, view })
            }
        }
    }
}
