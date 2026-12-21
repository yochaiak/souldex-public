//! Authorized format suggestions from a bounded prefix of a verified object.
use super::*;
use std::collections::HashSet;

const PREFIX_BYTES: usize = 8192;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentFormatRequest {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub sources: Vec<SourceRef>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentFormatCandidate {
    Text,
    Pdf,
}

#[derive(Debug, Serialize)]
pub struct DocumentFormatHint {
    pub source: SourceRef,
    pub candidate: Option<DocumentFormatCandidate>,
    pub reason: &'static str,
    pub inspected_bytes: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct DocumentFormatView {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    pub documents: Vec<DocumentFormatHint>,
}

// A truncated UTF-8 sequence at the end of a bounded prefix is allowed
// only when bytes remain to be searched by the full exact reader later.
fn text_prefix(prefix: &[u8], truncated: bool) -> bool {
    let text = match std::str::from_utf8(prefix) {
        Ok(text) => text,
        Err(error) if truncated && error.error_len().is_none() => {
            let Ok(valid) = std::str::from_utf8(&prefix[..error.valid_up_to()]) else {
                return false;
            };
            valid
        }
        Err(_) => return false,
    };
    !text
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
}

impl Gateway {
    pub fn detect_document_formats(
        &self,
        token: &str,
        request: &DocumentFormatRequest,
    ) -> Result<DocumentFormatView> {
        if request.policy_revision == 0
            || !(1..=crate::document_reader::MAX_SOURCES).contains(&request.sources.len())
        {
            return Err(GatewayError::Invalid);
        }
        let mut ids = HashSet::with_capacity(request.sources.len());
        for source in &request.sources {
            source.validate()?;
            if !opaque_digest(&source.version) || !ids.insert(&source.id) {
                return Err(GatewayError::Invalid);
            }
        }
        let lookup = JobLookup {
            tenant: request.tenant.clone(),
            workspace: request.workspace.clone(),
            source: request.sources[0].clone(),
            job_id: Self::request_hash((
                "document-format-probe-v1",
                &request.tenant,
                &request.workspace,
                request.policy_revision,
                &request.sources,
            ))?,
        };
        let (context, slot) = {
            let mut state = self.state()?;
            let ctx = self.authorize_sources(
                &mut state,
                token,
                &lookup,
                &request.sources,
                Action::InspectJob,
            )?;
            if request.policy_revision != ctx.policy_revision() {
                return Err(GatewayError::PolicyStale);
            }
            // Use the same resource budget as the local document reader and
            // avoid taking another job's queued permit.
            if state.admission.used().jobs != 0 || state.admission.pending() != 0 {
                return Err(GatewayError::Unavailable);
            }
            let tenant = &ctx.scope().tenant;
            let slot = state
                .admission
                .submit(
                    tenant.clone(),
                    Demand {
                        memory_bytes: 4 * 1024 * 1024,
                        cpu_millis: 1000,
                        threads: 1,
                    },
                )
                .map_err(|_| GatewayError::Unavailable)?;
            let Some(permit) = state.admission.next_ready() else {
                state
                    .admission
                    .cancel(tenant, slot)
                    .map_err(|_| GatewayError::Unavailable)?;
                return Err(GatewayError::Unavailable);
            };
            debug_assert_eq!(permit.id, slot);
            (ctx, slot)
        };
        let started = Instant::now();
        let checked = (|| -> Result<(Vec<DocumentFormatHint>, Vec<ObjectIdentity>)> {
            let mut documents = Vec::with_capacity(request.sources.len());
            let mut objects = Vec::with_capacity(request.sources.len());
            let mut total = 0u64;
            for source in &request.sources {
                self.state()?.policy.revalidate(&context)?;
                let expected = self.object_identity(&source.version)?;
                total = total
                    .checked_add(expected.bytes)
                    .ok_or(GatewayError::InvalidDocument)?;
                if expected.bytes > crate::document_reader::MAX_SOURCE_BYTES
                    || total > crate::document_reader::MAX_SCOPE_BYTES
                {
                    return Err(GatewayError::InvalidDocument);
                }
                // A content-addressed filename alone is not evidence that
                // the authorized object is still its declared version.
                // Verify the full digest before exposing even its format.
                let (_, verified) = self.hash_object_control(&source.version, || {
                    if started.elapsed() > self.quality_timeout {
                        return Err(GatewayError::Unavailable);
                    }
                    self.state()?.policy.revalidate(&context)?;
                    if self.object_identity(&source.version)? != expected {
                        return Err(GatewayError::SourceChanged);
                    }
                    Ok(())
                })?;
                if verified != expected {
                    return Err(GatewayError::SourceChanged);
                }
                let mut file = self.open_object(&source.version)?;
                let identity = ObjectIdentity::file(&file)?;
                if identity != verified {
                    return Err(GatewayError::SourceChanged);
                }
                let mut prefix = Vec::with_capacity(PREFIX_BYTES);
                (&mut file)
                    .take(PREFIX_BYTES as u64)
                    .read_to_end(&mut prefix)
                    .map_err(|_| GatewayError::SourceChanged)?;
                if prefix.len() as u64 != identity.bytes.min(PREFIX_BYTES as u64)
                    || ObjectIdentity::file(&file)? != identity
                    || self.object_identity(&source.version)? != identity
                {
                    return Err(GatewayError::SourceChanged);
                }
                let (candidate, reason) = if prefix.starts_with(b"%PDF-") {
                    if identity.bytes > crate::pdf_reader::MAX_SOURCE_BYTES {
                        (None, "size_limit")
                    } else {
                        (Some(DocumentFormatCandidate::Pdf), "pdf_header")
                    }
                } else if text_prefix(&prefix, identity.bytes > prefix.len() as u64) {
                    (Some(DocumentFormatCandidate::Text), "utf8_prefix")
                } else {
                    (None, "unsupported_prefix")
                };
                documents.push(DocumentFormatHint {
                    source: source.clone(),
                    candidate,
                    reason,
                    inspected_bytes: prefix.len(),
                    total_bytes: identity.bytes,
                });
                objects.push(identity);
            }
            Ok((documents, objects))
        })();
        let mut state = self.state()?;
        state
            .admission
            .release(&context.scope().tenant, slot)
            .map_err(|_| GatewayError::Unavailable)?;
        let outcome = checked.and_then(|(documents, objects)| {
            for (source, object) in request.sources.iter().zip(&objects) {
                if self.object_identity(&source.version)? != *object {
                    return Err(GatewayError::SourceChanged);
                }
            }
            state.policy.revalidate(&context)?;
            Ok(DocumentFormatView {
                tenant: request.tenant.clone(),
                workspace: request.workspace.clone(),
                policy_revision: request.policy_revision,
                documents,
            })
        });
        self.job_access(
            &mut state,
            &context,
            &lookup.job_id,
            Action::InspectJob,
            outcome,
        )
    }
}
