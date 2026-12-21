//! A single picker-issued capability. Neither host paths nor file handles
//! cross the bridge. The catalog contains names and sizes only.
use crate::{project_path, valid_content, Dependency, MAX_SOURCE};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    ffi::{CStr, CString},
    fs::{File, OpenOptions},
    io::Read,
    mem::MaybeUninit,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::OpenOptionsExt,
    },
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const MAX_ENTRIES: usize = 4096;
const MAX_FILES: usize = 1024;
const MAX_BATCH: usize = 304 * 1024;
const INVALID: &str = "folder_invalid";
const CHANGED: &str = "folder_changed";
const LIMIT: &str = "folder_limit";
const UNAVAILABLE: &str = "folder_unavailable";
const UNREADABLE: &str = "folder_unreadable";
const LIST: &str = "folder_list";
const OPEN: &str = "folder_open";
const DENIED: &str = "folder_denied";
const EXPIRED: &str = "folder_expired";
const FLAGS: i32 = libc::O_NOFOLLOW_ANY | libc::O_CLOEXEC | libc::O_NONBLOCK | libc::O_NOCTTY;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize)]
pub(super) struct Selection {
    ticket: String,
    files: Vec<Entry>,
    skipped: usize,
    truncated: bool,
    empty: bool,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    size: usize,
}

fn ticket() -> String {
    let mut bytes = [0u8; 16];
    // SAFETY: arc4random_buf fills exactly the supplied writable slice.
    unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast(), bytes.len()) };
    format!("{:032x}", u128::from_ne_bytes(bytes))
}

// Exclude atime, which can change from enumeration or our own reads.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    device: libc::dev_t,
    inode: libc::ino_t,
    kind: libc::mode_t,
    links: libc::nlink_t,
    size: i64,
    modified: (i64, i64),
    changed: (i64, i64),
}

fn stamp(file: &File, leaf: Option<&CStr>) -> Result<Stamp> {
    let mut value = MaybeUninit::uninit();
    // SAFETY: file remains live. leaf, when present, is a single, NUL-
    // terminated entry from readdir or a validated catalog basename.
    let s = unsafe {
        let rc = match leaf {
            Some(name) => libc::fstatat(
                file.as_raw_fd(),
                name.as_ptr(),
                value.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            ),
            None => libc::fstat(file.as_raw_fd(), value.as_mut_ptr()),
        };
        if rc != 0 {
            return Err(CHANGED);
        }
        value.assume_init()
    };
    Ok(Stamp {
        device: s.st_dev,
        inode: s.st_ino,
        kind: s.st_mode & libc::S_IFMT,
        links: s.st_nlink,
        size: s.st_size,
        modified: (s.st_mtime, s.st_mtime_nsec),
        changed: (s.st_ctime, s.st_ctime_nsec),
    })
}

fn open_at(dir: &File, path: &str, folder: bool) -> Result<File> {
    let name = CString::new(path).map_err(|_| INVALID)?;
    let flags = FLAGS
        | if folder {
            libc::O_DIRECTORY
        } else {
            libc::O_RDONLY
        };
    // SAFETY: The directory descriptor and C string outlive openat. No
    // creation flag. O_NOFOLLOW_ANY checks every component atomically.
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags) };
    if fd < 0 {
        return Err(CHANGED);
    }
    // SAFETY: openat returned a new owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}

struct Entries(*mut libc::DIR);
impl Entries {
    fn open(dir: &File) -> Result<Self> {
        let handle = dir.try_clone().map_err(|_| LIST)?;
        // SAFETY: fdopendir takes ownership only on success.
        let stream = unsafe { libc::fdopendir(handle.as_raw_fd()) };
        if stream.is_null() {
            return Err(LIST);
        }
        std::mem::forget(handle);
        Ok(Self(stream))
    }

    fn next(&mut self) -> Result<Option<&CStr>> {
        // SAFETY: The directory stream is uniquely borrowed. readdir's NUL-
        // terminated name is never retained across calls or after closedir.
        unsafe {
            *libc::__error() = 0;
            let entry = libc::readdir(self.0);
            if entry.is_null() {
                return if *libc::__error() == 0 {
                    Ok(None)
                } else {
                    Err("folder_enumerate")
                };
            }
            Ok(Some(CStr::from_ptr(
                std::ptr::addr_of!((*entry).d_name).cast(),
            )))
        }
    }
}
impl Drop for Entries {
    fn drop(&mut self) {
        // SAFETY: Only a successful fdopendir creates this owner.
        unsafe {
            libc::closedir(self.0);
        }
    }
}

struct Root {
    path: PathBuf,
    fd: File,
    identity: Stamp,
}
impl Root {
    fn open(path: PathBuf) -> Result<Self> {
        // The host's own enclosing path may contain spaces or Unicode.
        // Refuse hidden and excluded folders even if chosen directly.
        let leaf = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
        if !path.is_absolute()
            || path.iter().any(|part| {
                let Some(s) = part.to_str() else { return true };
                s.starts_with('.')
                    || (s
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
                        && !project_path::directory(s)
                        && !(s == "tmp" && s != leaf))
            })
        {
            return Err(INVALID);
        }
        let fd = Self::directory(&path)?;
        if crate::exclusion::ancestor_marked(&path).map_err(|_| DENIED)?
            || crate::exclusion::marked(&fd).map_err(|_| DENIED)? {
            return Err("folder_sensitive");
        }
        let identity = stamp(&fd, None)?;
        Ok(Self { path, fd, identity })
    }

    fn directory(path: &Path) -> Result<File> {
        OpenOptions::new()
            .read(true)
            .custom_flags(FLAGS | libc::O_DIRECTORY)
            .open(path)
            .map_err(|err| match err.raw_os_error() {
                Some(libc::ELOOP) => "folder_link",
                Some(libc::EACCES | libc::EPERM) => DENIED,
                Some(libc::ENOENT) => "folder_missing",
                Some(libc::ENOTDIR) => "folder_not_directory",
                _ => OPEN,
            })
    }

    fn check(&self) -> Result<()> {
        // The saved fd stays anchored even after rename. Also require the
        // original picker path to still resolve to this same directory.
        let now = Self::directory(&self.path).map_err(|_| CHANGED)?;
        if stamp(&now, None)? != self.identity
            || crate::exclusion::ancestor_marked(&self.path).map_err(|_| CHANGED)?
            || crate::exclusion::marked(&now).map_err(|_| CHANGED)? {
            return Err(CHANGED);
        }
        Ok(())
    }
}

#[derive(Default)]
struct Catalog {
    files: BTreeMap<String, Stamp>,
    folders: BTreeMap<String, Stamp>,
    visited: usize,
    skipped: usize,
    truncated: bool,
}

impl Catalog {
    fn walk(&mut self, dir: &File, prefix: &str, depth: usize, device: libc::dev_t) -> Result<()> {
        let mut entries = Entries::open(dir)?;
        while let Some(leaf) = entries.next()? {
            if matches!(leaf.to_bytes(), b"." | b"..") {
                continue;
            }
            if self.visited == MAX_ENTRIES || self.files.len() >= MAX_FILES {
                self.truncated = true;
                break;
            }
            self.visited += 1;
            self.skipped += 1;
            let Ok(name) = leaf.to_str() else {
                continue;
            };
            let relative = format!("{prefix}{name}");
            let is_dir = project_path::directory(name);
            if !is_dir && !project_path::valid(&relative) {
                continue;
            }
            let Ok(meta) = stamp(dir, Some(leaf)) else {
                continue;
            };
            if meta.device != device {
                continue;
            }
            match meta.kind {
                libc::S_IFDIR if is_dir => {
                    if depth >= 12 || relative.len() + 5 > 180 {
                        self.truncated = true;
                        continue;
                    }
                    let Ok(child) = open_at(dir, name, true) else {
                        continue;
                    };
                    if stamp(&child, None)? != meta {
                        return Err(CHANGED);
                    }
                    if crate::exclusion::marked(&child).map_err(|_| DENIED)? {
                        continue;
                    }
                    self.walk(&child, &format!("{relative}/"), depth + 1, device)?;
                    if stamp(dir, Some(leaf))? != meta {
                        return Err(CHANGED);
                    }
                    self.folders.insert(relative, meta);
                }
                libc::S_IFREG
                    if !is_dir
                        && meta.links == 1
                        && (1..=MAX_SOURCE as i64).contains(&meta.size) =>
                {
                    self.files.insert(relative, meta);
                }
                _ => continue,
            }
            self.skipped -= 1;
        }
        Ok(())
    }
}

struct Grant {
    ticket: String,
    root: Root,
    catalog: Catalog,
}

// Only resolve literals from bytes the user just selected. A reference is
// a hint for the preview. It confers no authority to open another file.
#[derive(Serialize)]
pub(super) struct Preview {
    #[serde(flatten)]
    file: Dependency,
    imports: Vec<String>,
}

impl From<Dependency> for Preview {
    fn from(file: Dependency) -> Self {
        let mut imports = Vec::new();
        for import in
            crate::imports::leading_imports(&file.text, &file.name, false).unwrap_or_default()
        {
            if import.module != "node:assert" && !imports.contains(&import.module) {
                imports.push(import.module);
                if imports.len() == 32 {
                    break;
                }
            }
        }
        Self { file, imports }
    }
}

impl Grant {
    fn preview(&self, names: &[String]) -> Result<Vec<Preview>> {
        Ok(self.read(names)?.into_iter().map(Preview::from).collect())
    }

    fn scan(root: Root) -> Result<Self> {
        let mut catalog = Catalog::default();
        catalog.walk(&root.fd, "", 0, root.identity.device)?;
        root.check().map_err(|_| "folder_rescan")?;
        Ok(Self {
            ticket: ticket(),
            root,
            catalog,
        })
    }

    fn listing(&self) -> Selection {
        Selection {
            ticket: self.ticket.clone(),
            files: self
                .catalog
                .files
                .iter()
                .map(|(name, s)| Entry {
                    name: name.clone(),
                    size: s.size as usize,
                })
                .collect(),
            skipped: self.catalog.skipped,
            truncated: self.catalog.truncated,
            // Unsupported files, private names and empty child directories
            // are still directory entries. Only an actual empty root qualifies.
            empty: self.catalog.visited == 0 && !self.catalog.truncated,
        }
    }

    fn recheck(&self, name: &str, expected: Stamp) -> Result<()> {
        let mut dir = None;
        for (i, _) in name.match_indices('/') {
            let path = &name[..i];
            let child = open_at(&self.root.fd, path, true)?;
            if self.catalog.folders.get(path) != Some(&stamp(&child, None)?)
                || crate::exclusion::marked(&child).map_err(|_| CHANGED)? {
                return Err(CHANGED);
            }
            dir = Some(child);
        }
        let leaf = CString::new(name.rsplit('/').next().ok_or(INVALID)?).map_err(|_| INVALID)?;
        if stamp(dir.as_ref().unwrap_or(&self.root.fd), Some(&leaf))? != expected {
            return Err(CHANGED);
        }
        Ok(())
    }

    fn read(&self, names: &[String]) -> Result<Vec<Dependency>> {
        if names.is_empty() || names.len() > 16 {
            return Err(LIMIT);
        }
        let mut seen = HashSet::new();
        let mut total = 0;
        // Validate the complete batch before any source bytes are opened.
        for name in names {
            if !project_path::valid(name) || !seen.insert(name.to_ascii_lowercase()) {
                return Err(INVALID);
            }
            total += self.catalog.files.get(name).ok_or(INVALID)?.size as usize;
            if total > MAX_BATCH {
                return Err(LIMIT);
            }
        }
        self.root.check()?;
        let mut output = Vec::new();
        for name in names {
            let expected = self.catalog.files[name];
            self.recheck(name, expected)?;
            let file = open_at(&self.root.fd, name, false)?;
            if stamp(&file, None)? != expected {
                return Err(CHANGED);
            }
            let mut text = String::new();
            (&file)
                .take(expected.size as u64 + 1)
                .read_to_string(&mut text)
                .map_err(|_| UNREADABLE)?;
            if text.len() != expected.size as usize || stamp(&file, None)? != expected {
                return Err(CHANGED);
            }
            if !valid_content(&text, MAX_SOURCE) {
                return Err(UNREADABLE);
            }
            if project_path::sensitive(&text) {
                return Err("folder_sensitive");
            }
            output.push(Dependency {
                name: name.clone(),
                text,
            });
        }
        for name in names {
            self.recheck(name, self.catalog.files[name])?;
        }
        self.root.check()?;
        Ok(output)
    }
}

#[derive(Default)]
pub(super) struct Session {
    active: Mutex<Option<Arc<Grant>>>,
    chooser: tokio::sync::Mutex<()>,
    reader: tokio::sync::Mutex<()>,
}

impl Session {
    fn replace(&self, grant: Option<Grant>) -> Result<()> {
        *self.active.lock().map_err(|_| UNAVAILABLE)? = grant.map(Arc::new);
        Ok(())
    }

    fn current(&self, ticket: &str) -> Result<Arc<Grant>> {
        self.active
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .as_ref()
            .filter(|g| g.ticket == ticket)
            .cloned()
            .ok_or(EXPIRED)
    }

    fn release(&self, ticket: &str) -> Result<()> {
        let mut active = self.active.lock().map_err(|_| UNAVAILABLE)?;
        if active.as_ref().is_some_and(|g| g.ticket == ticket) {
            *active = None;
        }
        Ok(())
    }
}

fn main_only(label: &str) -> Result<()> {
    if label == "main" {
        Ok(())
    } else {
        Err("wrong_window")
    }
}

fn pick() -> Result<Option<Root>> {
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    panel.setAllowsMultipleSelection(false);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setCanCreateDirectories(false);
    panel.setResolvesAliases(false);
    panel.setTreatsFilePackagesAsDirectories(false);
    panel.setShowsHiddenFiles(false);
    let answer = panel.runModal();
    if answer == NSModalResponseCancel {
        return Ok(None);
    }
    if answer != NSModalResponseOK {
        return Err(UNAVAILABLE);
    }
    // Use the open panel's actual selection, not the current directory or
    // the inherited save-panel location. A reference URL may represent a
    // file ID. Convert it to a file path before validating every component.
    let selection = panel.URLs();
    if selection.count() != 1 {
        return Err(INVALID);
    }
    let url = selection
        .firstObject()
        .filter(|url| url.isFileURL())
        .ok_or(INVALID)?;
    let url = if url.isFileReferenceURL() {
        url.filePathURL().ok_or(INVALID)?
    } else {
        url
    };
    let path = url.to_file_path().ok_or(INVALID)?;
    Root::open(path).map(Some)
}

#[tauri::command]
pub(super) async fn choose_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Session>,
) -> Result<Option<Selection>> {
    main_only(window.label())?;
    let _slot = state.chooser.try_lock().map_err(|_| UNAVAILABLE)?;
    state.replace(None)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(pick());
        })
        .map_err(|_| UNAVAILABLE)?;
    let Some(root) = rx.await.map_err(|_| UNAVAILABLE)?? else {
        return Ok(None);
    };
    let grant = tauri::async_runtime::spawn_blocking(move || Grant::scan(root))
        .await
        .map_err(|_| UNAVAILABLE)??;
    let selection = grant.listing();
    state.replace(Some(grant))?;
    Ok(Some(selection))
}

#[tauri::command]
pub(super) async fn read_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Session>,
    ticket: String,
    names: Vec<String>,
) -> Result<Vec<Preview>> {
    main_only(window.label())?;
    let _slot = state.reader.try_lock().map_err(|_| UNAVAILABLE)?;
    let grant = state.current(&ticket)?;
    let batch = tauri::async_runtime::spawn_blocking(move || grant.preview(&names))
        .await
        .map_err(|_| UNAVAILABLE)??;
    // A release or another pick during I/O revokes the in-flight result.
    state.current(&ticket)?;
    Ok(batch)
}

#[tauri::command]
pub(super) fn release_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Session>,
    ticket: String,
) -> Result<()> {
    main_only(window.label())?;
    state.release(&ticket)
}

#[cfg(test)]
pub(crate) fn fixture_selection(path: PathBuf) -> Result<Selection> {
    Grant::scan(Root::open(path)?).map(|grant| grant.listing())
}

#[cfg(test)]
mod tests;
