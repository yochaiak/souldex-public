//! Local document rendering and isolated Office edits. Only structured text
//! or bounded attachment data crosses stdin, never a supplied path.
use super::{directory, image, key, reveal, tree, Reply, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CStr, CString},
    fs::{self, File},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::{
            fs::{DirBuilderExt, MetadataExt},
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

const PYTHON: &str = "/opt/homebrew/bin/python3.14";
pub(super) const OFFICE: &str = include_str!("../../../scripts/write-office.py");
const EDIT_OFFICE: &str = concat!(
    include_str!("../../../scripts/read-office.py"),
    "\n",
    include_str!("../../../scripts/extract-docx.py"),
    "\n",
    include_str!("../../../scripts/edit-office.py")
);
const DOCX: &str = include_str!("../../../scripts/write-document.py");
const PDF: &str = include_str!("../../../scripts/print-document.cjs");
const INPUT: usize = 512 * 1024;
const OUTPUT: usize = 16 * 1024 * 1024;
const INVALID: &str = "studio_document";
const RENDER: &str = "studio_document_render";
const LIMIT: &str = "studio_document_limit";
const WRITE: &str = "studio_write";
const ATTR: &CStr = c"com.souldex.document.v1";
const REPORT_ATTR: &CStr = c"com.souldex.document.background.v1";
const GROUPED_REPORT_ATTR: &CStr = c"com.souldex.document.grouped-stage.v1";
static SLOT: Mutex<()> = Mutex::new(());
static IMAGE_SLOT: Mutex<()> = Mutex::new(());

fn text(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| {
            s.len() <= 65536
                && !s.chars().any(|c| {
                    (c < ' ' && !matches!(c, '\t' | '\n' | '\r'))
                        || matches!(c, '\u{fffe}' | '\u{ffff}')
                })
        })
        .ok_or(INVALID)
}

fn array<'a>(v: &'a Value, key: &str, max: usize) -> Result<&'a [Value]> {
    match v.get(key) {
        None => Ok(&[]),
        Some(Value::Array(items)) if items.len() <= max => Ok(items),
        _ => Err(INVALID),
    }
}

fn block(v: &Value) -> Result<()> {
    if !v.as_object().is_some_and(|o| {
        o.keys()
            .all(|k| matches!(k.as_str(), "kind" | "text" | "runs" | "rows" | "exactText"))
    }) {
        return Err(INVALID);
    }
    let body = text(&v["text"])?;
    let rows = array(v, "rows", 100)?;
    let runs = array(v, "runs", 512)?;
    if v.get("exactText").is_some() && (v["kind"] != "table" || v["exactText"] != true) {
        return Err(INVALID);
    }
    match v["kind"].as_str() {
        Some("table") if runs.is_empty() && !rows.is_empty() => {
            let width = rows[0]
                .as_array()
                .map(Vec::len)
                .filter(|w| (1..=12).contains(w))
                .ok_or(INVALID)?;
            for row in rows {
                for cell in row.as_array().filter(|a| a.len() == width).ok_or(INVALID)? {
                    text(cell)?;
                }
            }
        }
        Some("heading" | "subheading" | "paragraph" | "bullet" | "number" | "quote" | "code")
            if rows.is_empty() =>
        {
            let mut left = body;
            for run in runs {
                let part = text(&run["text"])?;
                if !run.as_object().is_some_and(|o| {
                    o.iter().all(|(k, v)| {
                        k == "text"
                            || (matches!(k.as_str(), "bold" | "italic" | "code") && v.is_boolean())
                    })
                }) {
                    return Err(INVALID);
                }
                left = left.strip_prefix(part).ok_or(INVALID)?;
            }
            if !runs.is_empty() && !left.is_empty() {
                return Err(INVALID);
            }
        }
        _ => return Err(INVALID),
    }
    Ok(())
}

fn title(q: &Value) -> Result<&str> {
    let title = text(&q["title"])?;
    if title.trim().is_empty() || title.encode_utf16().count() > 180 {
        return Err(INVALID);
    }
    Ok(title)
}

fn body(q: &Value, title: &str) -> Result<Vec<u8>> {
    let blocks = array(q, "blocks", 512)?;
    if blocks.is_empty() {
        return Err(INVALID);
    }
    for b in blocks {
        block(b)?;
        if b.get("exactText").is_some() && q["format"] != "xlsx" {
            return Err(INVALID);
        }
    }
    // A single table could exceed the budget. Serialize borrowed values into
    // a fixed-size slice so even that case cannot allocate an oversized copy.
    #[derive(serde::Serialize)]
    struct Payload<'a> {
        title: &'a str,
        blocks: &'a [Value],
    }
    let mut data = vec![0; INPUT];
    let mut remaining = data.as_mut_slice();
    serde_json::to_writer(&mut remaining, &Payload { title, blocks }).map_err(|_| LIMIT)?;
    let written = INPUT - remaining.len();
    data.truncate(written);
    if let Some(media) = q.get("media") {
        if q["format"] != "pptx"
            || media
                .as_object()
                .is_none_or(|obj| !obj.keys().all(|k| matches!(k.as_str(), "photos" | "chart")))
        {
            return Err(INVALID);
        }
        let photos = array(media, "photos", 4)?;
        for photo in photos {
            if !photo["data"]
                .as_str()
                .is_some_and(|s| s.starts_with("/9j/") && s.len() <= 1024 * 1024)
                || !text(&photo["source"])?.starts_with("https://commons.wikimedia.org/wiki/File:")
                || !text(&photo["licenseUrl"])?.starts_with("https://creativecommons.org/")
                || !["credit", "title", "license"]
                    .iter()
                    .all(|key| text(&photo[key]).is_ok_and(|s| s.len() <= 4096))
            {
                return Err(INVALID);
            }
        }
        if let Some(chart) = media.get("chart") {
            let labels = array(chart, "labels", 12)?;
            let values = array(chart, "values", 12)?;
            if labels.is_empty()
                || labels.len() != values.len()
                || values.iter().any(|v| !v.is_number())
                || labels.iter().any(|v| text(v).is_err())
                || text(&chart["title"])?.is_empty()
                || text(&chart["unit"]).is_err()
                || chart.get("source").is_some_and(|v| text(v).is_err())
            {
                return Err(INVALID);
            }
        }
        data.pop();
        data.extend_from_slice(b",\"media\":");
        serde_json::to_writer(&mut data, media).map_err(|_| LIMIT)?;
        data.push(b'}');
        if data.len() > 5 * 1024 * 1024 {
            return Err(LIMIT);
        }
    }
    Ok(data)
}

fn filename(title: &str, format: &str) -> String {
    let title = title.trim();
    let stem = title
        .rsplit_once('.')
        .filter(|(_, ext)| {
            ext.eq_ignore_ascii_case(format)
                || ext.eq_ignore_ascii_case("pdf")
                || ext.eq_ignore_ascii_case("docx")
        })
        .map_or(title, |(s, _)| s);
    let mut out = String::new();
    for c in stem.chars() {
        let c = if c.is_alphanumeric() || matches!(c, '-' | '_') {
            c
        } else {
            ' '
        };
        if c == ' ' && (out.is_empty() || out.ends_with(' ')) {
            continue;
        }
        if out.len() + c.len_utf8() > 180 {
            break;
        }
        out.push(c);
    }
    let out = out.trim_matches([' ', '-', '_']);
    format!("{}.{format}", if out.is_empty() { "Document" } else { out })
}

fn contains(data: &[u8], needle: &[u8]) -> bool {
    data.windows(needle.len()).any(|s| s == needle)
}

fn complete(format: &str, bytes: &[u8]) -> bool {
    match format {
        "png" => image::valid(bytes),
        "pdf" => {
            bytes.starts_with(b"%PDF-")
                && bytes.trim_ascii_end().ends_with(b"%%EOF")
                && contains(&bytes[bytes.len().saturating_sub(1024)..], b"startxref")
        }
        "docx" | "xlsx" | "pptx" if bytes.len() >= 22 && bytes.starts_with(b"PK\x03\x04") => {
            let end = bytes.len() - 22;
            let footer = &bytes[end..];
            let start = u32::from_le_bytes(footer[16..20].try_into().unwrap()) as usize;
            let size = u32::from_le_bytes(footer[12..16].try_into().unwrap()) as usize;
            if !footer.starts_with(b"PK\x05\x06") || start.checked_add(size) != Some(end) {
                return false;
            }
            let index = &bytes[start..end];
            index.starts_with(b"PK\x01\x02")
                && contains(index, b"[Content_Types].xml")
                && contains(
                    index,
                    match format {
                        "pptx" => b"ppt/presentation.xml",
                        "xlsx" => b"xl/workbook.xml",
                        _ => b"word/document.xml",
                    },
                )
                && contains(index, b"_rels/.rels")
        }
        _ => false,
    }
}

fn nonblocking(fd: i32) -> Result<()> {
    // SAFETY: owned child pipe. A renderer must not stall reads or writes.
    if unsafe { libc::fcntl(fd, libc::F_SETFL, libc::O_NONBLOCK) } < 0 {
        return Err(RENDER);
    }
    Ok(())
}

fn office_fields(value: &Value, format: &str) -> bool {
    let Some(edit) = value.as_object() else {
        return false;
    };
    let allowed: &[&str] = match format {
        "xlsx" => &["address", "sheet", "numeric", "value"],
        "pptx" => &["find", "slide", "value"],
        "docx" => &["find", "paragraph", "value"],
        _ => return false,
    };
    edit.contains_key("value")
        && (if format == "xlsx" {
            edit.contains_key("numeric") && edit.contains_key("address")
        } else {
            edit.contains_key("find")
        })
        && edit.iter().all(|(k, v)| {
            allowed.contains(&k.as_str())
                && match k.as_str() {
                    "slide" | "sheet" => v.as_u64().is_some_and(|n| (1..=512).contains(&n)),
                    "paragraph" => v.as_u64().is_some_and(|n| (1..=16384).contains(&n)),
                    "numeric" => v.is_boolean(),
                    _ => text(v).is_ok_and(|s| !s.is_empty() && s.len() <= 3200),
                }
        })
}

fn office_payload(q: &Value, format: &str) -> Result<Vec<u8>> {
    let data = q["data"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(INVALID)?;
    office_edit_payload(&q["edit"], data, format)
}

fn office_edit_payload(edit: &Value, data: &str, format: &str) -> Result<Vec<u8>> {
    if data.len() > OUTPUT {
        return Err(LIMIT);
    }
    let batch = if format == "xlsx" {
        "cells"
    } else {
        "replacements"
    };
    let valid = if edit
        .as_object()
        .is_some_and(|o| o.len() == 1 && o.contains_key(batch))
    {
        edit[batch].as_array().is_some_and(|items| {
            (2..=16).contains(&items.len()) && items.iter().all(|item| office_fields(item, format))
        })
    } else {
        office_fields(edit, format)
    };
    if !valid {
        return Err(INVALID);
    }
    let mut payload = serde_json::to_vec(edit).map_err(|_| INVALID)?;
    if payload.len() >= 32768 {
        return Err(LIMIT);
    }
    payload.push(b'\n');
    payload.extend_from_slice(data.as_bytes());
    Ok(payload)
}

fn render(format: &str, payload: &[u8], edit: bool) -> Result<Vec<u8>> {
    render_controlled(format, payload, edit, None)
}

fn render_controlled(
    format: &str,
    mut payload: &[u8],
    edit: bool,
    control: Option<&dyn super::checks::CheckControl>,
) -> Result<Vec<u8>> {
    let _slot = SLOT.try_lock().map_err(|_| "studio_busy")?;
    if control.is_some_and(|c| c.stopped()) {
        return Err("check_stopped");
    }
    let work = tree::Scratch::new(control.map_or(Path::new("/private/tmp"), |c| c.scratch_base()))?;
    let mut command = if edit || matches!(format, "xlsx" | "pptx") {
        let mut c = Command::new("/usr/bin/sandbox-exec");
        c.current_dir("/")
            .args([
                "-p",
                "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)",
                "/opt/homebrew/bin/python3.11",
                "-IBS",
                "-c",
                if edit { EDIT_OFFICE } else { OFFICE },
            ])
            .arg(super::runtime_assets::office().map_err(|_| RENDER)?)
            .arg(format);
        c
    } else if format == "docx" {
        let mut c = Command::new("/usr/bin/sandbox-exec");
        c.current_dir("/").args([
            "-p",
            "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)",
            PYTHON,
            "-IBS",
            "-c",
            DOCX,
        ]);
        c
    } else {
        let mut c = Command::new(super::runtime_assets::node().map_err(|_| RENDER)?);
        c.current_dir(super::runtime_assets::browser_directory().map_err(|_| RENDER)?)
            .args(["-e", PDF]);
        c
    };
    let mut child = command
        .process_group(0)
        .env_clear()
        .env("HOME", &work.0)
        .env("TMPDIR", &work.0)
        .env("LANG", "en_US.UTF-8")
        .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        .env(
            "SOULDEX_BACKGROUND_PDF",
            if control.is_some() { "1" } else { "0" },
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| RENDER)?;
    let pid = child.id();
    let result = (|| {
        if let Some(c) = control {
            c.started(pid)?;
        }
        let start = Instant::now();
        let mut bytes = Vec::new();
        let mut out = child.stdout.take().ok_or(RENDER)?;
        nonblocking(out.as_raw_fd())?;
        nonblocking(child.stdin.as_ref().ok_or(RENDER)?.as_raw_fd())?;
        let mut status = None;
        let mut buf = [0u8; 65536];
        loop {
            if control.is_some_and(|c| c.stopped()) {
                return Err("check_stopped");
            }
            if start.elapsed() > Duration::from_secs(20) {
                return Err("studio_document_timeout");
            }
            if let Some(input) = child.stdin.as_mut() {
                match input.write(payload) {
                    Ok(0) => return Err(RENDER),
                    Ok(n) => payload = &payload[n..],
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                    Err(_) => return Err(RENDER),
                }
                if payload.is_empty() {
                    child.stdin.take();
                }
            }
            let mut eof = false;
            loop {
                match out.read(&mut buf) {
                    Ok(0) => {
                        eof = true;
                        break;
                    }
                    Ok(n) if bytes.len() + n <= OUTPUT => bytes.extend_from_slice(&buf[..n]),
                    Ok(_) => return Err(LIMIT),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => return Err(RENDER),
                }
            }
            if status.is_none() {
                status = child.try_wait().map_err(|_| RENDER)?;
            }
            if let Some(done) = status {
                if edit && done.code() == Some(23) && payload.is_empty() && bytes.is_empty() {
                    return Err("studio_office_copy");
                }
                if !done.success() || !payload.is_empty() {
                    return Err(RENDER);
                }
                if eof {
                    return Ok(bytes);
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    })();
    if result.is_err() && matches!(child.try_wait(), Ok(None)) {
        // SAFETY: only this private child's process group, never the app's.
        // Give the renderer time to tear down its own browser and profile.
        let group = child.id() as i32;
        unsafe {
            libc::killpg(group, libc::SIGTERM);
        }
        for _ in 0..50 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if matches!(child.try_wait(), Ok(None)) {
            unsafe {
                libc::killpg(group, libc::SIGKILL);
            }
        }
        let _ = child.wait();
    }
    if let Some(c) = control {
        c.finished(pid);
    }
    let bytes = result?;
    if !complete(format, &bytes) {
        return Err(RENDER);
    }
    Ok(bytes)
}

// A directory attribute identifies the exact file without a directory scan.
// It travels with the private folder during atomic, no-replace publication.
fn publish(
    root: &Path,
    id: &str,
    version: &str,
    name: &str,
    bytes: &[u8],
    binding: Option<&str>,
) -> Reply {
    let folder = root.join(id);
    let base = tree::dir(&folder)?;
    let stage = if binding.is_some() {
        let path = folder.join(format!(".souldex-report-{version}"));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| WRITE)?;
        tree::Scratch(path)
    } else {
        tree::Scratch::new(&folder)?
    };
    let dir = tree::dir(&stage.0)?;
    let mut f = tree::create(&dir, name)?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|_| WRITE)?;
    let hash = format!("{:x}", Sha256::digest(bytes));
    let receipt = format!("{id}{version}{hash}{name}");
    // SAFETY: name and value stay allocated for this call.
    if unsafe {
        libc::fsetxattr(
            dir.as_raw_fd(),
            ATTR.as_ptr(),
            receipt.as_ptr().cast(),
            receipt.len(),
            0,
            libc::XATTR_CREATE,
        )
    } != 0
    {
        return Err(WRITE);
    }
    if let Some(binding) = binding {
        // The exact reviewed output payload is bound before the same atomic
        // rename as the ordinary content digest.
        if binding.len() != 64
            || !binding
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || unsafe {
                libc::fsetxattr(
                    dir.as_raw_fd(),
                    REPORT_ATTR.as_ptr(),
                    binding.as_ptr().cast(),
                    binding.len(),
                    0,
                    libc::XATTR_CREATE,
                )
            } != 0
        {
            return Err(WRITE);
        }
    }
    tree::rename_exclusive(
        &base,
        stage.0.file_name().unwrap().to_str().unwrap(),
        version,
    )?;
    Ok(json!({"name":name,"hash":hash,"bytes":bytes.len()}))
}

pub(super) fn report_payload(heading: &str, blocks: &[Value]) -> Result<Vec<u8>> {
    let q = json!({"title":heading,"blocks":blocks});
    body(&q, title(&q)?)
}

pub(super) fn render_report(
    payload: &[u8],
    control: &dyn super::checks::CheckControl,
) -> Result<Vec<u8>> {
    render_controlled("pdf", payload, false, Some(control))
}

pub(super) fn clear_report_stage(root: &Path, id: &str, version: &str) -> Result<()> {
    key(&json!(id))?;
    key(&json!(version))?;
    let path = root.join(id).join(format!(".souldex-report-{version}"));
    match path.symlink_metadata() {
        Ok(_) => {
            tree::dir(root)?;
            tree::dir(&root.join(id))?;
            tree::dir(&path)?;
            fs::remove_dir_all(path).map_err(|_| WRITE)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(WRITE),
    }
}

pub(super) fn publish_report(
    root: &Path,
    id: &str,
    version: &str,
    heading: &str,
    bytes: &[u8],
    binding: &str,
) -> Reply {
    key(&json!(id))?;
    key(&json!(version))?;
    if !complete("pdf", bytes) {
        return Err(RENDER);
    }
    directory(root)?;
    tree::dir(root)?;
    let chat = root.join(id);
    directory(&chat)?;
    tree::dir(&chat)?;
    if chat.join(version).symlink_metadata().is_ok() {
        return Err("studio_exists");
    }
    publish(
        root,
        id,
        version,
        &filename(heading, "pdf"),
        bytes,
        Some(binding),
    )
}

// Recovery requires the private input binding and the ordinary content
// receipt, independently recomputed over the exact published PDF bytes.
pub(super) fn recover_report(
    root: &Path,
    id: &str,
    version: &str,
    heading: &str,
    binding: &str,
) -> Result<Option<(Value, PathBuf)>> {
    key(&json!(id))?;
    key(&json!(version))?;
    let folder = root.join(id).join(version);
    match folder.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(WRITE),
        _ => (),
    }
    tree::dir(root)?;
    tree::dir(&root.join(id))?;
    let dir = tree::dir(&folder)?;
    let before = dir.metadata().map_err(|_| WRITE)?;
    let read_attr = |attr: &CStr| -> Result<String> {
        let mut buf = [0u8; 384];
        // SAFETY: only a private directory descriptor and a writable buffer.
        let n = unsafe {
            libc::fgetxattr(
                dir.as_raw_fd(),
                attr.as_ptr(),
                buf.as_mut_ptr().cast(),
                buf.len(),
                0,
                0,
            )
        };
        if n <= 0 {
            return Err("studio_document_changed");
        }
        String::from_utf8(buf[..n as usize].to_vec()).map_err(|_| "studio_document_changed")
    };
    if read_attr(REPORT_ATTR)? != binding {
        return Err("studio_document_changed");
    }
    let ordinary = read_attr(ATTR)?;
    let tail = ordinary
        .strip_prefix(&format!("{id}{version}"))
        .ok_or("studio_document_changed")?;
    let hash = tail.get(..64).ok_or("studio_document_changed")?;
    let name = filename(heading, "pdf");
    if tail.get(64..) != Some(name.as_str()) || receipt_hash(&json!(hash)).is_err() {
        return Err("studio_document_changed");
    }
    let (path, bytes) =
        verified_file(root, id, version, hash, false).ok_or("studio_document_changed")?;
    let after = folder
        .symlink_metadata()
        .map_err(|_| "studio_document_changed")?;
    if !after.is_dir()
        || after.dev() != before.dev()
        || after.ino() != before.ino()
        || after.ctime() != before.ctime()
        || after.ctime_nsec() != before.ctime_nsec()
    {
        return Err("studio_document_changed");
    }
    Ok(Some((
        json!({"name":name,"hash":hash,"bytes":bytes.len()}),
        path,
    )))
}

fn verified_file(
    root: &Path,
    id: &str,
    version: &str,
    hash: &str,
    png: bool,
) -> Option<(PathBuf, Vec<u8>)> {
    tree::dir(root).ok()?;
    let chat = root.join(id);
    tree::dir(&chat).ok()?;
    let folder = chat.join(version);
    let dir = tree::dir(&folder).ok()?;
    verified_file_in(&folder, &dir, id, version, hash, png).map(|(path, bytes, _)| (path, bytes))
}

fn verified_file_in(
    folder: &Path,
    dir: &File,
    id: &str,
    version: &str,
    hash: &str,
    png: bool,
) -> Option<(PathBuf, Vec<u8>, fs::Metadata)> {
    let mut buf = [0u8; 384];
    // SAFETY: the caller owns the full writable buffer and directory handle.
    let n = unsafe {
        libc::fgetxattr(
            dir.as_raw_fd(),
            ATTR.as_ptr(),
            buf.as_mut_ptr().cast(),
            buf.len(),
            0,
            0,
        )
    };
    if n <= 0 {
        return None;
    }
    let receipt = std::str::from_utf8(&buf[..n as usize]).ok()?;
    let name = receipt.strip_prefix(&format!("{id}{version}{hash}"))?;
    let (stem, ext) = name.rsplit_once('.')?;
    let limit = match (png, ext) {
        (true, "png") => image::OUTPUT,
        (false, "pdf" | "docx" | "pptx" | "xlsx") => OUTPUT,
        _ => return None,
    };
    if filename(stem, ext) != name {
        return None;
    }
    let leaf = CString::new(name).ok()?;
    // SAFETY: open an exact single basename in the pinned directory.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            leaf.as_ptr(),
            libc::O_RDONLY
                | libc::O_CLOEXEC
                | libc::O_NONBLOCK
                | libc::O_NOFOLLOW_ANY
                | libc::O_NOCTTY,
        )
    };
    if fd < 0 {
        return None;
    }
    // SAFETY: openat returned a new owned file descriptor.
    let file = unsafe { File::from_raw_fd(fd) };
    let before = file.metadata().ok()?;
    if !before.is_file()
        || before.nlink() != 1
        || before.mode() & 0o077 != 0
        || before.len() > limit as u64
    {
        return None;
    }
    let mut bytes = Vec::with_capacity(before.len() as usize);
    file.take(before.len() + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 != before.len()
        || format!("{:x}", Sha256::digest(&bytes)) != hash
        || !complete(ext, &bytes)
    {
        return None;
    }
    let path = folder.join(name);
    let after = path.symlink_metadata().ok()?;
    if !after.is_file()
        || after.nlink() != 1
        || after.dev() != before.dev()
        || after.ino() != before.ino()
        || after.ctime() != before.ctime()
        || after.ctime_nsec() != before.ctime_nsec()
    {
        return None;
    }
    Some((path, bytes, before))
}

// Grouped reports have a native, separately marked reservation. Neither
// ordinary document receipts nor background report bindings authorize its
// cleanup. Only the registry calls these helpers under its journal lock.
fn grouped_attribute(dir: &File, attr: &CStr) -> Result<String> {
    let mut buf = [0u8; 384];
    // SAFETY: live directory and writable local buffer.
    let n = unsafe { libc::fgetxattr(dir.as_raw_fd(), attr.as_ptr(), buf.as_mut_ptr().cast(), buf.len(), 0, 0) };
    if n <= 0 { return Err("studio_document_changed"); }
    String::from_utf8(buf[..n as usize].to_vec()).map_err(|_| "studio_document_changed")
}

fn set_grouped_attribute(dir: &File, attr: &CStr, value: &str) -> Result<()> {
    // SAFETY: live private directory and immutable attribute value.
    if unsafe { libc::fsetxattr(dir.as_raw_fd(), attr.as_ptr(), value.as_ptr().cast(), value.len(), 0, libc::XATTR_CREATE) } != 0 {
        return Err(WRITE);
    }
    Ok(())
}

fn grouped_exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(WRITE),
    }
}

fn grouped_same_directory(dir: &File, path: &Path) -> Result<()> {
    let before = dir.metadata().map_err(|_| WRITE)?;
    let after = path.symlink_metadata().map_err(|_| "studio_document_changed")?;
    // SAFETY: geteuid has no preconditions.
    if !after.is_dir() || before.uid() != unsafe { libc::geteuid() } || before.dev() != after.dev() || before.ino() != after.ino() {
        return Err("studio_document_changed");
    }
    Ok(())
}

struct GroupedDocument {
    folder: PathBuf,
    dir: File,
    name: String,
    hash: String,
    bytes: usize,
    file_identity: Option<(u64, u64, i64, i64)>,
}

fn grouped_document(root: &Path, owner: &str, version: &str, binding: &str, format: &str, title: &str, expected_hash: Option<&str>) -> Result<Option<GroupedDocument>> {
    let chat = root.join(owner);
    let final_path = chat.join(version);
    let staged_path = chat.join(format!(".souldex-grouped-{version}"));
    let has_final = grouped_exists(&final_path)?;
    let has_staged = grouped_exists(&staged_path)?;
    let folder = match (has_final, has_staged) {
        (false, false) => return Ok(None),
        (true, false) => final_path,
        (false, true) => staged_path,
        (true, true) => return Err("studio_document_changed"),
    };
    tree::dir(root)?;
    tree::dir(&chat)?;
    let dir = tree::dir(&folder)?;
    grouped_same_directory(&dir, &folder)?;
    if grouped_attribute(&dir, GROUPED_REPORT_ATTR)? != binding { return Err("studio_document_changed"); }
    let receipt = grouped_attribute(&dir, ATTR)?;
    let tail = receipt.strip_prefix(&format!("{owner}{version}")).ok_or("studio_document_changed")?;
    let hash = tail.get(..64).ok_or("studio_document_changed")?;
    let name = filename(title, format);
    if expected_hash!=Some(hash) || receipt_hash(&json!(hash)).is_err() || tail.get(64..) != Some(name.as_str()) { return Err("studio_document_changed"); }
    let mut entries = fs::read_dir(&folder).map_err(|_| WRITE)?;
    let first = entries.next().transpose().map_err(|_| WRITE)?;
    if entries.next().is_some() || first.as_ref().is_some_and(|entry| entry.file_name() != name.as_str()) {
        return Err("studio_document_changed");
    }
    // An empty marked directory may remain if an earlier discard removed
    // its verified sole file but stopped before removing the directory.
    let (bytes, file_identity) = if first.is_none() {
        (0, None)
    } else {
        let (_, bytes, meta) = verified_file_in(&folder, &dir, owner, version, hash, false).ok_or("studio_document_changed")?;
        if meta.uid() != unsafe { libc::geteuid() } || !meta.is_file() || meta.nlink() != 1 { return Err("studio_document_changed"); }
        (bytes.len(), Some((meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())))
    };
    grouped_same_directory(&dir, &folder)?;
    Ok(Some(GroupedDocument { folder, dir, name, hash:hash.to_owned(), bytes, file_identity }))
}

pub(super) fn recover_grouped_report(root: &Path, owner: &str, version: &str, binding: &str, format: &str, title: &str, expected_hash: Option<&str>) -> Reply {
    let Some(found) = grouped_document(root, owner, version, binding, format, title, expected_hash)? else { return Ok(Value::Null); };
    if found.file_identity.is_none() { return Err("studio_document_changed"); }
    let base = tree::dir(&root.join(owner))?;
    if found.folder.file_name().and_then(|s|s.to_str()) != Some(version) {
        grouped_same_directory(&base, &root.join(owner))?;
        grouped_same_directory(&found.dir, &found.folder)?;
        tree::rename_exclusive(&base, &format!(".souldex-grouped-{version}"), version)?;
        grouped_same_directory(&found.dir, &root.join(owner).join(version))?;
        base.sync_all().map_err(|_| WRITE)?;
    }
    Ok(json!({"name":found.name,"hash":found.hash,"bytes":found.bytes}))
}

pub(super) fn prepare_grouped_report(q: &Value,quoted_word:bool) -> Result<Vec<u8>> {
    let format = q["format"].as_str().filter(|f| matches!(*f,"docx"|"xlsx")).ok_or(INVALID)?;
    let heading = title(q)?;
    let payload = body(q, heading)?;
    if quoted_word {
        if format!="docx"||!q["blocks"].as_array().is_some_and(|blocks|blocks.iter().all(|b|matches!(b["kind"].as_str(),Some("heading"|"paragraph"|"quote")))) {return Err(INVALID);}
    } else if !q["blocks"].as_array().is_some_and(|blocks| blocks.iter().any(|b|b["kind"]=="table") &&
        (format!="xlsx" || blocks.iter().filter(|b|b["kind"]=="table").all(|b|b["exactText"]==true))) { return Err(INVALID); }
    render(format, &payload, false)
}

pub(super) fn write_grouped_report(root: &Path, q: &Value, binding: &str, bytes: &[u8], hash: &str) -> Reply {
    let owner = key(&q["id"])?;
    let version = key(&q["version"])?;
    let format = q["format"].as_str().filter(|f| matches!(*f,"docx"|"xlsx")).ok_or(INVALID)?;
    let heading = title(q)?;
    if grouped_exists(&root.join(owner).join(version))? || grouped_exists(&root.join(owner).join(format!(".souldex-grouped-{version}")))? {
        return recover_grouped_report(root,owner,version,binding,format,heading,Some(hash));
    }
    directory(root)?;
    tree::dir(root)?;
    let chat=root.join(owner);
    directory(&chat)?;
    let base=tree::dir(&chat)?;
    let staged_name=format!(".souldex-grouped-{version}");
    let staged=chat.join(&staged_name);
    grouped_same_directory(&base,&chat)?;
    let leaf=CString::new(staged_name.as_str()).map_err(|_|INVALID)?;
    // SAFETY: create only this reserved direct child of the pinned folder.
    if unsafe { libc::mkdirat(base.as_raw_fd(),leaf.as_ptr(),0o700) } != 0 { return Err(WRITE); }
    let dir=tree::dir(&staged)?;
    grouped_same_directory(&base,&chat)?;
    grouped_same_directory(&dir,&staged)?;
    set_grouped_attribute(&dir,GROUPED_REPORT_ATTR,binding)?;
    let name=filename(heading,format);
    let mut file=tree::create(&dir,&name)?;
    file.write_all(bytes).and_then(|_|file.sync_all()).map_err(|_| WRITE)?;
    set_grouped_attribute(&dir,ATTR,&format!("{owner}{version}{hash}{name}"))?;
    dir.sync_all().map_err(|_| WRITE)?;
    grouped_same_directory(&dir,&staged)?;
    tree::rename_exclusive(&base,&staged_name,version)?;
    grouped_same_directory(&dir,&chat.join(version))?;
    base.sync_all().map_err(|_| WRITE)?;
    Ok(json!({"name":name,"hash":hash,"bytes":bytes.len()}))
}

// No recursive removal: an unrelated entry, changed marker, changed bytes,
// symlink or hardlink leaves the durable cleanup record blocked instead.
pub(super) fn discard_grouped_report(root: &Path, owner: &str, version: &str, binding: &str, format: &str, title: &str, expected_hash: Option<&str>) -> Result<()> {
    let Some(found)=grouped_document(root,owner,version,binding,format,title,expected_hash)? else { return Ok(()); };
    let base=tree::dir(&root.join(owner))?;
    grouped_same_directory(&base,&root.join(owner))?;
    grouped_same_directory(&found.dir,&found.folder)?;
    if let Some(identity)=found.file_identity {
        let meta=found.folder.join(&found.name).symlink_metadata().map_err(|_| "studio_document_changed")?;
        if !meta.is_file()||meta.nlink()!=1||(meta.dev(),meta.ino(),meta.ctime(),meta.ctime_nsec())!=identity { return Err("studio_document_changed"); }
        let mut entries=fs::read_dir(&found.folder).map_err(|_| WRITE)?;
        if entries.next().transpose().map_err(|_| WRITE)?.is_none_or(|entry|entry.file_name()!=found.name.as_str())||entries.next().is_some(){return Err("studio_document_changed");}
        let name=CString::new(found.name).map_err(|_| INVALID)?;
        // SAFETY: the independently verified, single file in the pinned marked directory.
        if unsafe { libc::unlinkat(found.dir.as_raw_fd(),name.as_ptr(),0) } != 0 { return Err(WRITE); }
        found.dir.sync_all().map_err(|_| WRITE)?;
    }
    grouped_same_directory(&base,&root.join(owner))?;
    grouped_same_directory(&found.dir,&found.folder)?;
    let name=CString::new(found.folder.file_name().and_then(|s|s.to_str()).ok_or(INVALID)?).map_err(|_| INVALID)?;
    // SAFETY: remove only an empty, pinned owner-private stage directory.
    if unsafe { libc::unlinkat(base.as_raw_fd(),name.as_ptr(),libc::AT_REMOVEDIR) } != 0 { return Err(WRITE); }
    base.sync_all().map_err(|_| WRITE)
}

fn receipt_hash(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        })
        .ok_or(INVALID)
}

fn saved_office(root: &Path, id: &str, version: &str, hash: &str, format: &str) -> Result<Vec<u8>> {
    let (path, bytes) =
        verified_file(root, id, version, hash, false).ok_or("studio_office_source")?;
    if !matches!(format, "docx" | "xlsx" | "pptx")
        || path.extension().and_then(|value| value.to_str()) != Some(format)
    {
        return Err("studio_office_source");
    }
    if bytes.len() > 12 * 1024 * 1024 {
        return Err(LIMIT);
    }
    Ok(bytes)
}

pub(super) fn handle(root: &Path, q: &Value) -> Reply {
    let id = key(&q["id"])?;
    let version = key(&q["version"])?;
    let fields = q.as_object().ok_or(INVALID)?.len();
    let op = q["op"].as_str().ok_or(INVALID)?;
    let png = matches!(op, "write_image" | "verify_image" | "reveal_image");
    let _slot = if png {
        Some(IMAGE_SLOT.try_lock().map_err(|_| "studio_busy")?)
    } else {
        None
    };
    match (op, fields) {
        ("write_document", 6 | 7)
        | ("write_image", 5)
        | ("edit_office", 7)
        | ("edit_saved_office", 8) => {
            let edit = matches!(op, "edit_office" | "edit_saved_office");
            if op == "write_document" && (fields == 7) != q.get("media").is_some() {
                return Err(INVALID);
            }
            let format = if png {
                "png"
            } else {
                q["format"]
                    .as_str()
                    .filter(|s| matches!(*s, "pdf" | "docx" | "pptx" | "xlsx"))
                    .ok_or(INVALID)?
            };
            let title = title(q)?;
            let name = filename(title, format);
            let payload = if png {
                image::decode(q["png"].as_str().ok_or(INVALID)?)?
            } else if op == "edit_saved_office" {
                let source_version = key(&q["sourceVersion"])?;
                let source_hash = receipt_hash(&q["sourceHash"])?;
                let bytes = saved_office(root, id, source_version, source_hash, format)?;
                office_edit_payload(&q["edit"], &STANDARD.encode(&bytes), format)?
            } else if edit {
                office_payload(q, format)?
            } else {
                body(q, title)?
            };
            directory(root)?;
            tree::dir(root)?;
            let chat = root.join(id);
            directory(&chat)?;
            tree::dir(&chat)?;
            if fs::symlink_metadata(chat.join(version)).is_ok() {
                return Err("studio_exists");
            }
            let bytes = if png {
                payload
            } else {
                render(format, &payload, edit)?
            };
            publish(root, id, version, &name, &bytes, None)
        }
        ("read_saved_office", 5) => {
            let hash = receipt_hash(&q["hash"])?;
            let format = q["format"].as_str().ok_or(INVALID)?;
            let bytes = saved_office(root, id, version, hash, format)?;
            super::intake::read(format, &bytes)
        }
        ("verify_document" | "reveal_document" | "verify_image" | "reveal_image", 4) => {
            let hash = receipt_hash(&q["hash"])?;
            let file = verified_file(root, id, version, hash, png);
            if matches!(op, "reveal_document" | "reveal_image") {
                if let Some((ref path, _)) = file {
                    reveal(path, true)?;
                }
            }
            Ok(json!({"matches":file.is_some()}))
        }
        _ => Err(INVALID),
    }
}

#[cfg(test)]
mod edit_tests {
    use super::*;

    #[test]
    fn exact_text_tables_are_valid_only_for_workbooks() {
        let table = json!({"kind":"table","text":"","rows":[["Key","Amount"],["1.0","9007199254740993"]],"exactText":true});
        assert!(body(&json!({"format":"xlsx","blocks":[table.clone()]}), "Report").is_ok());
        assert_eq!(
            body(&json!({"format":"docx","blocks":[table.clone()]}), "Report"),
            Err(INVALID)
        );
        let mut invalid = table;
        invalid["exactText"] = json!(false);
        assert_eq!(block(&invalid), Err(INVALID));
        assert_eq!(
            block(&json!({"kind":"paragraph","text":"Report","exactText":true})),
            Err(INVALID)
        );
    }

    #[test]
    fn only_typed_edits_cross_the_office_boundary() {
        for (kind, edit) in [
            ("xlsx", json!({"value":"12","address":"B4"})),
            ("xlsx", json!({"value":"12","numeric":true})),
            ("docx", json!({"value":"text","find":"prior","slide":1})),
            ("pptx", json!({"value":"text","find":"prior","slide":0})),
            (
                "docx",
                json!({"value":"text","find":"prior","paragraph":16385}),
            ),
            ("pptx", json!({"value":"text","find":"prior","path":"/tmp"})),
            ("pdf", json!({"find":"text","value":"other"})),
        ] {
            assert_eq!(
                office_payload(&json!({"data":"AAAA","edit":edit}), kind),
                Err(INVALID)
            );
        }
    }

    #[test]
    fn spreadsheet_batches_are_bounded_and_contain_only_typed_cell_assignments() {
        let cell = json!({"address":"B4","sheet":1,"numeric":true,"value":"24"});
        let next = json!({"address":"A5","sheet":2,"numeric":false,"value":"Confirmed"});
        let batch = json!({"cells":[cell.clone(),next.clone()]});
        let payload = office_payload(&json!({"data":"AAAA","edit":batch}), "xlsx").unwrap();
        let (header, data) = payload.split_at(payload.iter().position(|b| *b == b'\n').unwrap());
        assert_eq!(serde_json::from_slice::<Value>(header).unwrap(), batch);
        assert_eq!(data, b"\nAAAA");
        for invalid in [
            json!({"cells":[cell.clone()]}),
            json!({"cells":vec![cell.clone();17]}),
            json!({"cells":[cell.clone(),{"cells":[next.clone(),next.clone()]}]}),
            json!({"cells":[cell.clone(),next.clone()],"path":"/tmp"}),
            json!({"cells":[cell.clone(),{"address":"A5","numeric":false,"value":"x","url":"https://example.test"}]}),
        ] {
            assert_eq!(
                office_payload(&json!({"data":"AAAA","edit":invalid}), "xlsx"),
                Err(INVALID)
            );
        }
        assert_eq!(
            office_payload(&json!({"data":"AAAA","edit":batch}), "docx"),
            Err(INVALID)
        );
    }

    #[test]
    fn text_batches_are_bounded_and_keep_the_format_specific_scope() {
        let word = json!({"find":"Draft","value":"Final","paragraph":1});
        let next = json!({"find":"Pending","value":"Approved"});
        let batch = json!({"replacements":[word.clone(),next.clone()]});
        let payload = office_payload(&json!({"data":"AAAA","edit":batch}), "docx").unwrap();
        let (header, _) = payload.split_at(payload.iter().position(|b| *b == b'\n').unwrap());
        assert_eq!(serde_json::from_slice::<Value>(header).unwrap(), batch);
        for format in ["xlsx", "pptx", "pdf"] {
            assert_eq!(
                office_payload(&json!({"data":"AAAA","edit":batch}), format),
                Err(INVALID)
            );
        }
        for invalid in [
            json!({"replacements":[word.clone()]}),
            json!({"replacements":vec![word.clone();17]}),
            json!({"replacements":[word.clone(),{"find":"Pending","value":"Approved","path":"/tmp"}]}),
        ] {
            assert_eq!(
                office_payload(&json!({"data":"AAAA","edit":invalid}), "docx"),
                Err(INVALID)
            );
        }
    }

    #[test]
    #[ignore = "Runs signed-release-compatible local Office writer, reader and editor on synthetic files."]
    fn pptx_chart_cache_survives_literal_slide_text_edit() {
        let id = "ab".repeat(16);
        let first = "bc".repeat(16);
        let next = "cd".repeat(16);
        let work = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let create = json!({"op":"write_document","id":id,"version":first,"title":"Research",
            "format":"pptx","blocks":[{"kind":"paragraph","text":"North 🧪 report"}],
            "media":{"photos":[],"chart":{"title":"North sales","labels":["North","דרום"],
                "values":[12.5,-3.25],"unit":"Orders"}}});
        let original = handle(&work.0, &create).unwrap();
        let path = work
            .0
            .join(&id)
            .join(&first)
            .join(original["name"].as_str().unwrap());
        let bytes = fs::read(&path).unwrap();
        let read = |version: &str, receipt: &Value| {
            handle(
                &work.0,
                &json!({"op":"read_saved_office","id":id,"version":version,
                "format":"pptx","hash":receipt["hash"]}),
            )
            .unwrap()
        };
        let before = read(&first, &original);
        let chart = |report: &Value| {
            let ends = report["pptxBodyEnds"].as_array().unwrap();
            let index = ends.iter().position(|v| v.is_number()).unwrap();
            let end = ends[index].as_u64().unwrap() as usize;
            let section = report["sections"][index].as_str().unwrap();
            let (body, text) = section.split_once("\n\nSaved chart 1 (").unwrap();
            assert_eq!(body.encode_utf16().count(), end);
            text.to_owned()
        };
        let original_chart = chart(&before);
        assert!(original_chart.contains("category \"North\": 12.5"));
        assert!(original_chart.contains("category \"דרום\": -3.25"));
        let revised = handle(
            &work.0,
            &json!({"op":"edit_saved_office","id":id,"version":next,
            "title":"Edited","format":"pptx","sourceVersion":first,"sourceHash":original["hash"],
            "edit":{"find":"North","value":"West"}}),
        )
        .unwrap();
        let after = read(&next, &revised);
        assert_eq!(chart(&after), original_chart);
        assert!(after["sections"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s.as_str().unwrap().contains("West sales")));
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(
            handle(
                &work.0,
                &json!({"op":"verify_document","id":id,"version":next,"hash":revised["hash"]})
            )
            .unwrap()["matches"],
            true
        );
    }

    #[test]
    #[ignore = "Runs the local Office writers and the sandboxed editor, with no model or network."]
    fn native_office_edits_reopen_verified_copies() {
        let id = "aa".repeat(16);
        let first = "ba".repeat(16);
        let next = "cb".repeat(16);
        for kind in ["xlsx", "pptx", "docx"] {
            let work = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
            let create = json!({"op":"write_document","id":id,"version":first,"title":"Report",
                "format":kind,"blocks":[{"kind":"paragraph","text":"Sample label"},
                    {"kind":"table","text":"","rows":[["Item","Value"],["Sample","12"],["Other","25"]]}]});
            let original = handle(&work.0, &create).unwrap();
            let path = work
                .0
                .join(&id)
                .join(&first)
                .join(original["name"].as_str().unwrap());
            let bytes = fs::read(&path).unwrap();
            let (edit, expected) = if kind == "xlsx" {
                (
                    json!({"address":"B4","sheet":1,"numeric":true,"value":"29"}),
                    "B4: 29",
                )
            } else {
                (
                    json!({"replacements":[{"find":"Sample","value":"בדיקה"},
                        {"find":"Other","value":"Confirmed"}]}),
                    "בדיקה",
                )
            };
            let request = json!({"op":"edit_office","id":id,"version":next,"title":"Revised",
                "format":kind,"data":STANDARD.encode(&bytes),"edit":edit});
            let result = handle(&work.0, &request).unwrap();
            assert_eq!(bytes, fs::read(&path).unwrap());
            assert_ne!(original["hash"], result["hash"]);
            let verify =
                json!({"op":"verify_document","id":id,"version":next,"hash":result["hash"]});
            assert_eq!(handle(&work.0, &verify).unwrap()["matches"], true);
            let copy = work
                .0
                .join(&id)
                .join(&next)
                .join(result["name"].as_str().unwrap());
            let bytes_after = fs::read(&copy).unwrap();
            let read =
                json!({"op":"read_document","format":kind,"data":STANDARD.encode(&bytes_after)});
            let contents = super::super::intake::extract(&read).unwrap();
            assert!(
                contents["sections"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s.as_str().unwrap().contains(expected)),
                "{kind}"
            );
            if kind != "xlsx" {
                assert!(contents["sections"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s.as_str().unwrap().contains("Confirmed")));
                let mut invalid = request.clone();
                let rejected_version = "de".repeat(16);
                invalid["version"] = json!(rejected_version);
                invalid["edit"]["replacements"][1]["find"] = json!("Absent target");
                assert!(handle(&work.0, &invalid).is_err());
                assert!(!work.0.join(&id).join(rejected_version).exists());
            }
            assert_eq!(handle(&work.0, &request).unwrap_err(), "studio_exists");

            let saved_read = json!({"op":"read_saved_office","id":id,"version":next,
                "hash":result["hash"],"format":kind});
            assert_eq!(handle(&work.0, &saved_read).unwrap(), contents);
            let third = "ef".repeat(16);
            let (followup, expected) = if kind == "xlsx" {
                (
                    json!({"address":"B4","sheet":1,"numeric":true,"value":"31"}),
                    "B4: 31",
                )
            } else {
                (
                    json!({"find":"בדיקה","value":"Final review"}),
                    "Final review",
                )
            };
            let request = json!({"op":"edit_saved_office","id":id,"version":third,"title":"Next revision",
                "sourceVersion":next,"sourceHash":result["hash"],"format":kind,"edit":followup});
            let mut wrong_owner = request.clone();
            wrong_owner["id"] = json!("ff".repeat(16));
            assert_eq!(
                handle(&work.0, &wrong_owner).unwrap_err(),
                "studio_office_source"
            );
            let mut stale = request.clone();
            stale["sourceHash"] = json!("0".repeat(64));
            assert_eq!(handle(&work.0, &stale).unwrap_err(), "studio_office_source");
            assert!(!work.0.join(&id).join(&third).exists());
            let final_copy = handle(&work.0, &request).unwrap();
            assert_eq!(fs::read(&copy).unwrap(), bytes_after);
            let final_read = json!({"op":"read_saved_office","id":id,"version":third,
                "hash":final_copy["hash"],"format":kind});
            let contents = handle(&work.0, &final_read).unwrap();
            assert!(contents["sections"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s.as_str().unwrap().contains(expected)));
            // The path is under a disposable test journal. A changed copy
            // cannot acquire the old receipt's authority.
            fs::write(&copy, b"changed").unwrap();
            assert_eq!(
                handle(&work.0, &saved_read).unwrap_err(),
                "studio_office_source"
            );
        }
    }
}
