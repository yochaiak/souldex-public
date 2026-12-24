//! Review and export the exact pair of saved immutable snapshots. No Git
//! configuration, commands, scripts or renderer-supplied paths participate.
use super::{key, tree, Reply, Result, MAX_CHAT};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::{self, BufWriter, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

const PREVIEW_LIMIT: usize = 128 * 1024;
const PATCH_LIMIT: u64 = 48 * 1024 * 1024;
const STALE: &str = "studio_changed";

fn open_journal(root: &Path, flags: OpenFlags) -> Result<Connection> {
    crate::runtime_layout::check_database(root, "conversations.sqlite").map_err(|_| STALE)?;
    let db = root.join("conversations.sqlite");
    if !db
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.nlink() == 1)
    {
        return Err(STALE);
    }
    let db = Connection::open_with_flags(db, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(|_| "studio_open")?;
    db.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| "studio_open")?;
    Ok(db)
}

fn saved_chat(db: &Connection, id: &str) -> Result<Value> {
    let raw: String = db
        .query_row(
            "SELECT data FROM conversations WHERE id=?1 AND length(CAST(data AS BLOB))<=?2",
            rusqlite::params![id, MAX_CHAT],
            |r| r.get(0),
        )
        .map_err(|_| STALE)?;
    serde_json::from_str(&raw).map_err(|_| "studio_record")
}

fn saved_contents(chat: &Value, saved: &Value, files: &tree::Files) -> Result<()> {
    if chat["layout"] != "project/1" {
        let raw = saved.get("files").ok_or(STALE)?;
        return if tree::files(raw)? == *files {
            Ok(())
        } else {
            Err(STALE)
        };
    }
    if saved.get("files").is_some() {
        return Err(STALE);
    }
    let dictionary = chat["dictionary"].as_array().ok_or(STALE)?;
    let rows = saved["contents"]
        .as_array()
        .filter(|rows| rows.len() == files.len())
        .ok_or(STALE)?;
    let mut seen = BTreeSet::new();
    for row in rows {
        let pair = row.as_array().filter(|pair| pair.len() == 2).ok_or(STALE)?;
        let path = pair[0].as_str().ok_or(STALE)?;
        let index = pair[1]
            .as_u64()
            .and_then(|i| usize::try_from(i).ok())
            .ok_or(STALE)?;
        if !seen.insert(path)
            || dictionary.get(index).and_then(Value::as_str) != files.get(path).map(String::as_str)
            || !files.contains_key(path)
        {
            return Err(STALE);
        }
    }
    Ok(())
}

fn committed(
    root: &Path,
    id: &str,
    version: &str,
    expected: &str,
    chat: &Value,
    saved: &Value,
) -> Result<tree::Files> {
    let (files, marked) = tree::load(&root.join("projects").join(id).join(version))?;
    // Pre-migration three-file versions have no directory receipt, but
    // still require the exact saved journal source.
    if !marked
        && (files.len() != 3
            || !["index.html", "style.css", "app.js"]
                .iter()
                .all(|k| files.contains_key(*k)))
    {
        return Err(STALE);
    }
    let hash = tree::digest(&files).map(|c| format!("{c:02x}")).concat();
    let owner_matches =
        saved["owner"] == id || saved.get("owner").is_none() && chat.get("origin").is_none();
    if !owner_matches || expected != hash || saved.get("hash").is_some() && saved["hash"] != hash {
        return Err(STALE);
    }
    saved_contents(chat, saved, &files)?;
    Ok(files)
}

fn hex_digest(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or("studio_patch")
}

// Background checks pin one immutable native version, independently of the
// selected version after enrollment. Enrollment itself requires selection.
pub(super) fn checked_snapshot(
    root: &Path, id: &str, version: &str, expected: &Value, selected: bool,
) -> Result<tree::Files> {
    let expected = hex_digest(expected)?;
    let db = open_journal(root, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let chat = saved_chat(&db, id)?;
    if chat["id"] != id || selected && chat["selected"] != version {
        return Err(STALE);
    }
    let mut rows = chat["versions"].as_array().ok_or(STALE)?.iter()
        .filter(|item| item["id"] == version);
    let saved = rows.next().ok_or(STALE)?;
    if rows.next().is_some() { return Err(STALE); }
    committed(root, id, version, expected, &chat, saved)
}

fn pair(root: &Path, request: &Value, chat: &Value) -> Result<(tree::Files, tree::Files)> {
    let id = key(&request["id"])?;
    let parent = key(&request["parent"])?;
    let version = key(&request["version"])?;
    let parent_hash = hex_digest(&request["parentHash"])?;
    let version_hash = hex_digest(&request["versionHash"])?;
    if chat["id"] != id || chat["selected"] != version {
        return Err(STALE);
    }
    let versions = chat["versions"].as_array().ok_or(STALE)?;
    let unique = |key: &str| {
        let mut found = versions
            .iter()
            .enumerate()
            .filter(|(_, item)| item["id"] == key);
        let result = found.next().ok_or(STALE)?;
        if found.next().is_some() {
            return Err(STALE);
        }
        Ok(result)
    };
    let (before, a) = unique(parent)?;
    let (after, b) = unique(version)?;
    if request.get("request").is_some()
        && ["request", "id", "parent", "version", "parentHash", "versionHash", "sha256", "bytes"]
            .iter()
            .any(|field| b["pendingPatch"][*field] != request[*field])
    {
        return Err(STALE);
    }
    if before >= after {
        return Err(STALE);
    }
    let a = committed(root, id, parent, parent_hash, chat, a)?;
    let b = committed(root, id, version, version_hash, chat, b)?;
    if a == b {
        return Err("studio_unchanged");
    }
    Ok((a, b))
}

fn with_current_patch(root: &Path, request: &Value, publish: impl FnOnce() -> Result<()>) -> Result<()> {
    let mut db = open_journal(root, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    // Reserve the journal writer before checking current approval and hold it
    // through the exclusive rename or recovery of the existing file.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "studio_write")?;
    pair(root, request, &saved_chat(&tx, key(&request["id"])?)?)?;
    publish()?;
    tx.commit().map_err(|_| "studio_write")
}

struct PatchWriter<W> {
    inner: W,
    digest: Sha256,
    bytes: u64,
    preview: Vec<u8>,
    limit: usize,
}

impl<W: Write> PatchWriter<W> {
    fn new(inner: W, limit: usize) -> Self {
        Self {
            inner,
            digest: Sha256::new(),
            bytes: 0,
            preview: Vec::new(),
            limit,
        }
    }
    fn finish(self) -> (String, u64, String) {
        let end = match std::str::from_utf8(&self.preview) {
            Ok(_) => self.preview.len(),
            Err(error) => error.valid_up_to(),
        };
        let preview = String::from_utf8_lossy(&self.preview[..end]).into_owned();
        (format!("{:x}", self.digest.finalize()), self.bytes, preview)
    }
}

impl<W: Write> Write for PatchWriter<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if self.bytes.saturating_add(data.len() as u64) > PATCH_LIMIT {
            return Err(io::Error::other("Patch size limit"));
        }
        let n = self.inner.write(data)?;
        self.bytes += n as u64;
        self.digest.update(&data[..n]);
        let keep = self.limit.saturating_sub(self.preview.len()).min(n);
        self.preview.extend_from_slice(&data[..keep]);
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn emit(w: &mut impl Write, sign: char, lines: &[&str]) -> io::Result<()> {
    for line in lines {
        write!(w, "{sign}{line}")?;
        if !line.ends_with('\n') {
            w.write_all(b"\n\\ No newline at end of file\n")?;
        }
    }
    Ok(())
}

// One hunk per touched file. Removing common prefix and suffix (except
// three context lines on each side) keeps both time and output bounded.
fn hunk(w: &mut impl Write, before: &str, after: &str) -> io::Result<()> {
    let old: Vec<_> = before.split_inclusive('\n').collect();
    let new: Vec<_> = after.split_inclusive('\n').collect();
    let first = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[first..]
        .iter()
        .rev()
        .zip(new[first..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let start = first.saturating_sub(3);
    let end = tail.saturating_sub(3);
    let range = |n: usize| format!("{},{}", start + usize::from(n > 0), n - start - end);
    writeln!(w, "@@ -{} +{} @@", range(old.len()), range(new.len()))?;
    emit(w, ' ', &old[start..first])?;
    emit(w, '-', &old[first..old.len() - tail])?;
    emit(w, '+', &new[first..new.len() - tail])?;
    emit(w, ' ', &old[old.len() - tail..old.len() - end])
}

// Quoted Git paths cover whitespace and UTF-8. Quotes and backslashes
// are not allowed by the tree validator.
fn diff(w: &mut impl Write, old: &tree::Files, new: &tree::Files) -> io::Result<()> {
    let names: BTreeSet<_> = old.keys().chain(new.keys()).collect();
    for name in names {
        let (a, b) = (old.get(name), new.get(name));
        if a == b {
            continue;
        }
        writeln!(w, "diff --git \"a/{name}\" \"b/{name}\"")?;
        if a.is_none() {
            writeln!(w, "new file mode 100644")?
        }
        if b.is_none() {
            writeln!(w, "deleted file mode 100644")?
        }
        let before = a.map_or("", String::as_str);
        let after = b.map_or("", String::as_str);
        if before.is_empty() && after.is_empty() {
            continue;
        }
        if a.is_none() {
            writeln!(w, "--- /dev/null")?
        } else {
            writeln!(w, "--- \"a/{name}\"")?
        }
        if b.is_none() {
            writeln!(w, "+++ /dev/null")?
        } else {
            writeln!(w, "+++ \"b/{name}\"")?
        }
        hunk(w, before, after)?;
    }
    w.flush()
}

fn existing_patch(path: &Path, expected: &str, bytes: u64) -> Result<bool> {
    let mut file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err("studio_patch"),
    };
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.nlink() == 1 && m.len() == bytes)
    {
        return Err(STALE);
    }
    let mut digest = Sha256::new();
    if io::copy(&mut Read::by_ref(&mut file).take(bytes + 1), &mut digest).ok() != Some(bytes)
        || format!("{:x}", digest.finalize()) != expected
    {
        return Err(STALE);
    }
    Ok(true)
}

pub(super) fn handle(root: &Path, q: &Value) -> Reply {
    let id = key(&q["id"])?;
    let (parent, version) = (key(&q["parent"])?, key(&q["version"])?);
    let op = q["op"].as_str().ok_or("studio_patch")?;
    let request = if op == "patch" {
        q.get("request").map(key).transpose()?
    } else {
        None
    };
    if parent.eq_ignore_ascii_case(version)
        || !q.as_object().is_some_and(|v| {
            v.len()
                == match op {
                    "preview_patch" => 6,
                    "patch" => 8 + usize::from(request.is_some()),
                    "reveal_patch" => 7,
                    _ => 0,
                }
        })
    {
        return Err("studio_patch");
    }
    let folder = root.join("projects").join(id);
    let dir = tree::dir(&folder)?;
    let prefix = format!("{parent}-{version}-");
    if op == "reveal_patch" {
        let name = q["patch"].as_str().ok_or("studio_patch")?;
        let suffix = name
            .strip_prefix(&prefix)
            .and_then(|s| s.strip_suffix(".patch"))
            .ok_or("studio_patch")?;
        if suffix.len() != 32 || !suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("studio_patch");
        }
        let path = folder.join(name);
        let expected = hex_digest(&q["sha256"])?;
        let bytes = q["bytes"]
            .as_u64()
            .filter(|n| *n > 0 && *n <= PATCH_LIMIT)
            .ok_or("studio_patch")?;
        if !existing_patch(&path, expected, bytes)? {
            return Err("studio_patch");
        }
        super::reveal(&path, true)?;
        return Ok(json!({"path":path}));
    }
    let read_pair = || {
        let db = open_journal(root, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        pair(root, q, &saved_chat(&db, id)?)
    };
    let mut receipt = json!({"id":id,"parent":parent,"version":version,
        "parentHash":q["parentHash"],"versionHash":q["versionHash"]});
    if op == "preview_patch" {
        let (a, b) = read_pair()?;
        let mut writer = PatchWriter::new(io::sink(), PREVIEW_LIMIT);
        diff(&mut writer, &a, &b).map_err(|_| "studio_patch")?;
        let (hash, bytes, preview) = writer.finish();
        receipt["sha256"] = json!(hash);
        receipt["bytes"] = json!(bytes);
        receipt["shownBytes"] = json!(preview.len());
        receipt["preview"] = json!(preview);
        return Ok(receipt);
    }
    let expected = hex_digest(&q["sha256"])?;
    let expected_bytes = q["bytes"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= PATCH_LIMIT)
        .ok_or("studio_patch")?;
    let suffix = request.map_or_else(tree::nonce, str::to_owned);
    let name = format!("{prefix}{suffix}.patch");
    let path = folder.join(&name);
    receipt["sha256"] = json!(expected);
    receipt["bytes"] = json!(expected_bytes);
    if let Some(request) = request {
        receipt["request"] = json!(request);
        match path.symlink_metadata() {
            Ok(_) => {
                with_current_patch(root, q, || {
                    if !existing_patch(&path, expected, expected_bytes)? {
                        return Err(STALE);
                    }
                    Ok(())
                })?;
                receipt["path"] = json!(path);
                return Ok(receipt);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err("studio_patch"),
        }
    }
    let (a, b) = read_pair()?;
    let tmp = format!(".writing-{}", tree::nonce());
    let file = tree::create(&dir, &tmp)?;
    let result = (|| {
        let mut writer = PatchWriter::new(BufWriter::new(&file), 0);
        diff(&mut writer, &a, &b).map_err(|_| "studio_patch")?;
        let (hash, bytes, _) = writer.finish();
        if hash != expected || bytes != expected_bytes {
            return Err(STALE);
        }
        file.sync_all().map_err(|_| "studio_patch")?;
        with_current_patch(root, q, || match tree::rename_exclusive(&dir, &tmp, &name) {
            Err("studio_exists")
                if request.is_some() && existing_patch(&path, expected, expected_bytes)? => Ok(()),
            result => result,
        })
    })();
    let _ = fs::remove_file(folder.join(tmp));
    result?;
    receipt["path"] = json!(path);
    Ok(receipt)
}
