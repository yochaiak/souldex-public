use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub use souldex::{broker, hash, now, patch, Usage, MODEL, ROOT, SOURCE};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
mod arithmetic;
mod boundary;
mod checks;
pub mod composer;
mod context;
mod contradiction;
mod declaration;
#[cfg(test)]
mod diagnosis_tests;
pub mod examples;
mod harness;
pub mod host;
mod input;
mod local;
mod metering;
mod project_path;
mod recall;
mod revision;
mod suite;
mod support;
mod synthesis;
mod text_set;
mod view;
mod watch;
use input::Input;
fn id() -> String {
    use std::io::Read;
    let mut x = [0_u8; 16];
    File::open("/dev/urandom")
        .unwrap()
        .read_exact(&mut x)
        .unwrap();
    hash(x)[..24].into()
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Worker {
    Guest,
    Model,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BlockedReason {
    MemoryPressure,
    WorkerUnavailable,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub locale: String,
    pub project: String,
    pub target: Option<String>,
    pub test_name: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tree: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regression_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_model: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reuse: Option<recall::Provenance>,
    pub state: String,
    pub attempt: u64,
    pub created: u64,
    pub base: String,
    pub patch: String,
    pub artifact: String,
    pub events: Vec<Value>,
    pub usage: Usage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_pending: Option<Worker>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked_reason: Option<BlockedReason>,
    // Keep the original v1 call shape readable by pre-trace installations.
    // The public projection strips this private record before serialization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_stop: Option<metering::Report>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_memory: Option<metering::Measurement>,
    pub export_path: Option<String>,
    pid: i32,
    expires: u64,
}
impl Task {
    fn new(goal: &str, locale: &str) -> Result<Self> {
        ensure!(
            !goal.trim().is_empty()
                && !goal.contains('\0')
                && goal.len() <= 4096
                && matches!(locale, "en" | "he"),
            "invalid task specification"
        );
        let mut s = Self {
            id: id(),
            title: goal.into(),
            locale: locale.into(),
            project: "Sandbox".into(),
            target: None,
            test_name: None,
            tree: false,
            regression_name: None,
            dependencies: Vec::new(),
            manual: false,
            no_model: false,
            parent_id: None,
            reuse: None,
            state: "draft".into(),
            attempt: 0,
            created: now(),
            base: hash(SOURCE),
            patch: String::new(),
            artifact: String::new(),
            events: vec![],
            usage: Usage::default(),
            usage_pending: None,
            blocked_reason: None,
            model_stop: None,
            model_memory: None,
            export_path: None,
            pid: 0,
            expires: 0,
        };
        s.log(
            "draft",
            "Invoice snapshot attached. No original write permission.",
        );
        Ok(s)
    }
    fn log(&mut self, k: &str, d: &str) {
        let prev = self
            .events
            .last()
            .map(|e| hash(e.to_string()))
            .unwrap_or_default();
        let mut event = json!({"at":now(),"kind":k,"detail":d,"attempt":self.attempt,"sequence":self.events.len()+1,"previous":prev,"base":self.base});
        if let Some(worker) = self.usage_pending {
            event["usage_pending"] = json!(worker);
            // A new grant resets the dashboard. Keep the last known partial
            // counters on the interrupted attempt's own terminal event.
            if matches!(k, "blocked" | "paused" | "cancelled") {
                event["usage"] = json!(&self.usage);
            }
        }
        if let Some(reason) = self.blocked_reason {
            event["blocked_reason"] = json!(reason);
        }
        self.events.push(event);
    }
    fn bound_digest(&self, input: &Input) -> Result<String> {
        let base = input.digest(&self.title, self.parent_id.as_deref())?;
        if self.no_model {
            ensure!(
                !self.manual && self.reuse.is_none(),
                "Inconsistent inference policy"
            );
            // Older builds know only the inner digest and will reject an
            // attempt to execute this task with their legacy inference path.
            return Ok(hash(serde_json::to_vec(&("no-model-v1", base))?));
        }
        match &self.reuse {
            None => Ok(base),
            Some(link) => Ok(hash(serde_json::to_vec(&(
                "project-proposal-v1",
                base,
                link,
            ))?)),
        }
    }
    fn valid(&self) -> bool {
        if !self.valid_revision()
            || (!self.tree && self.regression_name.is_some())
            || (self.tree && self.target.is_none())
        {
            return false;
        }
        if self.no_model
            && (self.manual
                || self.target.is_none()
                || self.usage_pending == Some(Worker::Model)
                || self.usage.input != 0
                || self.usage.output != 0)
            || self.reuse.is_some() && !self.manual
            || self.manual != self.parent_id.is_some()
            || self.parent_id.as_ref().is_some_and(|id| {
                self.target.is_none()
                    || id == &self.id
                    || id.len() != 24
                    || !id.bytes().all(|b| b.is_ascii_hexdigit())
            })
        {
            return false;
        }
        let mut prev = String::new();
        let mut encoded = Vec::new();
        for (n, e) in self.events.iter().enumerate() {
            if e["previous"] != prev || e["sequence"] != n + 1 || e["base"] != self.base {
                return false;
            }
            // The task digest covers the entire journal. Only predecessors
            // need a second hash to verify the next entry's chain link.
            if n + 1 < self.events.len() {
                // Preserve canonical JSON even for old journals written
                // with a different key order or whitespace.
                encoded.clear();
                if serde_json::to_writer(&mut encoded, e).is_err() {
                    return false;
                }
                prev = hash(&encoded);
            }
        }
        (match (&self.target, &self.test_name) {
            (None, None) => self.dependencies.is_empty() && self.base == hash(SOURCE),
            (Some(a), Some(b)) if self.tree => {
                project_path::layout(
                    a,
                    b,
                    self.regression_name.as_deref(),
                    &self
                        .dependencies
                        .iter()
                        .map(String::as_str)
                        .collect::<Vec<_>>(),
                ) && self.dependencies.windows(2).all(|pair| pair[0] < pair[1])
                    && self.base.len() == 64
            }
            (Some(a), Some(b)) => {
                input::valid_layout(a, b, self.dependencies.iter().map(String::as_str))
                    && self.base.len() == 64
            }
            _ => false,
        }) && (self.artifact.is_empty() || self.artifact == hash(&self.patch))
            && self.id.len() == 24
            && self.id.chars().all(|c| c.is_ascii_hexdigit())
    }
    fn step(&mut self, state: &str, detail: &str) {
        if state != "blocked" {
            self.blocked_reason = None;
        }
        self.state = state.into();
        self.log(state, detail);
    }
    fn reset_usage(&mut self) {
        self.usage = Usage::default();
        self.usage_pending = None;
        self.blocked_reason = None;
        self.model_stop = None;
        self.model_memory = None;
    }
    fn active(&self) -> bool {
        matches!(self.state.as_str(), "ready" | "running" | "verifying")
    }
    fn interrupted(&self) -> bool {
        self.active()
            && (self.pid <= 0 || unsafe { libc::kill(self.pid, 0) } != 0 || now() > self.expires)
    }
    fn pending_effect(&self) -> bool {
        matches!(self.state.as_str(), "exporting" | "undoing")
    }
    fn needs_recovery(&self) -> bool {
        self.interrupted() || self.pending_effect()
    }
    fn revoke(&mut self) {
        self.expires = 0;
        self.pid = 0;
    }
}
enum DraftOrigin<'a> {
    Fresh,
    RulesCopy(&'a Task),
    Revised(revision::Reference),
}

pub struct Store {
    pub db: Connection,
    pub dir: PathBuf,
}
impl Store {
    pub fn open(dir: &Path) -> Result<Self> {
        fs::create_dir_all(dir)?;
        ensure!(
            !dir.is_symlink() && !dir.join("project.sqlite").is_symlink(),
            "unsafe project directory"
        );
        let db = Connection::open_with_flags(
            dir.canonicalize()?.join("project.sqlite"),
            OpenFlags::default() | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.busy_timeout(std::time::Duration::from_secs(3))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;")?;
        // Even INSERT OR IGNORE needs the SQLite writer slot. Keep initialized
        // workspaces readable while the runner commits its next journal entry.
        let ready: bool = db.query_row(
            "SELECT count(*)=7 FROM sqlite_schema WHERE type='table' AND name IN
             ('tasks','inputs','receipts','versions','facts','search','schema_version')",
            [],
            |r| r.get(0),
        )?;
        if !ready {
            db.execute_batch("BEGIN IMMEDIATE;
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, body TEXT NOT NULL, digest TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS inputs(task TEXT PRIMARY KEY REFERENCES tasks(id),body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS receipts(task TEXT REFERENCES tasks(id),attempt INTEGER,seq INTEGER,body TEXT NOT NULL,PRIMARY KEY(task,attempt,seq));
   CREATE TABLE IF NOT EXISTS versions(task TEXT REFERENCES tasks(id),attempt INTEGER,seq INTEGER,hash TEXT,patch TEXT,PRIMARY KEY(task,attempt,seq));
   CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,body TEXT NOT NULL,source TEXT,revision TEXT,prior TEXT,deleted INTEGER DEFAULT 0);
   CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED,body,tokenize='unicode61');
   CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
   INSERT OR IGNORE INTO schema_version VALUES(1);")?;
            view::indexes(&db)?;
            db.execute_batch("COMMIT;")?;
        }
        ensure!(
            db.query_row("SELECT max(version) FROM schema_version", [], |r| r
                .get::<_, i64>(0))?
                == 1,
            "unsupported store format"
        );
        Ok(Self {
            db,
            dir: dir.to_owned(),
        })
    }
    fn decode(body: &str, digest: &str) -> Result<Task> {
        let t: Task = serde_json::from_str(body)?;
        ensure!(
            hash(body) == digest && t.valid(),
            "project integrity failure"
        );
        Ok(t)
    }
    pub fn load(&self, key: &str) -> Result<Task> {
        let mut stmt = self
            .db
            .prepare_cached("SELECT id,body,digest FROM tasks WHERE id=?1")?;
        let mut rows = stmt.query([key])?;
        let row = rows.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        let t = Self::decode_row(row)?;
        ensure!(t.id == key, "invalid identity");
        Ok(t)
    }
    fn snapshot(&self, t: &Task) -> Result<Option<Input>> {
        if t.target.is_none() {
            let attached: bool = self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM inputs WHERE task=?)",
                [&t.id],
                |r| r.get(0),
            )?;
            ensure!(
                !attached && !t.manual && t.parent_id.is_none(),
                "Unexpected local attachment"
            );
            return Ok(None);
        }
        let raw: String =
            self.db
                .query_row("SELECT body FROM inputs WHERE task=?", [&t.id], |r| {
                    r.get(0)
                })?;
        let input: Input = serde_json::from_str(&raw)?;
        ensure!(
            Some(&input.target) == t.target.as_ref()
                && Some(&input.test_name) == t.test_name.as_ref()
                && input.tree == t.tree
                && input.regression.as_ref().map(|f| &f.name) == t.regression_name.as_ref()
                && input.replacement.is_some() == t.manual
                && input
                    .dependencies
                    .iter()
                    .map(|d| &d.name)
                    .eq(t.dependencies.iter())
                && t.bound_digest(&input)? == t.base,
            "Snapshot changed. Create a new task."
        );
        Ok(Some(input))
    }
    fn create(&self, q: &Value) -> Result<String> {
        ensure!(
            q.get("draft_id").is_none() || q.get("revision").is_some(),
            "Unexpected draft identity"
        );
        ensure!(
            q.get("tree").is_none()
                && q.get("regression").is_none()
                && q.get("regression_name").is_none(),
            "Folder roles belong in the approved input"
        );
        ensure!(
            q.get("replacement").is_none()
                && q["input"].get("replacement").is_none()
                && q.get("manual").is_none()
                && q.get("reuse").is_none()
                && q.get("parent_id").is_none(),
            "Create a separate manual draft to submit replacement source."
        );
        let mut t = Task::new(
            q["goal"].as_str().context("goal")?,
            q["locale"].as_str().unwrap_or("en"),
        )?;
        if let Some(value) = q.get("no_model") {
            ensure!(
                value == true && q.get("input").is_some(),
                "No model requires attached files"
            );
            t.no_model = true;
        }
        if q.get("input").is_none() {
            ensure!(
                q.get("revision").is_none(),
                "A revision requires attached files"
            );
            self.save(&t)?;
            return Ok(t.id);
        }
        let mut input: Input = serde_json::from_value(q["input"].clone())?;
        // Selection order is irrelevant. Never reorder a persisted snapshot
        // during approval, where both the names and digest must match.
        input
            .dependencies
            .sort_unstable_by(|a, b| a.name.cmp(&b.name));
        match q.get("revision") {
            None => self.save_local(t, input),
            Some(value) => self.create_revision(t, input, value, q.get("draft_id")),
        }
    }

    fn editable_input(&self, q: &Value) -> Result<(Task, Input)> {
        let branch = q["op"] == "branch";
        ensure!(
            q.as_object()
                .is_some_and(|obj| obj
                    .keys()
                    .all(|key| matches!(key.as_str(), "op" | "id" | "digest")
                        || branch && key == "replacement")),
            "Unexpected source request field"
        );
        let task = self.load(q["id"].as_str().context("Missing task ID")?)?;
        ensure!(
            q["digest"] == task.base
                && task.target.is_some()
                && matches!(
                    task.state.as_str(),
                    "draft" | "paused" | "failed" | "blocked" | "review" | "complete" | "unchanged"
                ),
            "Source unavailable or approval scope changed"
        );
        // Pending suggestions still derive their authority from a live
        // proof. A completed verification owns its own independent receipt.
        if task.reuse.is_some() && !matches!(task.state.as_str(), "review" | "complete") {
            self.check_reuse(&task)?;
        }
        let input = self.snapshot(&task)?.context("Local attachment required")?;
        Ok((task, input))
    }
    fn editable(&self, q: &Value) -> Result<Value> {
        let (task, input) = self.editable_input(q)?;
        let mut out =
            json!({"id":task.id,"digest":task.base,"target":input.target,"source":input.source});
        if let Some(replacement) = input.replacement {
            out["replacement"] = Value::String(replacement);
        }
        Ok(out)
    }
    // Return the original inputs only to a dedicated, focused request.
    // Polls, search, manual source reads and summaries never include tests.
    fn saved_input(&self, q: &Value) -> Result<Value> {
        let (task, input) = self.editable_input(q)?;
        ensure!(
            !task.manual && input.replacement.is_none(),
            "Use the original task"
        );
        let mut saved = json!({
            "id":task.id, "digest":task.base, "attempt":task.attempt,
            "no_model":task.no_model, "input":input
        });
        if task
            .events
            .last()
            .is_some_and(|e| e.get("inconsistency_v1").is_some())
        {
            if let Some((_, suite::Guidance::Inconsistency(_, sites))) =
                self.replay_guidance(&task, &input)?
            {
                saved["expectation_sites"] = serde_json::to_value(sites)?;
            }
        }
        Ok(json!({"ok":true,"saved_input":saved}))
    }
    fn branch(&self, q: &Value) -> Result<String> {
        let (parent, mut input) = self.editable_input(q)?;
        let replacement = q["replacement"].as_str().context("Missing replacement")?;
        ensure!(
            input.replacement.as_deref() != Some(replacement),
            "The replacement matches the previous manual edit."
        );
        input.replacement = Some(replacement.to_owned());
        input.manual_patch()?;
        let mut draft = Task::new(&parent.title, &parent.locale)?;
        draft.manual = true;
        draft.parent_id = Some(parent.id);
        self.save_local(draft, input)
    }
    // An immutable copy narrows the capability. No editor buffer or incoming
    // file bytes are authoritative here. Run and resume stay separate grants.
    fn rules_copy(&self, q: &Value) -> Result<String> {
        ensure!(
            q.as_object().is_some_and(|m| m.len() == 5
                && ["op", "id", "digest", "state", "attempt"]
                    .iter()
                    .all(|k| m.contains_key(*k))),
            "Unexpected copy request fields"
        );
        let source = self.load(q["id"].as_str().context("Missing task ID")?)?;
        ensure!(
            !source.no_model
                && !source.manual
                && source.target.is_some()
                && source.base == q["digest"]
                && source.state == q["state"]
                && q["attempt"].as_u64() == Some(source.attempt)
                && matches!(
                    source.state.as_str(),
                    "draft" | "failed" | "blocked" | "paused"
                ),
            "The task changed or cannot be copied without a model."
        );
        let input = self.snapshot(&source)?.context("Missing attachment")?;
        let mut draft = Task::new(&source.title, &source.locale)?;
        draft.no_model = true;
        self.save_draft(draft, input, DraftOrigin::RulesCopy(&source))
    }

    fn save_local(&self, t: Task, input: Input) -> Result<String> {
        self.save_draft(t, input, DraftOrigin::Fresh)
    }

    fn save_draft(&self, mut t: Task, input: Input, source: DraftOrigin<'_>) -> Result<String> {
        t.base = t.bound_digest(&input)?;
        t.target = Some(input.target.clone());
        t.test_name = Some(input.test_name.clone());
        t.tree = input.tree;
        t.regression_name = input.regression.as_ref().map(|d| d.name.clone());
        t.dependencies = input.dependencies.iter().map(|d| d.name.clone()).collect();
        t.project = "Local files".into();
        t.events.clear();
        let message = if let Some(link) = &t.reuse {
            format!(
                "Proposal from task {} and patch {}. Fresh verification required. No model calls.",
                link.origin, link.artifact
            )
        } else if let Some(parent) = &t.parent_id {
            format!("Manual replacement for {} from task {parent}. Original checks retained. No model calls.",input.target)
        } else if t.no_model {
            format!(
                "{} and {} attached. Only {} is editable. Local rules only. Model calls disabled.",
                input.target, input.test_name, input.target
            )
        } else {
            format!(
                "{} and {} attached as a private snapshot. Only {} is editable.",
                input.target, input.test_name, input.target
            )
        };
        t.log("draft", &message);
        if let DraftOrigin::Revised(link) = &source {
            link.record(&mut t);
        }
        if let DraftOrigin::RulesCopy(original) = source {
            // Provenance is advisory. The new task has its own no-model
            // digest, no inherited receipts and no manual replacement.
            let detail = if t.locale == "he" {
                format!(
                    "עותק של משימה {} מניסיון {}. הקבצים זהים. נדרש אישור נפרד.",
                    original.id, original.attempt
                )
            } else {
                format!(
                    "Same inputs as task {} at attempt {}. Separate approval required.",
                    original.id, original.attempt
                )
            };
            t.log("scope", &detail);
        }
        if let Some(name) = t.regression_name.clone() {
            t.log(
                "scope",
                &format!(
                    "Regression test {name} must pass on the original and on the proposed change."
                ),
            );
        }
        self.save(&t)?;
        self.db.execute(
            "INSERT INTO inputs VALUES(?,?)",
            params![t.id, serde_json::to_string(&input)?],
        )?;
        Ok(t.id)
    }
    fn save(&self, t: &Task) -> Result<()> {
        let b = serde_json::to_string(&t)?;
        self.db.execute("INSERT INTO tasks VALUES (?1,?2,?3) ON CONFLICT(id) DO UPDATE SET body=excluded.body,digest=excluded.digest",params![t.id,b,hash(&b)])?;
        Ok(())
    }
    pub fn change<T>(&mut self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        let tx = rusqlite::Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate)?;
        // Use a connection-scoped guard so all mutations share the same WAL commit.
        let result = f(self)?;
        tx.commit()?;
        Ok(result)
    }
    pub fn all(&self) -> Result<Vec<Task>> {
        let mut q = self
            .db
            .prepare("SELECT id,body,digest FROM tasks ORDER BY rowid DESC")?;
        let mut rows = q.query([])?;
        let mut tasks = Vec::new();
        while let Some(row) = rows.next()? {
            tasks.push(Self::decode_row(row)?);
        }
        Ok(tasks)
    }

    // Borrow the row bytes until the validated task has been decoded.
    // Both history reads and recall must check every row, even off-page.
    fn decode_row(row: &rusqlite::Row<'_>) -> Result<Task> {
        let task = Self::decode(row.get_ref(1)?.as_str()?, row.get_ref(2)?.as_str()?)?;
        ensure!(task.id == row.get_ref(0)?.as_str()?, "invalid identity");
        Ok(task)
    }
    // A standalone memory write must update both the facts and the search
    // index atomically. During a run, use the existing journal transaction.
    fn memory_write<T>(&self, write: impl FnOnce() -> Result<T>) -> Result<T> {
        if !self.db.is_autocommit() {
            return write();
        }
        let tx = rusqlite::Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate)?;
        let value = write()?;
        tx.commit()?;
        Ok(value)
    }

    pub fn remember(
        &self,
        body: &str,
        source: &str,
        rev: &str,
        prior: Option<&str>,
    ) -> Result<String> {
        ensure!(source == "user", "Only explicit notes accept free text");
        ensure!(
            !body.trim().is_empty() && body.len() <= 2048 && !body.contains('\0'),
            "invalid note"
        );
        self.memory_write(|| {
            if let Some(key) = prior {
                let editable: bool = self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM facts WHERE id=? AND deleted=0 AND source='user')",
                    [key],
                    |r| r.get(0),
                )?;
                ensure!(editable, "Only a current user note can be revised");
                self.forget(key)?;
            }
            self.insert_fact(id(), body, source, rev, prior)
        })
    }

    pub fn remember_verified(&self, task: &Task, scope: &str) -> Result<String> {
        self.memory_write(|| {
            let current = self.load(&task.id)?;
            ensure!(
                current.state == "review"
                    && serde_json::to_vec(&current)? == serde_json::to_vec(task)?,
                "Verified memory requires the current review task"
            );
            self.snapshot(&current)?;
            let mut q = self.db.prepare(
                "SELECT seq,body FROM receipts WHERE task=? AND attempt=?
                 AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1",
            )?;
            let mut rows = q.query(params![current.id, current.attempt])?;
            let row = rows.next()?.context("Missing passing candidate")?;
            let seq = row.get(0)?;
            let rec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            ensure!(
                rows.next()?.is_none() && rec["scope"] == scope,
                "Ambiguous or mismatched receipt"
            );
            let proof = self
                .proof(&current, seq, &rec)?
                .context("Invalid verified memory proof")?;
            self.insert_fact(proof.id, &proof.text, "verified-tool", scope, None)
        })
    }

    fn insert_fact(
        &self,
        key: String,
        body: &str,
        source: &str,
        rev: &str,
        prior: Option<&str>,
    ) -> Result<String> {
        self.db.execute(
            "INSERT INTO facts(id,body,source,revision,prior) VALUES(?,?,?,?,?)",
            params![key, body, source, rev, prior],
        )?;
        self.db
            .execute("INSERT INTO search VALUES(?,?)", params![key, body])?;
        Ok(key)
    }

    // Called only with a task whose row identity, body digest, journal chain
    // and patch digest were validated by load() or all().
    fn proof(&self, t: &Task, seq: usize, rec: &Value) -> Result<Option<Proof>> {
        let Some(scope) = rec["scope"].as_str() else {
            return Ok(None);
        };
        let digest =
            |value: &str| value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit());
        if !digest(scope)
            || !digest(&t.artifact)
            || !digest(&t.base)
            || t.attempt == 0
            || t.patch.is_empty()
            || rec["stage"] != "candidate"
            || rec["passed"] != true
            || rec["snapshot"] != t.base
            || rec["patch"] != t.artifact
            || rec["tool"] != broker::GUEST
            || !rec["source"].as_str().is_some_and(digest)
            || !rec["metrics"]["error"].is_null()
            || !matches!(rec["metrics"]["guest_cpu_us"].as_u64(), Some(1..=8_000_000))
            || !matches!(rec["metrics"]["guest_peak_kib"].as_u64(), Some(1..))
        {
            return Ok(None);
        }
        let expected = if t.target.is_some() {
            json!([true])
        } else {
            souldex::harness::invoice(&t.title)["public"].take()
        };
        if rec["observed"] != expected || rec["output"] != hash(expected.to_string()) {
            return Ok(None);
        }
        let recorded = if t.tree {
            suite::bound(t, seq, t.attempt, rec) && self.tree_baseline(t, seq)?
        } else {
            suite::recorded(t, seq, t.attempt, rec)
        };
        if !recorded {
            return Ok(None);
        }
        let bound:bool=self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM versions WHERE task=? AND attempt=? AND seq=? AND hash=? AND patch=?)",
            params![t.id,t.attempt,seq,t.artifact,t.patch],|r|r.get(0)
        )?;
        if !bound {
            return Ok(None);
        }
        let text = match (&t.target, &t.test_name) {
            (Some(file), Some(test)) => {
                let tests = match &t.regression_name {
                    Some(extra) => format!("{test} and {extra}"),
                    None => test.to_owned(),
                };
                format!("{file} passed {tests} on revision {}.", &t.artifact[..12])
            }
            _ => "Invoice fixture passed four public checks on this version.".into(),
        };
        // Distinguish otherwise identical repairs without migrating a legacy
        // database. A tombstoned ID also prevents reinserting the same proof.
        let binding = hash(serde_json::to_vec(&(
            "verified-note/v1",
            &t.id,
            t.attempt,
            seq,
            rec,
        ))?);
        let mut link = json!({
            "task_id":t.id,"attempt":t.attempt,"target":t.target.as_deref().unwrap_or("invoice.ts"),
            "test_name":t.test_name,"artifact":t.artifact
        });
        if let Some(name) = &t.regression_name {
            link["regression_name"] = json!(name);
        }
        Ok(Some(Proof {
            id: format!("v1-{binding}"),
            text,
            link,
        }))
    }
    fn forget(&self, key: &str) -> Result<()> {
        ensure!(
            self.db.execute(
                "UPDATE facts SET body='',deleted=1 WHERE id=? AND deleted=0",
                [key]
            )? == 1,
            "unknown or retired fact"
        );
        self.db.execute("DELETE FROM search WHERE id=?", [key])?;
        Ok(())
    }
    fn notes(&self, query: &str) -> Result<Notes> {
        let query = if query.trim().is_empty() {
            None
        } else {
            Some(format!("\"{}\"", query.replace('"', "\"\"")))
        };
        let mut st = self.db.prepare(
            "SELECT id,body,source,revision FROM facts
             WHERE deleted=0 AND (?1 IS NULL OR id IN(SELECT id FROM search WHERE search MATCH ?1))
             ORDER BY rowid DESC LIMIT 100",
        )?;
        let mut notes = Notes::default();
        let mut rows = st.query([query])?;
        while let Some(row) = rows.next()? {
            notes.push(row)?;
        }
        Ok(notes)
    }
    pub fn facts(&self, query: &str) -> Result<Vec<Value>> {
        let tx = self
            .db
            .is_autocommit()
            .then(|| self.db.unchecked_transaction())
            .transpose()?;
        let mut notes = self.notes(query)?;
        if !notes.origins.is_empty() {
            for t in self.all()? {
                notes.inspect(self, &t)?;
            }
        }
        if let Some(tx) = tx {
            tx.commit()?
        }
        Ok(notes.finish())
    }
}

struct Proof {
    id: String,
    text: String,
    link: Value,
}
#[derive(Default)]
struct Notes {
    rows: Vec<Value>,
    origins: HashMap<String, Vec<Proof>>,
}
impl Notes {
    fn push(&mut self, row: &rusqlite::Row<'_>) -> Result<()> {
        let source: String = row.get(2)?;
        let revision: String = row.get(3)?;
        if source == "verified-tool" {
            self.origins.entry(revision.clone()).or_default();
        }
        self.rows.push(json!({"id":row.get::<_,String>(0)?,"text":row.get::<_,String>(1)?,"source":source,"revision":revision}));
        Ok(())
    }

    // One indexed read per current attempt supplies both UI checks and note
    // provenance. Historical attempts never become evidence for a new one.
    fn inspect(&mut self, s: &Store, t: &Task) -> Result<Vec<Value>> {
        // Resolve display locations only against the original approved bytes.
        // No additional input read for flat, cancelled or passing checks.
        let snapshot = std::cell::LazyCell::new(|| s.snapshot(t).ok().flatten());
        let mut q = s.db.prepare_cached(
            "SELECT seq,body FROM receipts WHERE task=? AND attempt=? ORDER BY seq",
        )?;
        let mut rows = q.query(params![t.id, t.attempt])?;
        let mut checks = Vec::new();
        let mut passing = None;
        let mut duplicate = false;
        while let Some(row) = rows.next()? {
            let rec: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            ensure!(rec["snapshot"] == t.base, "Receipt snapshot mismatch");
            suite::summaries(t, row.get(0)?, &rec, &mut checks, || snapshot.as_ref())?;
            if !self.origins.is_empty() && rec["stage"] == "candidate" && rec["passed"] == true {
                duplicate |= passing.is_some();
                passing = Some((row.get::<_, usize>(0)?, rec));
            }
        }
        if !duplicate {
            if let Some((seq, rec)) = passing {
                if let Some(origins) = rec["scope"]
                    .as_str()
                    .and_then(|key| self.origins.get_mut(key))
                {
                    if let Some(proof) = s.proof(t, seq, &rec)? {
                        origins.push(proof)
                    }
                }
            }
        }
        Ok(checks)
    }
    fn finish(mut self) -> Vec<Value> {
        for note in &mut self.rows {
            if note["source"] != "verified-tool" {
                continue;
            }
            let key = note["id"].as_str().unwrap();
            let mut matches = self.origins[note["revision"].as_str().unwrap()]
                .iter()
                .filter(|proof| {
                    note["text"] == proof.text && (!key.starts_with("v1-") || key == proof.id)
                });
            match (matches.next(), matches.next()) {
                (Some(proof), None) => note
                    .as_object_mut()
                    .unwrap()
                    .extend(proof.link.as_object().unwrap().clone()),
                (None, _) => note["source"] = json!("unverified"),
                _ => {} // A legacy note can have multiple equally valid origins.
            }
        }
        self.rows
    }
}
// A duplicate descriptor (including a temporary fork inheritance) can
// outlive the last Rust binding. Release the lock at the end of the
// critical section even if another descriptor is still open.
struct EffectGuard(File);
impl Drop for EffectGuard {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl Store {
    fn try_effect_lock(&self, name: &str) -> Result<Option<EffectGuard>> {
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.dir.join(name))?;
        ensure!(file.metadata()?.is_file(), "invalid effect lock");
        match file.try_lock() {
            Ok(()) => Ok(Some(EffectGuard(file))),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
        }
    }
    pub fn recover(&mut self) -> Result<()> {
        self.reconcile(&self.all()?)
    }
    fn reconcile(&mut self, tasks: &[Task]) -> Result<()> {
        let pending: Vec<_> = tasks.iter().filter(|t| t.needs_recovery()).collect();
        if pending.is_empty() {
            return Ok(());
        }
        // The journal records intent before changing the filesystem. A polling
        // client must not reconcile that window while its owner is still live.
        // Acquire in the same order as export(), before the SQLite transaction.
        let export_guard = self.try_effect_lock("export.lock")?;
        if export_guard.is_none() && pending.iter().all(|t| t.pending_effect()) {
            return Ok(());
        }
        self.change(|s| {
            // The read transaction ended before lock acquisition. A concurrent
            // writer may already have resumed, cancelled or finished this task.
            for candidate in pending {
                let mut t = s.load(&candidate.id)?;
                if t.interrupted() {
                    t.revoke();
                    t.step(
                        "paused",
                        "Interrupted operation. Review and resume on a fresh grant.",
                    );
                    s.save(&t)?;
                } else if export_guard.is_some() && t.pending_effect() {
                    s.finish_export(&mut t)?;
                }
            }
            Ok(())
        })
    }
    fn out_path(&self, t: &Task) -> PathBuf {
        self.dir.join(format!("{}-{}.patch", t.id, t.artifact))
    }
    fn export_present(&self, t: &Task) -> Result<bool> {
        let file = match File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.out_path(t))
        {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            result => result?,
        };
        let metadata = file.metadata()?;
        ensure!(
            metadata.is_file() && metadata.len() == t.patch.len() as u64,
            "changed export"
        );
        let mut bytes = Vec::new();
        file.take(metadata.len() + 1).read_to_end(&mut bytes)?;
        ensure!(hash(bytes) == t.artifact, "changed export");
        Ok(true)
    }
    fn finish_export(&self, t: &mut Task) -> Result<bool> {
        let undo = t.state == "undoing";
        let confirmed = match self.export_present(t) {
            Ok(true) => {
                t.step("complete", "Confirmed exact exported digest");
                t.export_path = Some(self.out_path(t).to_string_lossy().to_string());
                !undo
            }
            Ok(false) => {
                t.step("review", "No export present. Isolated artifact preserved.");
                t.export_path = None;
                undo
            }
            Err(_) => {
                // A user edit or unsafe destination must not wedge unrelated
                // tasks. Keep the staged version and require fresh review.
                t.step(
                    "review",
                    "Export changed or unreadable. Destination left untouched.",
                );
                t.export_path = None;
                false
            }
        };
        self.save(t)?;
        Ok(confirmed)
    }
    pub fn export(&mut self, key: &str, digest: &str, undo: bool) -> Result<()> {
        let dir = self.dir.clone();
        let _guard = self
            .try_effect_lock("export.lock")?
            .context("another export is active")?;
        let t = self.change(|s| {
            let mut t = s.load(key)?;
            ensure!(
                t.state == if undo { "complete" } else { "review" }
                    && !digest.is_empty()
                    && digest == t.artifact
                    && hash(&t.patch) == digest,
                "stale approval"
            );
            if t.tree && !undo {
                ensure!(
                    s.tree_export_ready(&t)?,
                    "The project verification record is incomplete"
                );
            }
            ensure!(
                s.export_present(&t)? == undo,
                "unexpected export destination"
            );
            t.step(
                if undo { "undoing" } else { "exporting" },
                "Explicit digest-bound approval",
            );
            s.save(&t)?;
            Ok(t)
        })?;
        let path = self.out_path(&t);
        if undo {
            ensure!(self.export_present(&t)?, "export missing");
            fs::remove_file(&path)?
        } else {
            let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
            tmp.write_all(t.patch.as_bytes())?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(&path)?;
        }
        File::open(&dir)?.sync_all()?;
        let confirmed = self.change(|s| s.finish_export(&mut s.load(key)?))?;
        ensure!(confirmed, "export state changed, review required");
        Ok(())
    }
    pub fn request(&mut self, q: &Value) -> Result<()> {
        self.request_with_id(q, false).map(drop)
    }
    // Capture the ID from this write transaction. The next read snapshot
    // may already contain a newer draft from another client.
    fn request_with_id(&mut self, q: &Value, scoped: bool) -> Result<Option<String>> {
        let op = q["op"].as_str().context("operation")?;
        ensure!(
            op == "create" || q.get("no_model").is_none(),
            "Inference policy is fixed at creation"
        );
        let key = q["id"].as_str().unwrap_or_default();
        let digest = q["digest"].as_str().unwrap_or_default();
        // Reading or branching never changes the parent, even if it has an
        // unfinished operation that a subsequent status poll can recover.
        if op == "source" {
            return self.editable(q).map(|_| None);
        }
        if op == "rules_copy" {
            ensure!(scoped, "Choose a focused task to copy");
            return self.change(|s| s.rules_copy(q)).map(Some);
        }
        if op == "branch" {
            return self.change(|s| s.branch(q)).map(Some);
        }
        if op == "reuse" {
            return self.change(|s| s.reuse(q)).map(Some);
        }
        if scoped {
            self.reconcile(&view::pending(self)?)?
        } else {
            self.recover()?
        }
        match op {
            "list" | "search" => Ok(()),
            "create" => return self.change(|s| s.create(q)).map(Some),
            "remember" | "revise" => self.change(|s| {
                s.remember(
                    q["text"].as_str().context("text")?,
                    "user",
                    "explicit",
                    if op == "revise" { Some(key) } else { None },
                )?;
                Ok(())
            }),
            "forget" => self.change(|s| s.forget(key)),
            "pause" | "cancel" => self.change(|s| {
                let mut t = s.load(key)?;
                ensure!(
                    digest == t.base
                        && (t.active()
                            || op == "cancel"
                                && matches!(
                                    t.state.as_str(),
                                    "draft" | "paused" | "failed" | "blocked" | "review"
                                )),
                    "state or base changed"
                );
                t.revoke();
                t.step(
                    if op == "cancel" {
                        "cancelled"
                    } else {
                        "paused"
                    },
                    "Grant revoked. Late results rejected.",
                );
                s.save(&t)
            }),
            "export" | "undo" => self.export(key, digest, op == "undo"),
            "run" | "resume" => {
                let _guard = self
                    .try_effect_lock("runner.lock")?
                    .context("a job is already active")?;
                let t = self.change(|s| {
                    let mut t = s.load(key)?;
                    // Desktop approvals bind the attempt visible at review.
                    // Check under the same lock that issues the next grant.
                    // Older headless callers use the original digest-only API.
                    ensure!(
                        q.get("attempt").is_none_or(|v| v.as_u64()==Some(t.attempt)),
                        "A different attempt has already started. Review the latest result."
                    );
                    ensure!(
                        digest == t.base
                            && (op == "resume" && t.state == "paused"
                                || op == "run"
                                    && matches!(t.state.as_str(), "draft" | "blocked" | "failed")),
                        "stale input or state"
                    );
                    s.snapshot(&t)?;
                    s.check_reuse(&t)?;
                    t.reset_usage();
                    t.attempt += 1;
                    t.pid = std::process::id() as i32;
                    t.expires = now() + 360;
                    t.log("validate", "Input version and permission scope checked");
                    t.log(
                        "plan",
                        if t.manual {
                            "Reproduce, check the submitted replacement in isolation, then review"
                        } else if t.no_model {
                            "Reproduce, try one supported local edit, verify in isolation. No model calls."
                        } else {
                            "Reproduce, propose, run isolated checks, then review"
                        },
                    );
                    t.step("ready", "One local operation approved for this snapshot");
                    s.save(&t)?;
                    Ok(t)
                })?;
                harness::drive(self, &t)
            }
            _ => bail!("unknown operation"),
        }?;
        Ok(None)
    }
}
// Never return the source or assertion files while polling. Summarize the
// current attempt from the same read transaction as its task metadata.
fn task_views(s: &Store, tasks: Vec<Task>, notes: &mut Notes) -> Result<Vec<Value>> {
    let mut views = Vec::with_capacity(tasks.len());
    for t in tasks {
        let checks = notes.inspect(s, &t)?;
        let revision = t.revision().cloned();
        views.push(task_json(t, checks, revision)?);
    }
    Ok(views)
}
fn task_json(mut t: Task, checks: Vec<Value>, revision: Option<Value>) -> Result<Value> {
    t.model_stop = None;
    t.model_memory = None;
    // The focused projection exposes only metered values for this attempt.
    // Do not duplicate fields in event history or expose them on legacy reads.
    for e in &mut t.events {
        if let Some(fields) = e.as_object_mut() {
            fields.remove("model_call_v1");
            fields.remove("revision_v1");
            fields.remove("guest_receipt_v1");
            fields.remove("inconsistency_v1");
            fields.remove("conflict_v2");
        }
    }
    // Revocation also closes the patch and diagnostic preview. Plaintext
    // can span an entire small module. Keep the signed-off journal and
    // version intact in storage for integrity checks, never reserialize
    // their content into an ordinary view of a cancelled task.
    if t.state == "cancelled" {
        t.patch.clear();
        for event in &mut t.events {
            if event["kind"] != "cancelled" {
                event["detail"] = Value::String(String::new());
            }
        }
    }
    // These fields already have their final representation. Move them into
    // the reply rather than recursively cloning the entire event journal.
    let events = std::mem::take(&mut t.events);
    let patch = std::mem::take(&mut t.patch);
    let mut view = serde_json::to_value(t)?;
    view["events"] = Value::Array(events);
    view["patch"] = Value::String(patch);
    view["checks"] = Value::Array(checks);
    if let Some(source) = revision {
        view["revision"] = source;
    }
    Ok(view)
}
pub fn ipc(dir: &Path, q: &Value) -> Result<Value> {
    ensure!(
        q["op"] == "create" || (q.get("revision").is_none() && q.get("draft_id").is_none()),
        "Revision source is fixed at creation"
    );
    ensure!(
        q.get("no_model").is_none()
            || !matches!(
                q["op"].as_str(),
                Some(
                    "list"
                        | "search"
                        | "source"
                        | "recall"
                        | "snapshot"
                        | "compare"
                        | "conflicts"
                        | "conflict_status"
                        | "filename_hint"
                        | "list_hint"
                        | "list_choices"
                        | "revise_list"
                )
            ),
        "Inference policy is fixed at creation"
    );
    let view = q.get("view").map(view::View::parse).transpose()?;
    let private_read = matches!(
        q["op"].as_str(),
        Some(
            "compare"
                | "snapshot"
                | "conflicts"
                | "conflict_status"
                | "revision"
                | "filename_hint"
                | "list_hint"
                | "list_choices"
                | "revise_list"
        )
    );
    if private_read || q["op"] == "rules_copy" {
        ensure!(
            q["id"].is_string() && q["view"] == json!({"focus":q["id"]}),
            "Choose the original task to inspect its saved files"
        );
    }
    let mut stripped;
    let q = if view.is_some() {
        stripped = q.clone();
        stripped
            .as_object_mut()
            .context("Invalid request")?
            .remove("view");
        &stripped
    } else {
        q
    };
    let mut s = Store::open(dir)?;
    if let Some(v) = &view {
        v.validate_refs(&s)?;
    }
    if private_read {
        let tx = s.db.unchecked_transaction()?;
        let result = match q["op"].as_str() {
            Some("compare") => s.compare(q)?,
            Some("conflicts" | "conflict_status") => s.conflicts(q)?,
            Some("filename_hint" | "list_hint" | "list_choices" | "revise_list") => {
                s.question_read(q)?
            }
            Some("snapshot") => s.saved_input(q)?,
            Some("revision") => s.revision_review(q)?,
            _ => bail!("Unrecognized file request"),
        };
        tx.commit()?;
        return Ok(result);
    }
    let poll = matches!(q["op"].as_str(), Some("list" | "search"));
    let source = q["op"] == "source";
    let recall = q["op"] == "recall";
    let mut created_id = None;
    let mut result = if poll || source || recall {
        Ok(())
    } else {
        if view.is_some() {
            view::indexes(&s.db)?;
        }
        s.request_with_id(q, view.is_some())
            .map(|id| created_id = id)
    };
    let mut tx = s.db.unchecked_transaction()?;
    let mut tasks = if view.is_none() {
        s.all()?
    } else if poll {
        view::pending(&s)?
    } else {
        Vec::new()
    };
    // Scoped polls check for interrupted tasks even beyond the visible page.
    // If recovery is needed, close that snapshot before taking any effect lock.
    if poll && tasks.iter().any(Task::needs_recovery) {
        tx.commit()?;
        result = s.reconcile(&tasks);
        tx = s.db.unchecked_transaction()?;
        if view.is_none() {
            tasks = s.all()?;
        }
    }
    // Scope validation and disclosure use the same read snapshot as the
    // returned task. Never attach source data to an ordinary poll.
    let mut editable = None;
    if source {
        result = s.editable(q).map(|value| editable = Some(value));
    }
    let mut suggestion = None;
    if recall {
        result = s.recall(q).map(|value| suggestion = Some(value));
    }
    let mut response = json!({
        "ok":result.is_ok(),"error":result.err().map(|e|e.to_string()),
        "runtime":{"available":broker::available(),"model":MODEL,"guest":broker::guest_available()}
    });
    if let Some(value) = editable {
        response["editable"] = value
    }
    if let Some(value) = suggestion {
        response["recall"] = value
    }
    if let Some(id) = created_id {
        response["created_id"] = Value::String(id);
    }
    if let Some(v) = view {
        v.fill(&s, q, &mut response)?;
    } else {
        let mut notes = s.notes(q["query"].as_str().unwrap_or(""))?;
        response["tasks"] = Value::Array(task_views(&s, tasks, &mut notes)?);
        response["memory"] = Value::Array(notes.finish());
    }
    tx.commit()?;
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct DevResponses(usize);
    impl broker::Model for DevResponses {
        fn infer(
            &mut self,
            _: &str,
            _: u64,
            _: u64,
            _: u64,
            _: &dyn Fn() -> bool,
        ) -> Result<Value> {
            self.0 += 1;
            let expr = if self.0 == 1 {
                "cents-discount"
            } else {
                "Math.round((cents-discount)*(100+taxPercent)/100)"
            };
            let p = json!({"label":"repair","diagnosis":"discount and tax order","search":"Math.round(cents * (100 + taxPercent) / 100) - discount","replacement":expr});
            Ok(
                json!({"text":p.to_string(),"input":42,"output":21,"finish":"stop",
                "model_cpu_ms":2,"model_peak_bytes":4096}),
            )
        }
    }
    fn start(s: &mut Store) -> Result<Task> {
        let mut t = Task::new("Check invoice tax", "en")?;
        t.step("ready", "Test grant");
        t.pid = std::process::id() as i32;
        t.expires = now() + 180;
        t.attempt = 1;
        s.save(&t)?;
        Ok(t)
    }

    #[test]
    fn usage_pending_is_optional_and_survives_interruption_until_a_new_attempt() -> Result<()> {
        for op in ["pause", "cancel", "recover"] {
            let dir = tempfile::tempdir()?;
            let mut s = Store::open(dir.path())?;
            let mut t = start(&mut s)?;
            // Legacy tasks and fully metered tasks have exactly the prior shape.
            let raw = serde_json::to_value(&t)?;
            assert!(raw.get("usage_pending").is_none() && raw.get("blocked_reason").is_none());
            let old_events = t.events.clone();
            t = serde_json::from_value(raw)?;
            t.usage.cpu_ms = 134;
            t.usage_pending = Some(Worker::Guest);
            t.step("verifying", "Guest check");
            if op == "recover" {
                t.pid = 0;
            }
            s.save(&t)?;
            if op == "recover" {
                s.recover()?;
            } else {
                s.request(&json!({"op":op,"id":t.id,"digest":t.base}))?;
            }
            let mut stopped = s.load(&t.id)?;
            assert_eq!(
                stopped.state,
                if op == "cancel" {
                    "cancelled"
                } else {
                    "paused"
                }
            );
            assert_eq!(stopped.usage_pending, Some(Worker::Guest));
            assert_eq!(stopped.usage.cpu_ms, 134);
            assert_eq!(&stopped.events[..old_events.len()], old_events);
            stopped.reset_usage();
            assert_eq!(stopped.usage_pending, None);
            assert_eq!(stopped.usage.cpu_ms, 0);
            let last = stopped.events.last().unwrap();
            assert_eq!(last["usage_pending"], "guest");
            assert_eq!(last["usage"]["cpu_ms"], 134);
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires the offline ARM64 guest, uses a simulated model failure"]
    fn failed_model_load_keeps_guest_usage_and_a_typed_reason() -> Result<()> {
        struct FailedLoad<'a>(&'a Path, &'a str);
        impl broker::Model for FailedLoad<'_> {
            fn infer(
                &mut self,
                _: &str,
                _: u64,
                _: u64,
                _: u64,
                _: &dyn Fn() -> bool,
            ) -> Result<Value> {
                let active = Store::open(self.0)?.load(self.1)?;
                assert_eq!(active.usage_pending, Some(Worker::Model));
                assert_eq!(active.events.last().unwrap()["usage_pending"], "model");
                assert!(active.usage.cpu_ms > 0 && active.usage.peak_bytes > 0);
                bail!("worker stopped under host memory pressure")
            }
        }
        let dir = tempfile::tempdir()?;
        let mut s = Store::open(dir.path())?;
        let task = start(&mut s)?;
        harness::drive_with(&mut s, &task, &mut FailedLoad(dir.path(), &task.id))?;
        let blocked = &ipc(dir.path(), &json!({"op":"list"}))?["tasks"][0];
        assert_eq!(blocked["state"], "blocked");
        assert_eq!(blocked["usage_pending"], "model");
        assert_eq!(blocked["blocked_reason"], "memory_pressure");
        assert_eq!(blocked["usage"]["cpu_ms"], blocked["checks"][0]["cpu_ms"]);
        assert_eq!(blocked["usage"]["input"], 0);
        assert!(!blocked.to_string().contains("model_call"));
        let focused = ipc(dir.path(), &json!({"op":"list","view":{"focus":task.id}}))?;
        let call = &focused["tasks"][0]["model_calls"][0];
        assert_eq!(call["finish"], "interrupted");
        assert_eq!(call["limit"], 7168);
        assert!(call.get("input").is_none() && call.get("output").is_none());
        let mut t = s.load(&task.id)?;
        t.reset_usage();
        assert_eq!(t.blocked_reason, None);
        assert_eq!(t.usage_pending, None);
        Ok(())
    }
    #[test]
    fn healthy_polls_read_the_last_commit_while_a_writer_is_active() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut writer = Store::open(dir.path())?;
        let mut task = start(&mut writer)?;
        writer.change(|s| {
            task.step("running", "Uncommitted journal entry");
            s.save(&task)?;
            s.remember("testing", "user", "explicit", None)?;
            for op in ["list", "search"] {
                let reply = ipc(dir.path(), &json!({"op":op,"query":"testing"}))?;
                assert_eq!(reply["ok"], true);
                assert_eq!(reply["tasks"][0]["state"], "ready");
                assert_eq!(reply["memory"], json!([]));
            }
            Ok(())
        })?;
        let reply = ipc(dir.path(), &json!({"op":"search","query":"testing"}))?;
        assert_eq!(reply["tasks"][0]["state"], "running");
        assert_eq!(reply["memory"][0]["text"], "testing");
        assert!(!dir.path().join("export.lock").exists());
        Ok(())
    }
    #[test]
    fn recovery_rechecks_stale_candidates_and_handles_interruptions_once() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(dir.path())?;
        let mut task = start(&mut store)?;
        task.pid = 0;
        store.save(&task)?;
        let stale = store.all()?;
        let reply = ipc(dir.path(), &json!({"op":"list"}))?;
        assert_eq!(reply["tasks"][0]["state"], "paused");
        let second = ipc(dir.path(), &json!({"op":"list"}))?;
        assert_eq!(reply["tasks"], second["tasks"]);
        let mut resumed = store.load(&task.id)?;
        resumed.attempt += 1;
        resumed.pid = std::process::id() as i32;
        resumed.expires = now() + 180;
        resumed.step("ready", "Fresh grant");
        store.save(&resumed)?;
        store.reconcile(&stale)?;
        assert_eq!(store.load(&task.id)?.events, resumed.events);
        Ok(())
    }
    #[test]
    fn polling_rejects_bad_task_identity_chain_and_receipt_scope() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(dir.path())?;
        let mut t = start(&mut store)?;
        let list = json!({"op":"list"});
        store.db.execute("UPDATE tasks SET id='unrelated'", [])?;
        assert!(ipc(dir.path(), &list).is_err());
        store.db.execute("UPDATE tasks SET id=?", [&t.id])?;
        let original = t.clone();
        t.events[0]["detail"] = json!("altered");
        store.save(&t)?; // Body digest matches, predecessor link does not.
        assert!(ipc(dir.path(), &list).is_err());
        store.save(&original)?;
        store.db.execute(
            "INSERT INTO receipts VALUES(?,1,1,?)",
            params![t.id, json!({"snapshot":"another"}).to_string()],
        )?;
        assert!(ipc(dir.path(), &list).is_err());
        Ok(())
    }
    #[test]
    fn invalid_grants_and_cancel() -> Result<()> {
        let d = tempfile::tempdir()?;
        let mut s = Store::open(d.path())?;
        let a = start(&mut s)?;
        assert!(s
            .request(&json!({"op":"pause","id":a.id,"digest":"wrong"}))
            .is_err());
        s.request(&json!({"op":"pause","id":a.id,"digest":a.base}))?;
        assert_eq!(s.load(&a.id)?.state, "paused");
        s.request(&json!({"op":"cancel","id":a.id,"digest":a.base}))?;
        assert!(s
            .request(&json!({"op":"resume","id":a.id,"digest":a.base}))
            .is_err());
        assert_eq!(s.load(&a.id)?.state, "cancelled");
        assert!(s.request(&json!({"op":"shell"})).is_err());
        Ok(())
    }
    #[test]
    fn memory_correction_and_isolation() -> Result<()> {
        let d = tempfile::tempdir()?;
        let mut s = Store::open(d.path())?;
        assert!(s.remember("x", "hypothesis", "", None).is_err());
        assert!(s.remember("x", "verified-tool", "made up", None).is_err());
        let k = s.remember("מסמך מפורט", "user", "r1", None)?;
        assert_eq!(s.facts("מסמך")?.len(), 1);
        s.request(&json!({"op":"revise","id":k,"text":"new policy"}))?;
        assert!(s.facts("מסמך")?.is_empty());
        let v = s.facts("new")?;
        assert_eq!(v.len(), 1);
        assert!(Store::open(&d.path().join("other"))?.facts("")?.is_empty());
        s.request(&json!({"op":"forget","id":v[0]["id"]}))?;
        drop(s);
        assert!(Store::open(d.path())?.facts("")?.is_empty());
        Ok(())
    }
    #[test]
    fn crash_and_stale_rejection() -> Result<()> {
        let d = tempfile::tempdir()?;
        let mut s = Store::open(d.path())?;
        let mut t = start(&mut s)?;
        t.pid = 0;
        s.save(&t)?;
        drop(s);
        let mut s = Store::open(d.path())?;
        s.recover()?;
        assert_eq!(s.load(&t.id)?.state, "paused");
        s.db.execute("UPDATE tasks SET body=replace(body,'paused','review')", [])?;
        assert!(s.load(&t.id).is_err());
        Ok(())
    }
    #[test]
    fn export_crash_and_changed_destination() -> Result<()> {
        let d = tempfile::tempdir()?;
        let mut s = Store::open(d.path())?;
        let mut t = start(&mut s)?;
        t.patch = "staged".into();
        t.artifact = hash(&t.patch);
        t.step("exporting", "intent");
        s.save(&t)?;
        fs::write(s.out_path(&t), &t.patch)?;
        drop(s);
        let mut s = Store::open(d.path())?;
        s.recover()?;
        assert_eq!(s.load(&t.id)?.state, "complete");
        fs::write(s.out_path(&t), "new user edits")?;
        assert!(s.export(&t.id, &t.artifact, true).is_err());
        assert_eq!(fs::read_to_string(s.out_path(&t))?, "new user edits");
        Ok(())
    }
    #[test]
    fn effect_lock_lifetime_does_not_depend_on_inherited_descriptors() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let owner = Store::open(dir.path())?;
        let peer = Store::open(dir.path())?;
        for name in ["export.lock", "runner.lock"] {
            let guard = owner.try_effect_lock(name)?.unwrap();
            let inherited = guard.0.try_clone()?;
            assert!(peer.try_effect_lock(name)?.is_none());
            drop(guard);
            let next = peer.try_effect_lock(name)?.unwrap();
            drop(inherited);
            assert!(owner.try_effect_lock(name)?.is_none());
            drop(next);
            assert!(owner.try_effect_lock(name)?.is_some());
        }
        Ok(())
    }
    #[test]
    fn poll_does_not_complete_live_export_or_undo() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut writer = Store::open(dir.path())?;
        let mut reader = Store::open(dir.path())?;
        let mut t = start(&mut writer)?;
        t.revoke();
        t.patch = "staged version".into();
        t.artifact = hash(&t.patch);
        for (intent, expected) in [("exporting", "complete"), ("undoing", "review")] {
            let guard = writer.try_effect_lock("export.lock")?.unwrap();
            t.step(intent, "approved");
            writer.save(&t)?;
            reader.request(&json!({"op":"list"}))?;
            assert_eq!(reader.load(&t.id)?.state, intent);
            assert!(reader
                .export(&t.id, &t.artifact, intent == "undoing")
                .is_err());
            if intent == "exporting" {
                fs::write(writer.out_path(&t), &t.patch)?;
            } else {
                fs::remove_file(writer.out_path(&t))?;
            }
            reader.recover()?;
            assert_eq!(reader.load(&t.id)?.state, intent);
            drop(guard); // Simulate a crash before journal acknowledgement.
            reader.recover()?;
            t = reader.load(&t.id)?;
            assert_eq!(t.state, expected);
            reader.recover()?;
            assert_eq!(reader.load(&t.id)?.events, t.events);
        }
        Ok(())
    }
    #[test]
    fn interrupted_export_quarantines_unexpected_destination() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(dir.path())?;
        let mut t = start(&mut store)?;
        t.revoke();
        t.patch = "export".into();
        t.artifact = hash(&t.patch);
        let path = store.out_path(&t);
        for link in [false, true] {
            t.step("undoing", "approved");
            store.save(&t)?;
            if link {
                std::os::unix::fs::symlink(dir.path().join("missing"), &path)?;
            } else {
                fs::write(&path, "edited")?;
            }
            store.request(&json!({"op":"list"}))?;
            t = store.load(&t.id)?;
            assert_eq!(t.state, "review");
            assert!(t.export_path.is_none());
            assert!(store.export(&t.id, &t.artifact, false).is_err());
            assert!(store.export(&t.id, &t.artifact, true).is_err());
            if link {
                assert!(path.is_symlink());
            } else {
                assert_eq!(fs::read_to_string(&path)?, "edited");
            }
            fs::remove_file(&path)?;
        }
        Ok(())
    }
    #[test]
    fn guard_diff_scope_and_uniqueness() -> Result<()> {
        let p = patch::Proposal {
            label: "repair".into(),
            diagnosis: "missing".into(),
            search: "a".into(),
            replacement: "b".into(),
        };
        assert!(patch::apply("../dst", "a", &p).is_err());
        assert!(patch::apply("case.ts", "a a", &p).is_err());
        assert!(patch::apply("case.ts", "x", &p).is_err());
        assert!(patch::apply("case.ts", "a\n", &p)?.1.contains("-a\n+b\n"));
        Ok(())
    }
    #[test]
    fn interrupted_child() -> Result<()> {
        let start = std::time::Instant::now();
        let v = broker::process(
            std::process::Command::new("/bin/sleep").arg("10"),
            &json!({}),
            12000,
            &|| start.elapsed().as_millis() < 200,
        );
        assert!(v.is_err() && start.elapsed().as_secs() < 2);
        Ok(())
    }
    #[test]
    #[ignore = "requires built offline ARM64 VM"]
    fn two_step_development_replay() -> Result<()> {
        let d = tempfile::tempdir()?;
        let mut s = Store::open(d.path())?;
        let t = start(&mut s)?;
        let mut model = DevResponses(0);
        harness::drive_with(&mut s, &t, &mut model)?;
        let t = s.load(&t.id)?;
        assert_eq!(t.state, "review", "{:?}", t.events);
        assert_eq!(model.0, 2);
        assert_eq!(t.usage_pending, None);
        assert_eq!(t.blocked_reason, None);
        assert_eq!((t.usage.input, t.usage.output), (84, 42));
        let calls = metering::focused(&t)?;
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[1]["input"], 42);
        assert_eq!(calls[1]["output"], 21);
        assert_eq!(calls[1]["model_cpu_ms"], 2);
        assert_eq!(s.facts("")?.len(), 1);
        let rows: Vec<String> =
            s.db.prepare("select body from receipts order by seq")?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        assert_eq!(rows.len(), 3);
        for r in &rows {
            let v: Value = serde_json::from_str(r)?;
            println!("public_pass={} metrics={}", v["passed"], v["metrics"]);
        }
        s.export(&t.id, &t.artifact, false)?;
        assert_eq!(fs::read_to_string(s.out_path(&t))?, t.patch);
        assert!(s.export(&t.id, &t.artifact, false).is_err());
        s.export(&t.id, &t.artifact, true)?;
        assert!(!s.out_path(&t).exists());
        assert_eq!(s.load(&t.id)?.state, "review");
        Ok(())
    }
}
