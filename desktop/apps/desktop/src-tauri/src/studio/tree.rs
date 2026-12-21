//! Staged private trees. No symlink following, hardlinks, implicit merges or replacements.
use super::{Result, Value};
use objc2_app_kit::NSWindowFrameAutosaveName as NSString;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    ffi::{CStr, CString},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
}; // AppKit's exported Foundation NSString alias.

pub(super) type Files = BTreeMap<String, String>;
const MAX_FILES: usize = 2048;
const MAX_SIZE: usize = 8 * 1024 * 1024;
const MAX_FILE: usize = 512 * 1024;
const FILES: &str = "studio_files";
const UNSAFE: &str = "studio_unsafe";
const FLAGS: i32 = libc::O_NOFOLLOW_ANY | libc::O_CLOEXEC | libc::O_NONBLOCK | libc::O_NOCTTY;
const ATTR: &CStr = c"com.souldex.snapshot.sha256";

pub(super) fn nonce() -> String {
    let mut bytes = [0u8; 16];
    // SAFETY: 16 writable bytes.
    unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast(), bytes.len()) }
    format!("{:032x}", u128::from_be_bytes(bytes))
}

fn normalized(s: &str) -> String {
    if s.is_ascii() {
        s.to_ascii_lowercase()
    } else {
        NSString::from_str(s)
            .precomposedStringWithCompatibilityMapping()
            .to_string()
            .to_lowercase()
    }
}

fn excluded(name: &str) -> bool {
    if matches!(
        name,
        "node_modules"
            | "vendor"
            | "dist"
            | "target"
            | "coverage"
            | "build"
            | "__pycache__"
            | "cache"
            | "venv"
            | "env"
            | "private"
            | "__proto__"
            | "constructor"
            | "prototype"
            | "package-lock.json"
            | "pnpm-lock.yaml"
            | "npm-shrinkwrap.json"
            | "id_rsa"
            | "id_dsa"
            | "id_ed25519"
            | "id_ecdsa"
    ) {
        return true;
    }
    if name
        .strip_suffix(".pub")
        .is_some_and(|s| matches!(s, "id_rsa" | "id_dsa" | "id_ed25519" | "id_ecdsa"))
    {
        return true;
    }
    if name.rsplit_once('.').is_some_and(|(_, s)| {
        matches!(
            s,
            "p12"
                | "pfx"
                | "pem"
                | "key"
                | "keystore"
                | "crt"
                | "cer"
                | "db"
                | "sqlite"
                | "sqlite3"
                | "der"
                | "gpg"
                | "dylib"
                | "dll"
                | "exe"
                | "zip"
                | "wasm"
                | "lock"
        )
    }) {
        return true;
    }
    let first = name.split('.').next().unwrap_or_default();
    if matches!(first, "con" | "prn" | "aux" | "nul")
        || (first.len() == 4
            && (first.starts_with("com") || first.starts_with("lpt"))
            && matches!(first.as_bytes()[3], b'1'..=b'9'))
    {
        return true;
    }
    let mut last = "";
    for token in name.split(['.', '-', '_', ' ']) {
        if matches!(
            token,
            "secret"
                | "secrets"
                | "password"
                | "passwords"
                | "credential"
                | "credentials"
                | "dotenv"
                | "env"
                | "privatekey"
                | "privatekeys"
                | "apikey"
                | "apikeys"
                | "accesstoken"
                | "accesstokens"
        ) || matches!(
            (last, token),
            ("access", "token" | "tokens") | ("api" | "private", "key" | "keys")
        ) {
            return true;
        }
        last = token;
    }
    false
}

fn validate_name(name: &str, seen: &mut HashMap<String, String>) -> Result<()> {
    if name.len() > 512 || name.split('/').count() > 20 {
        return Err(FILES);
    }
    let mut key = String::new();
    let mut parts = name.split('/').peekable();
    let mut end = 0;
    while let Some(part) = parts.next() {
        let s = normalized(part);
        if part.len() > 255
            || s.is_empty()
            || s.starts_with('.')
            || s.ends_with('.')
            || s.trim() != s
            || s.chars().any(|c| {
                c.is_control() || "/\\:?*<>|\"\u{2028}\u{2029}\u{2044}\u{2215}".contains(c)
            })
            || s.escape_debug().to_string().contains("\\u{")
            || excluded(&s)
        {
            return Err(FILES);
        }
        key.push_str(&s);
        end += part.len() + usize::from(parts.peek().is_some());
        let literal = &name[..end];
        if let Some(prev) = seen.get(&key) {
            if prev != literal {
                return Err(FILES);
            }
        } else {
            seen.insert(key.clone(), literal.to_owned());
        }
        key.push('/');
    }
    Ok(())
}

fn valid_text(text: &str) -> bool {
    text.len() <= MAX_FILE
        && !text.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
}
pub(super) fn files(v: &Value) -> Result<Files> {
    let obj = v
        .as_object()
        .filter(|x| !x.is_empty() && x.len() <= MAX_FILES)
        .ok_or(FILES)?;
    let mut out = Files::new();
    let mut total = 0;
    let mut seen = HashMap::new();
    for (k, v) in obj {
        validate_name(k, &mut seen)?;
        let text = v.as_str().filter(|t| valid_text(t)).ok_or(FILES)?;
        total += text.len();
        if total > MAX_SIZE {
            return Err(FILES);
        }
        out.insert(k.clone(), text.to_owned());
    }
    Ok(out)
}

// Identical to the browser's JSON.stringify(sorted [name,contents] pairs).
pub(super) fn digest(files: &Files) -> [u8; 32] {
    let mut refs: Vec<_> = files.iter().collect();
    refs.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    Sha256::digest(serde_json::to_vec(&refs).expect("UTF-8 pairs")).into()
}

pub(super) struct Scratch(pub PathBuf);
impl Scratch {
    pub fn new(base: &Path) -> Result<Self> {
        let path = base.join(format!(".souldex-{}", nonce()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| "studio_stage")?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn dir(p: &Path) -> Result<File> {
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(FLAGS | libc::O_DIRECTORY)
        .open(p)
        .map_err(|_| UNSAFE)?;
    if f.metadata().map_err(|_| UNSAFE)?.mode() & 0o077 != 0 {
        return Err(UNSAFE);
    }
    Ok(f)
}
fn open_at(base: &File, name: &CStr, extra: i32) -> Result<File> {
    // SAFETY: live directory and nul terminated name; mode passed for O_CREAT.
    let fd = unsafe {
        libc::openat(
            base.as_raw_fd(),
            name.as_ptr(),
            FLAGS | extra,
            0o600 as libc::c_int,
        )
    };
    if fd < 0 {
        return Err(UNSAFE);
    }
    // SAFETY: openat returned an independently owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}
pub(super) fn create(base: &File, name: &str) -> Result<File> {
    open_at(
        base,
        &CString::new(name).map_err(|_| UNSAFE)?,
        libc::O_CREAT | libc::O_EXCL | libc::O_WRONLY,
    )
}
pub(super) fn populate(dest: &Path, files: &Files, sync: bool) -> Result<()> {
    let base = dir(dest)?;
    let mut made = std::collections::HashSet::new();
    for (name, text) in files {
        let mut parent = base.try_clone().map_err(|_| UNSAFE)?;
        for (i, _) in name.match_indices('/') {
            let prefix = &name[..i];
            if !made.insert(prefix) {
                continue;
            }
            let (dir_name, leaf) = prefix.rsplit_once('/').unwrap_or(("", prefix));
            if !dir_name.is_empty() {
                parent = open_at(
                    &base,
                    &CString::new(dir_name).map_err(|_| FILES)?,
                    libc::O_DIRECTORY,
                )?;
            }
            let leaf = CString::new(leaf).map_err(|_| FILES)?;
            // SAFETY: a fresh direct child of a pinned directory.
            if unsafe { libc::mkdirat(parent.as_raw_fd(), leaf.as_ptr(), 0o700) } != 0 {
                return Err(UNSAFE);
            }
        }
        let mut f = create(&base, name)?;
        f.write_all(text.as_bytes()).map_err(|_| "studio_write")?;
        if sync {
            f.sync_all().map_err(|_| "studio_write")?;
        }
    }
    Ok(())
}

pub(super) fn rename_exclusive(folder: &File, old: &str, new: &str) -> Result<()> {
    let old = CString::new(old).map_err(|_| UNSAFE)?;
    let new = CString::new(new).map_err(|_| UNSAFE)?;
    let fd = folder.as_raw_fd();
    // SAFETY: both names are single components in the same pinned directory.
    if unsafe { libc::renameatx_np(fd, old.as_ptr(), fd, new.as_ptr(), libc::RENAME_EXCL) } == 0 {
        Ok(())
    } else if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        Err("studio_exists")
    } else {
        Err("studio_commit")
    }
}
fn receipt(id: &str, version: &str, files: &Files) -> [u8; 32] {
    Sha256::new()
        .chain_update(id)
        .chain_update(version)
        .chain_update(digest(files))
        .finalize()
        .into()
}
pub(super) fn publish(folder: &Path, version: &str, files: &Files) -> Result<()> {
    let base = dir(folder)?;
    let id = folder.file_name().and_then(|s| s.to_str()).ok_or(UNSAFE)?;
    let stage = Scratch::new(folder)?;
    populate(&stage.0, files, true)?;
    let fd = dir(&stage.0)?;
    let hash = receipt(id, version, files);
    // SAFETY: fsetxattr copies the digest from a live array. The attribute
    // travels with the directory on publication, without adding project files.
    if unsafe {
        libc::fsetxattr(
            fd.as_raw_fd(),
            ATTR.as_ptr(),
            hash.as_ptr().cast(),
            hash.len(),
            0,
            libc::XATTR_CREATE,
        )
    } != 0
    {
        return Err("studio_commit");
    }
    rename_exclusive(
        &base,
        stage.0.file_name().unwrap().to_str().unwrap(),
        version,
    )
}

struct Entries(*mut libc::DIR);
impl Drop for Entries {
    fn drop(&mut self) {
        // SAFETY: this stream owns the duplicated descriptor.
        unsafe {
            libc::closedir(self.0);
        }
    }
}
#[derive(Default)]
struct ReadTree {
    files: Files,
    bytes: usize,
    entries: usize,
    seen: HashMap<String, String>,
}
impl ReadTree {
    fn walk(&mut self, base: &File, prefix: &str) -> Result<()> {
        let handle = base.try_clone().map_err(|_| UNSAFE)?;
        // SAFETY: fdopendir takes ownership only on success.
        let stream = Entries(unsafe { libc::fdopendir(handle.as_raw_fd()) });
        if stream.0.is_null() {
            std::mem::forget(stream);
            return Err(UNSAFE);
        }
        std::mem::forget(handle);
        let old = self.files.len();
        loop {
            // SAFETY: stream is alive and the returned name is consumed before
            // the next call. "." and ".." are never opened.
            let (leaf, kind) = unsafe {
                *libc::__error() = 0;
                let p = libc::readdir(stream.0);
                if p.is_null() {
                    if *libc::__error() != 0 {
                        return Err(UNSAFE);
                    }
                    break;
                }
                (
                    CStr::from_ptr(std::ptr::addr_of!((*p).d_name).cast()),
                    (*p).d_type,
                )
            };
            let name = leaf.to_str().map_err(|_| FILES)?;
            if matches!(name, "." | "..") {
                continue;
            }
            self.entries += 1;
            let full = format!("{prefix}{name}");
            if self.entries > MAX_FILES * 20
                || full.len() > 512
                || full.split('/').count() > 20
                || name.starts_with('.')
            {
                return Err(FILES);
            }
            if kind == libc::DT_DIR {
                let d = open_at(base, leaf, libc::O_DIRECTORY)?;
                self.walk(&d, &format!("{full}/"))?;
                continue;
            }
            if kind != libc::DT_REG || self.files.len() >= MAX_FILES {
                return Err(UNSAFE);
            }
            validate_name(&full, &mut self.seen)?;
            let f = open_at(base, leaf, libc::O_RDONLY)?;
            let meta = f.metadata().map_err(|_| UNSAFE)?;
            if !meta.is_file() || meta.nlink() != 1 || meta.len() > MAX_FILE as u64 {
                return Err(UNSAFE);
            }
            self.bytes += meta.len() as usize;
            if self.bytes > MAX_SIZE {
                return Err(FILES);
            }
            let mut text = String::new();
            f.take(meta.len() + 1)
                .read_to_string(&mut text)
                .map_err(|_| UNSAFE)?;
            if text.len() as u64 != meta.len() || !valid_text(&text) {
                return Err(UNSAFE);
            }
            self.files.insert(full, text);
        }
        if self.files.len() == old {
            return Err(UNSAFE);
        }
        Ok(())
    }
}
pub(super) fn load(path: &Path) -> Result<(Files, bool)> {
    let base = dir(path)?;
    let mut contents = ReadTree::default();
    contents.walk(&base, "")?;
    let mut hash = [0u8; 32];
    // SAFETY: hash is a writable buffer of the supplied size.
    let n = unsafe {
        libc::fgetxattr(
            base.as_raw_fd(),
            ATTR.as_ptr(),
            hash.as_mut_ptr().cast(),
            hash.len(),
            0,
            0,
        )
    };
    if n < 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ENOATTR) {
        return Ok((contents.files, false));
    }
    let id = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|v| v.to_str())
        .ok_or(UNSAFE)?;
    let version = path.file_name().and_then(|v| v.to_str()).ok_or(UNSAFE)?;
    if n != hash.len() as isize || hash != receipt(id, version, &contents.files) {
        return Err("studio_changed");
    }
    Ok((contents.files, true))
}
