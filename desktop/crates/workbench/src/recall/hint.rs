//! A focused question can expose its own choices or matching project hints.
//! Neither grants an edit or replay ticket. Read everything in the same
//! transaction as the focused task and its authenticated baseline.
use super::*;
use crate::synthesis::{text::PriorRepair, words::FilenameHint};
use crate::text_set::ListHint;

impl Store {
    pub(crate) fn question_read(&self, q: &Value) -> Result<Value> {
        let (op, kind) = match q["op"].as_str() {
            Some("filename_hint") => ("filename_hint", "filename"),
            Some("list_hint") => ("list_hint", "list"),
            Some("list_choices") => ("list_choices", "list"),
            Some("revise_list") => ("revise_list", "list"),
            _ => bail!("Invalid hint request"),
        };
        let id = q["id"].as_str().context("Missing task ID")?;
        let current = self.load(id)?;
        ensure!(
            (if op == "revise_list" {
                matches!(current.state.as_str(), "review" | "complete")
            } else {
                current.state == "failed"
            }) && (1..=9_007_199_254_740_991).contains(&current.attempt)
                && q == &json!({"op":op,"id":id,"digest":current.base,
                                "state":current.state,"attempt":current.attempt}),
            "The {kind} question changed. Review the task again."
        );
        if op == "revise_list" {
            // The revision link is bound into this journal at creation.
            // No parent read, historical lookup or cross-task suggestion.
            ensure!(
                current.revision().is_some()
                    && current.blocked_reason.is_none()
                    && current.model_stop.is_none()
                    && current.model_memory.is_none()
                    && !current.events.iter().any(|e| {
                        e.get("model_call_v1").is_some() || e["usage_pending"] == "model"
                    })
                    && !self
                        .db
                        .prepare_cached(
                            "SELECT 1 FROM versions WHERE task=? AND attempt=? LIMIT 1 OFFSET 1"
                        )?
                        .exists(params![current.id, current.attempt])?,
                "No verified list revision"
            );
            let revised = self
                .checked_repair(&current, ListHint::revisit)?
                .context("No verified list revision")?
                .answer;
            return Ok(json!({"ok":true, "revise_list":{
                "id":id,"digest":current.base,"state":current.state,"attempt":current.attempt,
                "line":revised.line,"previous":revised.previous,"codes":revised.codes
            }}));
        }
        let input = self.snapshot(&current)?.context("Missing local snapshot")?;
        let Some((line, suite::Guidance::Question(question))) =
            self.replay_guidance(&current, &input)?
        else {
            bail!("No current {kind} question")
        };
        let mut result =
            json!({"id":id,"digest":current.base,"state":"failed","attempt":current.attempt});
        let matches = if op == "filename_hint" {
            let hint = FilenameHint::pending(&input, line, &question)
                .context("No current filename question")?;
            result["probe"] = json!(hint.probe);
            let mut matches = BTreeMap::new();
            self.scan_hints(
                |source, n| hint.reconstruct(source, n),
                |origin, old| {
                    matches.entry(old.answer).or_insert_with_key(|answer| {
                        json!({
                    "answer":answer, "origin":origin.id, "artifact":origin.artifact,
                    "function":old.function, "examples":old.examples})
                    });
                },
            )?;
            matches.into_values().collect()
        } else {
            let hint =
                ListHint::pending(&input, line, &question).context("No current list question")?;
            result["probes"] = json!(hint.probes);
            if op == "list_choices" {
                // This operation is local to one task, including in the default
                // workspace. Never inspect other tasks or their memory.
                result["codes"] = json!(hint.codes(&input).context("No mixed list question")?);
                return Ok(json!({"ok":true,"list_choices":result}));
            }
            let mut matches = BTreeMap::new();
            let mut excluded = None;
            self.scan_hints(
                |source, n| hint.reconstruct(source, n),
                |origin, old| match old.answer {
                    Ok(vector) => {
                        matches.entry(vector).or_insert_with_key(|answers| {
                            json!({
                            "answers":answers,"origin":origin.id,"artifact":origin.artifact,
                            "function":old.function,"examples":old.examples})
                        });
                    }
                    Err(site) => {
                        excluded.get_or_insert(site);
                    }
                },
            )?;
            result["excluded"] = json!(excluded);
            matches.into_values().collect()
        };
        result["matches"] = Value::Array(matches);
        Ok(json!({"ok":true,(op):result}))
    }

    // Walk the whole journal newest first. No match or exclusion may be
    // reported until the original guest proof and live fact agree.
    fn scan_hints<A>(
        &self,
        reconstruct: impl Fn(&Input, usize) -> Option<PriorRepair<A>>,
        mut accept: impl FnMut(&Task, PriorRepair<A>),
    ) -> Result<()> {
        let mut tasks = self
            .db
            .prepare_cached("SELECT id,body,digest FROM tasks ORDER BY rowid DESC")?;
        let mut rows = tasks.query([])?;
        while let Some(row) = rows.next()? {
            let origin = Self::decode_row(row)?;
            if let Some(candidate) = self.checked_repair(&origin, &reconstruct)? {
                accept(&origin, candidate);
            }
        }
        Ok(())
    }

    fn checked_repair<A>(
        &self,
        origin: &Task,
        reconstruct: impl FnOnce(&Input, usize) -> Option<PriorRepair<A>>,
    ) -> Result<Option<PriorRepair<A>>> {
        if origin.target.is_none()
            || origin.manual
            || origin.reuse.is_some()
            || !origin.dependencies.is_empty()
            || origin.patch.is_empty()
            || !(matches!(origin.state.as_str(), "review" | "complete") || origin.pending_effect())
            || origin.usage.input != 0
            || origin.usage.output != 0
            || origin.usage_pending.is_some()
            || origin
                .events
                .iter()
                .any(|e| e["attempt"] == origin.attempt && e.get("model_call_v1").is_some())
        {
            return Ok(None);
        }
        let Some(source) = self.snapshot(origin)? else {
            return Ok(None);
        };
        let Some((line, candidate_seq)) = self.hint_failure(origin, &source)? else {
            return Ok(None);
        };
        let Some(candidate) = reconstruct(&source, line) else {
            return Ok(None);
        };
        if candidate.patch != origin.patch {
            return Ok(None);
        }
        let Some((seq, _)) = self.verified_candidate(origin, &source, &candidate.source)? else {
            return Ok(None);
        };
        Ok((seq == candidate_seq).then_some(candidate))
    }

    // A local repair has exactly two receipts in this attempt.
    // Require the first failure's actual frame and both evidence bindings,
    // including on flat tasks where older repairs allowed shorter receipts.
    fn hint_failure(&self, t: &Task, input: &Input) -> Result<Option<(usize, usize)>> {
        let mut statement = self.db.prepare_cached(
            "SELECT seq,body FROM receipts WHERE task=? AND attempt=? ORDER BY seq LIMIT 3",
        )?;
        let mut rows = statement.query(params![t.id, t.attempt])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let seq = row.get::<_, usize>(0)?;
        let r: Value = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        let Some(candidate) = rows.next()? else {
            return Ok(None);
        };
        let after = candidate.get::<_, usize>(0)?;
        if rows.next()?.is_some()
            || r["stage"] != "baseline"
            || r["passed"] != false
            || !r["patch"].is_null()
            || r["tool"] != broker::GUEST
            || r["snapshot"] != t.base
            || r["source"] != hash(&input.source)
            || r["scope"] != guest_scope(input, &input.source)
            || r["output"] != hash(r["observed"].to_string())
            || !checks::reproduced(&r["observed"])
            || !r["metrics"]["error"].is_null()
            || !matches!(r["metrics"]["guest_cpu_us"].as_u64(), Some(1..=8_000_000))
            || !matches!(r["metrics"]["guest_peak_kib"].as_u64(), Some(1..))
        {
            return Ok(None);
        }
        let valid = if t.tree {
            suite::bound(t, seq, t.attempt, &r)
                && r["members"][0]["passed"] == false
                && (input.regression.is_none() || r["members"][1]["passed"] == true)
        } else {
            r.get("members").is_none()
                && matches!(r["metrics"]["wall_us"].as_u64(), Some(1..=30_000_000))
                && suite::recorded(t, seq, t.attempt, &r)
                && [seq, after].iter().all(|&s| {
                    t.events
                        .get(s)
                        .is_some_and(|e| e.get("guest_receipt_v1").is_some())
                })
        };
        if !valid {
            return Ok(None);
        }
        Ok(suite::assertion_line(input, &r).map(|line| (line, after)))
    }
}
