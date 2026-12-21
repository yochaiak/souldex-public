//! Only the native UI may enroll a file grant or install the login service.
//! Scheduled data jobs have no language model, journal text, user programs, or network.
pub(super) mod recheck;
pub(super) mod project_jobs;
pub(super) mod project_reports;
use super::{capabilities, data, database, key, storage, Connection, Reply, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS watch_service(
 id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,
 paused INTEGER NOT NULL DEFAULT 0, he INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'disabled', epoch INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS watch_jobs(
 token TEXT PRIMARY KEY,owner TEXT NOT NULL,minutes INTEGER NOT NULL,
 version TEXT NOT NULL,changed INTEGER NOT NULL DEFAULT 0,
 due INTEGER NOT NULL DEFAULT 0,last INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'ready',lease TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS watch_due ON watch_jobs(due);
CREATE TABLE IF NOT EXISTS watch_calculations(
 token TEXT PRIMARY KEY,turn TEXT NOT NULL,recipe TEXT NOT NULL,original TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS watch_drop_calculation AFTER DELETE ON watch_jobs
 BEGIN DELETE FROM watch_calculations WHERE token=old.token; END;
CREATE TRIGGER IF NOT EXISTS watch_unlink_calculation AFTER UPDATE OF data ON conversations
 WHEN EXISTS (SELECT 1 FROM watch_jobs j JOIN watch_calculations USING(token) WHERE owner=new.id)
 BEGIN
 DELETE FROM watch_jobs WHERE owner=new.id AND token IN (
   SELECT q.token FROM watch_calculations q WHERE NOT EXISTS (
    SELECT 1 FROM json_each(new.data,'$.messages') m WHERE json_extract(m.value,'$.id')=q.turn
     AND json_extract(m.value,'$.data.recheck')=q.recipe AND json_extract(m.value,'$.data.version')=q.original
     AND json_extract(m.value,'$.role')='assistant' AND json_extract(m.value,'$.state')='done'));
 END;
CREATE TABLE IF NOT EXISTS watch_quality(token TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS watch_drop_quality AFTER DELETE ON watch_jobs
 BEGIN DELETE FROM watch_quality WHERE token=old.token; END;
CREATE TABLE IF NOT EXISTS watch_history(
 serial INTEGER PRIMARY KEY, token TEXT NOT NULL, version TEXT NOT NULL,
 checked INTEGER NOT NULL, totals TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS watch_history_lookup ON watch_history(token,serial);
CREATE TRIGGER IF NOT EXISTS watch_drop_history AFTER DELETE ON watch_jobs
 BEGIN DELETE FROM watch_history WHERE token=old.token; END;
CREATE TRIGGER IF NOT EXISTS watch_unlink AFTER UPDATE OF data ON conversations
 WHEN EXISTS (SELECT 1 FROM watch_jobs WHERE owner=new.id)
 BEGIN
 DELETE FROM watch_jobs WHERE owner=new.id AND NOT EXISTS(
   SELECT 1 FROM json_each(new.data,'$.datasets') d WHERE json_extract(d.value,'$.id')=watch_jobs.token);
 END;
CREATE TRIGGER IF NOT EXISTS watch_detach AFTER DELETE ON data_grants
 BEGIN DELETE FROM watch_jobs WHERE owner=old.owner AND token=old.token; END;
CREATE TRIGGER IF NOT EXISTS watch_forget AFTER DELETE ON conversations
 BEGIN DELETE FROM watch_jobs WHERE owner=old.id; END;
";
const DENIED: &str = "watch_denied";
const FAILED: &str = "watch_unavailable";
const LABEL: &str = "ai.souldex.workspace.watch";

// Foreground activity takes shared locks. The helper probes exclusively
// and immediately drops the descriptor. It never holds up an interactive job
// while walking a directory or running a scan. Crashes release locks too.
fn activity(home: &Path, mode: i32) -> Result<fs::File> {
    use std::os::fd::AsRawFd;
    let path = home.join(".activity");
    super::directory(&path)?;
    let file = super::tree::dir(&path)?;
    // SAFETY: the directory descriptor remains valid for the lock lifetime.
    if unsafe { libc::flock(file.as_raw_fd(), mode) } != 0 {
        return Err(FAILED);
    }
    Ok(file)
}

pub(crate) fn foreground() -> Option<fs::File> {
    let home = storage().ok()?;
    // Never block a user action on a stuck or unrelated lock holder.
    activity(&home, libc::LOCK_SH | libc::LOCK_NB)
        .or_else(|_| activity(&home, libc::LOCK_SH | libc::LOCK_NB))
        .ok()
}

fn idle(home: &Path) -> bool {
    activity(home, libc::LOCK_EX | libc::LOCK_NB).is_ok()
}

// Construct the journal value from validated primitives only. Never retain
// arbitrary worker JSON or send schema labels through the menu bar.
pub(super) fn verified_counts(raw: &Value, version: &str, delimited: bool) -> Reply {
    fn number(value: &Value) -> Result<u64> {
        let text = value.as_str().ok_or(FAILED)?;
        let n = text.parse::<u64>().map_err(|_| FAILED)?;
        if n.to_string() != text {
            return Err(FAILED);
        }
        Ok(n)
    }
    if raw["version"] != version
        || (if delimited {
            !raw["header"].is_boolean()
        } else {
            !raw["header"].is_null()
        })
    {
        return Err(FAILED);
    }
    let rows = number(&raw["rows"])?;
    let fields = raw["fields"]
        .as_array()
        .filter(|v| (1..=128).contains(&v.len()))
        .ok_or(FAILED)?;
    let mut seen = std::collections::HashSet::new();
    let mut checked = Vec::new();
    for field in fields {
        let name = field["name"]
            .as_str()
            .filter(|n| {
                !n.is_empty()
                    && n.len() <= 256
                    && !n.chars().any(char::is_control)
                    && seen.insert(*n)
            })
            .ok_or(FAILED)?;
        let present = number(&field["present"])?;
        let missing = number(&field["missing"])?;
        if present.checked_add(missing) != Some(rows) {
            return Err(FAILED);
        }
        checked
            .push(json!({"name":name,"missing":missing.to_string(),"present":present.to_string()}));
    }
    Ok(json!({"rows":rows.to_string(),"header":raw["header"],"fields":checked}))
}

fn summary(db: &Connection, owner: Option<&str>) -> Reply {
    let (enabled, paused, he, state) = db
        .query_row(
            "SELECT enabled,paused,he,
             CASE WHEN enabled AND NOT paused AND NOT EXISTS (
                SELECT 1 FROM watch_jobs WHERE state=watch_service.state
             ) THEN 'ready' ELSE state END
             FROM watch_service WHERE id=1",
            [],
            |r| {
                Ok((
                    r.get::<_, bool>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|_| FAILED)?
        .unwrap_or((false, false, false, "disabled".into()));
    let (tasks, changes): (i64, i64) = db
        .query_row(
            "SELECT count(*),coalesce(sum(changed),0) FROM watch_jobs",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| FAILED)?;
    let mut jobs = Vec::new();
    if let Some(id) = owner {
        let mut stmt = db
            .prepare(
                "SELECT token,minutes,last,changed,state,
            EXISTS(SELECT 1 FROM watch_quality q WHERE q.token=j.token),
            (SELECT turn FROM watch_calculations q WHERE q.token=j.token)
            FROM watch_jobs j WHERE owner=?1 ORDER BY token",
            )
            .map_err(|_| FAILED)?;
        let rows = stmt
            .query_map([id], |r| {
                Ok(
                    json!({"token":r.get::<_,String>(0)?,"minutes":r.get::<_,i64>(1)?,
            "last":r.get::<_,i64>(2)?,"changed":r.get::<_,bool>(3)?,"state":r.get::<_,String>(4)?,"quality":r.get::<_,bool>(5)?,"turn":r.get::<_,Option<String>>(6)?}),
                )
            })
            .map_err(|_| FAILED)?;
        // The menu receives counts only. Snapshots are loaded just for
        // the open owner's still-attached schedules and never for the model.
        let mut samples = db
            .prepare(
                "SELECT h.checked,h.version,h.totals FROM watch_history h
          JOIN watch_jobs j USING(token) WHERE j.owner=?1 AND j.token=?2
          ORDER BY h.serial DESC LIMIT 12",
            )
            .map_err(|_| FAILED)?;
        for row in rows {
            let mut job = row.map_err(|_| FAILED)?;
            let token = job["token"].as_str().ok_or(FAILED)?;
            let records = samples
                .query_map(params![id, token], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|_| FAILED)?;
            let mut history = Vec::new();
            for item in records {
                let (checked, version, raw) = item.map_err(|_| FAILED)?;
                let mut view: Value = serde_json::from_str(&raw).map_err(|_| FAILED)?;
                if !view.is_object() {
                    return Err(FAILED);
                }
                view["at"] = json!(checked);
                view["version"] = json!(version);
                history.push(view);
            }
            job["history"] = Value::Array(history);
            jobs.push(job)
        }
    }
    let (project_tasks, project_pending) = project_jobs::counts(db)?;
    Ok(json!({"enabled":enabled,"paused":paused,"he":he,"state":state,"tasks":tasks,"changes":changes,"jobs":jobs,
       "projectTasks":project_tasks,"projectPending":project_pending}))
}

fn authorize(db: &mut Connection, q: &Value) -> Result<()> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let db = &tx;
    let quality = match q.get("quality") {
        Some(Value::Bool(enabled)) if q["action"] == "add" => *enabled,
        None => false,
        _ => return Err(DENIED),
    };
    let turn = q.get("turn");
    if turn.is_some() && (quality || q["action"] != "add") {
        return Err(DENIED);
    }
    let owner = key(&q["owner"])?;
    let token = key(&q["token"])?;
    let n = match q["action"].as_str() {
        Some("remove") => db.execute(
            "DELETE FROM watch_jobs WHERE owner=?1 AND token=?2",
            params![owner, token],
        ),
        Some("ack") => db.execute(
            "UPDATE watch_jobs SET changed=0 WHERE owner=?1 AND token=?2",
            params![owner, token],
        ),
        Some("add") => {
            let minutes = q["minutes"]
                .as_i64()
                .filter(|v| matches!(v, 15 | 60 | 1440))
                .ok_or(DENIED)?;
            // Record the version already attached to this conversation as the baseline.
            // A server connection never has a row in data_grants.
            let path: String = db
                .query_row(
                    "SELECT path FROM data_grants WHERE owner=?1 AND token=?2",
                    params![owner, token],
                    |r| r.get(0),
                )
                .map_err(|_| DENIED)?;
            if !super::local_volume::permits(Path::new(&path))
                || ((quality || turn.is_some()) && !data::quality_source(Path::new(&path)))
            {
                return Err(DENIED);
            }
            db.execute(
                "INSERT INTO watch_jobs(owner,token,minutes,version)
                SELECT g.owner,g.token,?3,json_extract(d.value,'$.version') FROM data_grants g
                JOIN conversations c ON c.id=g.owner JOIN json_each(c.data,'$.datasets') d
                WHERE g.owner=?1 AND g.token=?2 AND json_extract(d.value,'$.id')=g.token
                AND length(json_extract(d.value,'$.version'))=64 AND EXISTS(
                 SELECT 1 FROM watch_service WHERE id=1 AND enabled=1)",
                params![owner, token, minutes],
            )
        }
        _ => return Err(DENIED),
    }
    .map_err(|_| DENIED)?;
    if n != 1 {
        return Err(DENIED);
    }
    if let Some(turn) = turn {
        recheck::enroll(db, owner, token, turn)?;
    }
    if quality {
        db.execute("INSERT INTO watch_quality(token) VALUES(?1)", [token])
            .map_err(|_| DENIED)?;
    }
    tx.commit().map_err(|_| FAILED)
}

fn resources(home: &Path) -> &'static str {
    let hw = capabilities::hardware();
    if hw["memoryPressure"] != "normal" {
        return "memory";
    }
    if data::available_space(home).unwrap_or_default() < 20 * 1024 * 1024 * 1024 {
        return "disk";
    }
    let mut load = 0.;
    // SAFETY: exactly one initialized double available for getloadavg.
    if unsafe { libc::getloadavg(&mut load, 1) } != 1
        || load > hw["logicalCores"].as_u64().unwrap_or(1) as f64 * 0.65
    {
        return "busy";
    }
    let power = Command::new("/usr/bin/pmset")
        .args(["-g", "batt"])
        .env_clear()
        .output();
    if !power.is_ok_and(|p| {
        p.status.success() && String::from_utf8_lossy(&p.stdout).contains("'AC Power'")
    }) {
        return "battery";
    }
    "ready"
}

fn tick(home: &Path, db: &mut Connection, budget: impl Fn(&Path) -> &'static str) -> Result<()> {
    // One grant per tick. A lost process releases its short lease automatically.
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let row = tx
        .query_row(
            "SELECT owner,token,epoch FROM watch_jobs,watch_service
        WHERE id=1 AND enabled AND NOT paused AND due<=unixepoch() ORDER BY due,token LIMIT 1",
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|_| FAILED)?;
    let Some((owner, token, epoch)) = row else {
        return Ok(());
    };
    let lease = super::tree::nonce();
    tx.execute(
        "UPDATE watch_jobs SET due=unixepoch()+90,lease=?1,state='checking' WHERE token=?2",
        params![lease, token],
    )
    .map_err(|_| FAILED)?;
    tx.execute("UPDATE watch_service SET state='checking'", [])
        .map_err(|_| FAILED)?;
    tx.commit().map_err(|_| FAILED)?;
    let mut state = budget(home);
    if state == "ready" && !idle(home) {
        state = "busy";
    }
    let mut version = String::new();
    let mut sample = Value::Null;
    if state == "ready" {
        let stop = AtomicBool::new(false);
        // Let revocation or pause interrupt even a large tree walk.
        let scan = std::thread::scope(|s| {
            let flag = &stop;
            let task = s.spawn(|| data::watch_version(home, &owner, &token, &lease, epoch, flag));
            let start = std::time::Instant::now();
            let mut last_budget = start;
            while !task.is_finished() {
                std::thread::park_timeout(Duration::from_millis(120));
                if task.is_finished() {
                    break;
                }
                let active = db
                    .query_row(
                        "SELECT 1 FROM watch_jobs JOIN data_grants USING(owner,token),watch_service
                    WHERE token=?1 AND lease=?2 AND enabled AND NOT paused AND epoch=?3",
                        params![token, lease, epoch],
                        |_| Ok(()),
                    )
                    .is_ok();
                if !active || capabilities::hardware()["memoryPressure"] != "normal" {
                    stop.store(true, Ordering::Release);
                    state = if active { "memory" } else { "paused" };
                    break;
                }
                if !idle(home) || start.elapsed() >= Duration::from_secs(42) {
                    stop.store(true, Ordering::Release);
                    state = if start.elapsed() >= Duration::from_secs(42) {
                        "timeout"
                    } else {
                        "busy"
                    };
                    break;
                }
                // Long walks must also yield to battery, load and free-space changes.
                if last_budget.elapsed() >= Duration::from_secs(3) {
                    last_budget = std::time::Instant::now();
                    let next = budget(home);
                    if next != "ready" {
                        stop.store(true, Ordering::Release);
                        state = next;
                        break;
                    }
                }
            }
            task.join().unwrap_or(Err(FAILED))
        });
        match scan {
            Ok((v, totals)) if state == "ready" => {
                version = v;
                sample = totals;
            }
            Err(e) if state == "ready" => {
                state = match e {
                    "data_busy" => "busy",
                    "data_disk" => "disk",
                    "data_baseline" => "baseline",
                    "data_schema" | "data_currency" => "schema",
                    "data_missing" | "data_changed" | "data_expired" | "data_empty" => "missing",
                    _ => "unchecked",
                }
            }
            _ => (),
        }
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let updated = tx
        .execute(
            "UPDATE watch_jobs SET
        changed=CASE WHEN ?1='ready' AND version!=?2 THEN 1 ELSE changed END,
        version=CASE WHEN ?1='ready' THEN ?2 ELSE version END,
        last=CASE WHEN ?1='ready' THEN unixepoch() ELSE last END,
        due=unixepoch()+CASE ?1 WHEN 'ready' THEN minutes*60 WHEN 'missing' THEN 300 WHEN 'baseline' THEN minutes*60 WHEN 'schema' THEN minutes*60 WHEN 'unchecked' THEN minutes*60 WHEN 'timeout' THEN minutes*60 ELSE 60 END,
        state=?1,lease='' WHERE owner=?3 AND token=?4 AND lease=?5 AND EXISTS(
         SELECT 1 FROM watch_service WHERE enabled AND NOT paused AND epoch=?6)",
            params![state, version, owner, token, lease, epoch],
        )
        .map_err(|_| FAILED)?;
    if updated == 1 {
        if state == "ready" {
            // A rollback may have written a metadata-only observation on
            // this same version. Enrich it only after a new verified scan.
            if sample.get("quality").is_some() || sample.get("calculation").is_some() {
                tx.execute(
                    "UPDATE watch_history SET totals=?1,checked=unixepoch()
                     WHERE serial=(SELECT serial FROM watch_history WHERE token=?2
                     ORDER BY serial DESC LIMIT 1) AND version=?3 AND json_type(totals,'$.quality') IS NULL AND json_type(totals,'$.calculation') IS NULL",
                    params![sample.to_string(),token,version],
                ).map_err(|_|FAILED)?;
            }
            // A stable version never creates a duplicate measurement.
            // Commit the observation and the lease release together.
            tx.execute(
                "INSERT INTO watch_history(token,version,checked,totals)
                SELECT token,version,last,?2 FROM watch_jobs WHERE token=?1
                AND version IS NOT (SELECT version FROM watch_history
                 WHERE token=?1 ORDER BY serial DESC LIMIT 1)",
                params![token, sample.to_string()],
            )
            .map_err(|_| FAILED)?;
            tx.execute(
                "DELETE FROM watch_history WHERE token=?1 AND serial NOT IN
                (SELECT serial FROM watch_history WHERE token=?1 ORDER BY serial DESC LIMIT 12)",
                [&token],
            )
            .map_err(|_| FAILED)?;
        }
        tx.execute("UPDATE watch_service SET state=?1", [state])
            .map_err(|_| FAILED)?;
    }
    tx.commit().map_err(|_| FAILED)
}

fn definition(helper: &Path) -> Result<Vec<u8>> {
    let escaped = helper
        .to_str()
        .ok_or(FAILED)?
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{escaped}</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>ProcessType</key><string>Background</string>
<key>LowPriorityIO</key><true/><key>Nice</key><integer>15</integer>
<key>ThrottleInterval</key><integer>60</integer>
</dict></plist>
"#
    )
    .into_bytes())
}
fn service_path() -> Result<(PathBuf, PathBuf, String)> {
    if std::env::var_os("SOULDEX_STUDIO_NAMESPACE").is_some() {
        return Err(DENIED);
    }
    // A packaged helper must belong to the actual running bundle, never a
    // checkout or a newly-switched release symlink. Loose development keeps
    // the previously paired private helper location.
    let layout = crate::runtime_layout::Layout::current(&crate::harness::root()).map_err(|_| FAILED)?;
    let helper = layout.bundle_executables()
        .map(|mac| mac.join("SOULDEX-Watch"))
        .unwrap_or_else(|| crate::harness::root().join("SOULDEX.app/Contents/MacOS/SOULDEX-Watch"));
    let dir = std::env::home_dir()
        .ok_or(FAILED)?
        .join("Library/LaunchAgents");
    // SAFETY: geteuid has no parameters or preconditions.
    let uid = unsafe { libc::geteuid() };
    Ok((
        dir.join(format!("{LABEL}.plist")),
        helper,
        format!("gui/{uid}"),
    ))
}
fn launchctl() -> Command {
    let mut cmd = Command::new("/bin/launchctl");
    cmd.env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}
fn owned(path: &Path, folder: bool) -> bool {
    // SAFETY: geteuid has no parameters or preconditions.
    let user = unsafe { libc::geteuid() };
    path.symlink_metadata().is_ok_and(|m| {
        m.uid() == user
            && m.mode() & 0o022 == 0
            && if folder {
                m.is_dir()
            } else {
                m.is_file() && m.nlink() == 1
            }
    })
}

fn agent_directory(dir: &Path, enable: bool) -> Result<()> {
    let parent = dir.parent().ok_or(DENIED)?;
    // Never follow a symlinked Library when creating a missing leaf.
    if !owned(parent, true) || fs::canonicalize(parent).map_err(|_| FAILED)? != parent {
        return Err(DENIED);
    }
    if enable && !dir.try_exists().map_err(|_| FAILED)? {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(dir)
            .map_err(|_| FAILED)?;
    }
    match dir.symlink_metadata() {
        Ok(_) if owned(dir, true) && fs::canonicalize(dir).map_err(|_| FAILED)? == dir => Ok(()),
        Err(e) if !enable && e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        _ => Err(DENIED),
    }
}

fn trusted_sibling(helper: &Path, running: &Path) -> bool {
    // The active .app link can point at a versioned release. Require the
    // actual helper to be a sibling of the running, canonical executable.
    owned(helper, false)
        && helper
            .symlink_metadata()
            .is_ok_and(|m| m.mode() & 0o111 != 0)
        && fs::canonicalize(running).is_ok_and(|main| {
            main.file_name().is_some_and(|n| n == "SOULDEX")
                && fs::canonicalize(helper).is_ok_and(|p| p == main.with_file_name("SOULDEX-Watch"))
        })
}

fn register(enable: bool) -> Result<()> {
    let (path, helper, domain) = service_path()?;
    let bytes = definition(&helper)?;
    let dir = path.parent().ok_or(FAILED)?;
    if enable {
        if !trusted_sibling(&helper, &std::env::current_exe().map_err(|_| FAILED)?)
            || !Command::new("/usr/bin/codesign")
                .args(["--verify", "--strict"])
                .arg(&helper)
                .env_clear()
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        {
            return Err(DENIED);
        }
    }
    agent_directory(dir, enable)?;
    if let Ok(meta) = path.symlink_metadata() {
        if !owned(&path, false)
            || meta.len() != bytes.len() as u64
            || fs::read(&path).map_err(|_| FAILED)? != bytes
        {
            return Err(DENIED);
        }
        fs::remove_file(&path).map_err(|_| FAILED)?;
    }
    let unit = format!("{domain}/{LABEL}");
    // Remove a stale registration only for our own fixed service label.
    let removed = launchctl()
        .args(["bootout", &unit])
        .status()
        .map_err(|_| FAILED)?;
    if !removed.success()
        && launchctl()
            .args(["print", &unit])
            .status()
            .map_err(|_| FAILED)?
            .success()
    {
        return Err(FAILED);
    }
    if !enable {
        return Ok(());
    }
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
        .map_err(|_| FAILED)?;
    if file
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .is_err()
        || !launchctl()
            .args(["bootstrap", &domain])
            .arg(&path)
            .status()
            .is_ok_and(|s| s.success())
    {
        let _ = fs::remove_file(&path);
        return Err(FAILED);
    }
    Ok(())
}

fn configure(db: &mut Connection, q: &Value, service: impl Fn(bool) -> Result<()>) -> Result<()> {
    let action = q["action"].as_str().ok_or(DENIED)?;
    match action {
        "status" => return Ok(()),
        "add" | "remove" | "ack" => return authorize(db, q),
        "pause" | "resume" | "enable" | "disable" => (),
        _ => return Err(DENIED),
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    if action == "enable" {
        tx.execute("INSERT OR IGNORE INTO watch_service(id) VALUES(1)", [])
            .map_err(|_| FAILED)?;
        if tx.execute("UPDATE watch_service SET enabled=1,paused=0,he=?1,state='ready',epoch=epoch+1 WHERE enabled=0",
                [q["he"]==true]).map_err(|_|FAILED)?!=1{return Err(DENIED)}
        service(true)?;
    } else {
        let state = match action {
            "pause" => "paused",
            "disable" => "disabled",
            _ => "ready",
        };
        if tx.execute("UPDATE watch_service SET enabled=?1,paused=?2,state=?3,epoch=epoch+1 WHERE enabled=1",
            params![action!="disable",action=="pause",state]).map_err(|_|FAILED)?!=1{return Err(DENIED)}
    }
    tx.execute(
        "UPDATE watch_jobs SET state='ready',lease='',due=0 WHERE lease!=''",
        [],
    )
    .map_err(|_| FAILED)?;
    project_jobs::release(&tx)?;
    if tx.commit().is_err() {
        if action == "enable" {
            let _ = service(false);
        }
        return Err(FAILED);
    }
    // Revoke permission persistently before asking launchd to unload us.
    let reaped = project_jobs::reap(db);
    if action == "disable" { service(false)?; project_jobs::reap(db)?; }
    reaped
}

pub(super) fn handle(home: &Path, q: &Value) -> Reply {
    if q.as_object().ok_or(DENIED)?.keys().any(|k| {
        !matches!(
            k.as_str(),
            "op" | "action" | "owner" | "token" | "minutes" | "he" | "quality" | "turn"
        )
    }) {
        return Err(DENIED);
    }
    let owner = q.get("owner").map(key).transpose()?;
    let mut db = database(home)?;
    configure(&mut db, q, register)?;
    summary(&db, owner)
}
fn tick_due(home:&Path,db:&mut Connection,budget:impl Fn(&Path)->&'static str)->Result<()> {
    if project_jobs::preferred(db)? { project_jobs::tick(home,db,budget) }
    else { tick(home,db,budget) }
}

fn command(action: &str) -> Reply {
    let home = storage()?;
    let mut db = database(&home)?;
    match action {
        "tick" => tick_due(&home,&mut db,resources)?,
        "status" => (),
        "pause" | "resume" | "disable" => configure(&mut db, &json!({"action":action}), register)?,
        _ => return Err(DENIED),
    }
    summary(&db, None)
}
pub(crate) fn cli() -> bool {
    let Some(arg) = std::env::args_os().nth(1) else {
        return false;
    };
    let Some(action) = arg.to_str().and_then(|a| a.strip_prefix("--watch-")) else {
        return false;
    };
    if std::env::args_os().count() != 2 {
        std::process::exit(2)
    }
    match command(action) {
        Ok(v) => println!("{v}"),
        Err(_) => std::process::exit(1),
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_checks_paths_without_loading_a_service() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let real = home.0.join("real");
        let alias = home.0.join("alias");
        fs::create_dir(&real).unwrap();
        symlink(&real, &alias).unwrap();
        let dir = real.join("agent-test");
        assert!(agent_directory(&alias.join("agent-test"), true).is_err());
        assert!(!dir.exists());
        agent_directory(&dir, false).unwrap();
        assert!(!dir.exists());
        agent_directory(&dir, true).unwrap();
        let app = real.join("SOULDEX");
        let helper = real.join("SOULDEX-Watch");
        fs::write(&app, b"fixture").unwrap();
        fs::write(&helper, b"fixture").unwrap();
        fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(trusted_sibling(&alias.join("SOULDEX-Watch"), &app));
        let impostor = dir.join("SOULDEX-Watch");
        fs::copy(&helper, &impostor).unwrap();
        symlink(&app, dir.join("SOULDEX")).unwrap();
        assert!(!trusted_sibling(&impostor, &app));
        fs::set_permissions(&helper, fs::Permissions::from_mode(0o722)).unwrap();
        assert!(!trusted_sibling(&helper, &app));
    }

    #[test]
    fn failed_unload_still_revokes_scan_authority() {
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let mut db = database(&home.0).unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        db.execute(
            "INSERT INTO watch_jobs(token,owner,minutes,version) VALUES('t','o',15,'v')",
            [],
        )
        .unwrap();
        assert!(configure(&mut db, &json!({"action":"disable"}), |_| Err(FAILED)).is_err());
        assert_eq!(summary(&db, None).unwrap()["enabled"], false);
        tick(&home.0, &mut db, |_| {
            panic!("disabled service must never inspect files")
        })
        .unwrap();
    }

    fn no_service(_: bool) -> Result<()> {
        panic!("unexpected launchd call")
    }

    #[test]
    fn removing_the_last_active_job_clears_stale_service_state() {
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let mut db = database(&home.0).unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        for state in ["checking", "missing", "disk"] {
            db.execute("INSERT INTO watch_jobs(token,owner,minutes,version,state) VALUES('t','o',15,'v',?1)", [state]).unwrap();
            db.execute("UPDATE watch_service SET state=?1", [state])
                .unwrap();
            assert_eq!(summary(&db, None).unwrap()["state"], state);
            db.execute("DELETE FROM watch_jobs", []).unwrap();
            assert_eq!(summary(&db, None).unwrap()["state"], "ready");
        }
        configure(&mut db, &json!({"action":"pause"}), no_service).unwrap();
        assert_eq!(summary(&db, None).unwrap()["state"], "paused");
    }

    #[test]
    fn startup_failure_rolls_back_and_commands_cannot_install() {
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let mut db = database(&home.0).unwrap();
        assert_eq!(summary(&db, None).unwrap()["enabled"], false);
        assert!(configure(&mut db, &json!({"action":"enable"}), |_| Err(FAILED)).is_err());
        assert_eq!(summary(&db, None).unwrap()["enabled"], false);
        assert!(handle(&home.0, &json!({"action":"enable","path":"/tmp/other"})).is_err());
        assert!(configure(&mut db, &json!({"action":"resume"}), no_service).is_err());
        tick(&home.0, &mut db, |_| panic!("unexpected access")).unwrap();
        let mut parser = Command::new("/usr/bin/plutil")
            .args(["-lint", "--", "-"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        parser
            .stdin
            .take()
            .unwrap()
            .write_all(&definition(Path::new("/tmp/<&>/app")).unwrap())
            .unwrap();
        assert!(parser.wait().unwrap().success());
    }

    #[test]
    fn counts_require_an_exact_partition_and_drop_unexpected_text() {
        let mut report = json!({"version":"v","rows":"9007199254740993","header":true,
            "fields":[{"name":"Amount","present":"9007199254740992","missing":"1","text":"private"}]});
        let verified = verified_counts(&report, "v", true).unwrap();
        assert_eq!(verified["rows"], "9007199254740993");
        assert!(!verified.to_string().contains("private"));
        assert!(verified_counts(&report, "old", true).is_err());
        assert!(verified_counts(&report, "v", false).is_err());
        for n in [
            json!(1),
            json!("2"),
            json!("18446744073709551615"),
            json!("+1"),
            json!("-1"),
        ] {
            report["fields"][0]["missing"] = n;
            assert!(verified_counts(&report, "v", true).is_err());
        }
        report["fields"][0]["missing"] = json!("1");
        let field = report["fields"][0].clone();
        report["fields"].as_array_mut().unwrap().push(field);
        assert!(verified_counts(&report, "v", true).is_err());
    }

    #[test]
    #[ignore = "requires installed offline analytics worker"]
    fn scheduled_quality_is_scoped_versioned_and_sandboxed() {
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let source = home.0.join("file.CSV");
        fs::write(&source, "ID,Value\n1,private\n2,\n3,secret\n").unwrap();
        let owner = "a".repeat(32);
        let mut db = database(&home.0).unwrap();
        let refs = data::register(
            &mut db,
            &owner,
            std::slice::from_ref(&source),
            &AtomicBool::new(false),
            &None,
        )
        .unwrap();
        let token = &refs[0]["id"];
        db.execute(
            "INSERT INTO conversations VALUES(?1,1,?2)",
            params![owner, json!({"datasets":refs}).to_string()],
        )
        .unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        let add = json!({"owner":owner,"token":token,"action":"add","minutes":60,"quality":true});
        let mut bad = add.clone();
        bad["sql"] = json!("SELECT 1");
        assert!(handle(&home.0, &bad).is_err());
        configure(&mut db, &add, no_service).unwrap();
        let foreground = activity(&home.0, libc::LOCK_SH).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(summary(&db, None).unwrap()["state"], "busy");
        drop(foreground);
        for n in 0..4 {
            db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
            match n {
                1 => {
                    drop(db);
                    db = database(&home.0).unwrap();
                }
                2 => fs::write(
                    &source,
                    "ID,Value,Extra\n1,private,1\n2,,2\n3,secret,3\n4,,4\n",
                )
                .unwrap(),
                3 => fs::write(&source, [0xff_u8; 32]).unwrap(),
                _ => (),
            }
            tick(&home.0, &mut db, |_| "ready").unwrap();
            let view = summary(&db, Some(&owner)).unwrap();
            assert!(!view.to_string().contains("private"));
            assert!(summary(&db, None).unwrap()["jobs"]
                .as_array()
                .unwrap()
                .is_empty());
            assert_eq!(
                summary(&db, Some(&"b".repeat(32))).unwrap()["jobs"],
                json!([])
            );
            let job = &view["jobs"][0];
            assert_eq!(job["quality"], true);
            assert_eq!(job["state"], if n == 3 { "unchecked" } else { "ready" });
            let history = job["history"].as_array().unwrap();
            assert_eq!(history.len(), if n >= 2 { 2 } else { 1 });
            let quality = &history[0]["quality"];
            assert_eq!(quality["rows"], if n >= 2 { "4" } else { "3" });
            assert_eq!(
                quality["fields"][1]["missing"],
                if n >= 2 { "2" } else { "1" }
            );
            assert_eq!(quality["fields"][1]["present"], "2");
            assert_eq!(quality["header"], true);
            assert_eq!(job["changed"], n >= 2);
            if n == 0 {
                db.execute(
                    "UPDATE watch_history SET totals=json_remove(totals,'$.quality')",
                    [],
                )
                .unwrap();
            }
            if n == 1 {
                db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
                tick(&home.0, &mut db, |_| "ready").unwrap();
                assert_eq!(
                    summary(&db, Some(&owner)).unwrap()["jobs"][0]["history"],
                    job["history"]
                );
            }
        }
        configure(
            &mut db,
            &json!({"action":"remove","owner":owner,"token":token}),
            no_service,
        )
        .unwrap();
        for table in ["watch_history", "watch_quality", "data_allocations"] {
            let count: i64 = db
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0);
        }
    }

    #[test]
    fn schedule_requires_two_grants_and_survives_restarts_without_copying_contents() {
        let home = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let source = home.0.join("source");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("file.csv"), "ID\n1\n").unwrap();
        let mut db = database(&home.0).unwrap();
        let owner = "a".repeat(32);
        let other = "b".repeat(32);
        let reference = data::register(
            &mut db,
            &owner,
            std::slice::from_ref(&source),
            &AtomicBool::new(false),
            &None,
        )
        .unwrap();
        let token = &reference[0]["id"];
        let add = json!({"owner":owner,"token":token,"action":"add","minutes":15});
        assert!(configure(&mut db, &add, no_service).is_err());
        configure(&mut db, &json!({"action":"enable","he":true}), |on| {
            assert!(on);
            Ok(())
        })
        .unwrap();
        assert!(configure(&mut db, &add, no_service).is_err());
        db.execute(
            "INSERT INTO conversations VALUES(?1,1,?2)",
            params![owner, json!({"datasets":reference}).to_string()],
        )
        .unwrap();
        let mut wrong = add.clone();
        wrong["owner"] = json!(other);
        assert!(configure(&mut db, &wrong, no_service).is_err());
        wrong = add.clone();
        wrong["minutes"] = json!(1);
        assert!(configure(&mut db, &wrong, no_service).is_err());
        let mut folder = add.clone();
        folder["quality"] = json!(true);
        assert!(configure(&mut db, &folder, no_service).is_err());
        configure(&mut db, &add, no_service).unwrap();
        assert_eq!(summary(&db, Some(&other)).unwrap()["jobs"], json!([]));
        for blocked in ["battery", "memory", "busy", "disk"] {
            tick(&home.0, &mut db, |_| blocked).unwrap();
            let report = summary(&db, Some(&owner)).unwrap();
            assert_eq!(report["state"], blocked);
            assert_eq!(report["jobs"][0]["last"], 0);
            db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
        }
        tick(&home.0, &mut db, |_| "ready").unwrap();
        let first = summary(&db, Some(&owner)).unwrap();
        assert_eq!(first["changes"], 0);
        assert!(first["jobs"][0]["last"].as_i64().unwrap() > 0);
        assert!(!first.to_string().contains("file.csv"));
        let first_measure = &first["jobs"][0]["history"][0];
        assert_eq!(first_measure["files"], 1);
        assert_eq!(first_measure["bytes"], "5");
        assert_eq!(first_measure["formats"]["csv"], 1);
        assert_eq!(first_measure["formatBytes"]["csv"], "5");
        assert_eq!(first_measure["version"], reference[0]["version"]);
        db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(
            summary(&db, Some(&owner)).unwrap()["jobs"][0]["history"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        tick(&home.0, &mut db, |_| panic!("already checked")).unwrap();
        configure(&mut db, &json!({"action":"pause"}), no_service).unwrap();
        db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
        fs::write(source.join("second.txt"), "untrusted text").unwrap();
        drop(db);
        let mut db = database(&home.0).unwrap();
        tick(&home.0, &mut db, |_| panic!("paused")).unwrap();
        configure(&mut db, &json!({"action":"resume"}), no_service).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(summary(&db, None).unwrap()["changes"], 1);
        let view = summary(&db, Some(&owner)).unwrap();
        assert_eq!(view["jobs"][0]["history"][0]["files"], 2);
        assert_eq!(view["jobs"][0]["history"][1]["files"], 1);
        assert_eq!(summary(&db, Some(&other)).unwrap()["jobs"], json!([]));
        assert!(!view.to_string().contains("untrusted"));
        let ack = json!({"owner":owner,"token":token,"action":"ack"});
        configure(&mut db, &ack, no_service).unwrap();
        assert_eq!(summary(&db, None).unwrap()["changes"], 0);
        let hidden = home.0.join("unmounted");
        fs::rename(&source, &hidden).unwrap();
        db.execute("UPDATE watch_jobs SET due=0,lease='interrupted'", [])
            .unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(summary(&db, None).unwrap()["state"], "missing");
        fs::rename(&hidden, &source).unwrap();
        db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(summary(&db, None).unwrap()["state"], "ready");
        configure(&mut db, &json!({"action":"disable"}), |on| {
            assert!(!on);
            Ok(())
        })
        .unwrap();
        assert_eq!(summary(&db, None).unwrap()["tasks"], 1);
        db.execute("UPDATE conversations SET data='{}'", [])
            .unwrap();
        assert_eq!(summary(&db, None).unwrap()["tasks"], 0);
        let count: i64 = db
            .query_row("SELECT count(*) FROM watch_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
        db.execute(
            "UPDATE conversations SET data=?1",
            [json!({"datasets":reference}).to_string()],
        )
        .unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        configure(&mut db, &add, no_service).unwrap();
        db.execute("DELETE FROM data_grants", []).unwrap();
        assert_eq!(summary(&db, None).unwrap()["tasks"], 0);
        assert!(configure(&mut db, &ack, no_service).is_err());
    }
}
