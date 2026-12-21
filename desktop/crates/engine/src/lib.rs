use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub mod broker;
mod clip;
pub mod harness;
pub mod patch;
#[path = "../../runtime_layout.rs"]
pub mod runtime_layout;
pub fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
pub const MODEL: &str = "gemma4:12b";
pub const SOURCE: &str = include_str!("../../../skills/repair/invoice.ts");
pub const MANIFEST: &str = include_str!("../../../skills/repair/manifest.json");
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}
fn id() -> String {
    use std::io::Read;
    let mut x = [0_u8; 16];
    File::open("/dev/urandom")
        .unwrap()
        .read_exact(&mut x)
        .unwrap();
    hash(x)[..24].into()
}
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub elapsed_ms: u64,
    pub cpu_ms: u64,
    pub peak_bytes: u64,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub locale: String,
    pub project: String,
    pub state: String,
    pub attempt: u64,
    pub created: u64,
    pub base: String,
    pub patch: String,
    pub artifact: String,
    pub events: Vec<Value>,
    pub usage: Usage,
    pub export_path: Option<String>,
    pid: i32,
    expires: u64,
}
impl Task {
    fn new(goal: &str, locale: &str) -> Result<Self> {
        ensure!(
            !goal.trim().is_empty() && goal.len() <= 4096 && matches!(locale, "en" | "he"),
            "invalid task specification"
        );
        let mut s = Self {
            id: id(),
            title: goal.into(),
            locale: locale.into(),
            project: "Sandbox".into(),
            state: "draft".into(),
            attempt: 0,
            created: now(),
            base: hash(SOURCE),
            patch: String::new(),
            artifact: String::new(),
            events: vec![],
            usage: Usage::default(),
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
        self.events.push(json!({"at":now(),"kind":k,"detail":d,"attempt":self.attempt,"sequence":self.events.len()+1,"previous":prev,"base":self.base}));
    }
    fn valid(&self) -> bool {
        let mut prev = String::new();
        for (n, e) in self.events.iter().enumerate() {
            if e["previous"] != prev || e["sequence"] != n + 1 || e["base"] != self.base {
                return false;
            }
            prev = hash(e.to_string());
        }
        self.base == hash(SOURCE)
            && (self.artifact.is_empty() || self.artifact == hash(&self.patch))
            && self.id.len() == 24
            && self.id.chars().all(|c| c.is_ascii_hexdigit())
    }
    fn step(&mut self, state: &str, detail: &str) {
        self.state = state.into();
        self.log(state, detail);
    }
    fn active(&self) -> bool {
        matches!(self.state.as_str(), "ready" | "running" | "verifying")
    }
    fn revoke(&mut self) {
        self.expires = 0;
        self.pid = 0;
    }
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
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, body TEXT NOT NULL, digest TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS receipts(task TEXT REFERENCES tasks(id),attempt INTEGER,seq INTEGER,body TEXT NOT NULL,PRIMARY KEY(task,attempt,seq));
   CREATE TABLE IF NOT EXISTS versions(task TEXT REFERENCES tasks(id),attempt INTEGER,seq INTEGER,hash TEXT,patch TEXT,PRIMARY KEY(task,attempt,seq));
   CREATE TABLE IF NOT EXISTS facts(id TEXT PRIMARY KEY,body TEXT NOT NULL,source TEXT,revision TEXT,prior TEXT,deleted INTEGER DEFAULT 0);
   CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED,body,tokenize='unicode61');
   CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY);
   INSERT OR IGNORE INTO schema_version VALUES(1);")?;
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
    fn decode(body: String, digest: String) -> Result<Task> {
        let t: Task = serde_json::from_str(&body)?;
        ensure!(
            hash(&body) == digest && t.valid(),
            "project integrity failure"
        );
        Ok(t)
    }
    pub fn load(&self, key: &str) -> Result<Task> {
        let (body, digest) =
            self.db
                .query_row("SELECT body,digest FROM tasks WHERE id=?1", [key], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
        let t = Self::decode(body, digest)?;
        ensure!(t.id == key, "invalid identity");
        Ok(t)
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
            .prepare("SELECT body,digest FROM tasks ORDER BY rowid DESC")?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.map(|row| {
            let (b, d) = row?;
            Self::decode(b, d)
        })
        .collect()
    }
    pub fn remember(
        &self,
        body: &str,
        source: &str,
        rev: &str,
        prior: Option<&str>,
    ) -> Result<String> {
        ensure!(
            !body.trim().is_empty() && body.len() <= 2048,
            "invalid note"
        );
        ensure!(
            source == "user" || source == "verified-tool",
            "hypotheses are not evidence"
        );
        if source == "verified-tool" {
            let n:i64=self.db.query_row("SELECT count(*) FROM receipts WHERE json_extract(body,'$.scope')=?1 AND json_extract(body,'$.passed')=1",[rev],|r|r.get(0))?;
            ensure!(n > 0, "missing independent receipt");
        }
        if let Some(p) = prior {
            self.forget(p)?;
        }
        let key = id();
        self.db.execute(
            "INSERT INTO facts(id,body,source,revision,prior) VALUES(?,?,?,?,?)",
            params![key, body, source, rev, prior],
        )?;
        self.db
            .execute("INSERT INTO search VALUES(?,?)", params![key, body])?;
        Ok(key)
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
    pub fn facts(&self, query: &str) -> Result<Vec<Value>> {
        let query = if query.trim().is_empty() {
            None
        } else {
            Some(format!("\"{}\"", query.replace('"', "\"\"")))
        };
        let mut st=self.db.prepare("SELECT id,body,source,revision FROM facts WHERE deleted=0 AND (?1 IS NULL OR id IN(SELECT id FROM search WHERE search MATCH ?1)) ORDER BY rowid DESC LIMIT 100")?;
        let rows=st.query_map([query],|r|Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"source":r.get::<_,String>(2)?,"revision":r.get::<_,String>(3)?})))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}
impl Store {
    fn try_effect_lock(&self, name: &str) -> Result<Option<File>> {
        let file = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.dir.join(name))?;
        ensure!(file.metadata()?.is_file(), "invalid effect lock");
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
        }
    }
    pub fn recover(&mut self) -> Result<()> {
        // The journal records intent before changing the filesystem. A polling
        // client must not reconcile that window while its owner is still live.
        // Acquire in the same order as export(), before the SQLite transaction.
        let export_guard = self.try_effect_lock("export.lock")?;
        self.change(|s| {
            for mut t in s.all()? {
                if t.active()
                    && (t.pid <= 0 || unsafe { libc::kill(t.pid, 0) } != 0 || now() > t.expires)
                {
                    t.revoke();
                    t.step(
                        "paused",
                        "Interrupted operation. Review and resume on a fresh grant.",
                    );
                    s.save(&t)?;
                } else if export_guard.is_some()
                    && matches!(t.state.as_str(), "exporting" | "undoing")
                {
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
        let op = q["op"].as_str().context("operation")?;
        let key = q["id"].as_str().unwrap_or_default();
        let digest = q["digest"].as_str().unwrap_or_default();
        self.recover()?;
        match op {
            "list" | "search" => Ok(()),
            "create" => self.change(|s| {
                s.save(&Task::new(
                    q["goal"].as_str().context("goal")?,
                    q["locale"].as_str().unwrap_or("en"),
                )?)
            }),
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
                    ensure!(
                        digest == t.base
                            && (op == "resume" && t.state == "paused"
                                || op == "run"
                                    && matches!(t.state.as_str(), "draft" | "blocked" | "failed")),
                        "stale input or state"
                    );
                    t.attempt += 1;
                    t.pid = std::process::id() as i32;
                    t.expires = now() + 360;
                    t.log("validate", "Input version and permission scope checked");
                    t.log(
                        "plan",
                        "Reproduce, propose, run isolated checks, then review",
                    );
                    t.step("ready", "One local operation approved for this snapshot");
                    s.save(&t)?;
                    Ok(t)
                })?;
                harness::drive(self, &t)
            }
            _ => bail!("unknown operation"),
        }
    }
}
pub fn ipc(dir: &Path, q: &Value) -> Result<Value> {
    let mut s = Store::open(dir)?;
    let r = s.request(q);
    Ok(
        json!({"ok":r.is_ok(),"error":r.err().map(|e|e.to_string()),"tasks":s.all()?,"memory":s.facts(q["query"].as_str().unwrap_or(""))?,
 "runtime":{"available":broker::available(),"model":MODEL,"guest":broker::guest_available()}}),
    )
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
            Ok(json!({"text":p.to_string(),"input":42,"output":21,"finish":"stop"}))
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
