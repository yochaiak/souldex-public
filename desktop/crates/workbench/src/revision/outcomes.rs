//! Display only. Never use these historical results for execution, reuse,
//! export or approval. Both sides are read in the same revision transaction.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Pass,
    Assertion,
    Error,
    Budget,
}

#[derive(Debug, Serialize)]
struct Stage {
    stage: &'static str,
    primary: Outcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    regression: Option<Outcome>,
    passed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    shared_budget: bool,
}

impl Stage {
    fn exhausted(&self) -> bool {
        self.shared_budget
            || self.primary == Outcome::Budget
            || self.regression == Some(Outcome::Budget)
    }

    fn permits_next_check(&self) -> bool {
        !self.passed
            && !self.exhausted()
            && (self.stage == "candidate"
                || self.primary == Outcome::Assertion
                    && self.regression.is_none_or(|r| r == Outcome::Pass))
    }
}

// An assertion is an observed failure. Infrastructure and budget errors
// must never be presented as a regression in the user's code.
fn outcome(rec: &Value) -> Result<Outcome> {
    let m = &rec["metrics"];
    let observed = &rec["observed"];
    let cpu = m["guest_cpu_us"].as_u64().context("Missing CPU time")?;
    let capped = cpu > 8_000_000 || matches!(m["error"].as_str(), Some("cpu limit" | "wall limit"));
    ensure!(
        rec["tool"] == broker::GUEST
            && rec.get("observed").is_some()
            && rec["output"] == hash(observed.to_string())
            && (m["error"].is_null() || m["error"].is_string())
            && cpu > 0
            && matches!(m["guest_peak_kib"].as_u64(), Some(1..))
            && m["wall_us"]
                .as_u64()
                .is_some_and(|n| n > 0 && (n <= 30_000_000 || capped)),
        "Incomplete guest check"
    );
    let verdict = if capped {
        Outcome::Budget
    } else if !m["error"].is_null() {
        Outcome::Error
    } else if observed == &json!([true]) {
        Outcome::Pass
    } else if checks::reproduced(observed) {
        Outcome::Assertion
    } else {
        Outcome::Error
    };
    ensure!(
        rec["passed"] == (verdict == Outcome::Pass),
        "Guest verdict mismatch"
    );
    Ok(verdict)
}

fn summarize(t: &Task, rec: &Value, stage: &'static str) -> Result<Stage> {
    let (primary, regression) = if t.tree {
        let rows = rec["members"]
            .as_array()
            .context("Missing project checks")?;
        ensure!(
            suite::combine(t, rows.clone())? == *rec,
            "Invalid project summary"
        );
        (outcome(&rows[0])?, rows.get(1).map(outcome).transpose()?)
    } else {
        ensure!(
            rec.get("members").is_none() && rec.get("test_name").is_none(),
            "Unexpected project checks"
        );
        (outcome(rec)?, None)
    };
    // The CPU limit is shared across the two guests. Both assertions
    // can pass individually while the combined stage exceeds its budget.
    let shared_budget = regression.is_some()
        && primary != Outcome::Budget
        && regression != Some(Outcome::Budget)
        && rec["metrics"]["guest_cpu_us"]
            .as_u64()
            .is_some_and(|n| n > 8_000_000);
    let passed =
        primary == Outcome::Pass && regression.is_none_or(|r| r == Outcome::Pass) && !shared_budget;
    ensure!(rec["passed"] == passed, "Stage verdict mismatch");
    Ok(Stage {
        stage,
        primary,
        regression,
        passed,
        shared_budget,
    })
}

fn history(s: &Store, t: &Task, input: &Input, attempt: u64, state: &str) -> Result<Vec<Stage>> {
    if attempt == 0 {
        return Ok(vec![]);
    }
    let mut evidence = t
        .events
        .iter()
        .enumerate()
        .filter(|(_, e)| e["attempt"] == attempt && e["kind"] == "evidence");
    let mut query = s.db.prepare_cached(
        "SELECT r.seq, r.body, v.hash, v.patch FROM receipts r
         LEFT JOIN versions v ON (v.task, v.attempt, v.seq) = (r.task, r.attempt, r.seq)
         WHERE r.task = ?1 AND r.attempt = ?2 ORDER BY r.seq LIMIT 4",
    )?;
    let mut rows = query.query(params![t.id, attempt])?;
    let mut result = Vec::<Stage>::new();
    let mut last_source = None;
    let mut last_patch = None;
    while let Some(row) = rows.next()? {
        let seq: usize = row.get(0)?;
        let baseline = result.is_empty();
        let stage = if baseline { "baseline" } else { "candidate" };
        ensure!(
            result.len() < if t.no_model { 2 } else { 3 }
                && result.last().is_none_or(Stage::permits_next_check)
                && seq > 0
                && evidence.next().is_some_and(|(i, _)| i == seq),
            "Missing or out-of-order check"
        );
        let rec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let patch_id: Option<String> = row.get(2)?;
        let patch: Option<String> = row.get(3)?;
        let source = match (baseline, patch_id, patch) {
            (true, None, None) if rec.get("patch") == Some(&Value::Null) => input.source.clone(),
            (false, Some(id), Some(diff)) if rec["patch"] == id && hash(&diff) == id => {
                let bytes = input.replay_patch(&diff).context("Unverified patch")?;
                last_patch = Some(diff);
                bytes
            }
            _ => bail!("Unbound check version"),
        };
        let digest = hash(&source);
        ensure!(
            rec["stage"] == stage
                && rec["snapshot"] == t.base
                && last_source.as_ref() != Some(&digest)
                && rec["source"] == digest
                && rec["scope"] == suite::guest_scope(input, &source)
                && suite::recorded(t, seq, attempt, &rec),
            "Unbound check"
        );
        last_source = Some(digest);
        let summary = summarize(t, &rec, stage)?;
        // Receipt seq is one-based for the verdict, zero-based for the
        // immediately following evidence. Both must name this attempt.
        let event = &t.events[seq - 1];
        ensure!(
            event["attempt"] == attempt
                && event["kind"] == if baseline { "running" } else { "verifying" }
                && event["detail"] == suite::verdict_message(summary.passed, summary.exhausted()),
            "Unbound check verdict"
        );
        result.push(summary);
    }
    let versions: usize = s.db.query_row(
        "SELECT count(*) FROM versions WHERE task=? AND attempt=?",
        params![t.id, attempt],
        |row| row.get(0),
    )?;
    ensure!(
        evidence.next().is_none() && versions == result.len().saturating_sub(1),
        "Incomplete check history"
    );
    let passed = result.last().is_some_and(|stage| stage.passed);
    let valid = match state {
        "review" | "complete" => {
            passed
                && t.attempt == attempt
                && last_patch.as_ref() == Some(&t.patch)
                && t.artifact == hash(&t.patch)
        }
        "unchanged" => passed && result.len() == 1,
        "failed" => !passed && !result.is_empty(),
        // A stop can occur between persisting a check and publishing a patch.
        "paused" | "blocked" => true,
        _ => false,
    };
    ensure!(valid, "Inconsistent check state");
    Ok(result)
}

pub(super) fn read(s: &Store, t: &Task, input: &Input, attempt: u64, state: &str) -> Value {
    // Corrupt evidence on one side may never turn into an empty history,
    // disclose raw errors, or hide the independently validated file diff.
    let (status, stages) = match history(s, t, input, attempt, state) {
        Ok(v) if v.is_empty() => ("empty", v),
        Ok(v) => ("recorded", v),
        Err(_) => ("unavailable", vec![]),
    };
    json!({"attempt":attempt,"status":status,"stages":stages})
}

#[cfg(test)]
mod tests;
