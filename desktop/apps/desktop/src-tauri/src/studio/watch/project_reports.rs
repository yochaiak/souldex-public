//! A reviewed local PDF stage follows a durable project check. The saved
//! native check receipt is its only content authority.
use super::{idle, params, Connection, Reply, Result, Value, DENIED, FAILED};
use crate::studio::{checks, database, documents, patch, tree};
use rusqlite::OptionalExtension;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub(in crate::studio) const SCHEMA:&str="
CREATE TABLE IF NOT EXISTS project_check_outputs(
 job TEXT PRIMARY KEY,owner TEXT NOT NULL,version TEXT NOT NULL,hash TEXT NOT NULL,doc TEXT NOT NULL,
 locale TEXT NOT NULL,title TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'awaiting_check',reason TEXT NOT NULL DEFAULT '',
 due INTEGER NOT NULL DEFAULT 0,finished INTEGER NOT NULL DEFAULT 0,lease TEXT NOT NULL DEFAULT '',
 pid INTEGER NOT NULL DEFAULT 0,identity INTEGER NOT NULL DEFAULT 0,work INTEGER NOT NULL DEFAULT 0,
 binding TEXT NOT NULL DEFAULT '',receipt TEXT);
CREATE INDEX IF NOT EXISTS project_output_due ON project_check_outputs(state,due);
CREATE TRIGGER IF NOT EXISTS project_output_drop AFTER DELETE ON project_check_jobs BEGIN
 DELETE FROM project_check_outputs WHERE job=old.job AND pid=0 AND work=0;
 UPDATE project_check_outputs SET state='cancelled',lease='',receipt=NULL,binding='' WHERE job=old.job;
END;
CREATE TRIGGER IF NOT EXISTS project_output_forget AFTER UPDATE OF owner ON project_check_jobs WHEN new.owner='' BEGIN
 UPDATE project_check_outputs SET state='cancelled',lease='',receipt=NULL,binding='' WHERE job=new.job;
END;
";
const ACTIVE: &str = "('awaiting_check','queued','rendering','deferred')";

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Plan {
    pub locale: String,
}
impl Plan {
    pub(super) fn from_request(q: &Value) -> Result<Option<Self>> {
        if q.get("format").is_none() && q.get("language").is_none() {
            return Ok(None);
        }
        if q["format"] != "pdf" {
            return Err(DENIED);
        }
        let locale = q["language"]
            .as_str()
            .filter(|s| matches!(*s, "en" | "he"))
            .ok_or(DENIED)?;
        Ok(Some(Self {
            locale: locale.into(),
        }))
    }
}

fn safe(s: &str) -> String {
    s.chars()
        .filter(|c| {
            (!c.is_control() || matches!(c, '\n' | '\r' | '\t'))
                && !matches!(c, '\u{fffe}' | '\u{ffff}')
        })
        .collect()
}
pub(super) fn enroll(
    db: &Connection,
    job: &str,
    owner: &str,
    version: &str,
    hash: &str,
    plan: &Plan,
) -> Result<()> {
    let title:Option<String>=db.query_row("SELECT json_extract(v.value,'$.title') FROM conversations c,json_each(c.data,'$.versions') v WHERE c.id=?1 AND json_extract(v.value,'$.id')=?2",params![owner,version],|r|r.get(0)).optional().map_err(|_|FAILED)?.flatten();
    let title: String = safe(title.as_deref().unwrap_or("Private project"))
        .chars()
        .take(160)
        .collect();
    db.execute("INSERT INTO project_check_outputs(job,owner,version,hash,doc,locale,title) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![job,owner,version,hash,tree::nonce(),plan.locale,title]).map_err(|_|FAILED)?;
    Ok(())
}
pub(super) fn details(db: &Connection, job: &str) -> Result<Option<Value>> {
    db.query_row("SELECT doc,locale,state,reason,finished,receipt FROM project_check_outputs WHERE job=?1",[job],|r|{
        let receipt:Option<String>=r.get(5)?;
        Ok(json!({"format":"pdf","document":r.get::<_,String>(0)?,"language":r.get::<_,String>(1)?,"state":r.get::<_,String>(2)?,"reason":r.get::<_,String>(3)?,"finished":r.get::<_,i64>(4)?,"receipt":receipt.and_then(|s|serde_json::from_str::<Value>(&s).ok())}))
    }).optional().map_err(|_|FAILED)
}
pub(super) fn busy_scope(db: &Connection, owner: &str, version: &str, hash: &str) -> Result<bool> {
    db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM project_check_outputs WHERE owner=?1 AND version=?2 AND hash=?3 AND state IN {ACTIVE})"),params![owner,version,hash],|r|r.get(0)).map_err(|_|FAILED)
}
pub(super) fn check_finished(
    db: &Connection,
    job: &str,
    has_report: bool,
    reason: &str,
) -> Result<()> {
    db.execute("UPDATE project_check_outputs SET state=?2,reason=?3,due=unixepoch() WHERE job=?1 AND state='awaiting_check'",params![job,if has_report{"queued"}else{"blocked"},if has_report{""}else{reason}]).map_err(|_|FAILED)?;
    Ok(())
}
pub(super) fn cancel_pending(db: &Connection, job: &str) -> Result<()> {
    db.execute("UPDATE project_check_outputs SET state='cancelled',lease='',finished=unixepoch(),reason='' WHERE job=?1 AND state='awaiting_check'",[job]).map_err(|_|FAILED)?;
    Ok(())
}
pub(super) fn release(db: &Connection) -> Result<()> {
    db.execute("UPDATE project_check_outputs SET state='queued',lease='',reason='',due=0 WHERE state='rendering'",[]).map_err(|_|FAILED)?;
    Ok(())
}

#[derive(Clone)]
struct Output {
    job: String,
    owner: String,
    version: String,
    hash: String,
    doc: String,
    locale: String,
    title: String,
    state: String,
    binding: String,
    receipt: Option<String>,
    check: String,
    checked: String,
    epoch: i64,
}
const SELECT:&str="SELECT o.job,o.owner,o.version,o.hash,o.doc,o.locale,o.title,o.state,o.binding,o.receipt,p.report,datetime(p.finished,'unixepoch'),s.epoch FROM project_check_outputs o JOIN project_check_jobs p USING(job),watch_service s WHERE s.id=1 AND p.owner=o.owner AND p.version=o.version AND p.hash=o.hash AND p.state IN ('passed','failed') AND p.report IS NOT NULL";
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Output> {
    Ok(Output {
        job: r.get(0)?,
        owner: r.get(1)?,
        version: r.get(2)?,
        hash: r.get(3)?,
        doc: r.get(4)?,
        locale: r.get(5)?,
        title: r.get(6)?,
        state: r.get(7)?,
        binding: r.get(8)?,
        receipt: r.get(9)?,
        check: r.get(10)?,
        checked: r.get(11)?,
        epoch: r.get(12)?,
    })
}
fn find(db: &Connection, owner: &str, job: &str) -> Result<Output> {
    db.query_row(
        &format!("{SELECT} AND o.owner=?1 AND o.job=?2"),
        params![owner, job],
        row,
    )
    .map_err(|_| DENIED)
}
fn heading(job: &Output) -> &'static str {
    if job.locale == "he" {
        "דוח בדיקות פרויקט"
    } else {
        "Project check report"
    }
}
fn payload(job: &Output) -> Result<(Vec<u8>, String)> {
    let check: Value = serde_json::from_str(&job.check).map_err(|_| FAILED)?;
    let ok = check["ok"].as_bool().ok_or(FAILED)?;
    let kind = check["kind"]
        .as_str()
        .filter(|s| matches!(*s, "tests" | "syntax" | "none"))
        .ok_or(FAILED)?;
    let syntax = check["syntax"].as_u64().ok_or(FAILED)?;
    let tests = check["tests"].as_u64().ok_or(FAILED)?;
    let he = job.locale == "he";
    let t = |en: &'static str, iw: &'static str| if he { iw } else { en };
    let paragraph = |text: String| json!({"kind":"paragraph","text":text});
    let mut blocks = vec![
        paragraph(format!("{} {}", t("Project", "פרויקט"), job.title)),
        paragraph(format!(
            "{} {}",
            t("Saved version", "גרסה שמורה"),
            job.version
        )),
        paragraph(format!(
            "{} {}",
            t("Source SHA-256", "טביעת מקור SHA-256"),
            job.hash
        )),
        paragraph(format!(
            "{} {} UTC",
            t("Check finished", "סיום הבדיקה"),
            job.checked
        )),
        json!({"kind":"heading","text":t("Check result","תוצאת הבדיקה")}),
        paragraph(
            t(
                if ok {
                    "Selected local checks passed"
                } else {
                    "Check failed or incomplete"
                },
                if ok {
                    "הבדיקות המקומיות שנבחרו עברו"
                } else {
                    "הבדיקה נכשלה או לא הושלמה"
                },
            )
            .into(),
        ),
        paragraph(format!("{} {}", t("Syntax checks", "בדיקות תחביר"), syntax)),
        paragraph(format!(
            "{} {}",
            t("Test files executed", "קובצי בדיקות שהורצו"),
            tests
        )),
        paragraph(
            t(
                match kind {
                    "tests" => "Scope: syntax and discovered local tests",
                    "syntax" => "Scope: syntax and supported type checking",
                    _ => "No supported check completed",
                },
                match kind {
                    "tests" => "היקף: תחביר ובדיקות מקומיות שהתגלו",
                    "syntax" => "היקף: תחביר ובדיקת טיפוסים נתמכת",
                    _ => "לא הושלמה בדיקה נתמכת",
                },
            )
            .into(),
        ),
    ];
    if let Some(ts) = check["typescript"].as_object() {
        let count = ts.get("files").and_then(Value::as_u64).ok_or(FAILED)?;
        let compiled = ts.get("compiled").and_then(Value::as_u64).ok_or(FAILED)?;
        let passed = ts.get("ok").and_then(Value::as_bool).ok_or(FAILED)?;
        blocks.push(paragraph(format!(
            "TypeScript · {} {} · {} {} · {}",
            count,
            t("checked files", "קבצים שנבדקו"),
            compiled,
            t("compiled for tests", "הודרו לבדיקות"),
            t(
                if passed { "passed" } else { "failed" },
                if passed { "עברה" } else { "נכשלה" }
            )
        )));
    }
    if let Some(py) = check["pythonTests"].as_object() {
        blocks.push(json!({"kind":"heading","text":"Python unittest"}));
        for (key, en, iw) in [
            ("discovered", "Discovered", "התגלו"),
            ("started", "Started", "הורצו"),
            ("passed", "Passed", "עברו"),
            ("skipped", "Skipped", "דולגו"),
            ("failures", "Failures", "כישלונות"),
            ("errors", "Errors", "שגיאות"),
            ("expectedFailures", "Expected failures", "כישלונות צפויים"),
            (
                "unexpectedSuccesses",
                "Unexpected successes",
                "הצלחות לא צפויות",
            ),
        ] {
            if let Some(n) = py.get(key).and_then(Value::as_u64) {
                blocks.push(paragraph(format!("{} {}", t(en, iw), n)));
            }
        }
    }
    let diagnostics = check["errors"].as_array().ok_or(FAILED)?;
    if !diagnostics.is_empty() {
        blocks.push(json!({"kind":"heading","text":t("Diagnostics","פרטי הבדיקות") }));
        for entry in diagnostics {
            let message = safe(entry.as_str().ok_or(FAILED)?);
            if !message.trim().is_empty() {
                blocks.push(json!({"kind":"code","text":message}));
            }
        }
    }
    let payload = documents::report_payload(heading(job), &blocks)?;
    let digest=format!("{:x}",Sha256::digest(serde_json::to_vec(&json!({"schema":"project-check-report/1","job":job.job,"owner":job.owner,"version":job.version,"source":job.hash,"doc":job.doc,"locale":job.locale,"checked":job.checked,"report":job.check,"payload":format!("{:x}",Sha256::digest(&payload))})).map_err(|_|FAILED)?));
    Ok((payload, digest))
}
fn valid_source(home: &Path, job: &Output) -> Result<()> {
    patch::checked_snapshot(home, &job.owner, &job.version, &json!(job.hash), false)
        .map(|_| ())
        .map_err(|_| "project_stale")
}
fn recovered(home: &Path, job: &Output, binding: &str) -> Result<Option<(Value, PathBuf)>> {
    documents::recover_report(
        &home.join("documents"),
        &job.owner,
        &job.doc,
        heading(job),
        binding,
    )
}
fn finish(db: &Connection, job: &str, receipt: &Value) -> Result<()> {
    db.execute("UPDATE project_check_outputs SET state='complete',receipt=?2,finished=unixepoch(),reason='',lease='' WHERE job=?1",params![job,receipt.to_string()]).map_err(|_|FAILED)?;
    Ok(())
}

pub(super) fn cancel(home: &Path, db: &Connection, owner: &str, id: &str) -> Result<()> {
    let job = find(db, owner, id)?;
    if !matches!(job.state.as_str(), "queued" | "rendering" | "deferred") {
        return Err(DENIED);
    }
    if !job.binding.is_empty() {
        if let Ok(Some((receipt, _))) = recovered(home, &job, &job.binding) {
            return finish(db, id, &receipt);
        }
    }
    db.execute("UPDATE project_check_outputs SET state='cancelled',finished=unixepoch(),reason='',lease='' WHERE job=?1",[id]).map_err(|_|FAILED)?;
    Ok(())
}
pub(super) fn resume(home: &Path, db: &Connection, owner: &str, id: &str) -> Result<()> {
    let job = find(db, owner, id)?;
    if !matches!(job.state.as_str(), "failed" | "cancelled" | "blocked") {
        return Err(DENIED);
    }
    valid_source(home, &job)?;
    if !job.binding.is_empty() {
        match recovered(home, &job, &job.binding) {
            Ok(Some((receipt, _))) => return finish(db, id, &receipt),
            Ok(None) => (),
            Err(_) => {
                // Retain an invalid or changed prior artifact. An explicit
                // resume can publish a fresh document from the same check.
                db.execute("UPDATE project_check_outputs SET doc=?2,binding='',receipt=NULL WHERE job=?1 AND pid=0 AND work=0",params![id,tree::nonce()]).map_err(|_|FAILED)?;
            }
        }
    }
    if db.execute("UPDATE project_check_outputs SET state='queued',finished=0,reason='',lease='',due=unixepoch() WHERE job=?1 AND pid=0 AND work=0 AND EXISTS(SELECT 1 FROM watch_service WHERE id=1 AND enabled)",[id]).map_err(|_|FAILED)?!=1{return Err(DENIED);}
    Ok(())
}
pub(super) fn reveal(home: &Path, db: &Connection, owner: &str, id: &str) -> Reply {
    let job = find(db, owner, id)?;
    if job.state != "complete" {
        return Err(DENIED);
    }
    let actual = recovered(home, &job, &job.binding);
    let expected: Option<Value> = job
        .receipt
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok());
    match actual {
        Ok(Some((receipt, path))) if Some(&receipt) == expected.as_ref() => {
            crate::studio::reveal(&path, true)?;
            Ok(receipt)
        }
        _ => {
            db.execute("UPDATE project_check_outputs SET state='failed',reason='artifact_changed' WHERE job=?1",[id]).map_err(|_|FAILED)?;
            Err("studio_document_changed")
        }
    }
}

fn workspace(job: &str) -> Result<PathBuf> {
    if job.len() != 32 || !job.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(FAILED);
    }
    Ok(Path::new("/private/tmp").join(format!(".souldex-project-report-{job}")))
}
fn cleanup_work(home: &Path, db: &Connection, job: &str, owner: &str, doc: &str) -> Result<()> {
    let path = workspace(job)?;
    match path.symlink_metadata() {
        Ok(_) => {
            tree::dir(&path)?;
            fs::remove_dir_all(&path).map_err(|_| FAILED)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err(FAILED),
    }
    documents::clear_report_stage(&home.join("documents"), owner, doc)?;
    db.execute(
        "UPDATE project_check_outputs SET work=0 WHERE job=?1",
        [job],
    )
    .map_err(|_| FAILED)?;
    Ok(())
}
pub(super) fn reap_children(db: &Connection) -> Result<()> {
    let mut stmt=db.prepare("SELECT job,pid,identity FROM project_check_outputs WHERE pid>0 AND (state!='rendering' OR due<=unixepoch())").map_err(|_|FAILED)?;
    let rows: Vec<(String, u32, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|_| FAILED)?
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| FAILED)?;
    drop(stmt);
    for (job, pid, born) in rows {
        let same = || super::project_jobs::identity(pid) == Some(born);
        if born > 0 && same() {
            // The document renderer starts its own process group. First let
            // Playwright close Chrome, then terminate the same recorded group.
            let group = unsafe { libc::getpgid(pid as i32) };
            if group == pid as i32 {
                unsafe {
                    libc::killpg(group, libc::SIGTERM);
                }
                for _ in 0..50 {
                    if !same() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                if same()
                    && unsafe { libc::killpg(group, libc::SIGKILL) } != 0
                    && unsafe { libc::getpgid(pid as i32) } == group
                    && same()
                {
                    return Err(FAILED);
                }
            } else if group > 0 && same() {
                return Err(FAILED);
            }
        }
        db.execute("UPDATE project_check_outputs SET pid=0,identity=0 WHERE job=?1 AND pid=?2 AND identity=?3",params![job,pid,born]).map_err(|_|FAILED)?;
    }
    Ok(())
}
pub(super) fn cleanup_revoked(home: &Path, db: &Connection) -> Result<()> {
    let mut stmt=db.prepare("SELECT job,owner,doc FROM project_check_outputs WHERE work=1 AND (state!='rendering' OR due<=unixepoch())").map_err(|_|FAILED)?;
    let rows: Vec<(String, String, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|_| FAILED)?
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| FAILED)?;
    drop(stmt);
    for (job, owner, doc) in rows {
        cleanup_work(home, db, &job, &owner, &doc)?;
    }
    db.execute("DELETE FROM project_check_outputs WHERE pid=0 AND work=0 AND NOT EXISTS(SELECT 1 FROM project_check_jobs WHERE job=project_check_outputs.job AND owner!='')",[]).map_err(|_|FAILED)?;
    Ok(())
}
pub(super) fn preferred(db: &Connection) -> Result<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM project_check_outputs WHERE (pid>0 OR work=1) AND (state!='rendering' OR due<=unixepoch())) OR EXISTS(SELECT 1 FROM project_check_outputs o,watch_service s WHERE s.id=1 AND s.enabled AND NOT s.paused AND o.state IN ('queued','rendering','deferred') AND o.due<=unixepoch() AND o.due<=coalesce((SELECT min(due) FROM watch_jobs),unixepoch()))",[],|r|r.get(0)).map_err(|_|FAILED)
}
fn active(db: &Connection, job: &Output, lease: &str) -> bool {
    db.query_row("SELECT 1 FROM project_check_outputs o JOIN project_check_jobs p USING(job) JOIN conversations c ON c.id=p.owner,watch_service s WHERE o.job=?1 AND o.lease=?2 AND o.state='rendering' AND p.owner=o.owner AND p.version=o.version AND p.hash=o.hash AND p.report=?3 AND s.id=1 AND s.enabled AND NOT s.paused AND s.epoch=?4",params![job.job,lease,job.check,job.epoch],|_|Ok(())).is_ok()
}
struct Control<'a> {
    db: Connection,
    job: &'a Output,
    lease: &'a str,
    stop: &'a AtomicBool,
    scratch: &'a Path,
}
impl checks::CheckControl for Control<'_> {
    fn scratch_base(&self) -> &Path {
        self.scratch
    }
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
    fn started(&self, pid: u32) -> Result<()> {
        let born = super::project_jobs::identity(pid).ok_or(FAILED)?;
        if self.stopped() || !active(&self.db, self.job, self.lease) {
            return Err("check_stopped");
        }
        if self.db.execute("UPDATE project_check_outputs SET pid=?1,identity=?2 WHERE job=?3 AND state='rendering' AND lease=?4 AND EXISTS(SELECT 1 FROM watch_service WHERE id=1 AND enabled AND NOT paused AND epoch=?5)",params![pid,born,self.job.job,self.lease,self.job.epoch]).map_err(|_|FAILED)?!=1{return Err("check_stopped");}
        Ok(())
    }
    fn finished(&self, pid: u32) {
        let _ = self.db.execute(
            "UPDATE project_check_outputs SET pid=0,identity=0 WHERE job=?1 AND pid=?2",
            params![self.job.job, pid],
        );
    }
}
#[cfg(test)]
pub(super) static CRASH_AFTER_PUBLISH: AtomicBool = AtomicBool::new(false);
#[cfg(test)]
pub(super) static HOLD_BEFORE_PUBLISH: AtomicBool = AtomicBool::new(false);

#[cfg(test)]
pub(super) fn fixture_report_file(home: &Path, db: &Connection, owner: &str, id: &str) -> Reply {
    let job = find(db, owner, id)?;
    if job.binding.is_empty() {
        return Ok(Value::Null);
    }
    Ok(match recovered(home, &job, &job.binding)? {
        Some((receipt, path)) => json!({"receipt":receipt,"path":path}),
        None => Value::Null,
    })
}

fn defer(db: &Connection, job: &Output, lease: &str, reason: &str, terminal: bool) -> Result<()> {
    db.execute("UPDATE project_check_outputs SET state=?1,reason=?2,lease='',due=unixepoch()+60,finished=CASE WHEN ?3 THEN unixepoch() ELSE 0 END WHERE job=?4 AND state='rendering' AND lease=?5 AND EXISTS(SELECT 1 FROM watch_service WHERE id=1 AND enabled AND NOT paused AND epoch=?6)",params![if terminal{"failed"}else{"deferred"},reason,terminal,job.job,lease,job.epoch]).map_err(|_|FAILED)?;
    Ok(())
}

// Called with the same cross-process worker lock as the check stage. Only
// one stage runs in a tick; a completed check is never scheduled again.
pub(super) fn tick_if_due(
    home: &Path,
    db: &mut Connection,
    budget: impl Fn(&Path) -> &'static str,
) -> Result<bool> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    let candidate:Option<Output>=tx.query_row(&format!("{SELECT} AND s.enabled AND NOT s.paused AND o.state IN ('queued','rendering','deferred') AND o.due<=unixepoch() AND o.pid=0 AND o.due<=coalesce((SELECT min(due) FROM project_check_jobs WHERE state IN ('queued','checking','deferred')),unixepoch()) ORDER BY o.due,o.job LIMIT 1"),[],row).optional().map_err(|_|FAILED)?;
    let Some(job) = candidate else {
        return Ok(false);
    };
    let (body, binding) = match payload(&job) {
        Ok(x) => x,
        Err(_) => {
            tx.execute("UPDATE project_check_outputs SET state='failed',reason='receipt_changed',finished=unixepoch() WHERE job=?1",[&job.job]).map_err(|_|FAILED)?;
            tx.commit().map_err(|_| FAILED)?;
            return Ok(true);
        }
    };
    if !job.binding.is_empty() && job.binding != binding {
        tx.execute("UPDATE project_check_outputs SET state='failed',reason='receipt_changed',finished=unixepoch() WHERE job=?1",[&job.job]).map_err(|_|FAILED)?;
        tx.commit().map_err(|_| FAILED)?;
        return Ok(true);
    }
    let lease = tree::nonce();
    tx.execute("UPDATE project_check_outputs SET state='rendering',reason='',binding=?1,lease=?2,due=unixepoch()+90 WHERE job=?3",params![binding,lease,job.job]).map_err(|_|FAILED)?;
    tx.commit().map_err(|_| FAILED)?;
    if valid_source(home, &job).is_err() {
        defer(db, &job, &lease, "stale", true)?;
        return Ok(true);
    }
    match recovered(home, &job, &binding) {
        Ok(Some((receipt, _))) => {
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|_| FAILED)?;
            if active(&tx, &job, &lease) {
                finish(&tx, &job.job, &receipt)?;
            }
            tx.commit().map_err(|_| FAILED)?;
            return Ok(true);
        }
        Err(_) => {
            defer(db, &job, &lease, "artifact_changed", true)?;
            return Ok(true);
        }
        Ok(None) => (),
    }
    let mut reason = budget(home);
    if reason == "ready" && !idle(home) {
        reason = "busy";
    }
    if reason != "ready" {
        defer(db, &job, &lease, reason, false)?;
        return Ok(true);
    }
    let scratch = workspace(&job.job)?;
    if db.execute("UPDATE project_check_outputs SET work=1 WHERE job=?1 AND state='rendering' AND lease=?2",params![job.job,lease]).map_err(|_|FAILED)?!=1{return Ok(true);}
    let stop = AtomicBool::new(false);
    let rendered = std::thread::scope(|scope| {
        let task = scope.spawn(|| {
            crate::studio::directory(&scratch)?;
            let control = Control {
                db: database(home)?,
                job: &job,
                lease: &lease,
                stop: &stop,
                scratch: &scratch,
            };
            documents::render_report(&body, &control)
        });
        let start = Instant::now();
        let mut last_budget = start;
        while !task.is_finished() {
            std::thread::park_timeout(Duration::from_millis(100));
            if task.is_finished() {
                break;
            }
            reason = if !active(db, &job, &lease) {
                "paused"
            } else if !idle(home) {
                "busy"
            } else if start.elapsed() >= Duration::from_secs(30) {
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
    // Keep work flagged until final publication or cleanup, so the known
    // document stage directory is recoverable after an abrupt crash.
    if reason != "ready" {
        cleanup_work(home, db, &job.job, &job.owner, &job.doc)?;
        defer(db, &job, &lease, reason, reason == "timeout")?;
        return Ok(true);
    }
    let bytes = match rendered {
        Ok(bytes) => bytes,
        Err(code) => {
            cleanup_work(home, db, &job.job, &job.owner, &job.doc)?;
            defer(
                db,
                &job,
                &lease,
                if code == "studio_busy" {
                    "busy"
                } else {
                    "render_failed"
                },
                code != "studio_busy",
            )?;
            return Ok(true);
        }
    };
    #[cfg(test)]
    if HOLD_BEFORE_PUBLISH.swap(false, Ordering::AcqRel) {
        db.execute(
            "UPDATE project_check_outputs SET reason='fixture_hold' WHERE job=?1 AND lease=?2",
            params![job.job, lease],
        )
        .map_err(|_| FAILED)?;
        std::thread::sleep(Duration::from_secs(2));
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAILED)?;
    if !active(&tx, &job, &lease) {
        tx.commit().map_err(|_| FAILED)?;
        cleanup_work(home, db, &job.job, &job.owner, &job.doc)?;
        return Ok(true);
    }
    if valid_source(home, &job).is_err() {
        defer(&tx, &job, &lease, "stale", true)?;
        tx.commit().map_err(|_| FAILED)?;
        cleanup_work(home, db, &job.job, &job.owner, &job.doc)?;
        return Ok(true);
    }
    match documents::publish_report(
        &home.join("documents"),
        &job.owner,
        &job.doc,
        heading(&job),
        &bytes,
        &binding,
    ) {
        Ok(receipt) => {
            #[cfg(test)]
            if CRASH_AFTER_PUBLISH.swap(false, Ordering::AcqRel) {
                unsafe {
                    libc::kill(libc::getpid(), libc::SIGKILL);
                }
                // The signal can reach another thread first. Stop here so
                // this one cannot record the report before the process dies.
                loop {
                    std::thread::park();
                }
            }
            match recovered(home, &job, &binding) {
                Ok(Some((verified, _))) if verified == receipt => finish(&tx, &job.job, &receipt)?,
                _ => defer(&tx, &job, &lease, "artifact_changed", true)?,
            }
        }
        Err(_) => {
            defer(&tx, &job, &lease, "render_failed", true)?;
        }
    }
    tx.commit().map_err(|_| FAILED)?;
    cleanup_work(home, db, &job.job, &job.owner, &job.doc)?;
    Ok(true)
}
