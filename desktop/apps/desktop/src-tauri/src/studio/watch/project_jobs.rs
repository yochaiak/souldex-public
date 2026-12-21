//! One-shot, explicitly reviewed checks of a saved immutable project revision.
//! The data monitor's grants never authorize project execution.
use super::{
    idle, params, project_reports as reports, Connection, Reply, Result, Value, DENIED, FAILED,
};
use crate::studio::{checks, database, key, patch, tree};
use rusqlite::OptionalExtension;
use serde_json::json;
use std::{
    collections::HashMap,
    fs,
    os::fd::AsRawFd,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

pub(in crate::studio) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS project_check_jobs(
 job TEXT PRIMARY KEY, owner TEXT NOT NULL, version TEXT NOT NULL, hash TEXT NOT NULL,
 created INTEGER NOT NULL DEFAULT (unixepoch()), due INTEGER NOT NULL DEFAULT (unixepoch()),
 finished INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'queued', reason TEXT NOT NULL DEFAULT '',
 lease TEXT NOT NULL DEFAULT '', pid INTEGER NOT NULL DEFAULT 0, identity INTEGER NOT NULL DEFAULT 0, work INTEGER NOT NULL DEFAULT 0,
 report TEXT);
CREATE INDEX IF NOT EXISTS project_check_due ON project_check_jobs(state,due);
CREATE INDEX IF NOT EXISTS project_check_owner ON project_check_jobs(owner);
CREATE UNIQUE INDEX IF NOT EXISTS project_check_pending ON project_check_jobs(owner,version,hash)
 WHERE state IN ('queued','checking','deferred');
CREATE TRIGGER IF NOT EXISTS project_check_forget AFTER DELETE ON conversations BEGIN
 DELETE FROM project_check_jobs WHERE owner=old.id AND pid=0 AND work=0;
 UPDATE project_check_jobs SET owner='',version='',hash='',state='cancelled',lease='',report=NULL WHERE owner=old.id;
END;
CREATE TRIGGER IF NOT EXISTS project_check_unlink AFTER UPDATE OF data ON conversations BEGIN
 DELETE FROM project_check_jobs WHERE owner=new.id AND pid=0 AND work=0 AND NOT EXISTS(
  SELECT 1 FROM json_each(new.data,'$.versions') v WHERE json_extract(v.value,'$.id')=project_check_jobs.version);
 UPDATE project_check_jobs SET owner='',version='',hash='',state='cancelled',lease='',report=NULL WHERE owner=new.id AND NOT EXISTS(
  SELECT 1 FROM json_each(new.data,'$.versions') v WHERE json_extract(v.value,'$.id')=project_check_jobs.version);
END;
";

struct Review {
    home: PathBuf,
    owner: String,
    version: String,
    hash: String,
    output: Option<reports::Plan>,
    at: Instant,
}
static REVIEWS: OnceLock<Mutex<HashMap<String, Review>>> = OnceLock::new();
fn reviews() -> &'static Mutex<HashMap<String, Review>> {
    REVIEWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn service(db: &Connection) -> Result<(bool, bool)> {
    Ok(db
        .query_row(
            "SELECT enabled,paused FROM watch_service WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| FAILED)?
        .unwrap_or((false, false)))
}

pub(super) fn counts(db: &Connection) -> Result<(i64, i64)> {
    db.query_row("SELECT count(*),coalesce(sum(state IN ('queued','checking','deferred') OR EXISTS(SELECT 1 FROM project_check_outputs o WHERE o.job=project_check_jobs.job AND o.state IN ('awaiting_check','queued','rendering','deferred'))),0) FROM project_check_jobs WHERE owner!=''", [], |r| Ok((r.get(0)?,r.get(1)?)))
        .map_err(|_| FAILED)
}

const PENDING:&str="(state IN ('queued','checking','deferred') OR EXISTS(SELECT 1 FROM project_check_outputs o WHERE o.job=project_check_jobs.job AND o.state IN ('awaiting_check','queued','rendering','deferred')))";

fn status_page(db: &Connection, owner: &str, before: Option<&str>) -> Reply {
    let (enabled, paused) = service(db)?;
    let row = |r: &rusqlite::Row<'_>| {
        let raw: Option<String> = r.get(7)?;
        Ok(
            json!({"job":r.get::<_,String>(0)?,"version":r.get::<_,String>(1)?,"hash":r.get::<_,String>(2)?,
         "created":r.get::<_,i64>(3)?,"finished":r.get::<_,i64>(4)?,"state":r.get::<_,String>(5)?,"reason":r.get::<_,String>(6)?,
         "report":raw.and_then(|s|serde_json::from_str::<Value>(&s).ok())}),
        )
    };
    let select="SELECT job,version,hash,created,finished,state,reason,report FROM project_check_jobs WHERE owner=?1";
    let mut jobs = Vec::new();
    if before.is_none() {
        let mut stmt = db
            .prepare(&format!(
                "{select} AND {PENDING} ORDER BY created DESC,rowid DESC LIMIT 32"
            ))
            .map_err(|_| FAILED)?;
        jobs = stmt
            .query_map([owner], row)
            .map_err(|_| FAILED)?
            .collect::<std::result::Result<Vec<Value>, _>>()
            .map_err(|_| FAILED)?;
    }
    let (created, index) = if let Some(job) = before {
        db.query_row(
            "SELECT created,rowid FROM project_check_jobs WHERE owner=?1 AND job=?2",
            params![owner, job],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(|_| DENIED)?
    } else {
        (i64::MAX, i64::MAX)
    };
    let mut stmt=db.prepare(&format!("{select} AND NOT {PENDING} AND (created<?2 OR (created=?2 AND rowid<?3)) ORDER BY created DESC,rowid DESC LIMIT 25")).map_err(|_|FAILED)?;
    let mut terminal = stmt
        .query_map(params![owner, created, index], row)
        .map_err(|_| FAILED)?
        .collect::<std::result::Result<Vec<Value>, _>>()
        .map_err(|_| FAILED)?;
    let more = if terminal.len() > 24 {
        terminal.pop();
        terminal
            .last()
            .and_then(|v| v["job"].as_str())
            .map(str::to_owned)
    } else {
        None
    };
    jobs.extend(terminal);
    for job in &mut jobs {
        if let Some(output) = reports::details(db, job["job"].as_str().ok_or(FAILED)?)? {
            job["output"] = output;
        }
    }
    Ok(json!({"enabled":enabled,"paused":paused,"jobs":jobs,"more":more}))
}
fn status(db: &Connection, owner: &str) -> Reply {
    status_page(db, owner, None)
}

pub(in crate::studio) fn handle(home: &Path, q: &Value) -> Reply {
    let owner = key(&q["owner"])?;
    let action = q["action"].as_str().ok_or(DENIED)?;
    let keys: &[&str] = match action {
        "status" => &["op", "owner", "action"],
        "preview" => &["op", "owner", "action", "version", "hash"],
        "queue" => &["op", "owner", "action", "version", "hash", "ticket"],
        "cancel" | "resume_report" | "reveal_report" | "older" => &["op", "owner", "action", "job"],
        _ => return Err(DENIED),
    };
    let output = if matches!(action, "preview" | "queue") {
        reports::Plan::from_request(q)?
    } else {
        None
    };
    if q.as_object().is_none_or(|o| {
        o.len() != keys.len() + if output.is_some() { 2 } else { 0 }
            || o.keys().any(|k| {
                !keys.contains(&k.as_str())
                    && !(output.is_some() && matches!(k.as_str(), "format" | "language"))
            })
    }) {
        return Err(DENIED);
    }
    let mut db = database(home)?;
    match action {
        "status" => {
            reap(&db)?;
            status(&db, owner)
        }
        "older" => status_page(&db, owner, Some(key(&q["job"])?)),
        "cancel" => {
            let job = key(&q["job"])?;
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|_| FAILED)?;
            if tx.execute("UPDATE project_check_jobs SET state='cancelled',finished=unixepoch(),lease='',reason='',report=NULL WHERE owner=?1 AND job=?2 AND state IN ('queued','checking','deferred')",params![owner,job]).map_err(|_|FAILED)?==1 {reports::cancel_pending(&tx,job)?;}else{reports::cancel(home,&tx,owner,job)?;}
            tx.commit().map_err(|_| FAILED)?;
            // The live parent also observes revocation and waits for its child.
            reap(&db)?;
            status(&db, owner)
        }
        "resume_report" => {
            let job = key(&q["job"])?;
            reap(&db)?;
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|_| FAILED)?;
            reports::resume(home, &tx, owner, job)?;
            tx.commit().map_err(|_| FAILED)?;
            status(&db, owner)
        }
        "reveal_report" => reports::reveal(home, &db, owner, key(&q["job"])?),
        _ => {
            let version = key(&q["version"])?;
            let hash = q["hash"].as_str().ok_or(DENIED)?;
            if action == "preview" {
                let files = patch::checked_snapshot(home, owner, version, &q["hash"], true)?;
                let ticket = tree::nonce();
                let mut list = reviews().lock().map_err(|_| FAILED)?;
                list.retain(|_, review| {
                    review.at.elapsed() < Duration::from_secs(180)
                        && !(review.home == home
                            && review.owner == owner
                            && review.version == version)
                });
                if list.len() >= 32 {
                    return Err(FAILED);
                }
                list.insert(
                    ticket.clone(),
                    Review {
                        home: home.to_path_buf(),
                        owner: owner.into(),
                        version: version.into(),
                        hash: hash.into(),
                        output: output.clone(),
                        at: Instant::now(),
                    },
                );
                let (enabled, paused) = service(&db)?;
                let mut preview = json!({"ticket":ticket,"owner":owner,"version":version,"hash":hash,"files":files.len(),"enabled":enabled,"paused":paused});
                if let Some(plan) = output {
                    preview["format"] = json!("pdf");
                    preview["language"] = json!(plan.locale);
                }
                return Ok(preview);
            }
            let ticket = key(&q["ticket"])?;
            let review = reviews()
                .lock()
                .map_err(|_| FAILED)?
                .remove(ticket)
                .ok_or(DENIED)?;
            if review.home != home
                || review.owner != owner
                || review.version != version
                || review.hash != hash
                || review.output != output
                || review.at.elapsed() >= Duration::from_secs(180)
            {
                return Err(DENIED);
            }
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|_| FAILED)?;
            patch::checked_snapshot(home, owner, version, &q["hash"], true)?;
            if !service(&tx)?.0
                || counts(&tx)?.1 >= 32
                || reports::busy_scope(&tx, owner, version, hash)?
            {
                return Err(DENIED);
            }
            let job = tree::nonce();
            tx.execute(
                "INSERT INTO project_check_jobs(job,owner,version,hash) VALUES(?1,?2,?3,?4)",
                params![job, owner, version, hash],
            )
            .map_err(|_| DENIED)?;
            if let Some(plan) = output {
                reports::enroll(&tx, &job, owner, version, hash, &plan)?;
            }
            tx.execute("DELETE FROM project_check_jobs WHERE owner=?1 AND state NOT IN ('queued','checking','deferred') AND pid=0 AND work=0 AND NOT EXISTS(SELECT 1 FROM project_check_outputs o WHERE o.job=project_check_jobs.job AND (o.state IN ('awaiting_check','queued','rendering','deferred') OR o.pid>0 OR o.work=1 OR project_check_jobs.report IS NOT NULL)) AND job NOT IN(SELECT job FROM project_check_jobs WHERE owner=?1 ORDER BY created DESC,rowid DESC LIMIT 24)",[owner]).map_err(|_|FAILED)?;
            tx.commit().map_err(|_| FAILED)?;
            status(&db, owner)
        }
    }
}

// The worker records its child's immutable OS start identity. A stale lease
// can reap an abandoned sandbox process without signaling a reused PID.
pub(super) fn identity(pid: u32) -> Option<i64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the kernel writes exactly the declared proc_bsdinfo structure.
    let info = unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        ) != size
        {
            return None;
        }
        info.assume_init()
    };
    if info.pbi_pid != pid || info.pbi_uid != unsafe { libc::geteuid() } {
        return None;
    }
    i64::try_from(
        info.pbi_start_tvsec
            .checked_mul(1_000_000)?
            .checked_add(info.pbi_start_tvusec)?,
    )
    .ok()
}

fn reap_revoked(db: &Connection) -> Result<()> {
    let mut query=db.prepare("SELECT job,pid,identity FROM project_check_jobs WHERE pid>0 AND (state!='checking' OR due<=unixepoch())").map_err(|_|FAILED)?;
    let children: Vec<(String, u32, i64)> = query
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|_| FAILED)?
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| FAILED)?;
    drop(query);
    for (job, pid, born) in children {
        if born > 0 && identity(pid) == Some(born) {
            // SAFETY: positive PID of this recorded sandbox child, validated
            // against its owner and OS start identity immediately above.
            if unsafe { libc::kill(pid as i32, libc::SIGKILL) } != 0 && identity(pid) == Some(born)
            {
                return Err(FAILED);
            }
        }
        db.execute("UPDATE project_check_jobs SET pid=0,identity=0 WHERE job=?1 AND pid=?2 AND identity=?3",params![job,pid,born]).map_err(|_|FAILED)?;
    }
    db.execute(
        "DELETE FROM project_check_jobs WHERE owner='' AND pid=0 AND work=0",
        [],
    )
    .map_err(|_| FAILED)?;
    Ok(())
}

pub(super) fn release(db: &Connection) -> Result<()> {
    db.execute("UPDATE project_check_jobs SET state='queued',reason='',lease='',due=0 WHERE state='checking'",[]).map_err(|_|FAILED)?;
    reports::release(db)
}

fn workspace(job: &str) -> Result<PathBuf> {
    if job.len() != 32 || !job.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(FAILED);
    }
    Ok(Path::new("/private/tmp").join(format!(".souldex-project-check-{job}")))
}

fn cleanup_work(db: &Connection, job: &str) -> Result<()> {
    let path = workspace(job)?;
    match path.symlink_metadata() {
        Ok(_) => {
            // Require our private, non-symlink directory before removing it.
            tree::dir(&path)?;
            fs::remove_dir_all(&path).map_err(|_| FAILED)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err(FAILED),
    }
    db.execute("UPDATE project_check_jobs SET work=0 WHERE job=?1", [job])
        .map_err(|_| FAILED)?;
    Ok(())
}

fn worker_lock(home: &Path) -> Result<Option<fs::File>> {
    let path = home.join(".project-check-worker");
    crate::studio::directory(&path)?;
    let lock = tree::dir(&path)?;
    // SAFETY: the private directory descriptor holds the lock until drop.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Ok(None);
    }
    Ok(Some(lock))
}

fn cleanup_revoked_work(db: &Connection) -> Result<()> {
    let mut query=db.prepare("SELECT job FROM project_check_jobs WHERE work=1 AND (state!='checking' OR due<=unixepoch())").map_err(|_|FAILED)?;
    let rows: Vec<String> = query
        .query_map([], |r| r.get(0))
        .map_err(|_| FAILED)?
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| FAILED)?;
    drop(query);
    for job in rows {
        cleanup_work(db, &job)?;
    }
    db.execute(
        "DELETE FROM project_check_jobs WHERE owner='' AND pid=0 AND work=0",
        [],
    )
    .map_err(|_| FAILED)?;
    Ok(())
}

pub(super) fn reap(db: &Connection) -> Result<()> {
    reap_revoked(db)?;
    reports::reap_children(db)?;
    if let Some(home) = db.path().and_then(|p| Path::new(p).parent()) {
        if let Some(_lock) = worker_lock(home)? {
            cleanup_revoked_work(db)?;
            reports::cleanup_revoked(home, db)?;
        }
    }
    Ok(())
}

pub(super) fn preferred(db: &Connection) -> Result<bool> {
    if reports::preferred(db)? {
        return Ok(true);
    }
    db.query_row("SELECT EXISTS(SELECT 1 FROM project_check_jobs WHERE (pid>0 OR work=1) AND (state!='checking' OR due<=unixepoch())) OR EXISTS(
       SELECT 1 FROM project_check_jobs p,watch_service s WHERE s.id=1 AND s.enabled AND NOT s.paused
       AND p.state IN ('queued','checking','deferred') AND p.due<=unixepoch()
       AND p.due<=coalesce((SELECT min(due) FROM watch_jobs),unixepoch()))",[],|r|r.get(0)).map_err(|_|FAILED)
}

struct Control<'a> {
    db: Connection,
    job: &'a str,
    lease: &'a str,
    epoch: i64,
    stop: &'a AtomicBool,
    scratch: &'a Path,
}
fn active(db: &Connection, job: &str, lease: &str, epoch: i64) -> bool {
    db.query_row("SELECT 1 FROM project_check_jobs j JOIN conversations c ON c.id=j.owner,watch_service s
      WHERE j.job=?1 AND j.lease=?2 AND j.state='checking' AND s.id=1 AND s.enabled AND NOT paused AND s.epoch=?3",params![job,lease,epoch],|_|Ok(())).is_ok()
}
impl checks::CheckControl for Control<'_> {
    fn scratch_base(&self) -> &Path {
        self.scratch
    }
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
    fn started(&self, pid: u32) -> Result<()> {
        let born = identity(pid).ok_or(FAILED)?;
        if self.stopped() || !active(&self.db, self.job, self.lease, self.epoch) {
            return Err("check_stopped");
        }
        if self.db.execute("UPDATE project_check_jobs SET pid=?1,identity=?2 WHERE job=?3 AND state='checking' AND lease=?4 AND EXISTS(SELECT 1 FROM watch_service WHERE id=1 AND enabled AND NOT paused AND epoch=?5)",params![pid,born,self.job,self.lease,self.epoch]).map_err(|_|FAILED)?!=1 {return Err("check_stopped");}
        Ok(())
    }
    fn finished(&self, pid: u32) {
        let _ = self.db.execute(
            "UPDATE project_check_jobs SET pid=0,identity=0 WHERE job=?1 AND pid=?2",
            params![self.job, pid],
        );
    }
}

pub(super) fn tick(
    home: &Path,
    db: &mut Connection,
    budget: impl Fn(&Path) -> &'static str,
) -> Result<()> {
    // A private cross-process lock prevents overlapping login helper ticks.
    let Some(_lock) = worker_lock(home)? else {
        return Ok(());
    };
    reap_revoked(db)?;
    cleanup_revoked_work(db)?;
    reports::reap_children(db)?;
    reports::cleanup_revoked(home, db)?;
    if reports::tick_if_due(home, db, &budget)? {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let row:Option<(String,String,String,String,i64)>=tx.query_row("SELECT p.job,p.owner,p.version,p.hash,s.epoch FROM project_check_jobs p,watch_service s WHERE s.id=1 AND s.enabled AND NOT s.paused AND p.due<=unixepoch() AND p.state IN ('queued','checking','deferred') AND p.pid=0 ORDER BY p.due,p.created,p.job LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|_|FAILED)?;
    let Some((job, owner, version, hash, epoch)) = row else {
        return Ok(());
    };
    let lease = tree::nonce();
    tx.execute("UPDATE project_check_jobs SET state='checking',reason='',lease=?1,due=unixepoch()+90 WHERE job=?2",params![lease,job]).map_err(|_|FAILED)?;
    tx.commit().map_err(|_| FAILED)?;
    let mut reason = budget(home);
    if reason == "ready" && !idle(home) {
        reason = "busy";
    }
    let mut result = Value::Null;
    if reason == "ready" {
        match patch::checked_snapshot(home, &owner, &version, &json!(hash), false) {
            Ok(files) => {
                let scratch = workspace(&job)?;
                if db.execute("UPDATE project_check_jobs SET work=1 WHERE job=?1 AND state='checking' AND lease=?2",params![job,lease]).map_err(|_|FAILED)?!=1 {return Ok(());}
                let stop = AtomicBool::new(false);
                let checked = std::thread::scope(|scope| {
                    let task = scope.spawn(|| {
                        crate::studio::directory(&scratch)?;
                        let control = Control {
                            db: database(home)?,
                            job: &job,
                            lease: &lease,
                            epoch,
                            stop: &stop,
                            scratch: &scratch,
                        };
                        checks::background(&files, &control)
                    });
                    let start = Instant::now();
                    let mut last_budget = start;
                    while !task.is_finished() {
                        std::thread::park_timeout(Duration::from_millis(100));
                        if task.is_finished() {
                            break;
                        }
                        reason = if !active(db, &job, &lease, epoch) {
                            "paused"
                        } else if !idle(home) {
                            "busy"
                        } else if start.elapsed() >= Duration::from_secs(42) {
                            "timeout"
                        } else if last_budget.elapsed() >= Duration::from_secs(3) {
                            last_budget = Instant::now();
                            budget(home)
                        } else {
                            "ready"
                        };
                        if reason != "ready" {
                            stop.store(true, Ordering::Release);
                            break;
                        }
                    }
                    task.join().unwrap_or(Err(FAILED))
                });
                cleanup_work(db, &job)?;
                if reason == "ready" {
                    if !active(db, &job, &lease, epoch) {
                        reason = "paused";
                    } else if patch::checked_snapshot(home, &owner, &version, &json!(hash), false)
                        .is_err()
                    {
                        reason = "stale";
                    } else {
                        match checked {
                            Ok(mut report) => {
                                if let Some(o) = report.as_object_mut() {
                                    o.remove("contracts");
                                }
                                result = report;
                            }
                            Err("studio_busy") => reason = "busy",
                            Err(code) => {
                                result = json!({"ok":false,"kind":"none","syntax":0,"tests":0,"errors":[code]})
                            }
                        }
                    }
                }
            }
            Err(_) => reason = "stale",
        }
    }
    let state = match reason {
        "ready" if result["ok"] == true => "passed",
        "ready" => "failed",
        "stale" | "timeout" => "failed",
        _ => "deferred",
    };
    let terminal = matches!(state, "passed" | "failed");
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let updated=tx.execute("UPDATE project_check_jobs SET state=?1,reason=?2,report=?3,lease='',pid=0,identity=0,due=unixepoch()+60,finished=CASE WHEN ?4 THEN unixepoch() ELSE 0 END WHERE job=?5 AND state='checking' AND lease=?6 AND EXISTS(SELECT 1 FROM watch_service WHERE id=1 AND enabled AND NOT paused AND epoch=?7)",
      params![state,if reason=="ready"{""}else{reason},if result.is_null(){None}else{Some(result.to_string())},terminal,job,lease,epoch]).map_err(|_|FAILED)?;
    if updated == 1 && terminal {
        reports::check_finished(&tx, &job, !result.is_null(), reason)?;
    }
    tx.commit().map_err(|_| FAILED)?;
    reap_revoked(db)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::{journal, project};
    use std::io::{BufRead, Read, Write};

    fn fixture(home: &Path, files: Value) -> (String, String, String) {
        let owner = tree::nonce();
        let version = tree::nonce();
        let hash = tree::digest(&tree::files(&files).unwrap())
            .map(|b| format!("{b:02x}"))
            .concat();
        project(
            home,
            &json!({"op":"commit","id":owner,"version":version,"files":files}),
        )
        .unwrap();
        journal(home,&json!({"op":"save","id":owner,"rev":0,"chat":{"id":owner,"title":"Fixture","messages":[],"selected":version,"versions":[{"id":version,"owner":owner,"hash":hash,"files":files}]}})).unwrap();
        (owner, version, hash)
    }
    fn request(home: &Path, owner: &str, version: &str, hash: &str) -> Value {
        let preview=handle(home,&json!({"op":"project_jobs","action":"preview","owner":owner,"version":version,"hash":hash})).unwrap();
        json!({"op":"project_jobs","action":"queue","owner":owner,"version":version,"hash":hash,"ticket":preview["ticket"]})
    }
    #[test]
    fn durable_checks_are_reviewed_scoped_deferred_and_cancelled() {
        let _serial = crate::studio::tests::ISOLATION_TEST.lock().unwrap();
        let scratch = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let home = &scratch.0;
        let files = json!({"math.py":"def double(n): return n*2\n","test_math.py":"from unittest import TestCase\nfrom math import double\nclass Check(TestCase):\n def test_double(self): self.assertEqual(double(4),8)\n"});
        // Avoid the stdlib module of the same name.
        let files = json!({"arith.py":files["math.py"],"test_arith.py":files["test_math.py"].as_str().unwrap().replace("from math import","from arith import")});
        let (owner, version, hash) = fixture(home, files.clone());
        assert!(handle(home, &request(home, &owner, &version, &hash)).is_err());
        let mut db = database(home).unwrap();
        super::super::configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        let queued = request(home, &owner, &version, &hash);
        let job = handle(home, &queued).unwrap()["jobs"][0]["job"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(handle(home, &queued).is_err());
        assert!(handle(home, &request(home, &owner, &version, &hash)).is_err());
        assert!(handle(home,&json!({"op":"project_jobs","action":"preview","owner":tree::nonce(),"version":version,"hash":hash})).is_err());
        assert!(preferred(&db).unwrap());
        tick(home, &mut db, |_| "memory").unwrap();
        let deferred = status(&db, &owner).unwrap();
        assert_eq!(deferred["jobs"][0]["state"], "deferred");
        assert!(deferred["jobs"][0]["report"].is_null());
        drop(db);
        // A later helper opens the same durable journal and exact source.
        let mut db = database(home).unwrap();
        db.execute("UPDATE project_check_jobs SET due=0", [])
            .unwrap();
        tick(home, &mut db, |_| "ready").unwrap();
        let result = status(&db, &owner).unwrap();
        assert_eq!(result["jobs"][0]["job"], job);
        assert_eq!(result["jobs"][0]["state"], "passed", "{result}");
        assert_eq!(result["jobs"][0]["report"]["pythonTests"]["passed"], 1);
        assert_eq!(
            patch::checked_snapshot(home, &owner, &version, &json!(hash), false).unwrap(),
            tree::files(&files).unwrap()
        );
        let bad = json!({"test_bad.cjs":"const test=require('node:test');const assert=require('node:assert/strict');test('bad',()=>assert.equal(1,2));"});
        let (bad_owner, bad_version, bad_hash) = fixture(home, bad);
        let second = handle(home, &request(home, &bad_owner, &bad_version, &bad_hash)).unwrap();
        let bad_job = second["jobs"][0]["job"].as_str().unwrap();
        assert!(handle(
            home,
            &json!({"op":"project_jobs","action":"cancel","owner":owner,"job":bad_job})
        )
        .is_err());
        tick(home, &mut db, |_| "ready").unwrap();
        let bad_result = status(&db, &bad_owner).unwrap();
        assert_eq!(bad_result["jobs"][0]["state"], "failed", "{bad_result}");
        assert_eq!(bad_result["jobs"][0]["report"]["ok"], false);
        let pending = handle(home, &request(home, &owner, &version, &hash)).unwrap();
        let pending_job = pending["jobs"][0]["job"].as_str().unwrap();
        handle(
            home,
            &json!({"op":"project_jobs","action":"cancel","owner":owner,"job":pending_job}),
        )
        .unwrap();
        assert_eq!(
            status(&db, &owner).unwrap()["jobs"][0]["state"],
            "cancelled"
        );
        assert!(!preferred(&db).unwrap());
        let tampered = handle(home, &request(home, &owner, &version, &hash)).unwrap();
        assert_eq!(tampered["jobs"][0]["state"], "queued");
        std::fs::write(
            home.join("projects")
                .join(&owner)
                .join(&version)
                .join("arith.py"),
            "def double(n): return 0\n",
        )
        .unwrap();
        tick(home, &mut db, |_| "ready").unwrap();
        let stale = status(&db, &owner).unwrap();
        assert_eq!(stale["jobs"][0]["reason"], "stale", "{stale}");
        assert!(stale["jobs"][0]["report"].is_null());
    }
    #[test]
    #[ignore = "Opt-in separate-process renderer and native background worker fixture"]
    fn offline_project_jobs_bridge() {
        let home = PathBuf::from(std::env::var("SOULDEX_PROJECT_JOB_TEST_HOME").unwrap());
        assert_eq!(home.parent(), Some(Path::new("/private/tmp")));
        assert!(home
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("souldex-project-jobs-"));
        assert_eq!(home.canonicalize().unwrap(), home);
        let mut input = std::io::stdin().lock();
        let mut line = Vec::new();
        loop {
            line.clear();
            if (&mut input)
                .take(20 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut line)
                .unwrap()
                == 0
            {
                break;
            }
            assert!(line.len() <= 20 * 1024 * 1024 && line.last() == Some(&b'\n'));
            let q: Value = serde_json::from_slice(&line).unwrap();
            let result = match q["op"].as_str() {
                Some("commit" | "verify") => project(&home, &q),
                Some("save" | "list" | "delete") => journal(&home, &q),
                Some("project_jobs") => handle(&home, &q),
                Some("permissions") => crate::studio::execution::handle(&q),
                Some("watch") => {
                    let mut db = database(&home).unwrap();
                    super::super::configure(&mut db, &q, |_| Ok(()))
                        .and_then(|_| super::super::summary(&db, q["owner"].as_str()))
                }
                Some("fixture_tick") => {
                    let mut db = database(&home).unwrap();
                    if q["crashReport"] == true {
                        reports::CRASH_AFTER_PUBLISH.store(true, Ordering::Release);
                    }
                    if q["holdReport"] == true {
                        reports::HOLD_BEFORE_PUBLISH.store(true, Ordering::Release);
                    }
                    let state = if q["budget"] == "memory" {
                        "memory"
                    } else {
                        "ready"
                    };
                    super::super::tick_due(&home, &mut db, |_| state).map(|_| json!(true))
                }
                Some("fixture_expire") => {
                    let db = database(&home).unwrap();
                    db.execute("UPDATE project_check_jobs SET due=0 WHERE state IN ('checking','deferred','queued')",[]).unwrap();
                    db.execute("UPDATE project_check_outputs SET due=0 WHERE state IN ('rendering','deferred','queued')",[]).unwrap();
                    Ok(json!(true))
                }
                Some("fixture_report_file") => reports::fixture_report_file(
                    &home,
                    &database(&home).unwrap(),
                    key(&q["owner"]).unwrap(),
                    key(&q["job"]).unwrap(),
                ),
                Some("fixture_output_worker") => {
                    let db = database(&home).unwrap();
                    db.query_row("SELECT state,pid,work FROM project_check_outputs WHERE job=?1",[key(&q["job"]).unwrap()],|r|Ok(json!({"state":r.get::<_,String>(0)?,"pid":r.get::<_,i64>(1)?,"work":r.get::<_,bool>(2)?}))).map_err(|_|FAILED)
                }
                Some("fixture_history") => {
                    let db = database(&home).unwrap();
                    let job = key(&q["job"]).unwrap();
                    for i in 1..=30 {
                        db.execute("INSERT INTO project_check_jobs(job,owner,version,hash,created,finished,state,report) SELECT ?1,owner,version,hash,unixepoch()+?2,unixepoch(),'passed',report FROM project_check_jobs WHERE job=?3",params![tree::nonce(),i,job]).unwrap();
                    }
                    Ok(json!(true))
                }
                Some("fixture_child") => {
                    let db = database(&home).unwrap();
                    let row:Option<(u32,i64)>=db.query_row("SELECT pid,identity FROM project_check_jobs WHERE state='checking' AND pid>0 LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?))).optional().unwrap();
                    Ok(json!(row.map(|(pid,born)|json!({"pid":pid,"identity":born,"alive":identity(pid)==Some(born)}))))
                }
                Some("fixture_alive") => {
                    let pid = q["pid"].as_u64().unwrap() as u32;
                    Ok(json!(identity(pid) == q["identity"].as_i64()))
                }
                _ => panic!("Unsupported background fixture operation"),
            };
            let response = match result {
                Ok(reply) => json!({"reply":reply}),
                Err(error) => json!({"error":error}),
            };
            println!("\nPROJECT_JOBS_RESULT={response}");
            std::io::stdout().flush().unwrap();
        }
    }
}
