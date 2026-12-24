//! Dataset paths are issued only by the native chooser. The journal references
//! an unguessable grant in the same conversation, never an executable path.
use super::{database, directory, key, storage, tree, Reply, Result};
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSWindowFrameAutosaveName as NSString,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::os::macos::fs::MetadataExt as _;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, OpenOptions},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
};
use tauri::{ipc::Channel, WebviewWindow};
use tree::nonce as token;

#[path = "data_catalog.rs"]
mod catalog;
#[path = "data_db.rs"]
mod db;
#[path = "data_operands.rs"]
mod operands;
#[path = "data_worker.rs"]
mod worker;
pub(super) use worker::available;

pub(super) const SCHEMA: &str = "
 CREATE TABLE IF NOT EXISTS data_grants(
    token TEXT PRIMARY KEY, owner TEXT NOT NULL, path TEXT NOT NULL, identity TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS data_owner ON data_grants(owner);
 CREATE TABLE IF NOT EXISTS data_servers(token TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, signature TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS data_work(
    slot INTEGER PRIMARY KEY, path TEXT NOT NULL, identity TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS data_areas(
    root TEXT PRIMARY KEY, stamp TEXT NOT NULL, scope TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS data_index_workspaces(
    root TEXT PRIMARY KEY, stamp TEXT NOT NULL, scope TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS data_allocations(
    scope TEXT NOT NULL, root TEXT NOT NULL, device INTEGER NOT NULL, leaf TEXT NOT NULL,
    stamp TEXT NOT NULL, owner TEXT NOT NULL, tag TEXT NOT NULL, version TEXT NOT NULL,
    accessed INTEGER NOT NULL, PRIMARY KEY(scope,root,leaf)
 );
 CREATE TABLE IF NOT EXISTS data_operand_proofs(
    serial INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL, grant_token TEXT NOT NULL, version TEXT NOT NULL,
    turn TEXT NOT NULL, digest TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS data_operand_grant ON data_operand_proofs(grant_token,serial);
 CREATE TABLE IF NOT EXISTS data_catalogs(
    owner TEXT PRIMARY KEY, grant_token TEXT NOT NULL, version TEXT NOT NULL,
    reader TEXT NOT NULL, digest TEXT NOT NULL, catalog TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS data_quote_proofs(
    token TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, pending TEXT NOT NULL,
    request TEXT NOT NULL, prior TEXT NOT NULL, authored_hash TEXT NOT NULL,
    scope TEXT NOT NULL, receipt_hash TEXT NOT NULL, expires INTEGER NOT NULL
 );
 CREATE TRIGGER IF NOT EXISTS data_quote_revoke AFTER DELETE ON data_grants
 BEGIN
   DELETE FROM data_quote_proofs WHERE owner=OLD.owner;
 END;
 CREATE TRIGGER IF NOT EXISTS data_catalog_revoke AFTER DELETE ON data_grants
 BEGIN
   DELETE FROM data_catalogs WHERE grant_token=OLD.token AND owner=OLD.owner;
 END;
 CREATE TRIGGER IF NOT EXISTS data_operand_revoke AFTER DELETE ON data_grants
 BEGIN
   DELETE FROM data_operand_proofs WHERE grant_token=OLD.token AND owner=OLD.owner;
 END;";
const INVALID: &str = "data_invalid";
const MISSING: &str = "data_missing";
const CHANGED: &str = "data_changed";
const EXPIRED: &str = "data_expired";
const UNAVAILABLE: &str = "data_unavailable";
const LIMIT: &str = "data_limit";
const DISK: &str = "data_disk";
const CANCELLED: &str = "data_cancelled";
const BUSY: &str = "data_busy";
const EXCLUDED: &str = "data_excluded";

fn check_boundary(path: &Path) -> Result<()> {
    if crate::exclusion::ancestor_marked(path).map_err(|_| MISSING)? {
        return Err(EXCLUDED);
    }
    Ok(())
}
const FORMATS: &[&str] = &[
    "xls", "xlsx", "xlsm", "ods", "csv", "tsv", "json", "jsonl", "ndjson", "xml", "parquet",
    "arrow", "feather", "sqlite", "sqlite3", "db", "duckdb", "pdf", "docx", "pptx", "txt", "md",
    "markdown", "html", "htm", "log", "eml",
];
type Jobs = HashMap<String, (String, Arc<AtomicBool>)>;
static ACTIVE: LazyLock<Mutex<Jobs>> = LazyLock::new(Default::default);
static PICKER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Job(String);
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut jobs) = ACTIVE.lock() {
            jobs.remove(&self.0);
        }
    }
}
fn check(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Acquire) {
        Err(CANCELLED)
    } else {
        Ok(())
    }
}
fn notify(events: &Option<Channel<Value>>, phase: &str, current: u64, total: u64) {
    if let Some(channel) = events {
        let _ = channel.send(json!({"phase":phase,"current":current,"total":total}));
    }
}
fn choose(work: bool, hebrew: bool, large: bool) -> Result<Vec<PathBuf>> {
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    let title = match (work, hebrew) {
        (true, true) => "בחרו תיקייה לאינדקסים פרטיים ולנתונים זמניים",
        (false, true) => "בחרו קבצים או תיקיות מקומיים לקריאה בלבד",
        (true, false) => "Choose a folder for private indexes and temporary data",
        (false, false) => "Choose local data files or folders for read-only access",
    };
    let title = match (large, hebrew) {
        (true, false) => "Choose a private folder on this Mac’s Studio volume for all chats. Larger workspaces share 4 GiB for indexes and temporary data, including source text. Keep 20 GiB free. Switching back retains existing indexes.",
        (true, true) => "בחרו תיקייה פרטית בכונן של Studio עבור כל השיחות. לכל תיקיות העבודה המורחבות יחד מוקצים עד 4 GiB לאינדקסים ולקבצים זמניים, כולל טקסט מהמקורות. 20 GiB יישארו פנויים. חזרה לברירת המחדל שומרת על האינדקסים.",
        _ => title,
    };
    panel.setMessage(Some(&NSString::from_str(title)));
    panel.setAllowsMultipleSelection(!work);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(!work);
    panel.setCanCreateDirectories(work);
    panel.setResolvesAliases(false);
    panel.setTreatsFilePackagesAsDirectories(false);
    panel.setShowsHiddenFiles(false);
    let answer = panel.runModal();
    if answer == NSModalResponseCancel {
        return Ok(Vec::new());
    }
    if answer != NSModalResponseOK {
        return Err(UNAVAILABLE);
    }
    let urls = panel.URLs();
    if urls.count() > if work { 1 } else { 128 } {
        return Err(LIMIT);
    }
    (0..urls.count())
        .map(|i| {
            let url = urls.objectAtIndex(i);
            if !url.isFileURL() {
                return Err(INVALID);
            }
            let url = if url.isFileReferenceURL() {
                url.filePathURL().ok_or(INVALID)?
            } else {
                url
            };
            let path = url.to_file_path().ok_or(INVALID)?;
            if !path.is_absolute()
                || path.components().count() < 3
                || path.iter().any(|s| {
                    s.to_str()
                        .is_none_or(|s| s.starts_with('.') || s.chars().any(char::is_control))
                })
            {
                return Err(INVALID);
            }
            Ok(path)
        })
        .collect()
}

const READ_FLAGS: i32 = libc::O_CLOEXEC | libc::O_NONBLOCK | libc::O_NOFOLLOW_ANY | libc::O_NOCTTY;

fn open_source(path: &Path) -> Result<fs::File> {
    // O_NOFOLLOW_ANY rejects a replaced parent as well as a symlink leaf.
    OpenOptions::new()
        .read(true)
        .custom_flags(READ_FLAGS)
        .open(path)
        .map_err(|_| MISSING)
}

fn metadata(path: &Path) -> Result<fs::Metadata> {
    let m = open_source(path)?.metadata().map_err(|_| MISSING)?;
    if !m.is_file() && !m.is_dir() {
        return Err(INVALID);
    }
    Ok(m)
}

// Relative paths come only from walking the selected directory, never
// from a caller or a saved receipt. Pin that directory once for this scan.
// Every leaf still requires a fresh read-only open and descriptor stat.
fn member_metadata(dir: &fs::File, relative: &str) -> Result<fs::Metadata> {
    use std::os::fd::{AsRawFd, FromRawFd};
    if relative.is_empty()
        || relative.starts_with('/')
        || relative
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(INVALID);
    }
    let name = std::ffi::CString::new(relative).map_err(|_| INVALID)?;
    // SAFETY: dir and the NUL-terminated name remain live for the call.
    // No creation flag is set, so openat requires no mode argument.
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), libc::O_RDONLY | READ_FLAGS) };
    if fd < 0 {
        return Err(MISSING);
    }
    // SAFETY: a successful openat transfers a new, uniquely owned descriptor.
    let file = unsafe { fs::File::from_raw_fd(fd) };
    file.metadata().map_err(|_| MISSING)
}

fn identity(m: &fs::Metadata) -> String {
    format!(
        "{}-{}-{}-{}",
        m.dev(),
        m.ino(),
        m.st_birthtime(),
        m.st_birthtime_nsec()
    )
}

fn private_directory(path: &Path) -> Result<fs::Metadata> {
    if !super::local_volume::permits(path) {
        return Err(CHANGED);
    }
    let meta = metadata(path)?;
    // SAFETY: geteuid has no parameters or preconditions.
    if !meta.is_dir() || meta.mode() & 0o077 != 0 || meta.uid() != unsafe { libc::geteuid() } {
        return Err(CHANGED);
    }
    Ok(meta)
}

fn scope(home: &Path) -> Result<String> {
    let stamp = identity(&private_directory(home)?);
    Ok(format!(
        "{:x}",
        Sha256::digest(format!("{}:{stamp}", home.to_str().ok_or(INVALID)?))
    ))
}

fn area(home: &Path, db: &Connection, path: &Path, expected: &str) -> Result<()> {
    if identity(&private_directory(path)?) != expected {
        return Err(CHANGED);
    }
    if path != home.join("datasets")
        && !path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix(".souldex-data-"))
            .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(INVALID);
    }
    let path = path.to_str().ok_or(INVALID)?;
    let seal = scope(home)?;
    // Upgrade existing 0.10.0 areas. The area itself is only a location.
    // Existing children are never adopted as owned caches based on a name.
    db.execute(
        "INSERT OR IGNORE INTO data_areas(root,stamp,scope) VALUES(?1,?2,?3)",
        params![path, expected, seal],
    )
    .map_err(|_| DISK)?;
    db.query_row(
        "SELECT 1 FROM data_areas WHERE root=?1 AND stamp=?2 AND scope=?3",
        params![path, expected, seal],
        |_| Ok(()),
    )
    .map_err(|_| CHANGED)
}

fn work_root(home: &Path, db: &Connection) -> Result<PathBuf> {
    let work: Option<(String, String)> = db
        .query_row(
            "SELECT path,identity FROM data_work ORDER BY slot DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| UNAVAILABLE)?;
    if let Some((path, expected)) = work {
        let root = PathBuf::from(path);
        area(home, db, &root, &expected)?;
        Ok(root)
    } else {
        let root = home.join("datasets");
        directory(&root)?;
        area(home, db, &root, &identity(&metadata(&root)?))?;
        Ok(root)
    }
}

// Only the explicit native picker may create this binding. A path name,
// a prior ordinary work selection or a request field is never sufficient.
fn index_workspace(home: &Path, db: &Connection, root: &Path) -> Result<bool> {
    let selected: Option<(String, String)> = db
        .query_row(
            "SELECT stamp,scope FROM data_index_workspaces WHERE root=?1",
            [root.to_str().ok_or(INVALID)?],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| DISK)?;
    let Some((stamp, seal)) = selected else {
        return Ok(false);
    };
    let meta = private_directory(root)?;
    if identity(&meta) != stamp || seal != scope(home)? || meta.dev() != metadata(home)?.dev() {
        return Err(CHANGED);
    }
    Ok(true)
}

fn workspace_status(home: &Path, db: &Connection) -> Reply {
    let current: Option<(String, String)> = db
        .query_row(
            "SELECT path,identity FROM data_work ORDER BY slot DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| DISK)?;
    let Some((path, stamp)) = current else {
        return Ok(worker::workspace_limits(true, false));
    };
    let root = Path::new(&path);
    let meta = private_directory(root)?;
    if identity(&meta) != stamp {
        return Err(CHANGED);
    }
    Ok(worker::workspace_limits(
        meta.dev() == metadata(home)?.dev(),
        index_workspace(home, db, root)?,
    ))
}

fn chosen_index_root(home: &Path, db: &Connection, base: &Path) -> Result<Option<PathBuf>> {
    let mut stmt = db
        .prepare("SELECT root FROM data_index_workspaces WHERE scope=?1")
        .map_err(|_| DISK)?;
    let rows = stmt
        .query_map([scope(home)?], |row| row.get::<_, String>(0))
        .map_err(|_| DISK)?;
    for row in rows {
        let root = PathBuf::from(row.map_err(|_| DISK)?);
        if root.parent() == Some(base) && index_workspace(home, db, &root)? {
            return Ok(Some(root));
        }
    }
    Ok(None)
}

fn set_work(home: &Path, db: &mut Connection, base: Option<&Path>, large: bool) -> Reply {
    // Serialize changes with recovery and worker writes. Switching does
    // not revoke grants, move files or delete previously built indexes.
    let _guard = worker::lock(home)?;
    let tx = db.transaction().map_err(|_| DISK)?;
    let root = if let Some(base) = base {
        if !super::local_volume::permits(base) {
            return Err(INVALID);
        }
        let meta = metadata(base)?;
        if !meta.is_dir() || (large && meta.dev() != metadata(home)?.dev()) {
            return Err(INVALID);
        }
        let existing = if large {
            chosen_index_root(home, &tx, base)?
        } else if let Ok(old) = work_root(home, &tx) {
            if old.parent() == Some(base) && !index_workspace(home, &tx, &old)? {
                return Ok(json!({"ok":true}));
            }
            None
        } else {
            None
        };
        if let Some(existing) = existing {
            existing
        } else {
            let path = base.join(format!(".souldex-data-{}", token()));
            fs::DirBuilder::new()
                .mode(0o700)
                .create(&path)
                .map_err(|_| DISK)?;
            path
        }
    } else if !large {
        let path = home.join("datasets");
        directory(&path)?;
        path
    } else {
        return Err(INVALID);
    };
    let meta = private_directory(&root)?;
    let stamp = identity(&meta);
    area(home, &tx, &root, &stamp)?;
    let path = root.to_str().ok_or(INVALID)?;
    if large {
        tx.execute(
            "INSERT OR IGNORE INTO data_index_workspaces(root,stamp,scope) VALUES(?1,?2,?3)",
            params![path, stamp, scope(home)?],
        )
        .map_err(|_| DISK)?;
    }
    if index_workspace(home, &tx, &root)? != large {
        return Err(CHANGED);
    }
    tx.execute(
        "INSERT INTO data_work(path,identity) VALUES(?1,?2)",
        params![path, stamp],
    )
    .map_err(|_| DISK)?;
    let mut reply = workspace_status(home, &tx)?;
    reply["ok"] = json!(true);
    tx.commit().map_err(|_| DISK)?;
    Ok(reply)
}

pub(super) fn expire(db: &Connection, owner: &str) -> Result<()> {
    db::revoke(db, owner, None)?;
    db.execute("DELETE FROM data_grants WHERE owner=?1", [owner])
        .map_err(|_| DISK)?;
    Ok(())
}

pub(super) fn cleanup(home: &Path, db: &Connection, owner: &str) {
    if let Ok(jobs) = ACTIVE.lock() {
        for (id, cancelled) in jobs.values() {
            if id == owner {
                cancelled.store(true, Ordering::Release)
            }
        }
    }
    // Busy or disconnected areas are collected by the next operation.
    let _ = worker::revoke(home, db, owner);
}

fn extension(p: &Path) -> String {
    p.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn sidecars(p: &Path, format: &str) -> Result<()> {
    let suffixes: &[&str] = match format {
        "sqlite" | "sqlite3" | "db" => &["-wal", "-journal"],
        "duckdb" => &[".wal"],
        _ => return Ok(()),
    };
    for suffix in suffixes {
        let mut path = p.as_os_str().to_owned();
        path.push(suffix);
        match fs::symlink_metadata(path) {
            Ok(m) if m.is_file() && m.len() == 0 => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(CHANGED),
        }
    }
    Ok(())
}

// Discovery inside a selected collection must not pick up application
// state, caches, key material or package internals. Explicitly chosen files
// and ordinary local databases in a data folder remain valid sources.
fn skip_entry(name: &str, dir: bool) -> bool {
    if name.starts_with('.') || name.starts_with("~$") || name.chars().any(char::is_control) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    let name = lower.as_str();
    if dir {
        matches!(
            name,
            "node_modules"
                | "__pycache__"
                | "venv"
                | "target"
                | "worktrees"
                | "tools"
                | "deriveddata"
                | "library"
                | "application support"
                | "keychains"
                | "caches"
                | "cache"
                | "system"
                | "applications"
                | "private"
                | "system volume information"
                | "$recycle.bin"
                | "studio"
        ) || name
            .strip_prefix("studio-")
            .is_some_and(|id| key(&json!(id)).is_ok())
            || name
                .strip_prefix("reader-")
                .is_some_and(|id| id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()))
            || [
                ".app",
                ".framework",
                ".bundle",
                ".photoslibrary",
                ".keychain",
                ".xcodeproj",
            ]
            .iter()
            .any(|ext| name.ends_with(ext))
    } else {
        name == "conversations.sqlite"
            || [("fts-", ".sqlite"), ("answer-", ".json")]
                .iter()
                .any(|(prefix, suffix)| {
                    name.strip_prefix(prefix)
                        .and_then(|t| t.strip_suffix(suffix))
                        .is_some_and(|id| {
                            id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                })
    }
}

// Only scheduling state is shared. Every selection, validation and final
// recheck still opens every eligible file with O_NOFOLLOW_ANY.
static PARALLEL_SCAN: Mutex<()> = Mutex::new(());
const SCAN_BATCH: usize = 256;

struct FileStamp {
    identity: (u64, u64),
    format: String,
    bytes: u64,
    version: String,
    record: Option<Value>,
}

fn file_version(file: &str, meta: &fs::Metadata) -> String {
    hex_digest(&Sha256::digest(format!(
        "{}:{}-{}-{}-{}:{}:{}:{}:{}:{}",
        file,
        meta.dev(),
        meta.ino(),
        meta.st_birthtime(),
        meta.st_birthtime_nsec(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec()
    )))
}

// Preserve the byte-for-byte manifest convention without formatting
// each byte of a SHA-256 output separately or allocating an unused suffix.
fn hex_digest(digest: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(2 * digest.len());
    for &b in digest {
        result.push(HEX[(b >> 4) as usize] as char);
        result.push(HEX[(b & 15) as usize] as char);
    }
    result
}

// Independent opens, sidecar checks and hashes can overlap. Commit them in
// sorted path order so worker table IDs and grant versions remain stable.
// No extra work queues or copies proportional to the size of the directory.
fn visit_files(
    paths: &[PathBuf],
    refs_only: bool,
    read: impl Fn(&Path) -> Result<FileStamp> + Sync,
    mut commit: impl FnMut(FileStamp) -> Result<()>,
) -> Result<()> {
    let slot = (paths.len() >= SCAN_BATCH)
        .then(|| PARALLEL_SCAN.try_lock().ok())
        .flatten();
    let lanes = if slot.is_some() {
        // Large repeated grant checks do little work beyond descriptor
        // validation. Limit contention there without changing per-worker
        // batches, the full record materialization path or pressure limits.
        let cap = if refs_only && paths.len() >= 64 * SCAN_BATCH {
            3
        } else {
            4
        };
        let hw = super::capabilities::hardware();
        match hw["memoryPressure"].as_str() {
            Some("critical" | "warning") => 1,
            _ => hw["performanceCores"]
                .as_u64()
                .or_else(|| hw["physicalCores"].as_u64())
                .unwrap_or(1)
                .clamp(1, cap) as usize,
        }
    } else {
        1
    };
    let read = &read;
    for batch in paths.chunks(lanes * SCAN_BATCH) {
        if lanes == 1 || batch.len() < SCAN_BATCH {
            for path in batch {
                commit(read(path)?)?;
            }
            continue;
        }
        std::thread::scope(|scope| -> Result<()> {
            let mut parts = batch.chunks(batch.len().div_ceil(lanes));
            let first = parts.next().ok_or(INVALID)?;
            let mut pending = Vec::with_capacity(lanes - 1);
            for part in parts {
                let task = std::thread::Builder::new().spawn_scoped(scope, move || {
                    part.iter().map(|p| read(p)).collect::<Result<Vec<_>>>()
                });
                pending.push((part, task));
            }
            for path in first {
                commit(read(path)?)?;
            }
            for (part, task) in pending {
                if let Ok(handle) = task {
                    for stamp in handle.join().map_err(|_| UNAVAILABLE)?? {
                        commit(stamp)?;
                    }
                } else {
                    // Thread creation failed. Finish this slice synchronously.
                    for path in part {
                        commit(read(path)?)?;
                    }
                }
            }
            Ok(())
        })?;
    }
    Ok(())
}

#[derive(Default)]
struct Scan {
    // Register, list and post-execution checks need the same cryptographic
    // manifest but can discard each file record immediately after hashing.
    refs_only: bool,
    refs: Vec<Value>,
    files: Vec<Value>,
    seen: HashSet<(u64, u64)>,
    roots: Vec<PathBuf>,
    skipped: u64,
    protected: u64,
    visits: usize,
    // Counters only. Never copy a skipped path or its extension to chat.
    exclusions: [u64; 5],
}
impl Scan {
    fn files_under(
        &mut self,
        p: &Path,
        device: u64,
        depth: usize,
        out: &mut Vec<PathBuf>,
        boundaries: &mut crate::exclusion::Boundaries,
        cancelled: &AtomicBool,
        events: &Option<Channel<Value>>,
    ) -> Result<()> {
        if depth > 64 {
            return Err(LIMIT);
        }
        let entries = fs::read_dir(p).map_err(|_| MISSING)?;
        for entry in entries {
            check(cancelled)?;
            self.visits += 1;
            if self.visits > 250_000 {
                return Err(LIMIT);
            }
            if self.visits % 500 == 0 {
                notify(events, "scan", self.visits as u64, 0);
            }
            let e = entry.map_err(|_| MISSING)?;
            let k = e.file_type().map_err(|_| MISSING)?;
            let path = e.path();
            let file_name = path.file_name().ok_or(INVALID)?;
            if k.is_file() && file_name == ".DS_Store" {
                continue;
            }
            let reason = match file_name.to_str() {
                None => Some(4),
                Some(s) if s.starts_with('.') || s.starts_with("~$") => Some(1),
                Some(s) if skip_entry(s, k.is_dir()) => Some(4),
                _ if k.is_symlink() => Some(2),
                _ if k.is_file() && !FORMATS.contains(&extension(&path).as_str()) => Some(0),
                _ if !k.is_dir() && !k.is_file() => Some(4),
                _ => None,
            };
            if let Some(index) = reason {
                self.exclusions[index] += 1;
                self.skipped += 1;
                continue;
            }
            if k.is_dir() {
                let directory = open_source(&path)?;
                let m = directory.metadata().map_err(|_| MISSING)?;
                if !m.is_dir() || m.dev() != device {
                    self.exclusions[3] += 1;
                    self.skipped += 1;
                    continue;
                }
                if crate::exclusion::marked(&directory).map_err(|_| MISSING)? {
                    // One skipped subtree. Don't count, list or fingerprint its members.
                    self.exclusions[4] += 1;
                    self.protected += 1;
                    self.skipped += 1;
                    if !self.refs_only {
                        boundaries.split(p, depth);
                    }
                    continue;
                }
                self.files_under(&path, device, depth + 1, out, boundaries, cancelled, events)?;
                if crate::exclusion::marked(&directory).map_err(|_| MISSING)? {
                    return Err(CHANGED);
                }
            } else {
                out.push(path);
            }
        }
        Ok(())
    }

    fn add(
        &mut self,
        id: &str,
        path: &Path,
        expected: &str,
        cancelled: &AtomicBool,
        events: &Option<Channel<Value>>,
    ) -> Result<()> {
        check(cancelled)?;
        check_boundary(path)?;
        let handle = open_source(path)?;
        let root = handle.metadata().map_err(|_| MISSING)?;
        if !root.is_dir() && !root.is_file() {
            return Err(INVALID);
        }
        if identity(&root) != expected {
            return Err(CHANGED);
        }
        let name = path.file_name().and_then(|n| n.to_str()).ok_or(INVALID)?;
        let start = self.skipped;
        let protected = self.protected;
        let before = self.exclusions;
        let mut formats = BTreeMap::<String, usize>::new();
        let mut sizes = BTreeMap::<String, u64>::new();
        let mut paths = vec![];
        let mut boundaries = crate::exclusion::Boundaries::default();
        if root.is_dir() {
            if crate::exclusion::marked(&handle).map_err(|_| MISSING)? {
                return Err(EXCLUDED);
            }
            self.files_under(
                path,
                root.dev(),
                0,
                &mut paths,
                &mut boundaries,
                cancelled,
                events,
            )?;
            // With a shared directory prefix the raw leaf ordering and
            // component ordering agree. Keep Path ordering for nested trees.
            if paths.iter().all(|p| p.parent() == Some(path)) {
                paths.sort_unstable_by(|a, b| a.as_os_str().cmp(b.as_os_str()));
            } else {
                paths.sort_unstable();
            }
        } else if FORMATS.contains(&extension(path).as_str()) {
            paths.push(path.to_owned());
        } else {
            return Err("data_unsupported");
        }
        if paths.is_empty() {
            return Err(if self.protected > protected { EXCLUDED } else { "data_empty" });
        }
        let mut total = 0_u64;
        let mut digest = Sha256::new();
        self.seen.try_reserve(paths.len()).map_err(|_| LIMIT)?;
        if !self.refs_only {
            self.files.try_reserve(paths.len()).map_err(|_| LIMIT)?;
        }
        let refs_only = self.refs_only;
        let read = |p: &Path| {
            check(cancelled)?;
            let format = extension(p);
            let relative = p
                .strip_prefix(path)
                .map_err(|_| INVALID)?
                .to_str()
                .ok_or(INVALID)?;
            let meta = if root.is_dir() {
                member_metadata(&handle, relative)?
            } else {
                handle.metadata().map_err(|_| MISSING)?
            };
            sidecars(p, &format)?;
            if !meta.is_file() || meta.dev() != root.dev() {
                return Err(CHANGED);
            }
            let file = if root.is_dir() {
                hex_digest(&Sha256::digest(format!("{id}:{relative}"))[..16])
            } else {
                id.to_owned()
            };
            // Directory versions cover the full sorted manifest. Per-file
            // versions allow unaffected partitions to retain their indexes.
            let version = file_version(&file, &meta);
            let leaf = p.file_name().and_then(|n| n.to_str()).ok_or(INVALID)?;
            let source = p.to_str().ok_or(INVALID)?;
            let record = (!refs_only).then(|| {
                json!({"id":file,"name":leaf,"path":source,
                "bytes":meta.len(),"version":version})
            });
            Ok(FileStamp {
                identity: (meta.dev(), meta.ino()),
                format,
                bytes: meta.len(),
                version,
                record,
            })
        };
        visit_files(&paths, refs_only, read, |stamp| {
            check(cancelled)?;
            if !self.seen.insert(stamp.identity) {
                return Err("data_duplicate");
            }
            if let Some(size) = sizes.get_mut(&stamp.format) {
                *size = size.checked_add(stamp.bytes).ok_or(LIMIT)?;
            } else {
                sizes.insert(stamp.format.clone(), stamp.bytes);
            }
            *formats.entry(stamp.format).or_default() += 1;
            digest.update(stamp.version.as_bytes());
            total = total.checked_add(stamp.bytes).ok_or(LIMIT)?;
            if let Some(record) = stamp.record {
                self.files.push(record);
            }
            Ok(())
        })?;
        // A rename or replacement cannot redirect a pinned scan to a new
        // tree. Verify the public path still names the authorized object.
        if identity(&metadata(path)?) != expected {
            return Err(CHANGED);
        }
        if self.skipped > start {
            digest.update((self.skipped - start).to_be_bytes());
        }
        check_boundary(path)?;
        if root.is_dir() && crate::exclusion::marked(&handle).map_err(|_| MISSING)? {
            return Err(CHANGED);
        }
        if !self.refs_only && !boundaries.worker_roots(path, &paths, &mut self.roots) {
            return Err(LIMIT);
        }
        let [unsupported, hidden, links, nested, other] =
            std::array::from_fn(|i| self.exclusions[i] - before[i]);
        self.refs.push(json!({"id":id,"name":name,"directory":root.is_dir(),"files":paths.len(),"bytes":total,"skipped":self.skipped-start,
            "formats":formats,"formatBytes":sizes,"exclusions":{"unsupported":unsupported,"hidden":hidden,"links":links,"nested":nested,"other":other},
            "version":format!("{:x}",digest.finalize())}));
        Ok(())
    }
    fn version(&self) -> String {
        self.refs
            .iter()
            .map(|v| v["version"].as_str().unwrap_or(""))
            .collect::<Vec<_>>()
            .join(":")
    }

    // These totals already exist in the checked grants. Never serialize
    // file paths, read documents or start an analytics worker here.
    fn file_inventory(&self, plan: &Value) -> Reply {
        let mut groups = BTreeMap::<&str, (u64, u64)>::new();
        let mut files = 0_u64;
        for grant in &self.refs {
            let counts = grant["formats"].as_object().ok_or("data_plan")?;
            let sizes = grant["formatBytes"].as_object().ok_or("data_plan")?;
            let (mut n, mut bytes) = (0_u64, 0_u64);
            for (format, count) in counts {
                let count = count.as_u64().ok_or(INVALID)?;
                let size = sizes.get(format).and_then(Value::as_u64).ok_or(INVALID)?;
                let entry = groups.entry(format).or_default();
                entry.0 = entry.0.checked_add(count).ok_or(LIMIT)?;
                entry.1 = entry.1.checked_add(size).ok_or(LIMIT)?;
                n = n.checked_add(count).ok_or(LIMIT)?;
                bytes = bytes.checked_add(size).ok_or(LIMIT)?;
            }
            if n == 0
                || n != grant["files"]
                || bytes != grant["bytes"]
                || sizes.len() != counts.len()
            {
                return Err("data_coverage");
            }
            files = files.checked_add(n).ok_or(LIMIT)?;
        }
        let rows: Vec<Value> = groups
            .into_iter()
            .map(|(ext, (n, size))| json!([ext, n.to_string(), size.to_string()]))
            .collect();
        let mut warnings = vec![];
        if self.skipped > 0 {
            warnings.push(format!("Skipped entries: {}", self.skipped));
        }
        let matched = files.to_string();
        Ok(json!({
            "plan":plan, "version":self.version(), "columns":["Format","Files","Bytes"],
            "rows":rows, "matched":matched, "total":matched, "limited":false, "cached":false,
            "complete":self.skipped==0, "approximate":false, "citations":[], "sources":[],
            "sql":"count(files), sum(bytes) by extension", "parameters":[], "warnings":warnings,
            "peakBytes":0, "manifestOnly":true
        }))
    }
}

// This narrow operation cannot honor filters, SQL, or a table selection.
// Reject unexpected fields before walking a potentially large folder.
fn inventory_request(q: &Value) -> Result<bool> {
    let plan = &q["plan"];
    if q["op"] != "query" || plan["inventory"] != "files" {
        return Ok(false);
    }
    if plan["kind"] != "overview"
        || !plan
            .as_object()
            .ok_or(INVALID)?
            .iter()
            .all(|(k, v)| match k.as_str() {
                "kind" | "inventory" => true,
                "table" => v == "*" || v == "",
                "join" | "left" | "right" | "terms" | "sort" => v == "",
                "filters" | "metrics" | "group" => v.as_array().is_some_and(Vec::is_empty),
                "format" => v == "none",
                "descending" | "explain" => v == false,
                "limit" => v == 0,
                _ => false,
            })
    {
        return Err("data_plan");
    }
    Ok(true)
}

pub(super) fn register(
    db: &mut Connection,
    owner: &str,
    paths: &[PathBuf],
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
) -> Reply {
    let mut scan = Scan { refs_only: true, ..Scan::default() };
    let mut rows = vec![];
    for p in paths {
        check_boundary(p)?;
        let expected = identity(&metadata(p)?);
        let id = token();
        scan.add(&id, p, &expected, cancelled, events)?;
        rows.push((id, p.to_str().ok_or(INVALID)?, expected));
    }
    check(cancelled)?;
    let tx = db.transaction().map_err(|_| DISK)?;
    for (id, path, stamp) in rows {
        tx.execute(
            "INSERT INTO data_grants(token,owner,path,identity) VALUES(?1,?2,?3,?4)",
            params![id, owner, path, stamp],
        )
        .map_err(|_| DISK)?;
    }
    check(cancelled)?;
    tx.commit().map_err(|_| DISK)?;
    Ok(Value::Array(scan.refs))
}

fn inspect(
    db: &Connection,
    owner: &str,
    sources: &[String],
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
    refs_only: bool,
) -> Result<Scan> {
    let mut scan = Scan { refs_only, ..Scan::default() };
    for source in sources {
        check(cancelled)?;
        if let Some(grant) = db::lookup(db, owner, source)? {
            scan.refs.push(grant.clone());
            if !refs_only { scan.files.push(grant); }
            continue;
        }
        let (path, expected): (String, String) = db
            .query_row(
                "SELECT path,identity FROM data_grants WHERE token=?1 AND owner=?2",
                params![source, owner],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| EXPIRED)?;
        scan.add(source, Path::new(&path), &expected, cancelled, events)?;
    }
    check(cancelled)?;
    Ok(scan)
}

pub(super) fn available_space(home: &Path) -> Result<u64> {
    worker::free(home)
}

pub(super) fn quality_source(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "csv" | "tsv" | "parquet" | "arrow" | "feather"
    ) && check_boundary(path).is_ok() && metadata(path).is_ok_and(|m| m.is_file())
}

pub(super) fn watch_version(
    home: &Path,
    owner: &str,
    token: &str,
    lease: &str,
    epoch: i64,
    cancel: &AtomicBool,
) -> Result<(String, Value)> {
    watch_scan(home, owner, token, lease, epoch, cancel, worker::quality)
}

fn watch_scan(
    home: &Path,
    owner: &str,
    token: &str,
    lease: &str,
    epoch: i64,
    cancel: &AtomicBool,
    run: impl FnOnce(&Path, &Scan, &AtomicBool, Option<(&Value, bool)>) -> Reply,
) -> Result<(String, Value)> {
    let db = database(home)?;
    let authorize = || {
        db.query_row(
            "SELECT path,identity,EXISTS(SELECT 1 FROM watch_quality q WHERE q.token=j.token),
        (SELECT CASE WHEN json_type(totals,CASE WHEN a.recipe IS NULL THEN '$.quality' ELSE '$.calculation' END)='object' THEN version END
         FROM watch_history h WHERE h.token=j.token ORDER BY serial DESC LIMIT 1),
        a.recipe,a.original
        FROM data_grants JOIN watch_jobs j USING(token,owner) LEFT JOIN watch_calculations a USING(token),watch_service
         WHERE token=?1 AND owner=?2 AND enabled AND NOT paused AND lease=?3 AND epoch=?4",
            params![token, owner, lease, epoch],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .map_err(|_| EXPIRED)
    };
    let grant = authorize()?;
    let (path, expected, counts, prior, raw, original) = &grant;
    let recipe = raw
        .as_deref()
        .map(super::watch::recheck::recipe)
        .transpose()?;
    let quality = *counts || recipe.is_some();
    // The background service may inspect local volumes only.
    check(cancel)?;
    if !super::local_volume::permits(Path::new(&path)) {
        return Err(MISSING);
    }
    use std::os::fd::AsRawFd;
    check_boundary(Path::new(&path))?;
    let handle = open_source(Path::new(&path))?;
    let mut volume = std::mem::MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: the descriptor remains open until the initialized statfs is checked.
    unsafe {
        if libc::fstatfs(handle.as_raw_fd(), volume.as_mut_ptr()) != 0
            || volume.assume_init().f_flags & libc::MNT_LOCAL as u32 == 0
        {
            return Err(MISSING);
        }
    }
    let path = Path::new(path);
    if quality && !quality_source(path) {
        return Err(MISSING);
    }
    let mut scan = Scan {
        refs_only: !quality,
        ..Scan::default()
    };
    match scan.add(token, path, expected, cancel, &None) {
        Ok(()) => {
            let summary = &scan.refs[0];
            let sizes = summary["formatBytes"]
                .as_object()
                .ok_or(INVALID)?
                .iter()
                .map(|(k, v)| Ok((k.to_string(), v.as_u64().ok_or(INVALID)?.to_string())))
                .collect::<Result<BTreeMap<_, _>>>()?;
            let version = scan.version();
            let mut totals = json!({"files":summary["files"],"skipped":scan.skipped,
                "bytes":summary["bytes"].as_u64().ok_or(INVALID)?.to_string(),
                "formats":summary["formats"],"formatBytes":sizes});
            if quality && prior.as_ref() != Some(&version) {
                if authorize()? != grant {
                    return Err(EXPIRED);
                }
                let baseline = original.as_ref() == Some(&version);
                if recipe.is_some() && prior.is_none() && !baseline {
                    return Err("data_baseline");
                }
                let result = run(home, &scan, cancel, recipe.as_ref().map(|r| (r, baseline)))?;
                check(cancel)?;
                if authorize()? != grant || !super::local_volume::permits(path) {
                    return Err(EXPIRED);
                }
                let mut after = Scan {
                    refs_only: true,
                    ..Scan::default()
                };
                after.add(token, path, expected, cancel, &None)?;
                if after.refs != scan.refs {
                    return Err(CHANGED);
                }
                if let Some(ref spec) = recipe {
                    totals["calculation"] =
                        super::watch::recheck::verified(&result, &version, spec)?;
                } else {
                    totals["quality"] = super::watch::verified_counts(
                        &result,
                        &version,
                        matches!(extension(path).as_str(), "csv" | "tsv"),
                    )?;
                }
            }
            Ok((version, totals))
        }
        // Removing the final file is a change too. The grant root still has to exist.
        Err("data_empty") if !quality && identity(&metadata(path)?) == *expected => Ok((
            format!("{:x}", Sha256::digest(format!("empty:{}", scan.skipped))),
            json!({"files":0,"bytes":"0","formats":{},"formatBytes":{},"skipped":scan.skipped}),
        )),
        Err(e) => Err(e),
    }
}

// Only native, re-verified local PDF grants may request another pass.
// A marker is internal control flow. It must never become a chat result.
#[derive(Default)]
struct IndexPasses {
    completed: u64,
    indexed: u64,
    peak: u64,
    ingest: u64,
    elapsed: u64,
    applied: Option<worker::AppliedBudget>,
    // Two consecutive validated, short warning passes within this request only.
    short_peaks: [u64; 2],
}

impl IndexPasses {
    fn advance(
        &mut self,
        value: &mut Value,
        count: u64,
        sample: bool,
        budget: worker::AppliedBudget,
    ) -> Result<bool> {
        let marker = value.get("resumeIndex").is_some();
        if !marker && self.completed == 0 {
            return Ok(false);
        }
        if value["manifestRead"] != true || value["version"].as_str().is_none() {
            return Err(INVALID);
        }
        if marker {
            if value.as_object().map(|v| v.len()) != Some(7) || value["resumeIndex"] == 0 {
                return Err(INVALID);
            }
        } else if value["cached"] != false {
            return Err(INVALID);
        }
        let sum = |prior: u64, key: &str| {
            prior
                .checked_add(value[key].as_u64().ok_or(INVALID)?)
                .ok_or(INVALID)
        };
        let field = if marker {
            "resumeIndex"
        } else {
            "indexedFiles"
        };
        let indexed = sum(self.indexed, field)?;
        let completed = if marker {
            value["committedFiles"].as_u64().ok_or(INVALID)?
        } else {
            count
        };
        // First pass can reuse a durable prefix from an earlier request.
        // Every subsequent pass must account for exactly its new documents.
        if completed <= self.completed
            || completed > count
            || (marker && completed == count)
            || indexed > completed
            || (self.completed != 0 && sum(self.completed, field)? != completed)
        {
            return Err(INVALID);
        }
        let pass_peak = value["peakBytes"].as_u64().ok_or(INVALID)?;
        let peak = self.peak.max(pass_peak);
        let ingest = sum(self.ingest, "ingestMs")?;
        let elapsed = sum(self.elapsed, "elapsedMs")?;
        if peak == 0 {
            return Err(INVALID);
        }
        // Keep the smallest admitted watchdog across every measured pass.
        // Together with the maximum observed peak this bounds utilization
        // conservatively, even when the two extrema came from different passes.
        let applied = self.applied.map_or(budget, |prior| prior.combined(budget));
        if marker {
            // Count new documents only. committedFiles can include a durable
            // prefix from an earlier request. No partial answer trains this rule.
            let short_peaks = if sample && indexed - self.indexed <= 4 {
                [self.short_peaks[1], pass_peak]
            } else {
                [0; 2]
            };
            *self = Self {
                short_peaks,
                completed,
                indexed,
                peak,
                ingest,
                elapsed,
                applied: Some(applied),
            };
        } else {
            value["indexedFiles"] = json!(indexed);
            value["peakBytes"] = json!(peak);
            value["ingestMs"] = json!(ingest);
            value["elapsedMs"] = json!(elapsed);
            value["executionBudget"] = applied.receipt();
        }
        Ok(marker)
    }
}

#[cfg(test)]
mod index_pass_tests {
    use super::*;

    fn budget() -> worker::AppliedBudget {
        worker::AppliedBudget {
            threads: 2,
            batch: 32768,
            constrained: false,
            watchdog: 3 * (1 << 30),
        }
    }

    fn marker(done: u64) -> Value {
        json!({"committedFiles":done,"resumeIndex": 8,"manifestRead":true,"version":"fresh","elapsedMs":33,
               "ingestMs":29,"peakBytes":456})
    }

    #[test]
    fn combine_only_completed_index_work() {
        let mut progress = IndexPasses::default();
        assert!(progress.advance(&mut marker(8), 18, false, budget()).unwrap());
        let constrained = worker::AppliedBudget {
            threads: 1,
            batch: 8192,
            constrained: true,
            watchdog: 384 * (1 << 20),
        };
        assert!(progress.advance(&mut marker(16), 18, false, constrained).unwrap());
        let mut result = json!({"cached":false,"manifestRead":true,"version":"fresh","indexedFiles":2,
                                "elapsedMs":18,"ingestMs":14,"peakBytes":123,"rows":[[1]]});
        assert!(!progress.advance(&mut result, 18, false, budget()).unwrap());
        assert_eq!(result["indexedFiles"], 18);
        assert_eq!(result["elapsedMs"], 84);
        assert_eq!(result["ingestMs"], 72);
        assert_eq!(result["peakBytes"], 456);
        assert_eq!(result["rows"], json!([[1]]));
        assert_eq!(result["executionBudget"], constrained.receipt());
    }

    #[test]
    fn learn_only_newly_committed_short_warning_passes() {
        let mut progress = IndexPasses::default();
        let mut add = |done, new, peak, warning| {
            let mut m = marker(done);
            m["resumeIndex"] = json!(new);
            m["peakBytes"] = json!(peak);
            let outcome = progress.advance(&mut m, 100, warning, budget());
            (outcome, progress.short_peaks)
        };
        // A prior prefix of 40 documents is not fresh work.
        assert_eq!(add(41, 1, 225, true), (Ok(true), [0, 225]));
        assert_eq!(add(41, 1, 260, true), (Err(INVALID), [0, 225]));
        assert_eq!(add(45, 4, 204, true), (Ok(true), [225, 204]));
        assert_eq!(add(50, 5, 219, true), (Ok(true), [0; 2]));
        assert_eq!(add(51, 1, 207, true), (Ok(true), [0, 207]));
        assert_eq!(add(52, 1, 212, false), (Ok(true), [0; 2]));
    }

    #[test]
    fn reject_unsafe_or_replayed_handoffs() {
        let mut progress = IndexPasses::default();
        for (field, bad) in [
            ("resumeIndex", json!(0)),
            ("resumeIndex", json!(17)),
            ("resumeIndex", json!(-1)),
            ("manifestRead", json!(false)),
            ("peakBytes", json!(null)),
            ("elapsedMs", json!("0")),
            ("cached", json!(false)),
            ("rows", json!([])),
        ] {
            let mut row = marker(8);
            row[field] = bad;
            assert_eq!(progress.advance(&mut row, 17, false, budget()), Err(INVALID));
        }
        assert!(progress.advance(&mut marker(8), 17, false, budget()).unwrap());
        assert_eq!(
            progress.advance(&mut json!({"cached":true}), 17, false, budget()),
            Err(INVALID)
        );
        assert_eq!(progress.advance(&mut marker(8), 16, false, budget()), Err(INVALID));
        let mut overflow = marker(16);
        overflow["elapsedMs"] = json!(u64::MAX);
        assert_eq!(progress.advance(&mut overflow, 17, false, budget()), Err(INVALID));
        assert_eq!(progress.advance(&mut marker(7), 100, false, budget()), Err(INVALID));
        assert_eq!(progress.advance(&mut marker(15), 100, false, budget()), Err(INVALID));
        for n in 2..=12 {
            assert!(progress.advance(&mut marker(n * 8), 100, false, budget()).unwrap());
        }
        assert_eq!(progress.advance(&mut marker(104), 100, false, budget()), Err(INVALID));
    }
}

#[cfg(test)]
pub(super) fn scheduled_test_request(home: &Path, q: &Value) -> Reply {
    if !matches!(q["op"].as_str(),Some("inspect" | "list" | "query" | "revoke")) {
        return Err(INVALID);
    }
    process(home, q, &[], &AtomicBool::new(false), &None)
}

fn process(
    home: &Path,
    q: &Value,
    paths: &[PathBuf],
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
) -> Reply {
    let op = q["op"].as_str().ok_or(INVALID)?;
    let owner = key(&q["owner"]).map_err(|_| INVALID)?;
    let mut db = database(home)?;
    match op {
        "connect" => {
            let _slot = crate::harness::reserve_analysis()?;
            return db::connect(&db, q, cancelled);
        }
        "pick" => return register(&mut db, owner, paths, cancelled, events),
        "workspace_status" => return workspace_status(home, &db),
        "default_workspace" => return set_work(home, &mut db, None, false),
        "scratch" | "index_workspace" => {
            return match paths {
                [p] => set_work(home, &mut db, Some(p), op == "index_workspace"),
                [] => Ok(json!({"ok":false})),
                _ => Err(INVALID),
            }
        }
        "revoke" | "list" | "inspect" | "query" | "rules" | "citation" | "citation_quotes" | "verify_operands" => (),
        _ => return Err(INVALID),
    }
    let ids = q["sources"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 128)
        .ok_or(INVALID)?
        .iter()
        .map(|s| key(s).map(str::to_owned).map_err(|_| INVALID))
        .collect::<Result<Vec<_>>>()?;
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err("data_duplicate");
    }
    if op == "revoke" {
        let tx = db.transaction().map_err(|_| DISK)?;
        for id in &ids {
            db::revoke(&tx, owner, Some(id))?;
            tx.execute(
                "DELETE FROM data_grants WHERE owner=?1 AND token=?2",
                params![owner, id],
            )
            .map_err(|_| DISK)?;
        }
        tx.commit().map_err(|_| DISK)?;
        cleanup(home, &db, owner);
        return Ok(json!({"ok":true}));
    }
    let inventory = inventory_request(q)?;
    let catalog_requested = op == "inspect"
        && q["nativeCatalog"] == true
        && q.get("versions").is_some()
        && ids.len() == 1;
    let started = std::time::Instant::now();
    let mut scan = inspect(
        &db,
        owner,
        &ids,
        cancelled,
        events,
        op == "list" || op == "verify_operands" || inventory,
    )?;
    if op == "list" {
        return Ok(Value::Array(scan.refs));
    }
    if let Some(versions) = q.get("versions") {
        if versions != &Value::Array(scan.refs.iter().map(|r| r["version"].clone()).collect()) {
            return Err(CHANGED);
        }
    }
    let operand_scope = q.get("versions").is_some()
        && ids.len() == 1
        && scan.refs[0]["files"] == 1
        && scan.refs[0]["live"] != true
        && scan.skipped == 0;
    let catalog_scope = catalog_requested && scan.skipped == 0 && catalog::eligible(&scan.refs[0]);
    if catalog_scope {
        let previous = catalog::reuse(home, &db, owner, &ids[0], &scan.version()).unwrap_or(None);
        if let Some(mut result) = previous {
            check(cancelled)?;
            if inspect(&db, owner, &ids, cancelled, &None, true)?.refs != scan.refs {
                return Err(CHANGED);
            }
            check(cancelled)?;
            result["nativeCatalog"] = json!("reused");
            result["cached"] = json!(true);
            result["elapsedMs"] = json!(started.elapsed().as_millis());
            return Ok(result);
        }
    }
    if op == "verify_operands" {
        // A proof lookup is metadata work only. Keep it outside the
        // analysis slot, but validate the same grant before and after.
        let verified = operand_scope
            && operands::verify(home, &db, owner, &ids[0], &scan.version(), q).unwrap_or(false);
        check(cancelled)?;
        if inspect(&db, owner, &ids, cancelled, &None, true)?.refs != scan.refs {
            return Err(CHANGED);
        }
        check(cancelled)?;
        return Ok(json!({"verified":verified}));
    }
    let _slot = crate::harness::reserve_analysis()?;
    let mut root = None;
    let mut answer = if matches!(op,"citation"|"citation_quotes") {
        // Only a versioned, ordered local manifest may resolve a citation.
        // The common postflight below also rechecks the complete grant list.
        if q.get("versions").is_none() || scan.refs.iter().any(|r| r["live"] == true) {
            return Err(INVALID);
        }
        if op=="citation_quotes" {
            worker::citation::quotes(home,&db,owner,q,&scan,cancelled)?
        } else {
            worker::citation::render(home, q, &scan, cancelled)?
        }
    } else if inventory {
        scan.file_inventory(&q["plan"])?
    } else if op == "rules" {
        let work = work_root(home, &db)?;
        let value = worker::rules::run(home, &work, &db, q, &scan, cancelled, events, started)?;
        root = Some(work);
        value
    } else {
        let work = work_root(home, &db)?;
        let count = scan.files.len() as u64;
        let mut progress = IndexPasses::default();
        let value = loop {
            let (mut answer, sample, applied) = worker::run(
                home, &work, &db, q, &mut scan, cancelled, events, &progress, started,
            )?;
            if !progress.advance(&mut answer, count, sample, applied)? {
                break answer;
            }
            // The pipe consumed the old file list. Reacquire every grant,
            // retaining the same analysis slot and the original deadline.
            check(cancelled)?;
            let next = inspect(&db, owner, &ids, cancelled, events, false)?;
            if next.refs != scan.refs || work_root(home, &db)? != work {
                return Err(CHANGED);
            }
            scan = next;
        };
        root = Some(work);
        value
    };
    check(cancelled)?;
    // Do not award results while their source became stale or was revoked.
    if inspect(&db, owner, &ids, cancelled, &None, true)?.refs != scan.refs {
        return Err(CHANGED);
    }
    if let Some(work) = root {
        if work_root(home, &db)? != work {
            return Err(CHANGED);
        }
    } else {
        answer["elapsedMs"] = json!(started.elapsed().as_millis());
    }
    check(cancelled)?;
    if op == "query" && operand_scope && q.get("operandTurn").is_some() {
        // Issue only after the ordinary native worker and source
        // postflight passed. A ledger outage must not discard a result.
        if let Ok(Some(proof)) =
            operands::issue(home, &db, owner, &ids[0], &scan.version(), q, &answer)
        {
            answer["operandProof"] = proof;
        }
    }
    if op == "citation_quotes" {
        answer["receipt"]=worker::citation::issue_quote(&db,owner,q,&scan,&answer)?;
    }
    if op == "inspect" {
        // Only this broker can label a retained schema descriptor.
        if let Some(fields) = answer.as_object_mut() {
            fields.remove("nativeCatalog");
        }
    }
    if catalog_scope {
        // The admitted worker supplied a complete schema and source
        // postflight passed. Failure to retain this optional metadata
        // never discards the original catalog.
        if catalog::issue(home, &db, owner, &ids[0], &scan.version(), &answer).unwrap_or(false) {
            answer["nativeCatalog"] = json!("issued");
        }
    }
    check(cancelled)?;
    Ok(answer)
}

// Called inside the native journal write transaction. An already-published
// historical quote remains a saved excerpt even after its grant is removed.
// A newly published quote must still hold every grant at this commit fence.
pub(super) fn validate_quote_commit(db:&Connection,owner:&str,chat:&Value)->Result<()> {
    let Some(messages)=chat["messages"].as_array() else {return Ok(());};
    if !messages.iter().any(|m|!m["datasetQuote"].is_null()){return Ok(());}
    let old:Option<String>=db.query_row("SELECT data FROM conversations WHERE id=?1",[owner],|r|r.get(0))
        .optional().map_err(|_|DISK)?;
    let saved:Value=old.map(|v|serde_json::from_str(&v).map_err(|_|INVALID)).transpose()?.unwrap_or(Value::Null);
    let mut historical=HashSet::new();
    let mut published=None;
    let old_messages=saved["messages"].as_array();
    for (index,message) in messages.iter().enumerate(){
        let receipt=&message["datasetQuote"];
        if receipt.is_null(){continue;}
        let id=key(&message["id"]).map_err(|_|INVALID)?;
        if !historical.insert(id)||message["role"]!="assistant"||message["state"]!="done"||receipt["owner"]!=owner{
            return Err(CHANGED);
        }
        if old_messages.is_some_and(|rows|rows.iter().any(|m|
            m["id"]==id&&m["role"]=="assistant"&&m["state"]=="done"&&m["datasetQuote"]==*receipt)){continue;}
        // Only the currently pending assistant may add a native-issued quote.
        if index+1!=messages.len()||published.is_some(){return Err(CHANGED);}
        published=Some(message);
    }
    let Some(answer)=published else{return Ok(());};
    consume_quote_proof(db,owner,chat,answer,&answer["datasetQuote"])
}

// A quote report reservation consumes the same exact native-issued receipt
// while the assistant is streaming, before any Office bytes are rendered.
pub(super) fn consume_quote_proof(db:&Connection,owner:&str,chat:&Value,answer:&Value,receipt:&Value)->Result<()> {
    let messages=chat["messages"].as_array().ok_or(CHANGED)?;
    let old:Option<String>=db.query_row("SELECT data FROM conversations WHERE id=?1",[owner],|r|r.get(0))
        .optional().map_err(|_|DISK)?;
    let saved:Value=old.map(|v|serde_json::from_str(&v).map_err(|_|INVALID)).transpose()?.unwrap_or(Value::Null);
    let old_messages=saved["messages"].as_array();
    let proof=key(&receipt["proof"]).map_err(|_|CHANGED)?;
    let pending=key(&answer["id"]).map_err(|_|INVALID)?;
    let old_messages=old_messages.filter(|rows|rows.len()==messages.len()&&rows.len()>=4).ok_or(CHANGED)?;
    let old_pending=old_messages.last().ok_or(CHANGED)?;
    let current=messages.get(messages.len().checked_sub(2).ok_or(INVALID)?).ok_or(INVALID)?;
    let prior=messages.get(messages.len().checked_sub(3).ok_or(INVALID)?).ok_or(INVALID)?;
    let request=key(&current["id"]).map_err(|_|INVALID)?;
    let prior_id=key(&prior["id"]).map_err(|_|INVALID)?;
    let refs=current["datasets"].as_array().filter(|a|!a.is_empty()&&a.len()<=128).ok_or(EXPIRED)?;
    if chat["id"]!=owner||receipt["version"]!=1||receipt["owner"]!=owner||receipt["prior"]!=prior["id"]||
        current["role"]!="user"||answer["role"]!="assistant"||!matches!(answer["state"].as_str(),Some("done"|"streaming"))||
        old_pending["id"]!=pending||old_pending["role"]!="assistant"||old_pending["state"]!="streaming"||
        old_messages[messages.len()-2]!=*current||old_messages[messages.len()-3]!=*prior||
        !chat["datasets"].as_array().is_some_and(|active|active.len()==refs.len()&&active.iter().zip(refs).all(|(a,b)|
            a["id"]==b["id"]&&a["version"]==b["version"]&&a["files"]==b["files"]&&a["live"]!=true&&b["live"]!=true)){
        return Err(CHANGED);
    }
    let numbers=receipt["quotes"].as_array().filter(|v|!v.is_empty()&&v.len()<=4).ok_or(CHANGED)?
        .iter().map(|v|v["previous"].clone()).collect::<Vec<_>>();
    if current["datasetCitationRequest"]!=json!({"version":1,"prior":prior_id,"numbers":numbers}){return Err(CHANGED);}
    let ids=refs.iter().map(|r|key(&r["id"]).map(str::to_owned).map_err(|_|INVALID)).collect::<Result<Vec<_>>>()?;
    for token in &ids {
        let present:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM data_grants WHERE token=?1 AND owner=?2)",
            params![token,owner],|r|r.get(0)).map_err(|_|DISK)?;
        if !present{return Err(EXPIRED);}
    }
    let (stored_pending,stored_request,stored_prior,authored_hash,stored_scope,digest,expires):
        (String,String,String,String,String,String,u64)=db.query_row(
        "SELECT pending,request,prior,authored_hash,scope,receipt_hash,expires FROM data_quote_proofs WHERE token=?1 AND owner=?2",
        params![proof,owner],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))
        .map_err(|_|CHANGED)?;
    if stored_pending!=pending||stored_request!=request||stored_prior!=prior_id||expires<=worker::citation::quote_now()?||
        authored_hash!=worker::citation::quote_text_hash(current["content"].as_str().ok_or(INVALID)?)||
        digest!=worker::citation::quote_receipt_hash(receipt)?{
        return Err(CHANGED);
    }
    // Resolve the entire current manifest again inside the journal's grant
    // write fence. Native file versions include identity, size, mtime and ctime.
    let scan=inspect(db,owner,&ids,&AtomicBool::new(false),&None,true)?;
    if scan.refs.iter().any(|r|r["live"]==true)||receipt["sourceVersion"]!=scan.version()||
        serde_json::to_string(&scan.refs).map_err(|_|INVALID)?!=stored_scope||
        refs.iter().zip(&scan.refs).any(|(a,b)|a["id"]!=b["id"]||a["version"]!=b["version"]||a["files"]!=b["files"]){
        return Err(CHANGED);
    }
    if db.execute("DELETE FROM data_quote_proofs WHERE token=?1 AND owner=?2",params![proof,owner]).map_err(|_|DISK)?!=1{
        return Err(CHANGED);
    }
    Ok(())
}

// The retained report scope uses exact ordered grant tokens, immutable
// versions and file counts. Re-inspect before final publication, while the
// journal holds its transaction fence against revocation.
pub(super) fn validate_report_scope(db:&Connection,owner:&str,scope:&Value)->Result<()> {
    let entries=scope.as_array().filter(|r|!r.is_empty()&&r.len()<=128).ok_or(CHANGED)?;
    let ids=entries.iter().map(|r|key(&r[0]).map(str::to_owned).map_err(|_|INVALID)).collect::<Result<Vec<_>>>()?;
    let scan=inspect(db,owner,&ids,&AtomicBool::new(false),&None,true)?;
    if scan.refs.len()!=entries.len()||scan.refs.iter().zip(entries).any(|(r,e)|
        r["live"]==true||r["id"]!=e[0]||r["version"]!=e[1]||r["files"]!=e[2]){
        return Err(CHANGED);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn data(window: WebviewWindow, message: Value, events: Channel<Value>) -> Reply {
    let events = Some(events);
    if window.label() != "main" {
        return Err("wrong_window");
    }
    let op = message["op"].as_str().ok_or(INVALID)?;
    let owner = key(&message["owner"]).map_err(|_| INVALID)?;
    let id = key(&message["id"]).map_err(|_| INVALID)?;
    if serde_json::to_vec(&message).map_err(|_| INVALID)?.len() > 256 * 1024 {
        return Err(LIMIT);
    }
    if op == "stop" {
        if let Some((source, cancel)) = ACTIVE.lock().map_err(|_| UNAVAILABLE)?.get(id) {
            if source == owner {
                cancel.store(true, Ordering::Release)
            }
        }
        return Ok(Value::Null);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = ACTIVE.lock().map_err(|_| UNAVAILABLE)?;
        if jobs.len() >= 6 || jobs.contains_key(id) {
            return Err(BUSY);
        }
        jobs.insert(id.to_owned(), (owner.to_owned(), cancelled.clone()));
    }
    let job = Job(id.to_owned());
    let paths = if matches!(op, "pick" | "scratch" | "index_workspace") {
        let _lock = PICKER.try_lock().map_err(|_| BUSY)?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let work = op != "pick";
        let large = op == "index_workspace";
        let hebrew = message["locale"] == "he";
        window
            .run_on_main_thread(move || {
                let _ = tx.send(choose(work, hebrew, large));
            })
            .map_err(|_| UNAVAILABLE)?;
        rx.await.map_err(|_| UNAVAILABLE)??
    } else {
        Vec::new()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _job = job;
        process(&storage()?, &message, &paths, &cancelled, &events)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[cfg(test)]
mod tests {
    use super::*;
    const OWNER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    fn req(home: &Path, q: Value) -> Reply {
        let mut q = q;
        if q.get("owner").is_none() {
            q["owner"] = json!(OWNER)
        }
        process(home, &q, &[], &AtomicBool::new(false), &None)
    }
    fn select(home: &Path, path: &Path) -> Value {
        process(
            home,
            &json!({"op":"pick","owner":OWNER}),
            &[path.to_owned()],
            &AtomicBool::new(false),
            &None,
        )
        .unwrap()[0]
            .clone()
    }
    fn sample() -> tree::Scratch {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        fs::write(
            home.0.join("sales.csv"),
            "Name,Amount\nEarth,1.10\nMars,2.20\nVenus,3.50\n",
        )
        .unwrap();
        home
    }
    fn sum_plan(table: &Value) -> Value {
        json!({"kind":"query","table":table,"join":"","filters":[],"group":[],
            "metrics":[{"op":"sum","column":"Amount","other":""}],"sort":"","limit":10})
    }

    #[test]
    fn citation_binds_slot_owner_and_ordered_versions() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let folder = home.0.join("notes");
        fs::create_dir(&folder).unwrap();
        let src = folder.join("note.md");
        fs::write(&src, "first\nsecond\nthird\n").unwrap();
        let other = home.0.join("note.md");
        fs::write(&other, "other text").unwrap();
        let a = select(&home.0, &other);
        let b = select(&home.0, &folder);
        let q = json!({
            "op":"citation", "sources":[a["id"],b["id"]], "versions":[a["version"],b["version"]],
            "target":{"kind":"line","slot":1,"number":2,"offset":0}
        });
        let result = req(&home.0, q.clone()).unwrap();
        assert_eq!(result["preview"]["lines"][1]["text"], "second");
        assert_eq!(result["target"], q["target"]);
        assert_eq!(result["name"], "note.md");
        assert!(!result.to_string().contains(folder.to_str().unwrap()));
        for slot in [json!("1"), json!(-1), json!(2), json!(0.5)] {
            let mut bad = q.clone();
            bad["target"]["slot"] = slot;
            assert_eq!(req(&home.0, bad), Err(INVALID));
        }
        for field in ["kind", "number", "offset", "path"] {
            let mut bad = q.clone();
            bad["target"][field] = json!("../other.txt");
            assert_eq!(req(&home.0, bad), Err(INVALID));
        }
        let mut bad = q.clone();
        bad["owner"] = json!(OTHER);
        assert_eq!(req(&home.0, bad), Err(EXPIRED));
        let mut bad = q.clone();
        bad["sources"] = json!([b["id"],a["id"]]);
        assert_eq!(req(&home.0, bad), Err(CHANGED));
        let mut bad = q.clone();
        bad.as_object_mut().unwrap().remove("versions");
        assert_eq!(req(&home.0, bad), Err(INVALID));
        fs::write(&src, "replaced").unwrap();
        assert_eq!(req(&home.0, q.clone()), Err(CHANGED));
        fs::write(folder.join("SOULDEX-EXCLUDE"), "").unwrap();
        assert_eq!(req(&home.0, q), Err(EXCLUDED));
    }

    #[test]
    fn marked_subtrees_never_reach_manifests_worker_roots_or_watches() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let root = home.0.join("collection");
        let public = root.join("reference data");
        let mixed = root.join("mixed");
        let sealed = mixed.join("quarantine");
        let hidden = root.join("protected");
        for dir in [&public, &sealed, &hidden] {
            fs::create_dir_all(dir).unwrap();
        }
        fs::write(public.join("use.csv"), "id\n1").unwrap();
        fs::write(mixed.join("visible.md"), "note").unwrap();
        fs::write(sealed.join("do-not-index.xml"), "unreadable").unwrap();
        fs::write(hidden.join("omit.csv"), "omitted").unwrap();
        fs::write(sealed.join("SOULDEX-EXCLUDE"), "").unwrap();
        std::os::unix::fs::symlink("missing", hidden.join(".souldex-exclude")).unwrap();
        let mut db = database(&home.0).unwrap();
        let stop = AtomicBool::new(false);
        let grant = register(&mut db, OWNER, std::slice::from_ref(&root), &stop, &None).unwrap();
        let id = grant[0]["id"].as_str().unwrap();
        for excluded in [&sealed, &hidden, &sealed.join("do-not-index.xml")] {
            assert_eq!(register(&mut db, OWNER, std::slice::from_ref(excluded), &stop, &None), Err(EXCLUDED));
        }
        let mut scan = Scan::default();
        scan.add(
            id,
            &root,
            &identity(&metadata(&root).unwrap()),
            &stop,
            &None,
        )
        .unwrap();
        assert_eq!(scan.refs[0]["files"], 2);
        assert_eq!(scan.refs[0]["skipped"], 2);
        assert_eq!(scan.refs[0]["formats"], json!({"csv":1,"md":1}));
        assert_eq!(scan.files.len(), 2);
        assert_eq!(scan.roots.len(), 2);
        assert!(scan.roots.contains(&public) && scan.roots.contains(&mixed.join("visible.md")));
        let payload = json!([scan.files, scan.refs]).to_string();
        for text in ["quarantine", "do-not-index", "omit.csv", "protected"] {
            assert!(!payload.contains(text));
        }
        db.execute("INSERT INTO watch_service(id,enabled) VALUES(1,1)", []).unwrap();
        db.execute("INSERT INTO watch_jobs(owner,token,minutes,version,lease) VALUES(?1,?2,15,?3,'active')",
            params![OWNER,id,scan.version()]).unwrap();
        fs::write(sealed.join("ignored.txt"), "change").unwrap();
        let (version, totals) = watch_version(&home.0, OWNER, id, "active", 0, &stop).unwrap();
        assert_eq!(version, scan.version());
        assert_eq!(totals["files"], 2);
        assert_eq!(totals["skipped"], 2);
        fs::write(root.join("SOULDEX-EXCLUDE"), "stop").unwrap();
        assert_eq!(watch_version(&home.0, OWNER, id, "active", 0, &stop), Err(EXCLUDED));
    }

    #[test]
    fn scheduled_counts_refuse_changed_input_or_revoked_grants() {
        let home = sample();
        let path = home.0.join("sales.csv");
        let grant = select(&home.0, &path);
        let token = grant["id"].as_str().unwrap();
        let db = database(&home.0).unwrap();
        db.execute("INSERT INTO watch_service(id,enabled) VALUES(1,1)", [])
            .unwrap();
        db.execute(
            "INSERT INTO watch_jobs(token,owner,minutes,version,lease)
            VALUES(?1,?2,60,'v','lease')",
            params![token, OWNER],
        )
        .unwrap();
        db.execute("INSERT INTO watch_quality VALUES(?1)", [token])
            .unwrap();
        let flag = AtomicBool::new(false);
        let stale = watch_scan(&home.0, OWNER, token, "lease", 0, &flag, |_, _, _, _| {
            fs::write(&path, "Name,Amount\nMars,0\n").unwrap();
            Ok(Value::Null)
        });
        assert_eq!(stale, Err(CHANGED));
        let revoked = watch_scan(&home.0, OWNER, token, "lease", 0, &flag, |_, _, _, _| {
            db.execute("DELETE FROM data_grants", []).unwrap();
            Ok(Value::Null)
        });
        assert_eq!(revoked, Err(EXPIRED));
        assert_eq!(
            req(&home.0, json!({"op":"quality","sources":[token]})),
            Err(INVALID)
        );
    }

    #[test]
    fn member_metadata_stays_under_the_pinned_directory() {
        use std::os::unix::fs::symlink;
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let root = home.0.join("selected");
        let moved = home.0.join("moved");
        fs::create_dir_all(root.join("docs")).unwrap();
        let member = "docs/readme.md";
        fs::write(root.join(member), include_bytes!("../../../README.md")).unwrap();
        let grant = select(&home.0, &root);
        let handle = open_source(&root).unwrap();
        let original = identity(&metadata(&root.join(member)).unwrap());
        let read = |name: &str| member_metadata(&handle, name).map(|m| identity(&m));
        assert_eq!(read(member).unwrap(), original);
        for invalid in [
            "",
            ".",
            "..",
            "/docs/readme.md",
            "docs/",
            "docs//readme.md",
            "docs/./readme.md",
            "docs/../docs/readme.md",
            "../selected/docs/readme.md",
            "docs/readme.md\0.txt",
        ] {
            assert_eq!(read(invalid), Err(INVALID), "{invalid:?}");
        }
        symlink(member, root.join("leaf.md")).unwrap();
        symlink("docs", root.join("parent")).unwrap();
        assert_eq!(read("leaf.md"), Err(MISSING));
        assert_eq!(read("parent/readme.md"), Err(MISSING));

        // Swapping the directory must neither redirect an open descriptor
        // nor preserve authorization for the replacement at its old name.
        fs::rename(&root, &moved).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::copy(moved.join(member), root.join(member)).unwrap();
        assert_ne!(identity(&metadata(&root.join(member)).unwrap()), original);
        assert_eq!(read(member).unwrap(), original);
        assert_eq!(
            req(&home.0, json!({"op":"list","sources":[grant["id"]]})),
            Err(CHANGED)
        );
        fs::remove_file(moved.join(member)).unwrap();
        assert_eq!(read(member), Err(MISSING));
    }

    fn file_plan() -> Value {
        json!({"kind":"overview","inventory":"files","table":"*","join":"","left":"","right":"",
               "terms":"","filters":[],"group":[],"metrics":[],"sort":"","descending":false,
               "limit":0,"format":"none","explain":false})
    }

    #[test]
    fn inventory_request_rejects_operations_that_would_change_scope() {
        let query = json!({"op":"query","plan":file_plan()});
        assert_eq!(inventory_request(&query), Ok(true));
        for (field, value) in [
            ("kind", json!("query")),
            ("table", json!("t0")),
            ("join", json!("t1")),
            ("terms", json!("attached")),
            ("filters", json!([{"column":"Files","op":">","value":"1"}])),
            ("filters", Value::Null),
            ("metrics", json!([{"op":"sum"}])),
            ("group", json!(["Format"])),
            ("sort", json!("Bytes")),
            ("limit", json!(1)),
            ("descending", json!(true)),
            ("format", json!("xlsx")),
            ("sql", json!("SELECT COUNT(*) FROM t0")),
            ("program", json!("")),
            ("unknown", json!(false)),
        ] {
            let mut changed = query.clone();
            changed["plan"][field] = value;
            assert_eq!(inventory_request(&changed), Err("data_plan"), "{field}");
        }
        let mut other = query.clone();
        other["plan"]["inventory"] = json!("documents");
        assert_eq!(inventory_request(&other), Ok(false));
        let mut inspect = query;
        inspect["op"] = json!("inspect");
        assert_eq!(inventory_request(&inspect), Ok(false));
    }

    #[test]
    fn file_inventory_checks_each_grant_before_combining_formats() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let root = home.0.join("collection");
        fs::create_dir_all(root.join("nested")).unwrap();
        let data = include_bytes!("../../../scripts/data-requirements.txt");
        let office = include_bytes!("../../../scripts/office-requirements.txt");
        let package = include_bytes!("../../../package.json");
        fs::write(root.join("nested/data.TXT"), data).unwrap();
        fs::write(root.join("package.json"), package).unwrap();
        let single = home.0.join("office.txt");
        fs::write(&single, office).unwrap();
        std::os::unix::fs::symlink(&single, root.join("skipped.txt")).unwrap();
        let stop = AtomicBool::new(false);
        let mut scan = Scan {
            refs_only: true,
            ..Scan::default()
        };
        for path in [&root, &single] {
            let stamp = identity(&metadata(path).unwrap());
            scan.add(&token(), path, &stamp, &stop, &None).unwrap();
        }
        assert!(scan.files.is_empty());
        assert_eq!(scan.refs[0]["formats"], json!({"json":1,"txt":1}));
        assert_eq!(
            scan.refs[0]["formatBytes"],
            json!({"json":package.len(),"txt":data.len()})
        );
        assert_eq!(scan.refs[1]["formatBytes"], json!({"txt":office.len()}));
        let plan = file_plan();
        let answer = scan.file_inventory(&plan).unwrap();
        assert_eq!(answer["version"], scan.version());
        assert_eq!(
            answer["rows"],
            json!([
                ["json", "1", package.len().to_string()],
                ["txt", "2", (data.len() + office.len()).to_string()]
            ])
        );
        assert_eq!(answer["matched"], "3");
        assert_eq!(answer["total"], "3");
        assert_eq!(answer["complete"], false);
        assert_eq!(answer["warnings"], json!(["Skipped entries: 1"]));
        assert!(!answer.to_string().contains("skipped.txt"));
        assert!(!answer.to_string().contains("/private/"));

        // A transfer between grants preserves the combined byte count.
        let original = scan.refs.clone();
        scan.refs[0]["formatBytes"]["txt"] = json!(data.len() + 1);
        scan.refs[1]["formatBytes"]["txt"] = json!(office.len() - 1);
        assert_eq!(scan.file_inventory(&plan), Err("data_coverage"));
        scan.refs = original;
        scan.refs[0]["files"] = json!(1);
        assert_eq!(scan.file_inventory(&plan), Err("data_coverage"));
        scan.refs[0]["files"] = json!(2);
        scan.refs[0]["formatBytes"]["md"] = json!(0);
        assert_eq!(scan.file_inventory(&plan), Err("data_coverage"));
        scan.refs[0]["formatBytes"] = json!({"txt":data.len()});
        assert_eq!(scan.file_inventory(&plan), Err(INVALID));
    }

    #[test]
    fn file_inventory_query_checks_owner_version_revocation_and_live_scope() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let path = home.0.join("package.json");
        let bytes = include_bytes!("../../../package.json");
        fs::write(&path, bytes).unwrap();
        let grant = select(&home.0, &path);
        let ids = json!([grant["id"]]);
        let query =
            json!({"op":"query","sources":ids,"versions":[grant["version"]],"plan":file_plan()});
        let answer = req(&home.0, query.clone()).unwrap();
        assert_eq!(answer["manifestOnly"], true);
        assert_eq!(answer["complete"], true);
        assert_eq!(answer["version"], grant["version"]);
        assert_eq!(
            answer["rows"],
            json!([["json", "1", bytes.len().to_string()]])
        );
        assert!(answer.get("indexedFiles").is_none());
        let mut denied = query.clone();
        denied["owner"] = json!(OTHER);
        assert_eq!(req(&home.0, denied), Err(EXPIRED));
        let mut filtered = query.clone();
        filtered["plan"]["filters"] = json!([{"column":"Format","op":"=","value":"md"}]);
        assert_eq!(req(&home.0, filtered), Err("data_plan"));
        fs::write(&path, &bytes[..bytes.len() - 1]).unwrap();
        assert_eq!(req(&home.0, query.clone()), Err(CHANGED));
        req(&home.0, json!({"op":"revoke","sources":ids})).unwrap();
        assert_eq!(req(&home.0, query), Err(EXPIRED));

        // Only the local grant record is needed. No server, credentials
        // or Keychain access should be involved in a file inventory.
        let conn = database(&home.0).unwrap();
        let id = token();
        conn.execute(
            "INSERT INTO data_servers(token,owner,label,signature) VALUES(?1,?2,'local','schema')",
            params![id, OWNER],
        )
        .unwrap();
        let live = db::lookup(&conn, OWNER, &id).unwrap().unwrap();
        let query =
            json!({"op":"query","sources":[id],"versions":[live["version"]],"plan":file_plan()});
        assert_eq!(req(&home.0, query), Err("data_plan"));
    }

    // Test binary only. The Node integration supplies a directory and an
    // independent reference. Never add a path-based command to the webview.
    // For an opt-in persistent QA run, create a private, empty child of the
    // benchmark work directory named .souldex-qa-collection-<32 hex digits>.
    // Add a mode-600 QA_COLLECTION_SESSION file containing the marker below.
    // Set SOULDEX_TEST_DOCUMENT_SESSION and its _MODE (create/attach/revoke).
    // For external index work, also select a private internal home container
    // .souldex-qa-home-<same id> with a mode-600 QA_COLLECTION_HOME marker
    // and set SOULDEX_TEST_DOCUMENT_SESSION_HOME. This preserves quotas.
    // EOF preserves only this marked session. Revoke uses the native broker
    // and leaves the caller-owned directory for deliberate disposal.
    #[test]
    #[ignore = "run through data-native-collection.test.mjs on an authorized local collection"]
    fn local_collection_session() {
        use std::io::{self, BufRead, Read, Write};
        const MARKER: &str = "QA_COLLECTION_SESSION";
        const MAGIC: &str = "souldex-qa-collection-session-v1\n";
        const HOME_MARKER: &str = "QA_COLLECTION_HOME";
        const HOME_MAGIC: &str = "souldex-qa-collection-home-v1\n";
        const BINDING: &str = "binding.json";

        fn input(key: &str) -> PathBuf {
            let raw = PathBuf::from(std::env::var_os(key).expect("set test directory"));
            assert!(raw.is_absolute() && raw.is_dir() && !raw.is_symlink());
            fs::canonicalize(raw).unwrap()
        }
        fn send(value: Value) {
            println!("\nSD_RESULT={value}");
            io::stdout().flush().unwrap();
        }
        fn stamp(path: &Path) -> String {
            identity(&private_directory(path).unwrap())
        }
        fn private_file(path: &Path, strict: bool) -> fs::File {
            let file = open_source(path).unwrap();
            let meta = file.metadata().unwrap();
            let mask = if strict { 0o077 } else { 0o022 };
            // SAFETY: no preconditions for geteuid. The nofollow open also
            // rejects symlink parents. Hard links cannot alias another DB.
            assert!(
                meta.is_file() && meta.nlink() == 1 && meta.uid() == unsafe { libc::geteuid() }
            );
            assert_eq!(meta.mode() & mask, 0);
            file
        }
        fn qa_path(path: &Path) {
            // Never select an application journal directory as either the
            // test home container, the work directory or the corpus.
            let mut private = false;
            for part in path.iter() {
                let name = part.to_string_lossy().to_ascii_lowercase();
                assert!(!(private && (name == "studio" || name.starts_with("studio-"))));
                private = name == ".private";
            }
        }
        fn marker(path: &Path, name: &str, magic: &str) {
            let mut text = String::new();
            private_file(&path.join(name), true)
                .take(128)
                .read_to_string(&mut text)
                .unwrap();
            assert_eq!(text, magic);
        }
        fn audit_tree(root: &Path, device: u64, depth: u8) {
            assert!(depth <= 16);
            // Check metadata only. Never read source or index contents here.
            for entry in fs::read_dir(root).unwrap() {
                let entry = entry.unwrap();
                let meta = entry.path().symlink_metadata().unwrap();
                // SAFETY: geteuid needs no arguments.
                assert!(meta.dev() == device && meta.uid() == unsafe { libc::geteuid() });
                assert_eq!(meta.mode() & 0o022, 0);
                if meta.is_dir() {
                    audit_tree(&entry.path(), device, depth + 1);
                } else {
                    assert!(meta.is_file() && meta.nlink() == 1);
                }
            }
        }
        fn initialize(home: &Path, work: &Path, corpus: &Path, large: bool, dual_law: bool) -> Value {
            let op = if large { "index_workspace" } else { "scratch" };
            let selected = process(
                home,
                &json!({"op":op,"owner":OWNER}),
                &[work.to_owned()],
                &AtomicBool::new(false),
                &None,
            )
            .unwrap();
            assert_eq!(selected["ok"], true);
            if !dual_law {
                return select(home, corpus);
            }
            // This opt-in fixture admits exactly two synthetic files in its
            // existing isolated corpus; arbitrary hosts and paths cannot be passed.
            assert!(!large);
            assert_eq!(fs::read_dir(corpus).unwrap().count(), 2);
            let paths = ["source-first.csv", "source-second.csv"].map(|name| corpus.join(name));
            for path in &paths {
                private_file(path, false);
            }
            json!(paths.map(|path| select(home, &path)))
        }
        fn revoke(home: &Path, ids: &Value) {
            assert_eq!(
                req(home, json!({"op":"revoke","sources":ids})).unwrap()["ok"],
                true
            );
            assert_eq!(req(home, json!({"op":"list","sources":ids})), Err(EXPIRED));
        }
        fn checkpoint(binding: &Value, mode: &str) -> Value {
            // Bind the driver receipt to every persisted identity, including
            // the source stamp and ordered versions, without disclosing paths.
            let hash = format!("{:x}", Sha256::digest(serde_json::to_vec(binding).unwrap()));
            json!({"mode":mode,"binding":hash,"sources":binding["sources"],"versions":binding["versions"]})
        }
        fn serve(home: &Path, grant: Value, saved: Option<Value>) {
            let dual = grant.is_array();
            let (ids, versions, mut ready) = if dual {
                assert!(saved.is_none());
                let grants = grant.as_array().unwrap();
                assert_eq!(grants.len(), 2);
                assert_ne!(grants[0]["id"], grants[1]["id"]);
                (
                    json!([grants[0]["id"], grants[1]["id"]]),
                    json!([grants[0]["version"], grants[1]["version"]]),
                    json!({"grant":grants[0],"grants":grants,"owner":OWNER}),
                )
            } else {
                (
                    json!([grant["id"]]),
                    json!([grant["version"]]),
                    json!({"grant":grant,"owner":OWNER}),
                )
            };
            if let Some(info) = &saved {
                ready["checkpoint"] = info.clone();
            }
            send(ready);
            for line in io::stdin().lock().lines() {
                let line = line.unwrap();
                assert!(line.len() <= 256 * 1024);
                let q: Value = serde_json::from_str(&line).unwrap();
                assert_eq!(q["owner"], OWNER);
                if dual && q["sources"].as_array().is_some_and(|a| a.len() == 1) {
                    let at = ids.as_array().unwrap().iter()
                        .position(|id| id == &q["sources"][0]).unwrap();
                    assert_eq!(q["versions"], json!([versions[at]]));
                } else {
                    assert_eq!(q["sources"], ids);
                    assert_eq!(q["versions"], versions);
                }
                // Opt-in operand tests may round-trip the single QA
                // conversation through its actual isolated native journal.
                if saved.is_some()
                    && std::env::var("SOULDEX_TEST_OPERAND_JOURNAL").as_deref() == Ok("1")
                    && matches!(q["op"].as_str(), Some("journal_save" | "journal_load"))
                {
                    let request = if q["op"] == "journal_save" {
                        assert_eq!(q["chat"]["id"], OWNER);
                        json!({"op":"save","id":OWNER,"rev":q["rev"],"chat":q["chat"]})
                    } else {
                        json!({"op":"list"})
                    };
                    let result = super::super::journal(home, &request);
                    send(match result {
                        Ok(answer) => json!({"answer":answer}),
                        Err(error) => json!({"error":error}),
                    });
                    continue;
                }
                // A mixed-collection acceptance runs the real editable
                // document publisher inside this same marked QA journal.
                // No caller-specified path or unrelated owner is admitted.
                if saved.is_some()
                    && std::env::var("SOULDEX_TEST_MIXED_INVESTIGATION").as_deref() == Ok("1")
                    && q["op"] == "fixture_document"
                {
                    let message = &q["message"];
                    assert_eq!(message["id"], OWNER);
                    assert!(matches!(
                        message["op"].as_str(),
                        Some("write_document" | "verify_document" | "read_saved_office" | "write_staged_report" | "recover_staged_report")
                    ));
                    let result = if matches!(message["op"].as_str(),Some("write_staged_report"|"recover_staged_report")) {
                        super::super::grouped_report_stage::handle(home,message)
                    } else {
                        super::super::documents::handle(&home.join("documents"), message)
                    };
                    send(match result {
                        Ok(answer) => json!({"answer":answer}),
                        Err(error) => json!({"error":error}),
                    });
                    continue;
                }
                if saved.is_some()
                    && std::env::var("SOULDEX_TEST_MIXED_INVESTIGATION").as_deref() == Ok("1")
                    && q["op"] == "fixture_report_stage_status"
                {
                    let version=super::super::key(&q["version"]).unwrap();
                    let answer=super::super::grouped_report_stage::fixture_status(home,OWNER,version);
                    send(match answer {
                        Ok(answer)=>json!({"answer":answer}),
                        Err(error)=>json!({"error":error}),
                    });
                    continue;
                }
                // An additional opt-in probe constructs a fixed second
                // synthetic conversation from an actually committed quote
                // report. It cannot select a user path or arbitrary owner.
                if saved.is_some()
                    && std::env::var("SOULDEX_TEST_QUOTE_REPORT_REFERENCES").as_deref()==Ok("1")
                    && q["op"]=="fixture_foreign_quote_reference"
                {
                    let version=super::super::key(&q["version"]).unwrap();
                    let status=super::super::grouped_report_stage::fixture_status(home,OWNER,version).unwrap();
                    assert_eq!(status["state"],"committed");assert_eq!(status["kind"],"quote");
                    let db=super::super::database(home).unwrap();
                    let stored:String=db.query_row("SELECT data FROM conversations WHERE id=?1",[OWNER],|r|r.get(0)).unwrap();
                    let chat:Value=serde_json::from_str(&stored).unwrap();
                    let original=chat["messages"].as_array().unwrap().iter().find(|m|m["writing"]["id"]==version).unwrap();
                    let receipt=&original["writing"];
                    assert_eq!(receipt["owner"],OWNER);
                    let foreign="cd".repeat(16);
                    assert_ne!(foreign,OWNER);
                    let writing=match q["variant"].as_str(){
                        Some("primary")=>receipt.clone(),
                        Some("alternate")=>json!({"id":"de".repeat(16),"owner":foreign,"format":"pdf","title":"Synthetic foreign control",
                            "body":"Synthetic foreign control","hash":"ab".repeat(32),"bytes":1,"name":"control.pdf","alternate":receipt}),
                        _=>panic!("unknown reference control"),
                    };
                    drop(db);
                    let request=json!({"op":"save","id":foreign,"rev":0,"chat":{"id":foreign,"title":"Synthetic foreign control",
                        "versions":[],"messages":[{"role":"assistant","id":"ef".repeat(16),"state":"done","content":"Synthetic reference","writing":writing}]}});
                    let result=super::super::journal(home,&request);
                    send(match result {Ok(answer)=>json!({"answer":answer}),Err(error)=>json!({"error":error})});
                    continue;
                }
                assert!(
                    matches!(
                        q["op"].as_str(),
                        Some("list" | "inspect" | "query" | "rules" | "verify_operands")
                    ) || dual && q["op"] == "revoke" || saved.is_some()
                        && std::env::var("SOULDEX_TEST_MIXED_INVESTIGATION").as_deref() == Ok("1")
                        && matches!(q["op"].as_str(),Some("revoke"|"citation"|"citation_quotes"))
                );
                if saved.is_some() {
                    assert!(q.as_object().is_some_and(|o| o.keys().all(|k| matches!(
                        k.as_str(),
                        "id" | "op"
                            | "owner"
                            | "sources"
                            | "versions"
                            | "plan"
                            | "hint"
                            | "threads"
                            | "batch"
                            | "passages"
                            | "operandTurn"
                            | "operandScope"
                            | "operands"
                            | "nativeCatalog" | "target" | "targets" | "turn" | "request" | "numbers"
                    ))));
                }
                let started = std::time::Instant::now();
                let result = req(home, q);
                let elapsed = started.elapsed().as_millis();
                send(match result {
                    Ok(answer) => json!({"answer":answer,"nativeMs":elapsed}),
                    Err(error) => json!({"error":error,"nativeMs":elapsed}),
                });
            }
            if saved.is_none() {
                if dual {
                    // Tests may already have withdrawn one of the grants.
                    for id in ids.as_array().unwrap() {
                        let single = json!([id]);
                        if req(home, json!({"op":"list","sources":single})).is_ok() {
                            revoke(home, &single);
                        }
                    }
                } else {
                    revoke(home, &ids);
                }
            }
        }

        let base = input("SOULDEX_TEST_DOCUMENT_WORK");
        let large = std::env::var("SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE").as_deref() == Ok("1");
        let dual_law = std::env::var("SOULDEX_TEST_DUAL_LAW").as_deref() == Ok("1");
        let Some(raw) = std::env::var_os("SOULDEX_TEST_DOCUMENT_SESSION") else {
            assert!(std::env::var_os("SOULDEX_TEST_DOCUMENT_SESSION_MODE").is_none());
            assert!(std::env::var_os("SOULDEX_TEST_DOCUMENT_SESSION_HOME").is_none());
            let corpus = input("SOULDEX_TEST_DOCUMENT_DIR");
            assert!(!base.starts_with(&corpus) && !corpus.starts_with(&base));
            let work = tree::Scratch::new(&base).unwrap();
            let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
            let grant = initialize(&home.0, &work.0, &corpus, large, dual_law);
            serve(&home.0, grant, None);
            return;
        };

        assert!(!dual_law);
        let mode = std::env::var("SOULDEX_TEST_DOCUMENT_SESSION_MODE")
            .expect("set create, attach or revoke");
        assert!(matches!(mode.as_str(), "create" | "attach" | "revoke"));
        let session = PathBuf::from(raw);
        assert!(session.is_absolute() && session.parent() == Some(base.as_path()));
        let session_id = session
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix(".souldex-qa-collection-"))
            .unwrap();
        assert!(key(&json!(session_id)).is_ok());
        qa_path(&base);
        private_directory(&base).unwrap();
        let session_stamp = stamp(&session);
        let lock = worker::lock(&session).unwrap();
        assert_eq!(identity(&lock.metadata().unwrap()), session_stamp);
        marker(&session, MARKER, MAGIC);
        let (home_base, home_lock) =
            if let Some(raw) = std::env::var_os("SOULDEX_TEST_DOCUMENT_SESSION_HOME") {
                let path = PathBuf::from(raw);
                assert!(path.is_absolute() && !path.starts_with(&base) && !base.starts_with(&path));
                let expected = format!(".souldex-qa-home-{session_id}");
                assert_eq!(
                    path.file_name().and_then(|n| n.to_str()),
                    Some(expected.as_str())
                );
                qa_path(&path);
                let stamp = stamp(&path);
                let lock = worker::lock(&path).unwrap();
                assert_eq!(identity(&lock.metadata().unwrap()), stamp);
                marker(&path, HOME_MARKER, HOME_MAGIC);
                (path, Some(lock))
            } else {
                (session.clone(), None)
            };
        let home_base_stamp = stamp(&home_base);
        // The ephemeral helper's home lives on this volume. Keep the same
        // internal/external classification for native quota accounting.
        let home_device = metadata(&home_base).unwrap().dev();
        let work_device = metadata(&session).unwrap().dev();
        assert_eq!(
            home_device,
            metadata(Path::new("/private/tmp")).unwrap().dev(),
            "External work requires a separately marked internal QA home"
        );
        if mode == "create" && large {
            assert_eq!(
                home_device, work_device,
                "Large index workspaces must be on the home volume"
            );
        }
        let home = home_base.join("home");
        let work = session.join("work");
        let journal = home.join("conversations.sqlite");
        let corpus = (mode != "revoke").then(|| input("SOULDEX_TEST_DOCUMENT_DIR"));
        if let Some(corpus) = &corpus {
            qa_path(corpus);
            assert!(!base.starts_with(corpus) && !corpus.starts_with(&base));
            assert!(!home_base.starts_with(corpus) && !corpus.starts_with(&home_base));
        }

        if mode == "create" {
            assert_eq!(fs::read_dir(&session).unwrap().count(), 1);
            // The private test home is created here, never resolved using
            // storage(), an inherited namespace, or a caller-supplied path.
            if home_lock.is_some() {
                assert_eq!(fs::read_dir(&home_base).unwrap().count(), 1);
            }
            fs::DirBuilder::new().mode(0o700).create(&home).unwrap();
            fs::DirBuilder::new().mode(0o700).create(&work).unwrap();
            let corpus = corpus.as_ref().unwrap();
            let grant = initialize(&home, &work, corpus, large, false);
            let db = database(&home).unwrap();
            let root = work_root(&home, &db).unwrap();
            assert!(root.parent() == Some(work.as_path()));
            assert_eq!(index_workspace(&home, &db, &root).unwrap(), large);
            drop(db);
            let binding = json!({"schema":1,"owner":OWNER,"sessionStamp":session_stamp,
                "homeBase":home_base.to_str().unwrap(),"homeBaseStamp":home_base_stamp,
                "homeStamp":stamp(&home),"workStamp":stamp(&work),
                "journalStamp":identity(&private_file(&journal, false).metadata().unwrap()),
                "rootLeaf":root.file_name().unwrap().to_str().unwrap(),"rootStamp":stamp(&root),
                "large":large,"corpus":corpus.to_str().unwrap(),"corpusStamp":identity(&metadata(corpus).unwrap()),
                "sources":[grant["id"]],"versions":[grant["version"]],"grant":grant});
            // Publish the exact grant binding before acknowledging it to the
            // driver. A crash before this boundary cannot attach or overwrite
            // the incomplete directory, so it never silently issues a new grant.
            let temp = session.join("binding.new");
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_CLOEXEC | libc::O_NOFOLLOW_ANY)
                .open(&temp)
                .unwrap();
            serde_json::to_writer(&mut file, &binding).unwrap();
            file.sync_all().unwrap();
            for path in [&home, &work, &root] {
                tree::dir(path).unwrap().sync_all().unwrap();
            }
            if let Some(lock) = &home_lock {
                lock.sync_all().unwrap();
            }
            fs::rename(&temp, session.join(BINDING)).unwrap();
            lock.sync_all().unwrap();
            serve(
                &home,
                binding["grant"].clone(),
                Some(checkpoint(&binding, "create")),
            );
            return;
        }

        // Reattach only the same durable identities and ordered grant
        // binding. Do not call the picker or reselect the index workspace.
        let file = private_file(&session.join(BINDING), true);
        assert!(file.metadata().unwrap().len() <= 32 * 1024);
        let binding: Value = serde_json::from_reader(file).unwrap();
        assert_eq!(binding["schema"], 1);
        assert_eq!(binding["owner"], OWNER);
        assert_eq!(binding["sessionStamp"], session_stamp);
        assert!(binding["homeBase"].as_str() == home_base.to_str());
        assert_eq!(binding["homeBaseStamp"], home_base_stamp);
        assert_eq!(binding["homeStamp"], stamp(&home));
        assert_eq!(binding["workStamp"], stamp(&work));
        assert_eq!(
            binding["journalStamp"],
            identity(&private_file(&journal, false).metadata().unwrap())
        );
        let root_leaf = binding["rootLeaf"].as_str().unwrap();
        assert!(root_leaf
            .strip_prefix(".souldex-data-")
            .is_some_and(|id| key(&json!(id)).is_ok()));
        let root = work.join(root_leaf);
        assert_eq!(binding["rootStamp"], stamp(&root));
        let bound_large = binding["large"].as_bool().unwrap();
        if mode == "attach" && std::env::var_os("SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE").is_some() {
            assert_eq!(bound_large, large);
        }
        let bound_path = Path::new(binding["corpus"].as_str().unwrap());
        qa_path(bound_path);
        assert!(
            bound_path.is_absolute()
                && !base.starts_with(bound_path)
                && !bound_path.starts_with(&base)
        );
        assert!(!home_base.starts_with(bound_path) && !bound_path.starts_with(&home_base));
        let grant = &binding["grant"];
        let id = key(&grant["id"]).unwrap();
        let version = grant["version"].as_str().unwrap();
        assert!(version.len() == 64 && version.bytes().all(|b| b.is_ascii_hexdigit()));
        let ids = json!([id]);
        assert_eq!(binding["sources"], ids);
        assert_eq!(binding["versions"], json!([version]));
        // Before any SQLite open, reject links, special entries and foreign
        // filesystems in this isolated home and cache. SQLite sidecars from
        // an interruption remain ordinary files within the same directory.
        audit_tree(&home, metadata(&home).unwrap().dev(), 0);
        audit_tree(&work, metadata(&work).unwrap().dev(), 0);
        let db = database(&home).unwrap();
        for table in ["conversations", "data_servers", "watch_jobs"] {
            if table == "conversations"
                && std::env::var("SOULDEX_TEST_OPERAND_JOURNAL").as_deref() == Ok("1")
            {
                let foreign: i64 = db
                    .query_row(
                        "SELECT COUNT(*) FROM conversations WHERE id<>?1",
                        [OWNER],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(foreign, 0);
                continue;
            }
            assert_eq!(
                db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
        let total: i64 = db
            .query_row("SELECT COUNT(*) FROM data_grants", [], |r| r.get(0))
            .unwrap();
        let exact: i64 = db.query_row(
            "SELECT COUNT(*) FROM data_grants WHERE token=?1 AND owner=?2 AND path=?3 AND identity=?4",
            params![id, OWNER, bound_path.to_str().unwrap(), binding["corpusStamp"].as_str().unwrap()], |r| r.get(0)).unwrap();
        assert!(total == 1 && exact == 1 || mode == "revoke" && total == 0);
        let work_rows: i64 = db
            .query_row("SELECT COUNT(*) FROM data_work", [], |r| r.get(0))
            .unwrap();
        assert_eq!(work_rows, 1);
        let (saved_root, saved_stamp): (String, String) = db
            .query_row("SELECT path,identity FROM data_work", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(Path::new(&saved_root) == root.as_path() && binding["rootStamp"] == saved_stamp);
        assert!(work_root(&home, &db).unwrap() == root);
        assert_eq!(index_workspace(&home, &db, &root).unwrap(), bound_large);
        let tag = format!("{:x}", Sha256::digest(ids.to_string()));
        let foreign: i64 = db.query_row(
            "SELECT COUNT(*) FROM data_allocations WHERE owner<>?1 OR root<>?2 OR scope<>?3 OR (tag<>'' AND (tag<>?4 OR version<>?5))",
            params![OWNER, root.to_str().unwrap(), scope(&home).unwrap(), tag, version], |r| r.get(0)).unwrap();
        assert_eq!(foreign, 0);
        drop(db);
        if mode == "revoke" {
            // Revoke can clean an interrupted session even if the original
            // corpus changed or vanished. It needs the sealed DB binding,
            // not a new source grant, source scan or caller-selected path.
            revoke(&home, &ids);
            let db = database(&home).unwrap();
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM data_allocations", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM data_operand_proofs", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            send(
                json!({"revoked":true,"owner":OWNER,"sources":ids,"versions":[version],
                "checkpoint":checkpoint(&binding, "revoke")}),
            );
        } else {
            let corpus = corpus.as_ref().unwrap();
            assert!(
                corpus.as_path() == bound_path
                    && binding["corpusStamp"] == identity(&metadata(corpus).unwrap())
            );
            assert!(
                req(&home, json!({"op":"list","sources":ids})).unwrap() == json!([grant]),
                "QA grant or source version changed; attach refused"
            );
            serve(&home, grant.clone(), Some(checkpoint(&binding, "attach")));
        }
    }

    #[test]
    fn workspace_requires_explicit_selection_and_survives_restart() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let base = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let status = || req(&home.0, json!({"op":"workspace_status"})).unwrap();
        let choose = |op: &str| {
            process(
                &home.0,
                &json!({"op":op,"owner":OWNER,"indexWorkspace":true,"quotaBytes":u64::MAX}),
                std::slice::from_ref(&base.0),
                &AtomicBool::new(false),
                &None,
            )
            .unwrap()
        };
        let root = || work_root(&home.0, &database(&home.0).unwrap()).unwrap();
        let normal = json!({"indexWorkspace":false,"quotaBytes":2147483648_u64,"reserveBytes":21474836480_u64});
        let large = json!({"indexWorkspace":true,"quotaBytes":4294967296_u64,"reserveBytes":21474836480_u64});
        assert_eq!(status(), normal);
        assert!(!home.0.join("datasets").exists());
        assert_eq!(req(&home.0, json!({"op":"index_workspace"})), Ok(json!({"ok":false})));
        assert_eq!(choose("scratch")["ok"], true);
        let ordinary = root();
        assert_eq!(status(), normal);
        assert_eq!(choose("index_workspace")["ok"], true);
        let selected = root();
        assert_ne!(ordinary, selected);
        assert_eq!(status(), large);
        assert_eq!(req(&home.0, json!({"op":"index_workspace"})), Ok(json!({"ok":false})));
        assert_eq!(status(), large);
        fs::write(selected.join("user-file"), "private").unwrap();
        choose("scratch");
        assert_ne!(selected, root());
        assert_eq!(status(), normal);
        choose("index_workspace");
        assert_eq!(root(), selected);
        assert_eq!(status(), large);
        let back = req(&home.0, json!({"op":"default_workspace"})).unwrap();
        assert_eq!(back["ok"], true);
        assert_eq!(back["indexWorkspace"], false);
        assert_eq!(root(), home.0.join("datasets"));
        assert_eq!(status(), normal);
        assert_eq!(fs::read(selected.join("user-file")).unwrap(), b"private");
        choose("index_workspace");
        fs::rename(&selected, base.0.join("saved")).unwrap();
        directory(&selected).unwrap();
        assert_eq!(req(&home.0, json!({"op":"workspace_status"})), Err(CHANGED));
        assert_eq!(req(&home.0, json!({"op":"default_workspace"})).unwrap()["ok"], true);
        assert_eq!(status(), normal);
    }

    #[test]
    #[ignore = "Requires the prepared local PDF decoder and native data sandbox"]
    fn pdf_refresh_reuses_identical_bytes_under_the_same_grant() {
        fn pdf(text: &str) -> Vec<u8> {
            let stream = format!("BT /F1 12 Tf 24 740 Td ({text}) Tj ET");
            let objects = [
                "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
                "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".to_owned(),
                "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
                format!("<< /Length {} >>\nstream\n{}\nendstream", stream.len(), stream),
            ];
            let mut raw = b"%PDF-1.4\n".to_vec();
            let mut offsets = vec![0];
            for (i, object) in objects.iter().enumerate() {
                offsets.push(raw.len());
                raw.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, object).as_bytes());
            }
            let xref = raw.len();
            raw.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
            for offset in offsets.into_iter().skip(1) {
                raw.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
            }
            raw.extend_from_slice(
                format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n")
                    .as_bytes(),
            );
            raw
        }

        let home = sample();
        let collection = home.0.join("source");
        fs::create_dir(&collection).unwrap();
        let first = collection.join("first.pdf");
        let original = pdf("alpha river");
        fs::write(&first, &original).unwrap();
        fs::write(collection.join("second.pdf"), pdf("ocean tides")).unwrap();
        let grant = select(&home.0, &collection);
        let ids = json!([grant["id"]]);
        let list = || req(&home.0, json!({"op":"list","sources":ids})).unwrap()[0].clone();
        let plan = json!({"kind":"search","terms":"alpha","table":"*","join":"","left":"","right":"",
            "filters":[],"group":[],"metrics":[],"sort":"","descending":false,"limit":0,"format":"none","explain":false});
        let ask = |version: &Value| {
            req(
                &home.0,
                json!({"op":"query","sources":ids,"versions":[version],"plan":plan}),
            )
        };
        let baseline = ask(&grant["version"]).unwrap();
        assert_eq!(baseline["complete"], true);
        assert_eq!(baseline["coverage"]["matchedDocuments"], 1);
        assert_eq!(baseline["indexedFiles"], 2);
        assert!(baseline["citations"][0]["text"]
            .as_str()
            .unwrap()
            .contains("alpha river"));

        let mtime = fs::metadata(&first).unwrap().modified().unwrap();
        fs::File::open(&first)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(mtime + std::time::Duration::from_secs(2)))
            .unwrap();
        assert_eq!(fs::read(&first).unwrap(), original);
        let touched = list();
        assert_eq!(touched["id"], grant["id"]);
        assert_ne!(touched["version"], grant["version"]);
        assert_eq!(ask(&grant["version"]), Err(CHANGED));
        let reused = ask(&touched["version"]).unwrap();
        assert_eq!(reused["version"], touched["version"]);
        assert_eq!(reused["complete"], true);
        assert_eq!(reused["cached"], false);
        assert_eq!(reused["indexedFiles"], 0);
        assert_eq!(reused["coverage"], baseline["coverage"]);
        assert_eq!(reused["citations"], baseline["citations"]);

        let replacement = pdf("delta river");
        assert_eq!(replacement.len(), original.len());
        let mtime = fs::metadata(&first).unwrap().modified().unwrap();
        fs::write(&first, replacement).unwrap();
        fs::File::open(&first)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(mtime))
            .unwrap();
        let changed = list();
        assert_ne!(changed["version"], touched["version"]);
        assert_eq!(ask(&touched["version"]), Err(CHANGED));
        let updated = ask(&changed["version"]).unwrap();
        assert_eq!(updated["version"], changed["version"]);
        assert_eq!(updated["complete"], true);
        assert_eq!(updated["cached"], false);
        assert_eq!(updated["indexedFiles"], 1);
        assert_eq!(updated["coverage"]["matchedDocuments"], 0);
        assert_eq!(updated["citations"], json!([]));
        req(&home.0, json!({"op":"revoke","sources":ids})).unwrap();
        assert_eq!(
            req(&home.0, json!({"op":"list","sources":ids})),
            Err(EXPIRED)
        );
    }

    #[test]
    fn grants_are_scoped_versioned_and_revocable() {
        let home = sample();
        let path = home.0.join("sales.csv");
        let grant = select(&home.0, &path);
        let ids = json!([grant["id"]]);
        assert!(!grant.to_string().contains("/private/"));
        let list = json!({"op":"list","sources":ids});
        assert_eq!(req(&home.0, list.clone()).unwrap()[0], grant);
        assert_eq!(
            req(&home.0, json!({"op":"list","sources":ids,"owner":OTHER})),
            Err(EXPIRED)
        );
        fs::write(&path, "Name,Amount\nMars,0\n").unwrap();
        assert_ne!(
            req(&home.0, list.clone()).unwrap()[0]["version"],
            grant["version"]
        );
        assert_eq!(
            req(
                &home.0,
                json!({"op":"inspect","sources":ids,"versions":[grant["version"]]})
            ),
            Err(CHANGED)
        );
        req(&home.0, json!({"op":"revoke","sources":ids})).unwrap();
        assert_eq!(req(&home.0, list), Err(EXPIRED));
    }
    #[test]
    fn cancelled_or_replaced_source_does_not_issue_a_grant() {
        let home = sample();
        let collection = home.0.join("source");
        fs::create_dir(&collection).unwrap();
        let child = collection.join("document.csv");
        fs::write(&child, "a\n1\n").unwrap();
        let grant = select(&home.0, &child);
        let db = database(&home.0).unwrap();
        let ids = vec![grant["id"].as_str().unwrap().to_owned()];
        assert!(matches!(
            inspect(&db, OWNER, &ids, &AtomicBool::new(true), &None, true),
            Err(CANCELLED)
        ));
        let moved = home.0.join("moved");
        fs::rename(&collection, &moved).unwrap();
        std::os::unix::fs::symlink(moved, &collection).unwrap();
        assert!(matches!(
            inspect(&db, OWNER, &ids, &AtomicBool::new(false), &None, true),
            Err(MISSING)
        ));
    }

    #[test]
    fn large_directory_preserves_order_identity_and_late_failures() {
        // Empty directory entries exercise the broker only, without reading
        // a corpus or opening any analytical engine.
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let base = home.0.join("collection");
        fs::create_dir(&base).unwrap();
        let n = SCAN_BATCH * 4 + 1;
        for i in (0..n).rev() {
            fs::File::create(base.join(format!("{i:05}.CSV"))).unwrap();
        }
        let grant = select(&home.0, &base);
        let id = grant["id"].as_str().unwrap();
        let db = database(&home.0).unwrap();
        let ids = [id.to_owned()];
        let stop = AtomicBool::new(false);
        let scan = |refs_only| inspect(&db, OWNER, &ids, &stop, &None, refs_only);
        let full = scan(false).unwrap();
        assert_eq!(full.refs, [grant.clone()]);
        assert_eq!(full.files.len(), n);
        assert_eq!(grant["formats"], json!({"csv":n}));

        // Compare to the original serial digest, including every file's
        // ordered ID and version across the final short batch.
        let mut digest = Sha256::new();
        for (i, row) in full.files.iter().enumerate() {
            let leaf = format!("{i:05}.CSV");
            let m = metadata(&base.join(&leaf)).unwrap();
            let file = format!("{:x}", Sha256::digest(format!("{id}:{leaf}")));
            let version = format!(
                "{:x}",
                Sha256::digest(format!(
                    "{}:{}:{}:{}:{}:{}:{}",
                    &file[..32],
                    identity(&m),
                    m.len(),
                    m.mtime(),
                    m.mtime_nsec(),
                    m.ctime(),
                    m.ctime_nsec()
                ))
            );
            assert_eq!(row["name"], leaf);
            assert_eq!(row["id"], &file[..32]);
            assert_eq!(row["version"], version);
            digest.update(version.as_bytes());
        }
        assert_eq!(grant["version"], format!("{:x}", digest.finalize()));
        let check = scan(true).unwrap();
        assert_eq!(check.refs, full.refs);
        assert!(check.files.is_empty());
        {
            // A simultaneous scan receives the serial path without waiting.
            let _active = PARALLEL_SCAN.lock().unwrap();
            let serial = scan(false).unwrap();
            assert_eq!(serial.refs, full.refs);
            assert_eq!(serial.files, full.files);
        }

        let last = base.join(format!("{:05}.CSV", n - 1));
        fs::remove_file(&last).unwrap();
        fs::File::create(&last).unwrap();
        assert_ne!(scan(true).unwrap().refs, full.refs);
        fs::remove_file(&last).unwrap();
        fs::hard_link(base.join("00000.CSV"), &last).unwrap();
        assert!(matches!(scan(false), Err("data_duplicate")));
        assert!(matches!(scan(true), Err("data_duplicate")));
        fs::remove_file(&last).unwrap();
        // Place the sidecar conflict in the last full parallel slice.
        let late = base.join(format!("{:05}.sqlite", n - 3));
        fs::File::create(&late).unwrap();
        fs::write(late.with_extension("sqlite-wal"), b"x").unwrap();
        assert!(matches!(scan(true), Err(CHANGED)));
    }

    #[test]
    fn folder_handles_mixed_sources_refuses_links_and_live_wal() {
        let home = sample();
        let base = home.0.join("collection");
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::write(base.join("sub/data.csv"), "a\n2\n").unwrap();
        fs::write(base.join("sub/.hidden.csv"), "ignored").unwrap();
        fs::write(base.join("data.sqlite"), "db").unwrap();
        std::os::unix::fs::symlink(home.0.join("sales.csv"), base.join("sub/link.csv")).unwrap();
        for dir in [
            "Studio",
            "Library",
            "CACHE",
            "worktrees",
            "private",
            "An app.app",
        ] {
            fs::create_dir(base.join(dir)).unwrap();
            fs::write(base.join(dir).join("private.sqlite"), "private").unwrap();
        }
        fs::write(base.join("conversations.sqlite"), "private").unwrap();
        fs::write(
            base.join(format!("fts-{}.sqlite", "f".repeat(64))),
            "private",
        )
        .unwrap();
        let grant = select(&home.0, &base);
        assert_eq!(grant["files"], 2);
        assert_eq!(grant["skipped"], 10);
        assert_eq!(grant["formats"], json!({"csv":1,"sqlite":1}));
        assert_eq!(grant["exclusions"], json!({"hidden":1,"unsupported":0,"links":1,"nested":0,"other":8}));
        fs::write(base.join("excluded.bin"), "invalid").unwrap();
        let next = select(&home.0, &base);
        assert_eq!(next["exclusions"]["unsupported"], 1);
        assert!(!next.to_string().contains("excluded.bin"));
        fs::write(base.join("data.sqlite-wal"), "pending").unwrap();
        assert_eq!(
            req(&home.0, json!({"op":"list","sources":[grant["id"]]})),
            Err(CHANGED)
        );
    }
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_analytics() {
        assert!(available());
        let home = sample();
        let grant = select(&home.0, &home.0.join("sales.csv"));
        let sources = json!([grant["id"]]);
        let rows = req(&home.0, json!({"op":"inspect","sources":sources})).unwrap();
        let plan = sum_plan(&rows["tables"][0]["id"]);
        let query = json!({"op":"query","sources":sources,"plan":plan});
        let result = req(&home.0, query.clone()).unwrap();
        println!("{result}");
        assert_eq!(result["matched"], "3");
        assert_eq!(
            result["rows"][0][0].as_str().unwrap().trim_end_matches('0'),
            "6.8"
        );
        let watchdog = result["executionBudget"]["rssWatchdogBytes"].as_u64().unwrap();
        assert!(((384 << 20)..=(3 << 30)).contains(&watchdog));
        let cached = req(&home.0, query).unwrap();
        assert_eq!(cached["cached"], true);
        assert!(cached.get("executionBudget").is_none());
    }
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_operand_provenance_rejects_foreign_grants_and_cache_hits() {
        let home = sample();
        let file = home.0.join("sales.csv");
        let grant = select(&home.0, &file);
        let sources = json!([grant["id"]]);
        let versions = json!([grant["version"]]);
        let query = |function: &str| {
            json!({
                "op":"query","sources":sources,"versions":versions,"operandScope":"native-test","operandTurn":token(),
                "plan":{"kind":"investigate","format":"none","explain":false,"table":"t0",
                    "tables":["t0"],"program":"","terms":"","join":"","left":"","right":"","sort":"",
                    "descending":false,"limit":0,"filters":[],"metrics":[],"group":[],
                    "sql":format!("SELECT {function}(\"Amount\") AS v1 FROM t0")}
            })
        };
        let sum = req(&home.0, query("sum")).unwrap();
        let count = req(&home.0, query("count")).unwrap();
        assert!(
            sum["operandProof"]["token"].is_string() && count["operandProof"]["token"].is_string()
        );
        assert_eq!(count["rows"], json!([["3"]]));
        let cached = req(&home.0, query("sum")).unwrap();
        assert_eq!(cached["cached"], true);
        assert!(cached.get("operandProof").is_none());
        let request = json!({"op":"verify_operands","sources":sources,"versions":versions,
            "operandScope":"native-test","operands":[
                {"proof":sum["operandProof"],"receipt":sum},{"proof":count["operandProof"],"receipt":count}]});
        assert_eq!(
            req(&home.0, request.clone()).unwrap(),
            json!({"verified":true})
        );
        let mut foreign = request.clone();
        foreign["owner"] = json!(OTHER);
        assert_eq!(req(&home.0, foreign), Err(EXPIRED));
        let other = select(&home.0, &file);
        let mut changed = request.clone();
        changed["sources"] = json!([other["id"]]);
        changed["versions"] = json!([other["version"]]);
        assert_eq!(req(&home.0, changed).unwrap(), json!({"verified":false}));
        let mut tampered = request.clone();
        tampered["operands"][0]["receipt"]["rows"] = json!([["7.00"]]);
        assert_eq!(req(&home.0, tampered).unwrap(), json!({"verified":false}));
        assert_eq!(
            req(&home.0, json!({"op":"revoke","sources":sources})).unwrap()["ok"],
            true
        );
        assert_eq!(req(&home.0, request), Err(EXPIRED));
        let db = database(&home.0).unwrap();
        let records: i64 = db
            .query_row("SELECT COUNT(*) FROM data_operand_proofs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(records, 0);
    }
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_native_catalog_reuse_checks_grant_version_release_and_descriptor() {
        let home = sample();
        let file = home.0.join("sales.csv");
        let grant = select(&home.0, &file);
        let sources = json!([grant["id"]]);
        let inspect = json!({"op":"inspect","sources":sources,"versions":[grant["version"]],"nativeCatalog":true});
        let first = req(&home.0, inspect.clone()).unwrap();
        assert_eq!(first["nativeCatalog"], "issued", "{first}");
        assert_eq!(first["cached"], false);
        let reused = req(&home.0, inspect.clone()).unwrap();
        assert_eq!(reused["nativeCatalog"], "reused");
        assert_eq!(reused["tables"], first["tables"]);
        assert!(reused.get("peakBytes").is_none());
        let db = database(&home.0).unwrap();
        let stored: String = db
            .query_row(
                "SELECT catalog FROM data_catalogs WHERE owner=?1",
                [OWNER],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stored.len() <= 16 * 1024 && !stored.contains("Earth") && !stored.contains("1.10"));
        let mut foreign = inspect.clone();
        foreign["owner"] = json!(OTHER);
        assert_eq!(req(&home.0, foreign), Err(EXPIRED));
        // A plain worker inspect remains available and supplies no native
        // catalog reuse marker, even if its Python-side answer cache hits.
        let mut ordinary = inspect.clone();
        ordinary.as_object_mut().unwrap().remove("nativeCatalog");
        let plain = req(&home.0, ordinary).unwrap();
        assert!(plain.get("nativeCatalog").is_none());
        assert_eq!(plain["tables"], reused["tables"]);
        db.execute(
            "UPDATE data_catalogs SET reader='previous release' WHERE owner=?1",
            [OWNER],
        )
        .unwrap();
        let stale_release = req(&home.0, inspect.clone()).unwrap();
        assert!(stale_release.get("nativeCatalog").is_none());
        // Restore the original release from a fresh descriptor issue,
        // then alter only the stored metadata, leaving its digest intact.
        assert!(catalog::issue(
            &home.0,
            &db,
            OWNER,
            grant["id"].as_str().unwrap(),
            grant["version"].as_str().unwrap(),
            &first
        )
        .unwrap());
        db.execute("UPDATE data_catalogs SET catalog=json_set(catalog,'$.tables[0].columns[1].name','Other') WHERE owner=?1", [OWNER]).unwrap();
        let damaged = req(&home.0, inspect.clone()).unwrap();
        assert_eq!(damaged["tables"], first["tables"]);
        assert!(damaged.get("nativeCatalog").is_none());
        fs::write(
            &file,
            "Name,OtherAmount\nEarth,1.10\nMars,2.20\nVenus,3.50\n",
        )
        .unwrap();
        assert_eq!(req(&home.0, inspect.clone()), Err(CHANGED));
        let current = req(&home.0, json!({"op":"list","sources":sources})).unwrap();
        let mut next = inspect.clone();
        next["versions"] = json!([current[0]["version"]]);
        let changed = req(&home.0, next.clone()).unwrap();
        assert_eq!(changed["nativeCatalog"], "issued");
        assert_ne!(changed["tables"], first["tables"]);
        assert_eq!(
            req(&home.0, next.clone()).unwrap()["nativeCatalog"],
            "reused"
        );
        let distinct = select(&home.0, &file);
        let other = req(&home.0,json!({"op":"inspect","sources":[distinct["id"]],"versions":[distinct["version"]],"nativeCatalog":true})).unwrap();
        assert_ne!(other["nativeCatalog"], "reused");
        assert_eq!(
            db.query_row("SELECT count(*) FROM data_catalogs", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        req(&home.0, json!({"op":"revoke","sources":[distinct["id"]]})).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM data_catalogs", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        req(&home.0, json!({"op":"revoke","sources":sources})).unwrap();
        assert_eq!(req(&home.0, next), Err(EXPIRED));
    }
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_large_custom_calculations() {
        let home = sample();
        let file = home.0.join("events.csv");
        let mut rows = String::from("seq,units\n");
        for i in 1..=40001 {
            rows.push_str(&format!("{i},{}\n", if i == 40001 { 99 } else { 1 }));
        }
        fs::write(&file, rows).unwrap();
        let grant = select(&home.0, &file);
        let ask = |program: &str| {
            req(
                &home.0,
                json!({
                    "op":"query", "sources":[grant["id"]], "versions":[grant["version"]],
                    "plan":{"kind":"investigate","tables":["t0"],
                        "sql":"SELECT seq, units, seq AS a, seq AS b, seq AS c FROM t0 ORDER BY seq","program":program}
                }),
            )
        };
        let native = "def analyze(rows):\n    return {'sum':sum(r['units'] for r in rows),'last':rows[-1]['units']}";
        let streaming = "def update(state, rows):\n    state['sum'] = state.get('sum', 0) + sum(r['units'] for r in rows)\n    state['last'] = rows[-1]['units']\n    return state\ndef finish(state):\n    return state";
        for (program, mode) in [(native, "native"), (streaming, "stream")] {
            let answer = ask(program).unwrap();
            assert_eq!(answer["inputRows"], "40001");
            assert_eq!(answer["rows"], json!([["40099", "99"]]));
            assert_eq!(answer["programMode"], mode);
            assert_eq!(answer["limited"], false);
            assert_eq!(answer["complete"], true);
            if mode == "stream" {
                assert!(answer["batches"].as_u64().unwrap() >= 40);
            }
            assert_eq!(ask(program).unwrap()["cached"], true);
        }
        assert_eq!(
            ask("def update(state, rows):\n    return open('/etc/hosts')\ndef finish(state):\n    return state"),
            Err("data_program")
        );
        assert_eq!(
            ask("def analyze(rows):\n    return {'n':len(sorted(rows,key=lambda r:r['seq']))}"),
            Err("data_program_stream")
        );
    }
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_investigation_honors_grants_and_versions() {
        let home = sample();
        let file = home.0.join("sales.csv");
        let grant = select(&home.0, &file);
        let ask = |sql: &str, program: &str| {
            req(
                &home.0,
                json!({
                    "op":"query", "sources":[grant["id"]], "versions":[grant["version"]],
                    "plan":{"kind":"investigate","tables":["t0"],"sql":sql,"program":program}
                }),
            )
        };
        let sql = "WITH selected AS (SELECT Amount FROM t0 WHERE Amount >= 2)
                   SELECT Amount FROM selected ORDER BY Amount";
        let program = "def analyze(rows):\n    amounts = [r['Amount'] for r in rows]\n    return {'sum': sum(amounts), 'median': statistics.median(amounts)}";
        let rows = ask(sql, "").unwrap();
        assert_eq!(rows["version"], grant["version"]);
        assert_eq!(rows["rows"], json!([["2.2"], ["3.5"]]));
        assert_eq!(rows["counts"], json!([{"id":"t0","rows":"3"}]));
        let answer = ask(sql, program).unwrap();
        assert_eq!(answer["columns"], json!(["sum", "median"]));
        assert_eq!(answer["rows"], json!([["5.7", "2.85"]]));
        assert_eq!(answer["inputRows"], "2");
        assert_eq!(answer["approximate"], false);
        assert!(answer["executionBudget"]["rssWatchdogBytes"].as_u64().is_some());
        assert_eq!(ask("SELECT * FROM t9", ""), Err("data_table"));
        assert_eq!(
            ask("SELECT * FROM read_csv('unselected.csv')", ""),
            Err("data_table")
        );
        assert_eq!(
            ask(sql, "def analyze(rows):\n    return open('unselected.csv')"),
            Err("data_program")
        );
        // An old version must not receive its cached calculation after an edit.
        fs::write(&file, "Name,Amount\nEarth,9.00\n").unwrap();
        assert_eq!(ask(sql, program), Err(CHANGED));
    }
    #[test]
    #[ignore = "set SOULDEX_TEST_XLSX to a generated million-row sales workbook"]
    fn million_row_xlsx() {
        let home = sample();
        let file = PathBuf::from(std::env::var("SOULDEX_TEST_XLSX").unwrap());
        let grant = select(&home.0, &file);
        let sources = json!([grant["id"]]);
        let schema = req(&home.0, json!({"op":"inspect","sources":sources})).unwrap();
        let answer = req(
            &home.0,
            json!({"op":"query","sources":sources,"plan":sum_plan(&schema["tables"][0]["id"])}),
        )
        .unwrap();
        println!("{answer}");
        assert_eq!(answer["matched"], "1000000");
        assert_eq!(
            answer["rows"][0][0].as_str().unwrap().trim_end_matches('0'),
            "1250900.65"
        );
    }
}

#[cfg(test)]
mod corpus {
    use super::*;
    #[test]
    #[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
    fn sandboxed_fts_and_local_database() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let file = home.0.join("sqlite data.sqlite");
        let story = home.0.join("סיפור.txt");
        fs::write(&story, "פרטים מקומיים\nמחיר העסקה").unwrap();
        Connection::open(&file)
            .unwrap()
            .execute_batch("CREATE TABLE Sales(amount INT);INSERT INTO Sales VALUES (10),(20)")
            .unwrap();
        let owner = token();
        let stop = AtomicBool::new(false);
        let refs = process(
            &home.0,
            &json!({"op":"pick","owner":owner}),
            &[file, story],
            &stop,
            &None,
        )
        .unwrap();
        let ids = json!([refs[0]["id"], refs[1]["id"]]);
        let req = |plan: Value| {
            process(
                &home.0,
                &json!({"op":"query","owner":owner,"sources":ids,"plan":plan}),
                &[],
                &stop,
                &None,
            )
        };
        let answer = req(json!({"kind":"overview"})).unwrap();
        assert_eq!(answer["rows"][0][2], "2");
        let found = req(json!({"kind":"search","terms":"העסקה","table":"*"})).unwrap();
        assert_eq!(found["matched"], "1");
        assert!(found["citations"][0]["text"]
            .as_str()
            .unwrap()
            .contains("העסקה"));
    }
}
