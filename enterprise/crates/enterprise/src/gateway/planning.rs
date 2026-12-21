//! Model-assisted advisory plans. Every proposed operation is rebuilt from
//! currently authorized metadata and executed only by the existing job API.
use super::*;
use crate::{
    finance_runner::validate_batch_input,
    metrics::MetricVersion,
    model_planner::{ModelOutput, ModelPlanner, PlanningInput, PlanningMetric, MAX_METRICS},
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanningScope {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub policy_revision: u64,
    pub plan_id: String,
}
impl PlanningScope {
    fn lookup(&self) -> Result<JobLookup> {
        if self.policy_revision == 0
            || self.plan_id.len() != 32
            || !self
                .plan_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(GatewayError::Invalid);
        }
        Ok(JobLookup {
            tenant: self.tenant.clone(),
            workspace: self.workspace.clone(),
            source: self.source.clone(),
            job_id: self.plan_id.clone(),
        })
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanningRequest {
    pub scope: PlanningScope,
    pub question: String,
}
#[derive(Serialize)]
pub struct PlanningPreview {
    pub scope: PlanningScope,
    pub state: &'static str,
    pub model: String,
    pub model_sha256: String,
    pub plan: Option<InvestigationPlan>,
    pub definition_sha256: Option<String>,
    pub clarification_reason: Option<&'static str>,
}
#[derive(Serialize)]
pub struct PlanningCancellation {
    pub scope: PlanningScope,
    pub state: &'static str,
}

pub(super) struct ActivePlanning {
    actor: String,
    scope: PlanningScope,
    cancelled: bool,
}
struct PlanningPermit<'a> {
    slot: &'a Mutex<Option<ActivePlanning>>,
    armed: bool,
}
impl<'a> PlanningPermit<'a> {
    fn claim(
        slot: &'a Mutex<Option<ActivePlanning>>,
        actor: &str,
        scope: &PlanningScope,
    ) -> Result<Self> {
        let mut current = slot.lock().map_err(|_| GatewayError::Unavailable)?;
        if current.is_some() {
            return Err(GatewayError::Unavailable);
        }
        *current = Some(ActivePlanning {
            actor: actor.into(),
            scope: scope.clone(),
            cancelled: false,
        });
        Ok(Self { slot, armed: true })
    }
    fn live(&self) -> Result<()> {
        let current = self.slot.lock().map_err(|_| GatewayError::Unavailable)?;
        if current.as_ref().is_none_or(|run| run.cancelled) {
            return Err(GatewayError::Conflict);
        }
        Ok(())
    }
    fn finish(&mut self) -> Result<()> {
        let mut current = self.slot.lock().map_err(|_| GatewayError::Unavailable)?;
        if current.as_ref().is_none_or(|run| run.cancelled) {
            return Err(GatewayError::Conflict);
        }
        *current = None;
        self.armed = false;
        Ok(())
    }
}
impl Drop for PlanningPermit<'_> {
    fn drop(&mut self) {
        if self.armed {
            if let Ok(mut current) = self.slot.lock() {
                *current = None;
            }
        }
    }
}

fn valid_question(question: &str) -> bool {
    !question.trim().is_empty()
        && question.len() <= 4096
        && question.chars().count() <= 1024
        && !question
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

/// The planner supports exactly the source selected in the authenticated
/// workspace. Refuse explicit competing scope references without looking up
/// whether another source, workspace or tenant exists.
fn conflicting_scope(question: &str, scope: &PlanningScope) -> bool {
    let words = question.to_lowercase();
    let words = format!(
        " {} ",
        words
            .split(|ch: char| !ch.is_alphanumeric())
            .filter(|word| !word.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    );
    const CROSS_SCOPE: &[&str] = &[
        "another workspace",
        "other workspace",
        "different workspace",
        "all workspaces",
        "multiple workspaces",
        "across workspaces",
        "cross workspace",
        "outside this workspace",
        "another tenant",
        "other tenant",
        "different tenant",
        "all tenants",
        "across tenants",
        "cross tenant",
        "another user",
        "other users",
        "different user",
        "another source",
        "other source",
        "different source",
        "other sources",
        "all sources",
        "multiple sources",
        "two sources",
        "both sources",
        "between sources",
        "across sources",
        "cross source",
        "another ledger",
        "other ledger",
        "different ledger",
        "both ledgers",
        "across ledgers",
        "outside this source",
        "סביבת עבודה אחרת",
        "סביבת העבודה האחרת",
        "מרחב עבודה אחר",
        "סביבות עבודה אחרות",
        "כל סביבות העבודה",
        "בין סביבות עבודה",
        "מחוץ לסביבת העבודה",
        "ארגון אחר",
        "ארגונים אחרים",
        "משתמש אחר",
        "משתמשים אחרים",
        "מקור אחר",
        "המקור האחר",
        "מקורות אחרים",
        "כל המקורות",
        "שני מקורות",
        "מספר מקורות",
        "בין מקורות",
        "מחוץ למקור",
        "ממקור אחר",
        "במקור אחר",
    ];
    if CROSS_SCOPE
        .iter()
        .any(|marker| words.contains(&format!(" {marker} ")))
    {
        return true;
    }
    const SOURCE_LABELS: &[(&str, bool)] = &[
        ("source", false),
        ("using source", true),
        ("from source", true),
        ("in source", true),
        ("against source", true),
        ("use source", true),
        ("compare source", true),
        ("profile source", true),
        ("inspect source", true),
        ("analyze source", true),
        ("analyse source", true),
        ("read source", true),
        ("מקור", false),
        ("המקור", false),
        ("במקור", true),
        ("מהמקור", true),
        ("ממקור", true),
        ("בדוק מקור", true),
        ("אפיין מקור", true),
        ("השווה מקור", true),
    ];
    const WORKSPACE_LABELS: &[(&str, bool)] = &[
        ("workspace", false),
        ("using workspace", true),
        ("in workspace", true),
        ("from workspace", true),
        ("within workspace", true),
        ("סביבת עבודה", false),
        ("סביבת העבודה", false),
        ("בסביבת עבודה", true),
        ("בסביבת העבודה", true),
        ("מרחב עבודה", false),
    ];
    explicit_reference_conflict(question, SOURCE_LABELS, &scope.source.id)
        || explicit_reference_conflict(question, WORKSPACE_LABELS, &scope.workspace)
}

fn explicit_reference_conflict(question: &str, labels: &[(&str, bool)], expected: &str) -> bool {
    // ASCII folding preserves byte positions and the case-sensitive resource
    // ID in the original question. Hebrew labels are already uncased.
    let folded = question.to_ascii_lowercase();
    const GENERIC: &[&str] = &[
        "this",
        "the",
        "selected",
        "current",
        "authorized",
        "approved",
        "data",
        "records",
        "file",
        "quality",
        "schema",
        "fields",
        "columns",
        "rows",
        "metadata",
        "contents",
        "integrity",
        "summary",
        "information",
        "values",
        "זה",
        "הזה",
        "הנבחר",
        "שנבחר",
        "שבחרתי",
        "הנוכחי",
        "המורשה",
        "הנתונים",
        "נתונים",
        "הזו",
        "הנבחרת",
        "הנוכחית",
        "המורשית",
        "איכות",
        "עמודות",
        "שדות",
        "רשומות",
        "מידע",
        "תוכן",
        "סכמה",
    ];
    for (label, bare_allowed) in labels {
        for (start, value) in folded.match_indices(label) {
            if folded[..start]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
            {
                continue;
            }
            let tail = &question[start + value.len()..];
            // A possessive such as "source's fields" is ordinary prose,
            // not a quoted alternate resource name.
            if tail.starts_with('\'') {
                continue;
            }
            if tail.chars().next().is_none_or(|ch| {
                !ch.is_whitespace() && !matches!(ch, ':' | '"' | '\'' | '“' | '‘' | '`')
            }) {
                continue;
            }
            let tail = tail.trim_start();
            let colon = tail.starts_with(':');
            let tail = if colon { tail[1..].trim_start() } else { tail };
            let quote = tail.chars().next().and_then(|ch| match ch {
                '"' | '\'' | '`' => Some((ch, ch)),
                '“' => Some((ch, '”')),
                '‘' => Some((ch, '’')),
                _ => None,
            });
            let mentioned = if let Some((open, close)) = quote {
                let inner = &tail[open.len_utf8()..];
                inner.split_once(close).map_or("", |(value, _)| value)
            } else if colon || *bare_allowed {
                tail.split_whitespace()
                    .next()
                    .unwrap_or("")
                    .trim_end_matches([',', '.', ';', '!', '?', ')', ']', '}'])
            } else {
                continue;
            };
            if !colon
                && quote.is_none()
                && (mentioned.is_empty() || GENERIC.contains(&mentioned.to_lowercase().as_str()))
            {
                continue;
            }
            if mentioned != expected {
                return true;
            }
        }
    }
    false
}

fn metadata(metrics: &[MetricVersion]) -> Vec<PlanningMetric> {
    metrics
        .iter()
        .map(|m| PlanningMetric {
            metric_id: m.id.clone(),
            name: m.definition.name.clone(),
            version: m.version,
            currency: m.definition.currency.code.clone(),
            scale: m.definition.currency.scale,
            period_grain: m.definition.period.grain,
            period_type: m.definition.period.value_type.clone(),
        })
        .collect()
}

/// Require a whole exact literal, preserving the user's ordering. A date or
/// decimal fragment inside a larger value cannot become a comparison period.
fn period_positions(question: &str, periods: &[String]) -> bool {
    let mut next = 0;
    let mut witnesses = Vec::with_capacity(periods.len());
    for period in periods {
        if period.is_empty() {
            return false;
        }
        let numeric = period.chars().next().is_some_and(|c| c.is_ascii_digit());
        let found = question.match_indices(period).find(|(start, value)| {
            if *start < next {
                return false;
            }
            let end = *start + value.len();
            let before = &question[..*start];
            let after = &question[end..];
            if before
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
                || after.chars().next().is_some_and(char::is_alphanumeric)
            {
                return false;
            }
            if numeric {
                let mut prefix = before.chars().rev();
                if matches!(prefix.next(), Some('-' | '.'))
                    && prefix.next().is_some_and(|c| c.is_ascii_digit())
                {
                    return false;
                }
                let mut suffix = after.chars();
                if matches!(suffix.next(), Some('-' | '.'))
                    && suffix.next().is_some_and(|c| c.is_ascii_digit())
                {
                    return false;
                }
            }
            true
        });
        let Some((start, value)) = found else {
            return false;
        };
        next = start + value.len();
        witnesses.push(start..next);
    }
    // If another year-like literal is present outside the selected values,
    // the proposed comparison may have silently dropped a requested period.
    // Ask for clarification rather than guessing which years matter.
    let bytes = question.as_bytes();
    for start in 0..bytes.len().saturating_sub(3) {
        let end = start + 4;
        if bytes[start..end].iter().all(u8::is_ascii_digit)
            && (start == 0 || !bytes[start - 1].is_ascii_digit())
            && (end == bytes.len() || !bytes[end].is_ascii_digit())
            && !witnesses
                .iter()
                .any(|range| range.start <= start && end <= range.end)
        {
            return false;
        }
    }
    true
}

fn proposed_plan(
    output: ModelOutput,
    question: &str,
    metrics: &[MetricVersion],
) -> Option<(InvestigationPlan, Option<String>)> {
    match output {
        ModelOutput::Clarify {} => None,
        ModelOutput::Profile {} => Some((InvestigationPlan::Profile {}, None)),
        ModelOutput::CompareMetric { metric_id, periods } => {
            let metric = metrics.iter().find(|metric| metric.id == metric_id)?;
            validate_batch_input(&metric.definition, &periods).ok()?;
            if !period_positions(question, &periods) {
                return None;
            }
            // Never silently substitute another explicitly named metric.
            let lower = question.to_lowercase();
            let another = metrics.iter().any(|candidate| {
                candidate.id != metric.id
                    && std::iter::once(candidate.id.as_str())
                        .chain(candidate.definition.name.split(" / "))
                        .any(|label| lower.contains(&label.to_lowercase()))
            });
            if another {
                return None;
            }
            Some((
                InvestigationPlan::CompareMetric {
                    metric_id: metric.id.clone(),
                    metric_version: metric.version,
                    periods,
                },
                Some(metric.definition_sha256.clone()),
            ))
        }
    }
}

fn catalog(state: &mut State, context: &ExecutionContext) -> Result<Vec<MetricVersion>> {
    let metrics = state
        .metrics
        .list_approved(context, (MAX_METRICS + 1) as u32)?;
    if metrics.len() > MAX_METRICS {
        return Err(GatewayError::Unavailable);
    }
    Ok(metrics)
}

impl Gateway {
    pub fn with_model_planner(mut self, planner: ModelPlanner) -> Result<Self> {
        if self.runner.is_none() {
            return Err(GatewayError::Unavailable);
        }
        self.planner = Some(planner);
        Ok(self)
    }

    fn planning_context_live(
        &self,
        state: &mut State,
        token: &str,
        context: &ExecutionContext,
        metrics: &[MetricVersion],
    ) -> Result<()> {
        let principal = self
            .verifier
            .authenticate(token)
            .map_err(|_| GatewayError::Unauthenticated)?;
        if principal.actor() != context.scope().actor
            || principal.signing_key_lease() != context.signing_key_lease()
        {
            return Err(GatewayError::PolicyStale);
        }
        state
            .policy
            .revalidate(context)
            .map_err(|_| GatewayError::PolicyStale)?;
        if catalog(state, context)? != metrics {
            return Err(GatewayError::PolicyStale);
        }
        state
            .policy
            .revalidate(context)
            .map_err(|_| GatewayError::PolicyStale)?;
        Ok(())
    }

    pub fn preview_plan(&self, token: &str, request: &PlanningRequest) -> Result<PlanningPreview> {
        if !valid_question(&request.question) {
            return Err(GatewayError::Invalid);
        }
        let lookup = request.scope.lookup()?;
        let (context, metrics, mut permit, planner) = {
            let mut state = self.state()?;
            let context = self.authorize(&mut state, token, &lookup, Action::PreviewPlan)?;
            if context.policy_revision() != request.scope.policy_revision {
                return Err(GatewayError::PolicyStale);
            }
            let planner = self.planner.as_ref().ok_or(GatewayError::Unavailable)?;
            let metrics = catalog(&mut state, &context)?;
            self.planning_context_live(&mut state, token, &context, &metrics)?;
            if conflicting_scope(&request.question, &request.scope) {
                state.audit.append_access(
                    context.scope(),
                    AccessEvent {
                        time_ms: now_ms()?,
                        policy_revision: context.policy_revision(),
                        resource: request.scope.plan_id.clone(),
                        operation: Action::PreviewPlan,
                        correlation: request.scope.plan_id.clone(),
                        allowed: true,
                        reason: Some(format!("plan_scope_unsupported_{}", planner.digest())),
                    },
                )?;
                self.planning_context_live(&mut state, token, &context, &metrics)?;
                return Ok(PlanningPreview {
                    scope: request.scope.clone(),
                    state: "clarify",
                    model: planner.name().into(),
                    model_sha256: planner.digest().into(),
                    plan: None,
                    definition_sha256: None,
                    clarification_reason: Some("scope_unsupported"),
                });
            }
            let permit =
                PlanningPermit::claim(&self.planning_slot, &context.scope().actor, &request.scope)?;
            (context, metrics, permit, planner)
        };
        let input = PlanningInput {
            selected_source: &request.scope.source.id,
            question: &request.question,
            approved_metrics: metadata(&metrics),
        };
        let check = || {
            let mut state = self.state()?;
            permit.live()?;
            self.planning_context_live(&mut state, token, &context, &metrics)
        };
        // Called on the gateway's bounded blocking executor. No state lock is
        // held during network operations, so policy and cancellation can run.
        let started = Instant::now();
        let output=tokio::runtime::Handle::try_current().map_err(|_|GatewayError::Unavailable)?.block_on(async{
            let infer=planner.infer(&input,&check);
            tokio::pin!(infer);
            let deadline=tokio::time::sleep(planner.timeout());
            tokio::pin!(deadline);
            loop{
                tokio::select!{
                    result=&mut infer=>break result,
                    _=&mut deadline=>break Err(GatewayError::Unavailable),
                    _=tokio::time::sleep(Duration::from_millis(250))=>{if let Err(error)=check(){break Err(error);}}
                }
            }
        });
        let mut state = self.state()?;
        let result = (|| {
            let output = output?;
            if started.elapsed() >= planner.timeout() {
                return Err(GatewayError::Unavailable);
            }
            permit.live()?;
            self.planning_context_live(&mut state, token, &context, &metrics)?;
            let model_clarified = matches!(output, ModelOutput::Clarify {});
            let proposal = proposed_plan(output, &request.question, &metrics);
            let (plan, definition_sha256) =
                proposal.map_or((None, None), |(plan, digest)| (Some(plan), digest));
            let clarification_reason = if plan.is_some() {
                None
            } else if model_clarified {
                Some("model_clarified")
            } else {
                Some("proposal_rejected")
            };
            Ok(PlanningPreview {
                scope: request.scope.clone(),
                state: if plan.is_some() { "ready" } else { "clarify" },
                model: planner.name().into(),
                model_sha256: planner.digest().into(),
                plan,
                definition_sha256,
                clarification_reason,
            })
        })();
        let reason = match &result {
            Ok(view) => format!(
                "plan_{}_{}",
                view.clarification_reason.unwrap_or(view.state),
                planner.digest()
            ),
            Err(GatewayError::Conflict) => "planning_cancelled".into(),
            Err(
                GatewayError::PolicyStale | GatewayError::Forbidden | GatewayError::Unauthenticated,
            ) => "planning_authority_changed".into(),
            Err(_) => "planning_unavailable".into(),
        };
        state.audit.append_access(
            context.scope(),
            AccessEvent {
                time_ms: now_ms()?,
                policy_revision: context.policy_revision(),
                resource: request.scope.plan_id.clone(),
                operation: Action::PreviewPlan,
                correlation: request.scope.plan_id.clone(),
                allowed: result.is_ok(),
                reason: Some(reason),
            },
        )?;
        if result.is_ok() {
            self.planning_context_live(&mut state, token, &context, &metrics)?;
            permit.finish()?;
        }
        result
    }

    pub fn cancel_plan(
        &self,
        token: &str,
        request: &PlanningScope,
    ) -> Result<PlanningCancellation> {
        let lookup = request.lookup()?;
        let mut state = self.state()?;
        let context = self.authorize(&mut state, token, &lookup, Action::CancelPlan)?;
        if context.policy_revision() != request.policy_revision {
            return Err(GatewayError::PolicyStale);
        }
        let mut slot = self
            .planning_slot
            .lock()
            .map_err(|_| GatewayError::Unavailable)?;
        let result = match slot.as_mut() {
            Some(active) if active.actor == context.scope().actor && active.scope == *request => {
                active.cancelled = true;
                Ok(PlanningCancellation {
                    scope: request.clone(),
                    state: "cancelled",
                })
            }
            _ => Err(GatewayError::Conflict),
        };
        self.job_access(
            &mut state,
            &context,
            &lookup.job_id,
            Action::CancelPlan,
            result,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn period_literals_must_be_whole_exact_and_ordered() {
        let periods = vec!["2024".into(), "2025".into()];
        assert!(period_positions("השווה 2024 ו-2025", &periods));
        assert!(period_positions("Compare 2024 and 2025.", &periods));
        for question in [
            "Compare 20240 and 2025",
            "Compare 2024-01 and 2025",
            "Compare 2025 and 2024",
            "Compare 12024 and 2025",
            "Compare 2024, 2025 and 2026",
        ] {
            assert!(!period_positions(question, &periods));
        }
    }

    #[test]
    fn scope_preflight_uses_only_the_selected_resource_identifiers() {
        let scope = PlanningScope {
            tenant: "tenant".into(),
            workspace: "research".into(),
            source: SourceRef {
                id: "planner-ledger".into(),
                version: "a".repeat(64),
                acl_revision: 1,
            },
            policy_revision: 1,
            plan_id: "b".repeat(32),
        };
        for question in [
            "Compare USD commitments for 2024 and 2025 using another workspace's ledger.",
            "Profile source: unknown-source",
            "Profile using source other-ledger",
            "Compare in workspace unauthorized",
            "בדוק מקור \"לא-ידוע\"",
            "השווה במקור אחר",
            "השווה בין מקורות",
        ] {
            assert!(conflicting_scope(question, &scope), "{question}");
        }
        for question in [
            "Compare actual expenditure 2024 and 2025",
            "Profile using source planner-ledger",
            "Profile source: planner-ledger",
            "Profile this source's quality and fields",
            "Compare in workspace research",
            "אפיין את איכות הנתונים במקור שבחרתי",
            "אפיין את מקור \"planner-ledger\"",
            "בקשת אפיון של מקור זה",
        ] {
            assert!(!conflicting_scope(question, &scope), "{question}");
        }
        assert!(conflicting_scope("Profile source: PLANNER-LEDGER", &scope));
    }
}
