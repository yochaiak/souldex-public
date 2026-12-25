//! Private local journal and immutable project revisions. No caller-selected paths.
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};

type Reply = Result<Value>;
pub(crate) mod checks;
mod capabilities;

pub(crate) fn local_only() -> bool {
    std::env::var("SOULDEX_LOCAL_ONLY").as_deref() == Ok("1")
}

/// The setup kit opens an app that looks nothing up. A model is the one thing
/// that people can fetch there. They start it, and approve it in a macOS dialog.
fn model_downloads() -> bool {
    fetches_models(
        local_only(),
        std::env::var("SOULDEX_MODEL_DOWNLOADS").as_deref().ok(),
    )
}

fn fetches_models(local_only: bool, allowed: Option<&str>) -> bool {
    !local_only || allowed == Some("1")
}

pub(crate) mod data;
mod documents;
mod grouped_report_stage;
pub(crate) mod execution;
mod image;
mod library;
mod intake;
mod math;
mod local_volume;
mod models;
mod speech;
mod outputs;
mod package_scripts;
mod patch;
mod project_symbols;
mod probe;
mod restart;
pub(crate) mod runtime_assets;
mod scan_table;
mod semantic;
#[cfg(test)]
mod tests;
mod tree;
mod vision;
mod video;
mod web;
pub(crate) mod watch;
type Result<T> = std::result::Result<T, &'static str>;
const MAX_CHAT: usize = 96 * 1024 * 1024;
const MAX_LIST: usize = 192 * 1024 * 1024;

fn key(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("studio_id")
}

fn directory(p: &Path) -> Result<()> {
    crate::runtime_layout::owner_directory(p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            "studio_unsafe"
        } else {
            "studio_access"
        }
    })
}
fn storage() -> Result<PathBuf> {
    // The namespace is tied to the process launcher, never a renderer path.
    crate::runtime_layout::Layout::current(&super::harness::root())
        .and_then(|layout| layout.journal(crate::runtime_layout::Journal::Studio))
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidInput => "studio_id",
            std::io::ErrorKind::PermissionDenied => "studio_unsafe",
            _ => "studio_access",
        })
}

fn project(root: &Path, q: &Value) -> Reply {
    let id = key(&q["id"])?;
    let version = key(&q["version"])?;
    let parent = root.join("projects");
    let folder = parent.join(id);
    let dest = folder.join(version);
    let files = tree::files(&q["files"])?;
    if q["op"] == "commit" {
        directory(&parent)?;
        directory(&folder)?;
        tree::publish(&folder, version, &files)?;
    }
    let matches = tree::load(&dest).is_ok_and(|(actual, _)| actual == files);
    if q["op"] == "reveal" {
        if !matches {
            return Err("studio_changed");
        }
        reveal(&dest, false)?;
    }
    Ok(json!({"path":dest,"matches":matches}))
}

fn reveal(path: &Path, select: bool) -> Result<()> {
    let mut cmd = std::process::Command::new("/usr/bin/open");
    if select {
        cmd.arg("-R");
    }
    cmd.arg(path)
        .status()
        .ok()
        .filter(|s| s.success())
        .map(|_| ())
        .ok_or("studio_reveal")
}

fn database(root: &Path) -> Result<Connection> {
    crate::runtime_layout::check_database(root, "conversations.sqlite")
        .map_err(|_| "studio_unsafe")?;
    let db = root.join("conversations.sqlite");
    let db = Connection::open_with_flags(
        db,
        OpenFlags::default() | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    ).map_err(|_| "studio_open")?;
    db.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| "studio_open")?;
    db.execute_batch(
        "PRAGMA secure_delete=ON;CREATE TABLE IF NOT EXISTS conversations(
        id TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL);",
    )
    .map_err(|_| "studio_init")?;
    db.execute_batch(library::SCHEMA).map_err(|_| "studio_init")?;
    db.execute_batch(data::SCHEMA).map_err(|_| "studio_init")?;
    grouped_report_stage::initialize(&db)?;
    db.execute_batch(watch::SCHEMA).map_err(|_| "studio_init")?;
    db.execute_batch(watch::project_jobs::SCHEMA).map_err(|_| "studio_init")?;
    db.execute_batch(watch::project_reports::SCHEMA).map_err(|_| "studio_init")?;
    Ok(db)
}

fn journal(root: &Path, q: &Value) -> Reply {
    let db = database(root)?;
    if q["op"] == "list" {
        let _ = grouped_report_stage::cleanup(root, &db);
        let mut stmt = db
            .prepare("SELECT rev,data FROM conversations ORDER BY rowid DESC")
            .map_err(|_| "studio_prepare")?;
        let mut cursor = stmt.query([]).map_err(|_| "studio_read")?;
        let mut data = vec![];
        let mut total = 0usize;
        while let Some(r) = cursor.next().map_err(|_| "studio_read")? {
            let rev: i64 = r.get(0).map_err(|_| "studio_read")?;
            let s = r
                .get_ref(1)
                .map_err(|_| "studio_read")?
                .as_str()
                .map_err(|_| "studio_record")?;
            total += s.len();
            if s.len() > MAX_CHAT || total > MAX_LIST {
                return Err("studio_full");
            }
            let mut chat: Value = serde_json::from_str(s).map_err(|_| "studio_record")?;
            chat["rev"] = json!(rev);
            data.push(chat);
        }
        return Ok(Value::Array(data));
    }
    let id = key(&q["id"])?;
    let rev = q["rev"]
        .as_i64()
        .filter(|v| *v >= 0 && *v < 9_007_199_254_740_991)
        .ok_or("studio_revision")?;
    let changed = match q["op"].as_str() {
        Some("save") => {
            let item = &q["chat"];
            if item["id"] != id
                || !item["messages"].is_array()
                || !item["versions"].is_array()
                || !item["title"].is_string()
            {
                return Err("studio_record");
            }
            let body = serde_json::to_string(item).map_err(|_| "studio_record")?;
            if body.len() > MAX_CHAT {
                return Err("studio_full");
            }
            db.execute_batch("BEGIN IMMEDIATE").map_err(|_|"studio_write")?;
            data::validate_quote_commit(&db,id,item)?;
            grouped_report_stage::validate_quote_reservation(&db,id,item)?;
            let other:usize=db.query_row("SELECT COALESCE(sum(length(CAST(data AS BLOB))),0) FROM conversations WHERE id<>?1",
                [id],|r|r.get(0)).map_err(|_|"studio_read")?;
            if other>MAX_LIST-body.len(){return Err("studio_full")}
            if rev == 0 {
                db.execute(
                    "INSERT OR IGNORE INTO conversations VALUES (?1,1,?2)",
                    params![id, body],
                )
            } else {
                db.execute(
                    "UPDATE conversations SET data=?2,rev=rev+1 WHERE id=?1 AND rev=?3",
                    params![id, body, rev],
                )
            }
        }
        Some("delete") => {
            db.execute_batch("BEGIN IMMEDIATE").map_err(|_| "studio_write")?;
            db.execute("DELETE FROM conversations WHERE id=?1 AND rev=?2", params![id, rev])
        }
        _ => return Err("studio_op"),
    }
    .map_err(|_| "studio_write")?;
    if changed != 1 {
        return Err("studio_conflict");
    }
    if q["op"] == "delete" {
        data::expire(&db, id)?;
    } else {
        library::prune_answers(&db,id)?;
    }
    grouped_report_stage::sync_journal(root,&db,id,if q["op"] == "save" {Some(&q["chat"])} else {None})?;
    db.execute_batch("COMMIT").map_err(|_| "studio_write")?;
    let _ = grouped_report_stage::cleanup(root, &db);
    if q["op"] == "delete" {
        data::cleanup(root, &db, id);
    }
    Ok(json!({"rev":rev+1}))
}

#[tauri::command]
pub async fn studio(window: WebviewWindow, message: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    // A packaging probe gets a new, empty namespace. A normal renderer
    // cannot write a readiness marker, supply its path or request an exit.
    if message["op"] == "list" && std::env::var_os("SOULDEX_RELEASE_PROBE").is_some() {
        window.eval("window.__souldexProbe=true").map_err(|_| "studio_probe")?;
    }
    if message["op"] == "release_ready" {
        if let Ok(nonce) = std::env::var("SOULDEX_RELEASE_PROBE") {
            if nonce.len() == 32 && local_only()
                && std::env::var("SOULDEX_STUDIO_NAMESPACE").as_ref() == Ok(&nonce)
            {
                if !capabilities::python_assets_ready() {
                    window.app_handle().exit(1);
                    return Err("studio_probe");
                }
                let marker = storage()?.join("ready");
                let mut file = fs::File::create_new(marker).map_err(|_| "studio_unsafe")?;
                std::io::Write::write_all(&mut file, nonce.as_bytes()).map_err(|_| "studio_write")?;
                window.app_handle().exit(0);
            }
        }
        return Ok(Value::Null);
    }
    if message["op"] == "local_models" {
        return models::handle(window, message).await;
    }
    if message["op"] == "video" {
        return video::handle(window, message).await;
    }
    if matches!(message["op"].as_str(), Some("math" | "math_stop")) {
        return math::handle(&message).await;
    }
    if matches!(message["op"].as_str(), Some("speech" | "speech_stop")) {
        return speech::handle(&message).await;
    }
    if message["op"].as_str().is_some_and(|op|op.starts_with("web_")){
        if local_only() {
            return Err("offline");
        }
        return web::handle(&message).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        if matches!(
            message["op"].as_str(),
            Some(
                "permissions"
                    | "revoke_approval"
                    | "execute"
                    | "runtime_end"
                    | "runtime_alive"
                    | "runtime_store"
                    | "runtime_diagnostics"
            )
        ) {
            return execution::handle(&message);
        }
        if matches!(message["op"].as_str(),Some("document_similarity"|"history_similarity")) {
            return semantic::rank(&message);
        }
        if message["op"] == "data_pressure" {
            return Ok(capabilities::hardware());
        }
        if message["op"] == "capabilities" {
            return capabilities::discover();
        }
        if message["op"] == "read_document" {
            return intake::extract(&message);
        }
        if message["op"] == "read_image" {
            return vision::extract(&message);
        }
        if message["op"] == "check" {
            let _foreground = watch::foreground();
            return checks::check(&message);
        }
        if message["op"] == "project_symbols" {
            let _foreground = watch::foreground();
            return project_symbols::handle(&storage()?, &message);
        }
        if message["op"] == "probe" {
            let _foreground = watch::foreground();
            return probe::call(&message);
        }
        let home = storage()?;
        if message["op"] == "watch" {
            return watch::handle(&home, &message);
        }
        if message["op"] == "project_jobs" {
            return watch::project_jobs::handle(&home, &message);
        }
        if message["op"].as_str().is_some_and(|op| op.starts_with("library_")) {
            let result=library::handle(&mut database(&home)?, &message);
            if result.is_ok()&&matches!(message["op"].as_str(),Some("library_revoke"|"library_delete")){
                let _=window.eval("window.dispatchEvent(new Event('souldex-library-changed'))");
            }
            return result;
        }
        match message["op"].as_str() {
            Some(
                "write_document" | "edit_office" | "read_saved_office" | "edit_saved_office" | "verify_document" | "reveal_document" | "write_image"
                | "verify_image" | "reveal_image",
            ) => {
                let _foreground=watch::foreground();
                documents::handle(&home.join("documents"), &message)
            },
            Some("write_staged_report" | "recover_staged_report") => {
                let _foreground=watch::foreground();
                grouped_report_stage::handle(&home, &message)
            },
            Some("commit" | "verify" | "reveal") => project(&home, &message),
            Some("preview_patch" | "patch" | "reveal_patch") => patch::handle(&home, &message),
            Some("digest") => {
                let data = message["source"]
                    .as_str()
                    .filter(|s| s.len() <= 52 * 1024 * 1024)
                    .ok_or("studio_files")?;
                Ok(json!(format!("{:x}", Sha256::digest(data.as_bytes()))))
            }
            _ => {
                let result=journal(&home,&message);
                if result.is_ok()&&message["op"]=="delete"{
                    let _=window.eval("window.dispatchEvent(new Event('souldex-library-changed'))");
                }
                result
            },
        }
    })
    .await
    .map_err(|_| "studio_worker")?
}

#[test]
#[ignore = "Use tools/check-release.py with a fresh, isolated HOME"]
fn public_profile_smoke() {
    assert_eq!(std::env::var("SOULDEX_STUDIO_NAMESPACE").as_deref(), Ok("0102030405060708090a0b0c0d0e0f10"));
    let id = "0123456789abcdef0123456789abcdef";
    let profile = storage().unwrap();
    let initial = journal(&profile, &json!({"op":"list"})).unwrap();
    assert_eq!(initial, json!([]));
    let save = json!({"op":"save","id":id,"rev":0,"chat":{"id":id,"title":"Invoice check",
        "messages":[{"id":"m1","role":"user","content":"Identify both keys."}],"versions":[]}});
    assert_eq!(journal(&profile, &save).unwrap(),json!({"rev":1}));
    let reopened = journal(&storage().unwrap(), &json!({"op":"list"})).unwrap();
    assert_eq!(reopened[0]["title"],"Invoice check");
    assert_eq!(journal(&profile,&save),Err("studio_conflict"));
    assert!(journal(&profile, &json!({"op":"delete","id":id,"rev":1})).is_ok());
    assert_eq!(journal(&profile, &json!({"op":"list"})).unwrap(), json!([]));
}
