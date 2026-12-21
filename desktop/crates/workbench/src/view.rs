//! Bounded desktop projections. Only selected, integrity-checked records are
//! published. The legacy IPC has no cursor and retains its complete snapshot.
use super::*;
use rusqlite::OptionalExtension;
use std::collections::HashSet;

const PAGE: usize = 40;
const EVENTS: usize = 80;

// Fresh stores get these indexes on initialization. An existing store can
// continue to serve reads without a migration lock until its next mutation.
pub(super) fn indexes(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS workbench_state ON tasks(
            CASE WHEN json_valid(body) THEN json_extract(body,'$.state') END);
         CREATE INDEX IF NOT EXISTS workbench_scope ON receipts(
            CASE WHEN json_valid(body) THEN json_extract(body,'$.scope') END);",
    )?;
    Ok(())
}

pub(super) fn pending(store: &Store) -> Result<Vec<Task>> {
    let mut statement = store.db.prepare(
        "SELECT id FROM tasks WHERE
           CASE WHEN json_valid(body) THEN json_extract(body,'$.state') END
           IN ('ready','running','verifying','exporting','undoing')",
    )?;
    let ids = statement.query_map([], |r| r.get::<_, String>(0))?;
    ids.map(|id| store.load(&id?)).collect()
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Filter {
    #[default]
    All,
    Verified,
    Notes,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct View {
    focus: Option<String>,
    before: Option<String>,
    query: String,
    memory_before: Option<String>,
    memory_query: String,
    memory_filter: Filter,
    events_before: Option<usize>,
}

pub(super) fn hex(value: &str, n: usize) -> bool {
    value.len() == n
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn words(s: &str) -> Vec<String> {
    s.split_whitespace().map(str::to_lowercase).collect()
}
fn contains(text: &str, terms: &[String]) -> bool {
    if terms.is_empty() {
        return true;
    }
    let lower = text.to_lowercase();
    terms.iter().all(|word| lower.contains(word))
}

impl View {
    pub(super) fn parse(value: &Value) -> Result<Self> {
        ensure!(
            value
                .as_object()
                .is_some_and(|fields| fields.values().all(|v| !v.is_null())),
            "Invalid workspace view"
        );
        let request: Self =
            serde_json::from_value(value.clone()).context("Invalid workspace view")?;
        ensure!(
            request
                .focus
                .as_deref()
                .is_none_or(|id| id.is_empty() || hex(id, 24))
                && request.before.as_deref().is_none_or(|id| hex(id, 24))
                && request.memory_before.as_deref().is_none_or(
                    |id| hex(id, 24) || id.strip_prefix("v1-").is_some_and(|s| hex(s, 64))
                )
                && request
                    .events_before
                    .is_none_or(|n| n > 0 && n <= 9_007_199_254_740_991)
                && [&request.query, &request.memory_query]
                    .iter()
                    .all(|q| q.len() <= 512 && !q.contains('\0')),
            "Invalid workspace view"
        );
        Ok(request)
    }

    // Cursors reference immutable identities, including forgotten-note
    // tombstones. Reject a bad cursor before executing a write.
    pub(super) fn validate_refs(&self, s: &Store) -> Result<()> {
        for key in [self.focus.as_deref(), self.before.as_deref()]
            .into_iter()
            .flatten()
            .filter(|v| !v.is_empty())
        {
            ensure!(
                s.db.prepare_cached("SELECT 1 FROM tasks WHERE id=?")?
                    .exists([key])?,
                "Unknown task cursor"
            );
        }
        if let Some(key) = &self.memory_before {
            ensure!(
                s.db.prepare_cached("SELECT 1 FROM facts WHERE id=?")?
                    .exists([key])?,
                "Unknown memory cursor"
            );
        }
        Ok(())
    }

    fn task_page(&self, s: &Store) -> Result<Vec<String>> {
        let terms = words(&self.query);
        // Use the same two status labels and sandbox filename as the in-page
        // search. The 41st task must not change which fields match a query.
        let labels: Value = if terms.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(include_str!("../task-labels.json"))?
        };
        // The normal no-query case needs only a descending rowid range. For
        // search, extract public fields only and use Unicode case conversion.
        let sql = if terms.is_empty() {
            "SELECT id FROM tasks WHERE rowid < ? ORDER BY rowid DESC LIMIT 41"
        } else {
            "SELECT id, json_extract(body,'$.title','$.project','$.target','$.test_name','$.dependencies','$.state','$.regression_name')
             FROM tasks WHERE rowid < ? ORDER BY rowid DESC"
        };
        let upper = match &self.before {
            Some(key) => {
                s.db.query_row("SELECT rowid FROM tasks WHERE id=?", [key], |r| r.get(0))?
            }
            None => i64::MAX,
        };
        let mut statement = s.db.prepare(sql)?;
        let mut rows = statement.query([upper])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if !terms.is_empty() {
                let fields: Vec<Value> = serde_json::from_str(&row.get::<_, String>(1)?)?;
                let mut text = id.clone();
                if fields[2].is_null() {
                    text.push_str(" invoice.ts");
                }
                if let Some(state) = fields[5].as_str() {
                    for lang in ["en", "he"] {
                        if let Some(label) = labels[lang][state].as_str() {
                            text.push(' ');
                            text.push_str(label);
                        }
                    }
                }
                for field in fields {
                    if let Some(value) = field.as_str() {
                        text.push(' ');
                        text.push_str(value);
                    } else if let Some(files) = field.as_array() {
                        for value in files.iter().filter_map(Value::as_str) {
                            text.push(' ');
                            text.push_str(value);
                        }
                    }
                }
                if !contains(&text, &terms) {
                    continue;
                }
            }
            ids.push(id);
            if ids.len() > PAGE {
                break;
            }
        }
        Ok(ids)
    }

    fn memory_page(&self, s: &Store) -> Result<Vec<Value>> {
        let upper = match &self.memory_before {
            Some(key) => {
                s.db.query_row("SELECT rowid FROM facts WHERE id=?", [key], |r| r.get(0))?
            }
            None => i64::MAX,
        };
        let filter = match self.memory_filter {
            Filter::All => None,
            Filter::Verified => Some("verified-tool"),
            Filter::Notes => Some("user"),
        };
        let terms = words(&self.memory_query);
        let mut statement = s.db.prepare(
            "SELECT id,body,source,revision FROM facts WHERE deleted=0 AND rowid < ?
             AND (?2 IS NULL OR source=?2) ORDER BY rowid DESC",
        )?;
        let mut rows = statement.query(params![upper, filter])?;
        let mut out = Vec::new();
        // Resolve verification before filtering. Invalid evidence must never
        // count towards the verified page size or leave a false 'more' flag.
        loop {
            let mut batch = Notes::default();
            while batch.rows.len() <= PAGE {
                let Some(row) = rows.next()? else { break };
                batch.push(row)?;
            }
            if batch.rows.is_empty() {
                break;
            }
            for note in verify_notes(s, batch)? {
                if self.memory_filter == Filter::Verified && note["source"] != "verified-tool" {
                    continue;
                }
                if !terms.is_empty() {
                    let text = ["text", "target", "test_name", "regression_name", "artifact"]
                        .iter()
                        .filter_map(|&k| note[k].as_str())
                        .collect::<Vec<_>>()
                        .join(" ");
                    if !contains(&text, &terms) {
                        continue;
                    }
                }
                out.push(note);
                if out.len() > PAGE {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    pub(super) fn fill(&self, s: &Store, request: &Value, response: &mut Value) -> Result<()> {
        let mut keys = self.task_page(s)?;
        response["more_tasks"] = json!(keys.len() > PAGE);
        keys.truncate(PAGE);
        response["recent_count"] = json!(keys.len());
        let created = response["created_id"].as_str();
        let focus = match created.or(self.focus.as_deref()) {
            Some(id) => id.to_owned(),
            None => {
                s.db.query_row(
                    "SELECT id FROM tasks ORDER BY rowid DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_default()
            }
        };
        let mut focused = if focus.is_empty() {
            None
        } else {
            Some(s.load(&focus)?)
        };
        let mut append = |id: &str| {
            if !keys.iter().any(|v| v == id) {
                keys.push(id.to_owned())
            }
        };
        if let Some(t) = &focused {
            append(&t.id);
            if let Some(parent) = &t.parent_id {
                append(parent)
            }
            if let Some(link) = &t.reuse {
                append(&link.origin)
            }
        }
        if let Some(id) = request["id"].as_str() {
            if hex(id, 24)
                && s.db
                    .prepare_cached("SELECT 1 FROM tasks WHERE id=?")?
                    .exists([id])?
            {
                append(id)
            }
        }
        if let Some(origin) = response["recall"]["origin"].as_str() {
            append(origin)
        }
        // Only an off-page revision reference is advisory. Required rows
        // still fail closed, as does a separate request for the comparison.
        let extra = focused
            .as_ref()
            .and_then(Task::revision)
            .and_then(|r| r["id"].as_str())
            .filter(|id| !keys.iter().any(|key| key == id))
            .map(str::to_owned);
        if let Some(id) = &extra {
            keys.push(id.clone());
        }
        let mut views = Vec::with_capacity(keys.len());
        let mut checks = Notes::default();
        for key in keys {
            let full = key == focus;
            let mut task = if full {
                focused.take().context("Missing focused task")?
            } else {
                match s.load(&key) {
                    Err(_) if extra.as_ref() == Some(&key) => continue,
                    result => result?,
                }
            };
            let total = task.events.len();
            let revision = task.revision().cloned();
            let mut conflict = None;
            let mut guidance = None;
            let mut calls = vec![];
            let (start, results) = if full {
                let end = if created.is_some() {
                    total
                } else {
                    self.events_before.map_or(total, |n| total.min(n - 1))
                };
                let first = end.saturating_sub(EVENTS);
                calls = metering::focused(&task)?;
                let mut results = checks.inspect(s, &task)?;
                conflict = s.focused_conflict(&task, &results)?;
                if conflict.is_none() {
                    guidance = s.focused_guidance(&task, &mut results)?;
                }
                task.events.truncate(end);
                task.events.drain(..first);
                (if end == 0 { 0 } else { first + 1 }, results)
            } else {
                task.events.clear();
                task.patch.clear();
                task.export_path = None;
                (0, vec![])
            };
            // Expose the last confirmed state until the export owner
            // commits its result. Leave the stored intent intact for recovery.
            if task.pending_effect() {
                task.state = if task.state == "exporting" {
                    "review"
                } else {
                    "complete"
                }
                .into();
            }
            let withdrawn = full
                && task.reuse.is_some()
                && !matches!(task.state.as_str(), "review" | "complete" | "cancelled")
                && !s.reuse_live(&task)?;
            let mut value = task_json(task, results, revision)?;
            if full {
                if withdrawn {
                    value["reuse_withdrawn"] = json!(true);
                }
                if !calls.is_empty() {
                    value["model_calls"] = Value::Array(calls);
                }
                if let Some(evidence) = conflict {
                    value["conflict"] = serde_json::to_value(evidence)?;
                }
                match guidance {
                    Some(suite::Guidance::Question(q)) => value["question"] = q,
                    Some(suite::Guidance::Conflict(pair)) => {
                        value["conflict"] = serde_json::to_value(pair)?;
                    }
                    Some(suite::Guidance::Inconsistency(pair, sites)) => {
                        value["inconsistency"] = serde_json::to_value(pair)?;
                        value["expectation_sites"] = serde_json::to_value(sites)?;
                    }
                    None => {}
                }
                value["event_start"] = json!(start);
                value["event_total"] = json!(total);
            } else {
                value["summary"] = json!(true);
            }
            views.push(value);
        }
        let mut memory = self.memory_page(s)?;
        response["more_memory"] = json!(memory.len() > PAGE);
        memory.truncate(PAGE);
        response["focus"] = Value::String(focus);
        response["tasks"] = Value::Array(views);
        response["memory"] = Value::Array(memory);
        Ok(())
    }
}

impl Store {
    fn focused_conflict(
        &self,
        t: &Task,
        checks: &[Value],
    ) -> Result<Option<contradiction::Conflict>> {
        let Some(terminal) = t.events.last().filter(|e| e.get("conflict_v1").is_some()) else {
            return Ok(None);
        };
        if terminal.get("inconsistency_v1").is_some()
            || terminal.get("conflict_v2").is_some()
            || terminal.get("question_v1").is_some()
            || t.state != "failed"
            || !t.no_model
            || !t.tree
            || t.manual
            || t.regression_name.is_none()
            || terminal["kind"] != "failed"
            || terminal["attempt"] != t.attempt
            || checks.len() != 2
            || checks[0]["diagnostic"]["kind"] != "assertion"
            || checks[1]["passed"] != true
            || !self.tree_baseline(t, t.events.len())?
        {
            return Ok(None);
        }
        let Some(line) = checks[0]["diagnostic"]["line"].as_u64() else {
            return Ok(None);
        };
        let Some(pair) = self
            .snapshot(t)?
            .and_then(|i| synthesis::incompatible(&i, line as usize))
        else {
            return Ok(None);
        };
        Ok((terminal["conflict_v1"] == hash(serde_json::to_vec(&pair)?)).then_some(pair))
    }
}

// A memory page and a task page are independent. Query matching receipt
// scopes across the entire project, then run the same integrity and ambiguity
// checks used by the legacy path, without adding origin tasks to this view.
fn verify_notes(s: &Store, mut notes: Notes) -> Result<Vec<Value>> {
    if !notes.origins.is_empty() {
        let mut st = s.db.prepare_cached(
            "SELECT task FROM receipts WHERE
             CASE WHEN json_valid(body) THEN json_extract(body,'$.scope') END = ?
             AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1",
        )?;
        let mut ids = HashSet::new();
        for scope in notes.origins.keys() {
            for key in st.query_map([scope], |r| r.get::<_, String>(0))? {
                ids.insert(key?);
            }
        }
        for id in ids {
            notes.inspect(s, &s.load(&id)?)?;
        }
    }
    Ok(notes.finish())
}
