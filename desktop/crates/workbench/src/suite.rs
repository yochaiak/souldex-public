//! Project tests execute in separate guests. Each receives the same source
//! and helper bytes and only its own test. Store one receipt per stage, with
//! both original guest receipts inside it. A partial pair can never authorize
//! review, export, recall or a verified observation.
use super::*;

fn scope(parts: &[Value]) -> String {
    let ids: Vec<_> = parts
        .iter()
        .map(|v| (&v["test_name"], &v["scope"]))
        .collect();
    hash(json!(["project-checks-v1", ids]).to_string())
}

pub fn guest_scope(input: &Input, source: &str) -> String {
    guest_scope_from_jobs(&input.job(), input.regression_job().as_ref(), source)
}
pub fn guest_scope_from_jobs(primary: &Value, regression: Option<&Value>, source: &str) -> String {
    let mut scopes = vec![];
    for job in std::iter::once(primary).chain(regression) {
        let mut job = job.clone();
        let target = job["file"]
            .as_str()
            .expect("validated task target")
            .to_owned();
        job["files"][target] = json!(source);
        let digest =
            hash(json!([job["files"], job["public"], hash(souldex::MANIFEST)]).to_string());
        if job.get("test_name").is_none() {
            return digest;
        }
        scopes.push(json!({"test_name":job["test_name"],"scope":digest}));
    }
    scope(&scopes)
}

pub fn combine(t: &Task, parts: Vec<Value>) -> Result<Value> {
    let first = parts.first().context("Missing primary check")?;
    let names = t.test_name.iter().chain(t.regression_name.iter());
    ensure!(
        t.tree && parts.len() == 1 + usize::from(t.regression_name.is_some()),
        "Missing project check"
    );
    let (mut cpu, mut peak, mut wall) = (0u64, 0u64, 0u64);
    for (name, r) in names.zip(&parts) {
        let m = &r["metrics"];
        let get = |key: &str| m[key].as_u64().context("Missing guest counter");
        cpu = cpu
            .checked_add(get("guest_cpu_us")?)
            .context("Guest CPU overflow")?;
        wall = wall
            .checked_add(get("wall_us")?)
            .context("Guest time overflow")?;
        peak = peak.max(get("guest_peak_kib")?);
        let passed = r["observed"] == json!([true])
            && m["error"].is_null()
            && get("guest_cpu_us")? <= 8_000_000;
        ensure!(
            r["test_name"] == *name
                && r["tool"] == broker::GUEST
                && r["source"] == first["source"]
                && r["output"] == hash(r["observed"].to_string())
                && r["snapshot"] == t.base
                && r["stage"] == first["stage"]
                && r["patch"] == first["patch"]
                && r["scope"].as_str().is_some_and(|s| s.len() == 64)
                && r["passed"] == passed,
            "Unbound project check"
        );
    }
    let failed = parts.iter().find(|r| r["passed"] != true);
    let summary = failed.unwrap_or(first);
    let error = parts
        .iter()
        .find_map(|r| (!r["metrics"]["error"].is_null()).then_some(&r["metrics"]["error"]));
    Ok(json!({
        "stage":first["stage"],"patch":first["patch"],"snapshot":t.base,
        "source":first["source"],"scope":scope(&parts),"tool":broker::GUEST,
        "observed":summary["observed"],"output":summary["output"],"passed":failed.is_none() && cpu<=8_000_000,
        "failed_test":failed.map(|r|&r["test_name"]),
        "metrics":{"guest_cpu_us":cpu,"wall_us":wall,"guest_peak_kib":peak,"error":error},
        "members":parts,
    }))
}

pub(super) fn verdict_message(passed: bool, limited: bool) -> &'static str {
    if limited {
        "Guest budget exhausted"
    } else if passed {
        "Checks passed"
    } else {
        "Checks failed"
    }
}

pub fn detail(rec: &Value) -> String {
    let outcome = if rec["passed"] == true {
        "PASS"
    } else {
        "FAIL"
    };
    let observed = rec["observed"].to_string();
    let mut chars = observed.chars();
    let mut value = chars.by_ref().take(768).collect::<String>();
    if chars.next().is_some() {
        value.push('…')
    }
    let scope = rec["scope"].as_str().unwrap_or_default();
    let mut text = format!("{outcome} · {value}\n{scope}");
    if rec.get("members").is_some() {
        text.push_str(&format!("\nReceipt {}", hash(rec.to_string())));
    }
    text
}

pub(super) fn recorded(t: &Task, seq: usize, attempt: u64, rec: &Value) -> bool {
    let Some(event) = t.events.get(seq) else {
        return false;
    };
    event["kind"] == "evidence"
        && event["attempt"] == attempt
        && event["detail"] == detail(rec)
        && event
            .get("guest_receipt_v1")
            .is_none_or(|digest| digest == &hash(rec.to_string()))
}

pub fn bound(t: &Task, seq: usize, attempt: u64, rec: &Value) -> bool {
    let Some(rows) = rec["members"].as_array() else {
        return false;
    };
    recorded(t, seq, attempt, rec)
        && rows.iter().all(|r| {
            let m = &r["metrics"];
            m["error"].is_null()
                && matches!(m["guest_cpu_us"].as_u64(), Some(1..=8_000_000))
                && matches!(m["guest_peak_kib"].as_u64(), Some(1..))
                && matches!(m["wall_us"].as_u64(), Some(1..=30_000_000))
        })
        && combine(t, rows.clone()).is_ok_and(|rebuilt| rebuilt == *rec)
}

// Summarize each guest independently. The suite's first failure need not be
// the only one. Values supplied by test code never enter this display object.
fn diagnostic<'a>(r: &Value, snapshot: impl FnOnce() -> Option<&'a Input>) -> Value {
    let metrics = &r["metrics"];
    if matches!(metrics["error"].as_str(), Some("cpu limit" | "wall limit"))
        || metrics["guest_cpu_us"]
            .as_u64()
            .is_some_and(|v| v > 8_000_000)
    {
        return json!({"kind":"budget"});
    }
    let obs = &r["observed"];
    let assertion = checks::reproduced(obs);
    let test_error = matches!(obs.as_array().map(Vec::as_slice),
        Some([Value::Bool(false), Value::String(code), Value::String(_), Value::String(frame)])
        if code == "ERROR" && frame.len() <= 512);
    if !metrics["error"].is_null() || !(assertion || test_error) {
        return json!({"kind":"test_error"});
    }
    let mut item = json!({"kind":if assertion {"assertion"} else {"test_error"}});
    let line = || {
        let name = r["test_name"].as_str()?;
        let input = snapshot()?;
        let text = if name == input.test_name {
            &input.test
        } else {
            &input.regression.as_ref().filter(|f| f.name == name)?.text
        };
        context::diagnostic_line(text, name, obs[3].as_str()?)
    };
    if let Some(n) = line() {
        item["line"] = json!(n);
    }
    item
}

pub fn summaries<'a>(
    t: &Task,
    seq: usize,
    rec: &Value,
    checks: &mut Vec<Value>,
    snapshot: impl Fn() -> Option<&'a Input>,
) -> Result<()> {
    let rows = if t.tree {
        let members = rec["members"]
            .as_array()
            .context("Incomplete project receipts")?;
        ensure!(
            combine(t, members.clone())? == *rec,
            "Project receipt mismatch"
        );
        members.as_slice()
    } else {
        std::slice::from_ref(rec)
    };
    let diagnose = t.tree
        && t.state != "cancelled"
        && rec["passed"] == false
        && recorded(t, seq, t.attempt, rec);
    for r in rows {
        let mut item = json!({"stage":r["stage"],"passed":r["passed"],
            "cpu_ms":r["metrics"]["guest_cpu_us"].as_u64().unwrap_or_default().div_ceil(1000)});
        if t.tree {
            item["test_name"] = r["test_name"].clone();
            if diagnose && r["passed"] == false {
                item["diagnostic"] = diagnostic(r, &snapshot);
            }
        }
        checks.push(item);
    }
    Ok(())
}

pub(super) fn assertion_line(input: &Input, receipt: &Value) -> Option<usize> {
    let frame = receipt["observed"][3].as_str()?;
    context::diagnostic_line(&input.test, &input.test_name, frame)
}

pub(super) enum Guidance {
    Question(Value),
    Inconsistency(synthesis::Inconsistency, synthesis::ExpectationSites),
    Conflict(contradiction::Conflict),
}

// Bind the precise result to this attempt's full receipt in both layouts.
// The digest only authorizes a focused explanation, never a patch.
pub(super) fn inconsistency_digest(
    t: &Task,
    receipt: &Value,
    pair: &synthesis::Inconsistency,
) -> Result<String> {
    proof_digest("same-test-inconsistency-v1", t, receipt, pair)
}

pub(super) fn conflict_digest(
    t: &Task,
    receipt: &Value,
    pair: &contradiction::Conflict,
) -> Result<String> {
    proof_digest("cross-test-conflict-v2", t, receipt, pair)
}

fn proof_digest(kind: &str, t: &Task, receipt: &Value, pair: &impl Serialize) -> Result<String> {
    Ok(hash(serde_json::to_vec(&(
        kind, &t.id, &t.base, t.attempt, t.no_model, receipt, pair,
    ))?))
}

pub(super) fn question_digest(
    t: &Task,
    receipt: &Value,
    question: &impl Serialize,
) -> Result<String> {
    Ok(hash(serde_json::to_vec(&(
        "example-question-v1",
        &t.id,
        &t.base,
        t.attempt,
        receipt,
        question,
    ))?))
}

impl Store {
    // Only replay a single recorded outcome for a baseline-only failure.
    // Ordinary failures, old attempts and list summaries carry no guidance.
    pub(super) fn focused_guidance(
        &self,
        t: &Task,
        checks: &mut [Value],
    ) -> Result<Option<Guidance>> {
        if !t.events.last().is_some_and(|e| {
            e.get("question_v1").is_some()
                || e.get("inconsistency_v1").is_some()
                || e.get("conflict_v2").is_some()
        }) || checks.len() != 1 + usize::from(t.regression_name.is_some())
            || checks[0]["stage"] != "baseline"
            || checks[0]["passed"] != false
        {
            return Ok(None);
        }
        let Some(input) = self.snapshot(t)? else {
            return Ok(None);
        };
        let Some((line, guidance)) = self.replay_guidance(t, &input)? else {
            return Ok(None);
        };
        checks[0]["test_name"] = json!(input.test_name);
        checks[0]["diagnostic"] = json!({"kind":"assertion","line":line});
        Ok(Some(guidance))
    }

    // A dialog can open long after a poll. Revalidate the same receipt and
    // extract offsets from the exact snapshot inside each read transaction.
    pub(super) fn replay_guidance(
        &self,
        t: &Task,
        input: &Input,
    ) -> Result<Option<(usize, Guidance)>> {
        let Some(terminal) = t.events.last() else {
            return Ok(None);
        };
        let question = terminal.get("question_v1");
        let inconsistency = terminal.get("inconsistency_v1");
        let conflict = terminal.get("conflict_v2");
        match (question, inconsistency, conflict) {
            (Some(_), None, None) if t.no_model => {}
            (None, Some(_), None) | (None, None, Some(_))
                if t.usage.input == 0
                    && t.usage.output == 0
                    && metering::focused(t)?.is_empty() => {}
            _ => return Ok(None),
        }
        if terminal["kind"] != "failed"
            || terminal["attempt"] != t.attempt
            || terminal.get("conflict_v1").is_some()
            || t.state != "failed"
            || t.attempt == 0
            || t.manual
            || t.usage_pending.is_some()
            || t.blocked_reason.is_some()
            || !t.patch.is_empty()
            || !t.artifact.is_empty()
            || t.export_path.is_some()
        {
            return Ok(None);
        }
        let mut q = self
            .db
            .prepare_cached("SELECT seq, body FROM receipts WHERE task=? AND attempt=?")?;
        let mut rows = q.query(params![t.id, t.attempt])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let seq = row.get::<_, usize>(0)?;
        let receipt: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if rows.next()?.is_some()
            || receipt["snapshot"] != t.base
            || receipt["stage"] != "baseline"
            || receipt["passed"] != false
            || !receipt["patch"].is_null()
            || receipt["tool"] != broker::GUEST
            || receipt["source"] != hash(&input.source)
            || receipt["scope"] != guest_scope(input, &input.source)
            || receipt["output"] != hash(receipt["observed"].to_string())
            || !checks::reproduced(&receipt["observed"])
        {
            return Ok(None);
        }
        if t.tree {
            if !bound(t, seq, t.attempt, &receipt)
                || receipt["members"][0]["passed"] != false
                || (t.regression_name.is_some() && receipt["members"][1]["passed"] != true)
            {
                return Ok(None);
            }
        } else if !recorded(t, seq, t.attempt, &receipt) || receipt.get("members").is_some() {
            return Ok(None);
        }
        let Some(line) = assertion_line(input, &receipt) else {
            return Ok(None);
        };
        let guidance = if let Some(digest) = conflict {
            if !t.tree
                || t.regression_name.is_none()
                || !matches!(
                    receipt["metrics"]["guest_cpu_us"].as_u64(),
                    Some(1..=8_000_000)
                )
                || t.events
                    .iter()
                    .any(|e| e["attempt"] == t.attempt && e.get("model_call_v1").is_some())
            {
                return Ok(None);
            }
            let Some(pair) = synthesis::cross_conflict(input, line) else {
                return Ok(None);
            };
            if digest != &conflict_digest(t, &receipt, &pair)? {
                return Ok(None);
            }
            Guidance::Conflict(pair)
        } else if let Some(digest) = inconsistency {
            // Unlike old questions, every flat inconsistency was created
            // with a journal commitment covering even non-display metrics.
            if !t.tree && t.events[seq].get("guest_receipt_v1").is_none() {
                return Ok(None);
            }
            let Some((pair, sites)) = synthesis::inconsistency_with_sites(input, line) else {
                return Ok(None);
            };
            if digest != &inconsistency_digest(t, &receipt, &pair)? {
                return Ok(None);
            }
            Guidance::Inconsistency(pair, sites)
        } else {
            let Some(q) = replay_question(t, terminal, input, &receipt, line)? else {
                return Ok(None);
            };
            Guidance::Question(q)
        };
        Ok(Some((line, guidance)))
    }
}

fn replay_question(
    t: &Task,
    terminal: &Value,
    input: &Input,
    receipt: &Value,
    line: usize,
) -> Result<Option<Value>> {
    let question = if let Some(mut q) = synthesis::replay_question(input, line) {
        if terminal["question_v1"] != question_digest(t, receipt, &q)? {
            // Pre-grouping numeric questions covered one discriminating
            // input only. A full-rank validation has no legacy form.
            if q.rank == q.unknowns || q.more.is_empty() {
                return Ok(None);
            }
            q.more.clear();
            q.validation = None;
            if terminal["question_v1"] != question_digest(t, receipt, &q)? {
                return Ok(None);
            }
        }
        serde_json::to_value(q)?
    } else if let Some(synthesis::text::Decision::Ask(mut q)) =
        text_set::replay(input, line, t.locale == "he")
            .or_else(|| synthesis::words::replay(input, line, t.locale == "he"))
    {
        if terminal["question_v1"] != question_digest(t, receipt, &q)? {
            // An earlier receipt could bind only the first probe. Show
            // exactly what was bound, never silently add new questions.
            if q.extra.is_empty() {
                return Ok(None);
            }
            q.extra.clear();
            if terminal["question_v1"] != question_digest(t, receipt, &q)? {
                return Ok(None);
            }
        }
        serde_json::to_value(q)?
    } else {
        return Ok(None);
    };
    Ok(Some(question))
}

impl Store {
    // A green candidate alone cannot certify a change. The primary check
    // must have failed first, with a green regression on the exact original.
    pub(super) fn tree_baseline(&self, t: &Task, before: usize) -> Result<bool> {
        let Some(input) = self.snapshot(t)? else {
            return Ok(false);
        };
        let mut q=self.db.prepare_cached("SELECT seq, body FROM receipts WHERE task=? AND attempt=? AND json_extract(body,'$.stage')='baseline'")?;
        let mut rows = q.query(params![t.id, t.attempt])?;
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        let seq = row.get::<_, usize>(0)?;
        let rec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        Ok(seq < before
            && rows.next()?.is_none()
            && bound(t, seq, t.attempt, &rec)
            && rec["source"] == hash(&input.source)
            && rec["scope"] == guest_scope(&input, &input.source)
            && rec["patch"].is_null()
            && rec["members"][0]["passed"] == false
            && checks::reproduced(&rec["members"][0]["observed"])
            && (t.regression_name.is_none() || rec["members"][1]["passed"] == true))
    }

    pub(super) fn tree_export_ready(&self, t: &Task) -> Result<bool> {
        let mut q=self.db.prepare_cached("SELECT seq,body FROM receipts WHERE task=? AND attempt=? AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1")?;
        let mut rows = q.query(params![t.id, t.attempt])?;
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        let seq = row.get(0)?;
        let rec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        Ok(rows.next()?.is_none() && self.proof(t, seq, &rec)?.is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_message_or_wrong_test_frame_never_supplies_a_location() {
        let input: Input = serde_json::from_value(json!({
            "tree":true, "target":"src/a.ts", "source":"x",
            "test_name":"tests/a.ts", "test":"first\nsecond\n",
            "regression":{"name":"guard/a.ts","text":"one line\n"}
        }))
        .unwrap();
        for frame in [
            "at file:///work/tests/a.ts:1:9",
            "at file:///work/guard/a.ts:2:9",
            "at file:///work/guard/a.ts:1:0",
            "private /work/guard/a.ts:1:1",
        ] {
            let r = json!({
                "test_name":"guard/a.ts","metrics":{"error":null},
                "observed":[false,"ERR_ASSERTION","at file:///work/guard/a.ts:1:1",frame]
            });
            assert_eq!(diagnostic(&r, || Some(&input)), json!({"kind":"assertion"}));
        }
    }

    #[test]
    fn budget_or_worker_error_precedes_an_apparent_assertion() {
        for (error, cpu, kind) in [
            (json!("cpu limit"), 2, "budget"),
            (json!("wall limit"), 2, "budget"),
            (Value::Null, 8_000_001, "budget"),
            (json!("interrupted"), 2, "test_error"),
        ] {
            let r = json!({
                "test_name":"test.ts","metrics":{"error":error,"guest_cpu_us":cpu},
                "observed":[false,"ERR_ASSERTION","sensitive","at /work/test.ts:1:1"]
            });
            assert_eq!(
                diagnostic(&r, || panic!("unnecessary input read")),
                json!({"kind":kind})
            );
        }
    }
}
