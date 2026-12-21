//! Dedicated, operator-selected temporary storage for one managed worker.
//! The source and service stores are never writable through this allocation.
use crate::auth::Scope;
use serde::{Deserialize, Serialize};
use std::{
    fmt,
    path::{Path, PathBuf},
};

pub const RESERVE_BYTES: u64 = 20 * 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpillConfig {
    pub root: PathBuf,
    pub max_job_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpillError {
    Invalid,
    Busy,
    Changed,
    Disk,
    Quota,
    Unavailable,
}
impl fmt::Display for SpillError {
    fn fmt(&self, fmt: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt.write_str(match self {
            Self::Invalid => "invalid managed spill configuration",
            Self::Busy => "managed spill allocation still in use",
            Self::Changed => "managed spill allocation identity changed",
            Self::Disk => "managed spill disk reserve unavailable",
            Self::Quota => "managed spill quota exceeded",
            Self::Unavailable => "managed spill storage unavailable",
        })
    }
}
impl std::error::Error for SpillError {}
pub type Result<T> = std::result::Result<T, SpillError>;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SpillUsage {
    pub logical_bytes: u64,
    pub allocated_bytes: u64,
    pub entries: u64,
    /// Maximum values actually sampled by the native watchdog.
    pub peak_logical_bytes: u64,
    pub peak_allocated_bytes: u64,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::auth::valid_id;
    use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
    use std::{
        collections::HashSet,
        ffi::{CStr, CString},
        fs::{File, OpenOptions},
        io,
        mem::MaybeUninit,
        os::{
            fd::{AsRawFd, FromRawFd, IntoRawFd, RawFd},
            unix::fs::OpenOptionsExt,
        },
        sync::{
            atomic::{AtomicU64, Ordering},
            Arc, Mutex,
        },
        time::Duration,
    };

    const LEDGER: &str = ".souldex-enterprise-spill.sqlite";
    const JOURNAL: &str = ".souldex-enterprise-spill.sqlite-journal";
    const SCRATCH: &str = "scratch";
    const LEAF_PREFIX: &str = ".souldex-spill-";
    const MAX_ROOT_ENTRIES: usize = 64;
    const MAX_ALLOCATIONS: usize = 32;
    const MAX_SCRATCH_ENTRIES: usize = 8192;
    const MAX_DEPTH: usize = 8;
    const MAX_CLEANUP_ENTRIES: usize = 65_536;
    const MAX_CLEANUP_DEPTH: usize = 32;
    const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS spill_meta(
         singleton INTEGER PRIMARY KEY CHECK(singleton=1), format INTEGER NOT NULL CHECK(format=1),
         store_id TEXT NOT NULL, root_pin TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS spill_allocations(
         leaf TEXT PRIMARY KEY, tenant TEXT NOT NULL, actor TEXT NOT NULL, workspace TEXT NOT NULL,
         job TEXT NOT NULL, fence INTEGER NOT NULL CHECK(fence>0),
         max_bytes INTEGER NOT NULL CHECK(max_bytes>0),
         leaf_pin TEXT, scratch_pin TEXT,
         CHECK(scratch_pin IS NULL OR leaf_pin IS NOT NULL)
    );";

    fn unavailable(_: rusqlite::Error) -> SpillError {
        SpillError::Unavailable
    }
    fn io_error() -> io::Error {
        io::Error::last_os_error()
    }
    fn current_uid() -> u32 {
        // SAFETY: POSIX identity query has no memory arguments.
        unsafe { libc::geteuid() }
    }
    fn name(value: &str) -> Result<CString> {
        if value.is_empty() || value == "." || value == ".." || value.contains('/') {
            return Err(SpillError::Invalid);
        }
        CString::new(value).map_err(|_| SpillError::Invalid)
    }
    fn store_id_valid(value: &str) -> bool {
        value.len() == 64
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    }
    fn leaf_valid(value: &str) -> bool {
        value.strip_prefix(LEAF_PREFIX).is_some_and(|id| {
            id.len() == 32
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
    }
    fn new_leaf() -> Result<String> {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| SpillError::Unavailable)?;
        Ok(format!("{LEAF_PREFIX}{:032x}", u128::from_be_bytes(bytes)))
    }

    fn stat(file: &File) -> Result<libc::stat> {
        let mut value = MaybeUninit::<libc::stat>::zeroed();
        // SAFETY: the initialized buffer has the platform's stat layout.
        if unsafe { libc::fstat(file.as_raw_fd(), value.as_mut_ptr()) } != 0 {
            return Err(SpillError::Changed);
        }
        // SAFETY: fstat succeeded.
        Ok(unsafe { value.assume_init() })
    }

    fn stat_at(parent: &File, child: &CStr) -> Result<Option<libc::stat>> {
        let mut value = MaybeUninit::<libc::stat>::zeroed();
        // SAFETY: valid directory fd, NUL-terminated single component,
        // initialized stat buffer. Never follow a leaf symbolic link.
        let rc = unsafe {
            libc::fstatat(
                parent.as_raw_fd(),
                child.as_ptr(),
                value.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc != 0 {
            return if io_error().raw_os_error() == Some(libc::ENOENT) {
                Ok(None)
            } else {
                Err(SpillError::Changed)
            };
        }
        // SAFETY: fstatat succeeded.
        Ok(Some(unsafe { value.assume_init() }))
    }

    fn volume(file: &File) -> Result<[u8; 8]> {
        let mut value = MaybeUninit::<libc::statfs>::zeroed();
        // SAFETY: fstatfs writes the platform statfs structure; the
        // zero-initialized buffer also initializes any representation padding.
        if unsafe { libc::fstatfs(file.as_raw_fd(), value.as_mut_ptr()) } != 0 {
            return Err(SpillError::Changed);
        }
        // SAFETY: fstatfs succeeded.
        let value = unsafe { value.assume_init() };
        let mut id = [0u8; 8];
        // macOS fsid_t consists of two 32-bit integers. libc keeps its
        // fields private; copy the initialized platform representation.
        if std::mem::size_of::<libc::fsid_t>() != id.len() {
            return Err(SpillError::Unavailable);
        }
        // SAFETY: source and destination contain exactly eight initialized bytes.
        unsafe {
            std::ptr::copy_nonoverlapping(
                (&value.f_fsid as *const libc::fsid_t).cast::<u8>(),
                id.as_mut_ptr(),
                id.len(),
            );
        }
        Ok(id)
    }

    fn same_inode(a: &libc::stat, b: &libc::stat) -> bool {
        a.st_dev == b.st_dev
            && a.st_ino == b.st_ino
            && a.st_birthtime == b.st_birthtime
            && a.st_birthtime_nsec == b.st_birthtime_nsec
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Pin {
        dev: i64,
        inode: u64,
        birth_seconds: i64,
        birth_nanos: i64,
        volume: [u8; 8],
    }
    impl Pin {
        fn new(file: &File, kind: libc::mode_t, private: bool) -> Result<Self> {
            let value = stat(file)?;
            if value.st_mode & libc::S_IFMT != kind
                || (private && (value.st_uid != current_uid() || value.st_mode & 0o077 != 0))
                || (private && kind == libc::S_IFREG && value.st_nlink != 1)
            {
                return Err(SpillError::Changed);
            }
            Ok(Self {
                dev: i64::from(value.st_dev),
                inode: value.st_ino,
                birth_seconds: value.st_birthtime,
                birth_nanos: value.st_birthtime_nsec,
                volume: volume(file)?,
            })
        }
        fn directory(file: &File) -> Result<Self> {
            Self::new(file, libc::S_IFDIR, true)
        }
        fn same_volume(&self, other: &Self) -> bool {
            self.dev == other.dev && self.volume == other.volume
        }
    }

    fn root_directory(path: &Path, private: bool) -> Result<File> {
        if !path.is_absolute() || path.canonicalize().ok().as_deref() != Some(path) {
            return Err(SpillError::Invalid);
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(
                libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
            .open(path)
            .map_err(|_| SpillError::Changed)?;
        Pin::new(&file, libc::S_IFDIR, private)?;
        Ok(file)
    }
    fn open_at(parent: &File, child: &CStr, flags: i32, mode: libc::mode_t) -> Result<File> {
        // SAFETY: live parent descriptor, NUL-terminated single component,
        // explicit mode for O_CREAT. No following symbolic links.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                child.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
                mode as libc::c_int,
            )
        };
        if fd < 0 {
            return Err(SpillError::Changed);
        }
        // SAFETY: successful openat returned a newly owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }
    fn directory_at(parent: &File, child: &CStr) -> Result<File> {
        open_at(parent, child, libc::O_RDONLY | libc::O_DIRECTORY, 0)
    }
    fn mkdir_at(parent: &File, child: &CStr) -> Result<()> {
        // SAFETY: live parent descriptor, NUL-terminated single component.
        if unsafe { libc::mkdirat(parent.as_raw_fd(), child.as_ptr(), 0o700) } != 0 {
            return Err(SpillError::Disk);
        }
        parent.sync_all().map_err(|_| SpillError::Unavailable)
    }
    fn unlink_at(parent: &File, child: &CStr, directory: bool) -> Result<()> {
        // SAFETY: valid directory descriptor; unlinkat removes only the
        // named entry, never the referent of a symbolic link.
        let rc = unsafe {
            libc::unlinkat(
                parent.as_raw_fd(),
                child.as_ptr(),
                if directory { libc::AT_REMOVEDIR } else { 0 },
            )
        };
        if rc != 0 {
            return Err(SpillError::Changed);
        }
        Ok(())
    }
    fn lock(file: &File) -> Result<()> {
        // SAFETY: descriptor anchors the lock for its lifetime. A separate
        // open file description cannot acquire this exclusive lock.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return if io_error().raw_os_error() == Some(libc::EWOULDBLOCK) {
                Err(SpillError::Busy)
            } else {
                Err(SpillError::Unavailable)
            };
        }
        Ok(())
    }

    struct DirectoryStream(*mut libc::DIR);
    impl Drop for DirectoryStream {
        fn drop(&mut self) {
            // SAFETY: this object owns a successful fdopendir result.
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    fn entries(file: &File, limit: usize) -> Result<Vec<CString>> {
        // A fresh open description for "." is essential: dup would share the
        // read-directory offset and make later quota samples appear empty.
        let dir = directory_at(file, c".")?.into_raw_fd();
        // SAFETY: dir is an owned open directory descriptor.
        let stream = unsafe { libc::fdopendir(dir) };
        if stream.is_null() {
            // SAFETY: ownership did not transfer on failure.
            unsafe {
                libc::close(dir);
            }
            return Err(SpillError::Changed);
        }
        let stream = DirectoryStream(stream);
        let mut result = Vec::new();
        loop {
            // SAFETY: errno is thread-local; a valid live stream is used only
            // by this thread; readdir returns a NUL-terminated name on success.
            let entry = unsafe {
                *libc::__error() = 0;
                libc::readdir(stream.0)
            };
            if entry.is_null() {
                // SAFETY: thread-local errno distinguishes end from failure.
                if unsafe { *libc::__error() } != 0 {
                    return Err(SpillError::Changed);
                }
                break;
            }
            // SAFETY: the successful entry remains live until next readdir.
            let entry = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            if entry.to_bytes() == b"." || entry.to_bytes() == b".." {
                continue;
            }
            if result.len() >= limit {
                return Err(SpillError::Quota);
            }
            result.push(entry.to_owned());
        }
        Ok(result)
    }

    fn available(file: &File) -> Result<u64> {
        let mut value = MaybeUninit::<libc::statvfs>::zeroed();
        // SAFETY: live descriptor and platform-aligned output.
        if unsafe { libc::fstatvfs(file.as_raw_fd(), value.as_mut_ptr()) } != 0 {
            return Err(SpillError::Disk);
        }
        // SAFETY: fstatvfs succeeded.
        let value = unsafe { value.assume_init() };
        Ok((value.f_bavail as u64).saturating_mul(value.f_frsize))
    }

    fn allowance(root: &File, internal: &File, configured: u64) -> Result<u64> {
        let selected = available(root)?;
        // Even a selected root on a distinct device may share an APFS
        // container. Apply the same reserve to both checks, subtract once.
        if available(internal)? < RESERVE_BYTES || selected <= RESERVE_BYTES {
            return Err(SpillError::Disk);
        }
        Ok(configured.min(selected - RESERVE_BYTES))
    }

    fn account_entry(usage: &mut SpillUsage, value: &libc::stat) -> Result<()> {
        usage.entries = usage.entries.checked_add(1).ok_or(SpillError::Quota)?;
        if usage.entries > MAX_SCRATCH_ENTRIES as u64 || value.st_blocks < 0 || value.st_size < 0 {
            return Err(SpillError::Quota);
        }
        usage.allocated_bytes = usage
            .allocated_bytes
            .checked_add(
                (value.st_blocks as u64)
                    .checked_mul(512)
                    .ok_or(SpillError::Quota)?,
            )
            .ok_or(SpillError::Quota)?;
        if value.st_mode & libc::S_IFMT == libc::S_IFREG {
            usage.logical_bytes = usage
                .logical_bytes
                .checked_add(value.st_size as u64)
                .ok_or(SpillError::Quota)?;
        }
        Ok(())
    }

    /// Count live worker files without following symlinks. DuckDB may
    /// remove a temporary entry between enumeration and stat; an absent
    /// entry is harmless, while a surviving unsafe entry stops the worker.
    fn measure(
        dir: &File,
        pin: &Pin,
        max_bytes: u64,
        depth: usize,
        usage: &mut SpillUsage,
    ) -> Result<()> {
        if depth > MAX_DEPTH {
            return Err(SpillError::Quota);
        }
        let remaining = MAX_SCRATCH_ENTRIES.saturating_sub(usage.entries as usize);
        for child in entries(dir, remaining)? {
            let Some(value) = stat_at(dir, &child)? else {
                continue;
            };
            if i64::from(value.st_dev) != pin.dev || value.st_uid != current_uid() {
                return Err(SpillError::Changed);
            }
            account_entry(usage, &value)?;
            if usage.logical_bytes > max_bytes || usage.allocated_bytes > max_bytes {
                return Err(SpillError::Quota);
            }
            match value.st_mode & libc::S_IFMT {
                libc::S_IFREG if value.st_nlink == 1 => {}
                libc::S_IFDIR => {
                    let opened = match directory_at(dir, &child) {
                        Ok(opened) => opened,
                        Err(_) if stat_at(dir, &child)?.is_none() => continue,
                        Err(error) => return Err(error),
                    };
                    let observed = stat(&opened)?;
                    if !same_inode(&value, &observed)
                        || !Pin::new(&opened, libc::S_IFDIR, false)?.same_volume(pin)
                    {
                        return Err(SpillError::Changed);
                    }
                    measure(&opened, pin, max_bytes, depth + 1, usage)?;
                }
                _ => return Err(SpillError::Changed),
            }
        }
        Ok(())
    }

    /// Remove only entries inside the verified owned directory, after the
    /// leaf lock proves no earlier worker is using it. Symlinks are unlinked
    /// as entries without opening their referents. Foreign mounts are refused.
    fn remove_contents(dir: &File, pin: &Pin, depth: usize, count: &mut usize) -> Result<()> {
        if depth > MAX_CLEANUP_DEPTH {
            return Err(SpillError::Quota);
        }
        for child in entries(dir, MAX_CLEANUP_ENTRIES.saturating_sub(*count))? {
            *count += 1;
            let Some(value) = stat_at(dir, &child)? else {
                continue;
            };
            if i64::from(value.st_dev) != pin.dev || value.st_uid != current_uid() {
                return Err(SpillError::Changed);
            }
            let directory = value.st_mode & libc::S_IFMT == libc::S_IFDIR;
            if directory {
                let opened = directory_at(dir, &child)?;
                if !same_inode(&value, &stat(&opened)?)
                    || !Pin::new(&opened, libc::S_IFDIR, false)?.same_volume(pin)
                {
                    return Err(SpillError::Changed);
                }
                remove_contents(&opened, pin, depth + 1, count)?;
            }
            let current = stat_at(dir, &child)?.ok_or(SpillError::Changed)?;
            if !same_inode(&value, &current) {
                return Err(SpillError::Changed);
            }
            unlink_at(dir, &child, directory)?;
        }
        Ok(())
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Record {
        leaf: String,
        scope: Scope,
        job: String,
        fence: i64,
        max_bytes: u64,
        leaf_pin: Option<Pin>,
        scratch_pin: Option<Pin>,
    }
    impl Record {
        fn validate(&self) -> Result<()> {
            if !leaf_valid(&self.leaf)
                || !valid_id(&self.job)
                || self.fence <= 0
                || self.max_bytes == 0
                || self.max_bytes > i64::MAX as u64
                || (self.scratch_pin.is_some() && self.leaf_pin.is_none())
            {
                return Err(SpillError::Changed);
            }
            self.scope.validate().map_err(|_| SpillError::Changed)
        }
    }

    fn json_pin(pin: &Pin) -> Result<String> {
        serde_json::to_string(pin).map_err(|_| SpillError::Unavailable)
    }
    fn parse_pin(value: Option<String>) -> Result<Option<Pin>> {
        value
            .map(|value| serde_json::from_str(&value).map_err(|_| SpillError::Changed))
            .transpose()
    }

    fn records(db: &Connection) -> Result<Vec<Record>> {
        let mut statement = db
            .prepare(
                "SELECT leaf,tenant,actor,workspace,job,fence,max_bytes,leaf_pin,scratch_pin
             FROM spill_allocations ORDER BY leaf LIMIT ?1",
            )
            .map_err(unavailable)?;
        let mut rows = statement
            .query([(MAX_ALLOCATIONS + 1) as u32])
            .map_err(unavailable)?;
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(unavailable)? {
            if result.len() >= MAX_ALLOCATIONS {
                return Err(SpillError::Changed);
            }
            let record = Record {
                leaf: row.get(0).map_err(unavailable)?,
                scope: Scope {
                    tenant: row.get(1).map_err(unavailable)?,
                    actor: row.get(2).map_err(unavailable)?,
                    workspace: row.get(3).map_err(unavailable)?,
                },
                job: row.get(4).map_err(unavailable)?,
                fence: row.get(5).map_err(unavailable)?,
                max_bytes: row.get(6).map_err(unavailable)?,
                leaf_pin: parse_pin(row.get(7).map_err(unavailable)?)?,
                scratch_pin: parse_pin(row.get(8).map_err(unavailable)?)?,
            };
            record.validate()?;
            result.push(record);
        }
        Ok(result)
    }

    struct Inner {
        root_path: PathBuf,
        root: File,
        root_pin: Pin,
        internal: File,
        internal_pin: Pin,
        ledger_pin: Pin,
        db: Mutex<Connection>,
        max_bytes: u64,
    }
    impl Inner {
        fn verify_root(&self) -> Result<()> {
            let current = root_directory(&self.root_path, true).map_err(|_| SpillError::Changed)?;
            if Pin::directory(&current)? != self.root_pin
                || Pin::directory(&self.root)? != self.root_pin
            {
                return Err(SpillError::Changed);
            }
            let internal = root_directory(Path::new("/private/tmp"), false)
                .map_err(|_| SpillError::Changed)?;
            if Pin::new(&internal, libc::S_IFDIR, false)? != self.internal_pin
                || Pin::new(&self.internal, libc::S_IFDIR, false)? != self.internal_pin
            {
                return Err(SpillError::Changed);
            }
            let ledger = open_at(&self.root, &name(LEDGER)?, libc::O_RDONLY, 0)?;
            if Pin::new(&ledger, libc::S_IFREG, true)? != self.ledger_pin {
                return Err(SpillError::Changed);
            }
            Ok(())
        }

        fn verify_record(&self, record: &Record, leaf: &File, scratch: &File) -> Result<()> {
            self.verify_root()?;
            let live_leaf = directory_at(&self.root, &name(&record.leaf)?)?;
            let leaf_pin = Pin::directory(leaf)?;
            let live_scratch = directory_at(&live_leaf, &name(SCRATCH)?)?;
            let scratch_pin = Pin::directory(scratch)?;
            if Some(leaf_pin) != record.leaf_pin
                || Some(scratch_pin) != record.scratch_pin
                || Pin::directory(&live_leaf)? != leaf_pin
                || Pin::directory(&live_scratch)? != scratch_pin
                || !leaf_pin.same_volume(&self.root_pin)
                || !scratch_pin.same_volume(&self.root_pin)
            {
                return Err(SpillError::Changed);
            }
            Ok(())
        }

        fn remove_record(
            &self,
            db: &Connection,
            record: &Record,
            allow_missing: bool,
        ) -> Result<()> {
            self.verify_root()?;
            let leaf_name = name(&record.leaf)?;
            let Some(leaf_entry) = stat_at(&self.root, &leaf_name)? else {
                // Only recovery may clear a row for an already removed
                // directory. Normal completion requires a live exact leaf.
                if !allow_missing {
                    return Err(SpillError::Changed);
                }
                return self.delete_row(db, record);
            };
            // Always obtain a new open file description and a fresh lock.
            // If an inherited child still holds the earlier lock, cleanup
            // is refused even when the caller believed it had reaped it.
            let reopened = directory_at(&self.root, &leaf_name)?;
            lock(&reopened)?;
            let directory = &reopened;
            let leaf_pin = Pin::directory(directory)?;
            if !same_inode(&leaf_entry, &stat(directory)?) || !leaf_pin.same_volume(&self.root_pin)
            {
                return Err(SpillError::Changed);
            }
            if let Some(expected) = record.leaf_pin {
                if leaf_pin != expected {
                    return Err(SpillError::Changed);
                }
            } else if !entries(directory, 1)?.is_empty() {
                // A crash between mkdir and the pin commit may leave an
                // empty reserved leaf. Never delete any unpinned contents.
                return Err(SpillError::Changed);
            }
            let scratch_name = name(SCRATCH)?;
            let contents = entries(directory, 2)?;
            if contents
                .iter()
                .any(|entry| entry.as_c_str() != scratch_name.as_c_str())
            {
                return Err(SpillError::Changed);
            }
            if let Some(scratch_entry) = stat_at(directory, &scratch_name)? {
                if record.leaf_pin.is_none() {
                    return Err(SpillError::Changed);
                }
                let scratch = directory_at(directory, &scratch_name)?;
                let scratch_pin = Pin::directory(&scratch)?;
                if !same_inode(&scratch_entry, &stat(&scratch)?)
                    || !scratch_pin.same_volume(&self.root_pin)
                {
                    return Err(SpillError::Changed);
                }
                if let Some(expected) = record.scratch_pin {
                    if scratch_pin != expected {
                        return Err(SpillError::Changed);
                    }
                    let mut removed = 0;
                    remove_contents(&scratch, &scratch_pin, 0, &mut removed)?;
                } else if !entries(&scratch, 1)?.is_empty() {
                    return Err(SpillError::Changed);
                }
                let current = stat_at(directory, &scratch_name)?.ok_or(SpillError::Changed)?;
                if !same_inode(&current, &stat(&scratch)?) {
                    return Err(SpillError::Changed);
                }
                unlink_at(directory, &scratch_name, true)?;
            }
            directory.sync_all().map_err(|_| SpillError::Unavailable)?;
            let current = stat_at(&self.root, &leaf_name)?.ok_or(SpillError::Changed)?;
            if !same_inode(&current, &stat(directory)?) {
                return Err(SpillError::Changed);
            }
            unlink_at(&self.root, &leaf_name, true)?;
            self.root.sync_all().map_err(|_| SpillError::Unavailable)?;
            self.delete_row(db, record)
        }

        fn delete_row(&self, db: &Connection, record: &Record) -> Result<()> {
            self.verify_root()?;
            let changed = db
                .execute(
                    "DELETE FROM spill_allocations WHERE leaf=?1 AND fence=?2
                AND tenant=?3 AND actor=?4 AND workspace=?5 AND job=?6",
                    params![
                        record.leaf,
                        record.fence,
                        record.scope.tenant,
                        record.scope.actor,
                        record.scope.workspace,
                        record.job
                    ],
                )
                .map_err(unavailable)?;
            if changed != 1 {
                return Err(SpillError::Changed);
            }
            Ok(())
        }

        fn recover(&self, db: &Connection) -> Result<()> {
            self.verify_root()?;
            let known = records(db)?;
            let names: HashSet<&str> = known.iter().map(|record| record.leaf.as_str()).collect();
            for entry in entries(&self.root, MAX_ROOT_ENTRIES)? {
                let value = entry.to_str().map_err(|_| SpillError::Changed)?;
                if value == LEDGER {
                    continue;
                }
                if value == JOURNAL {
                    // SQLite can recover its own hot rollback journal, but
                    // an unrelated special file/symlink is never an allocation.
                    let file = open_at(&self.root, &entry, libc::O_RDONLY, 0)?;
                    Pin::new(&file, libc::S_IFREG, true)?;
                    continue;
                }
                if !names.contains(value) {
                    return Err(SpillError::Changed);
                }
            }
            for record in &known {
                self.remove_record(db, record, true)?;
            }
            Ok(())
        }
    }

    /// Holds the selected root's exclusive cross-process lock for the service
    /// lifetime. Allocation records are durable independently of worker exit.
    pub struct SpillPool {
        inner: Arc<Inner>,
    }

    impl SpillPool {
        pub fn open(config: SpillConfig, store_id: &str) -> Result<Self> {
            if !store_id_valid(store_id)
                || config.max_job_bytes == 0
                || config.max_job_bytes > i64::MAX as u64
            {
                return Err(SpillError::Invalid);
            }
            let root = root_directory(&config.root, true)?;
            let root_pin = Pin::directory(&root)?;
            lock(&root)?;
            let internal = root_directory(Path::new("/private/tmp"), false)?;
            let internal_pin = Pin::new(&internal, libc::S_IFDIR, false)?;
            let ledger_name = name(LEDGER)?;
            let previous = stat_at(&root, &ledger_name)?;
            if previous.is_none() {
                // A newly configured root must be dedicated to this service.
                // Never treat arbitrary existing files as disposable spill.
                if !entries(&root, 1)?.is_empty() {
                    return Err(SpillError::Changed);
                }
                allowance(&root, &internal, config.max_job_bytes)?;
            }
            let ledger = if previous.is_some() {
                open_at(&root, &ledger_name, libc::O_RDWR, 0)?
            } else {
                let file = open_at(
                    &root,
                    &ledger_name,
                    libc::O_RDWR | libc::O_CREAT | libc::O_EXCL,
                    0o600,
                )?;
                root.sync_all().map_err(|_| SpillError::Unavailable)?;
                file
            };
            let ledger_pin = Pin::new(&ledger, libc::S_IFREG, true)?;
            if !ledger_pin.same_volume(&root_pin) {
                return Err(SpillError::Changed);
            }
            // SQLite's own rollback journal must also be a private regular
            // file if an earlier process left it during a power cut.
            if stat_at(&root, &name(JOURNAL)?)?.is_some() {
                let journal = open_at(&root, &name(JOURNAL)?, libc::O_RDONLY, 0)?;
                Pin::new(&journal, libc::S_IFREG, true)?;
            }
            let db = Connection::open_with_flags(
                config.root.join(LEDGER),
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
            )
            .map_err(unavailable)?;
            db.busy_timeout(Duration::from_secs(3))
                .map_err(unavailable)?;
            db.pragma_update(None, "trusted_schema", false)
                .map_err(unavailable)?;
            let opened = open_at(&root, &ledger_name, libc::O_RDONLY, 0)?;
            if Pin::new(&opened, libc::S_IFREG, true)? != ledger_pin
                || Pin::directory(&root)? != root_pin
            {
                return Err(SpillError::Changed);
            }
            // If the ledger belongs to a different service or volume,
            // refuse before schema or journal mode mutations.
            let has_meta: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='spill_meta')",
                [], |row| row.get(0),
            ).map_err(unavailable)?;
            let meta: Option<(u64, String, String)> = if has_meta {
                db.query_row(
                    "SELECT format,store_id,root_pin FROM spill_meta WHERE singleton=1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(unavailable)?
            } else {
                None
            };
            if let Some((format, owner, saved)) = &meta {
                let saved: Pin = serde_json::from_str(saved).map_err(|_| SpillError::Changed)?;
                if *format != 1 || owner != store_id || saved != root_pin {
                    return Err(SpillError::Changed);
                }
            }
            db.pragma_update(None, "journal_mode", "DELETE")
                .map_err(unavailable)?;
            let mode: String = db
                .pragma_query_value(None, "journal_mode", |row| row.get(0))
                .map_err(unavailable)?;
            if !mode.eq_ignore_ascii_case("delete") {
                return Err(SpillError::Unavailable);
            }
            db.pragma_update(None, "synchronous", "FULL")
                .map_err(unavailable)?;
            db.execute_batch(SCHEMA).map_err(unavailable)?;
            if meta.is_none() {
                if !records(&db)?.is_empty()
                    || entries(&root, 2)?.iter().any(|entry| {
                        entry.to_bytes() != LEDGER.as_bytes()
                            && entry.to_bytes() != JOURNAL.as_bytes()
                    })
                {
                    return Err(SpillError::Changed);
                }
                db.execute(
                    "INSERT INTO spill_meta VALUES(1,1,?1,?2)",
                    params![store_id, json_pin(&root_pin)?],
                )
                .map_err(unavailable)?;
            }
            let pool = Self {
                inner: Arc::new(Inner {
                    root_path: config.root,
                    root,
                    root_pin,
                    internal,
                    internal_pin,
                    ledger_pin,
                    db: Mutex::new(db),
                    max_bytes: config.max_job_bytes,
                }),
            };
            {
                let db = pool.inner.db.lock().map_err(|_| SpillError::Unavailable)?;
                pool.inner.recover(&db)?;
            }
            Ok(pool)
        }

        pub fn max_job_bytes(&self) -> u64 {
            self.inner.max_bytes
        }

        pub fn allocate(&self, scope: &Scope, job: &str, fence: i64) -> Result<SpillAllocation> {
            scope.validate().map_err(|_| SpillError::Invalid)?;
            if !valid_id(job) || fence <= 0 {
                return Err(SpillError::Invalid);
            }
            let db = self.inner.db.lock().map_err(|_| SpillError::Unavailable)?;
            self.inner.recover(&db)?;
            let max_bytes =
                allowance(&self.inner.root, &self.inner.internal, self.inner.max_bytes)?;
            let mut record = Record {
                leaf: new_leaf()?,
                scope: scope.clone(),
                job: job.into(),
                fence,
                max_bytes,
                leaf_pin: None,
                scratch_pin: None,
            };
            db.execute(
                "INSERT INTO spill_allocations(leaf,tenant,actor,workspace,job,fence,max_bytes)
                VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    record.leaf,
                    record.scope.tenant,
                    record.scope.actor,
                    record.scope.workspace,
                    record.job,
                    record.fence,
                    max_bytes
                ],
            )
            .map_err(unavailable)?;
            let leaf_name = name(&record.leaf)?;
            mkdir_at(&self.inner.root, &leaf_name)?;
            let leaf = directory_at(&self.inner.root, &leaf_name)?;
            lock(&leaf)?;
            let pin = Pin::directory(&leaf)?;
            if !pin.same_volume(&self.inner.root_pin) {
                return Err(SpillError::Changed);
            }
            if db
                .execute(
                    "UPDATE spill_allocations SET leaf_pin=?1 WHERE leaf=?2 AND leaf_pin IS NULL",
                    params![json_pin(&pin)?, record.leaf],
                )
                .map_err(unavailable)?
                != 1
            {
                return Err(SpillError::Changed);
            }
            record.leaf_pin = Some(pin);

            let scratch_name = name(SCRATCH)?;
            mkdir_at(&leaf, &scratch_name)?;
            let scratch = directory_at(&leaf, &scratch_name)?;
            let pin = Pin::directory(&scratch)?;
            if !pin.same_volume(&self.inner.root_pin) {
                return Err(SpillError::Changed);
            }
            if db.execute("UPDATE spill_allocations SET scratch_pin=?1 WHERE leaf=?2 AND scratch_pin IS NULL",
                params![json_pin(&pin)?,record.leaf]).map_err(unavailable)? != 1 { return Err(SpillError::Changed); }
            record.scratch_pin = Some(pin);
            self.inner.verify_record(&record, &leaf, &scratch)?;
            let path = self.inner.root_path.join(&record.leaf).join(SCRATCH);
            Ok(SpillAllocation {
                inner: Arc::clone(&self.inner),
                record,
                leaf,
                scratch,
                path,
                peak_logical: AtomicU64::new(0),
                peak_allocated: AtomicU64::new(0),
            })
        }
    }

    pub struct SpillAllocation {
        inner: Arc<Inner>,
        record: Record,
        // This is the per-allocation directory lock. Only this descriptor
        // can be made inheritable by the worker's trusted pre_exec hook.
        leaf: File,
        scratch: File,
        path: PathBuf,
        peak_logical: AtomicU64,
        peak_allocated: AtomicU64,
    }

    impl SpillAllocation {
        pub fn path(&self) -> &Path {
            &self.path
        }
        pub fn max_bytes(&self) -> u64 {
            self.record.max_bytes
        }
        pub fn inherited_lock_fd(&self) -> RawFd {
            self.leaf.as_raw_fd()
        }

        /// Check live location and volume identity, both reserves, and
        /// aggregate logical/allocated temporary bytes. The worker's
        /// native DuckDB quota is the continuous bound between samples.
        pub fn check(&self) -> Result<SpillUsage> {
            self.inner
                .verify_record(&self.record, &self.leaf, &self.scratch)?;
            if available(&self.inner.root)? < RESERVE_BYTES
                || available(&self.inner.internal)? < RESERVE_BYTES
            {
                return Err(SpillError::Disk);
            }
            let mut usage = SpillUsage::default();
            let pin = self.record.scratch_pin.ok_or(SpillError::Changed)?;
            measure(&self.scratch, &pin, self.record.max_bytes, 0, &mut usage)?;
            self.inner
                .verify_record(&self.record, &self.leaf, &self.scratch)?;
            usage.peak_logical_bytes = self
                .peak_logical
                .fetch_max(usage.logical_bytes, Ordering::Relaxed)
                .max(usage.logical_bytes);
            usage.peak_allocated_bytes = self
                .peak_allocated
                .fetch_max(usage.allocated_bytes, Ordering::Relaxed)
                .max(usage.allocated_bytes);
            Ok(usage)
        }

        /// Call only after the worker has been killed/reaped and pipe
        /// readers joined. Dropping an allocation without finish leaves its
        /// durable row for the next recovery instead of deleting live data.
        pub fn finish(self) -> Result<SpillUsage> {
            let usage = self.check();
            let db = self.inner.db.lock().map_err(|_| SpillError::Unavailable)?;
            let saved = records(&db)?
                .into_iter()
                .find(|record| record.leaf == self.record.leaf)
                .ok_or(SpillError::Changed)?;
            if saved != self.record {
                return Err(SpillError::Changed);
            }
            // Release our copy of the worker-inherited lock before the
            // independent attempt in remove_record. The pool mutex and root
            // lock continue to serialize this allocation's cleanup.
            drop(self.leaf);
            self.inner.remove_record(&db, &saved, false)?;
            usage
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{
            fs,
            os::unix::{
                fs::{symlink, DirBuilderExt},
                process::CommandExt,
            },
            process::{Command, Stdio},
        };

        const STORE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        const CAP: u64 = 1024 * 1024;

        fn temporary() -> tempfile::TempDir {
            tempfile::Builder::new()
                .prefix("managed-spill-")
                .tempdir_in("/private/tmp")
                .unwrap()
        }
        fn private(path: &Path) {
            fs::DirBuilder::new().mode(0o700).create(path).unwrap();
        }
        fn root_fixture() -> (tempfile::TempDir, PathBuf) {
            let base = temporary();
            let root = base.path().join("root");
            private(&root);
            let root = root.canonicalize().unwrap();
            (base, root)
        }
        fn config(root: &Path) -> SpillConfig {
            SpillConfig {
                root: root.into(),
                max_job_bytes: CAP,
            }
        }
        fn scope() -> Scope {
            Scope::new("tenant", "actor", "workspace").unwrap()
        }
        fn pool(root: &Path) -> SpillPool {
            SpillPool::open(config(root), STORE).unwrap()
        }

        #[test]
        fn repeated_fd_measurements_count_nested_files_and_never_follow_links() {
            let base = temporary();
            let scratch = base.path().join("scratch");
            private(&scratch);
            let nested = scratch.join("nested");
            // Even if a trusted library creates an ordinary 0755 directory,
            // the enclosing scratch is owner-only. The fd walk still counts.
            fs::DirBuilder::new().mode(0o755).create(&nested).unwrap();
            fs::write(scratch.join("a"), vec![0u8; 4096]).unwrap();
            fs::write(nested.join("b"), vec![1u8; 8192]).unwrap();
            let root = root_directory(&scratch.canonicalize().unwrap(), true).unwrap();
            let pin = Pin::directory(&root).unwrap();
            let mut seen = SpillUsage::default();
            measure(&root, &pin, CAP, 0, &mut seen).unwrap();
            assert_eq!(seen.logical_bytes, 12_288);
            assert_eq!(seen.entries, 3);
            let mut again = SpillUsage::default();
            measure(&root, &pin, CAP, 0, &mut again).unwrap();
            assert_eq!(seen, again);
            let sentinel = base.path().join("private-neighbor");
            fs::write(&sentinel, b"preserve").unwrap();
            symlink(&sentinel, scratch.join("escape")).unwrap();
            assert!(matches!(
                measure(&root, &pin, CAP, 0, &mut SpillUsage::default()),
                Err(SpillError::Changed)
            ));
            let mut removed = 0;
            remove_contents(&root, &pin, 0, &mut removed).unwrap();
            assert!(entries(&root, 1).unwrap().is_empty());
            assert_eq!(fs::read(sentinel).unwrap(), b"preserve");
        }

        #[test]
        #[ignore = "requires actual 20 GiB internal and selected-volume reserve"]
        fn managed_spill_quota_root_lock_scope_and_exact_recovery() {
            let (_base, root) = root_fixture();
            let pool = pool(&root);
            assert_eq!(pool.max_job_bytes(), CAP);
            assert!(matches!(
                SpillPool::open(config(&root), STORE),
                Err(SpillError::Busy)
            ));
            assert!(matches!(
                pool.allocate(&scope(), "bad job", 1),
                Err(SpillError::Invalid)
            ));
            assert!(matches!(
                pool.allocate(&scope(), "job", 0),
                Err(SpillError::Invalid)
            ));
            let job = pool.allocate(&scope(), "job", 1).unwrap();
            let path = job.path().to_owned();
            fs::write(path.join("small"), vec![0u8; 8192]).unwrap();
            let first = job.check().unwrap();
            assert_eq!(first.logical_bytes, 8192);
            assert_eq!(job.check().unwrap(), first);
            assert!(matches!(
                pool.allocate(&scope(), "other", 2),
                Err(SpillError::Busy)
            ));
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path.join("large"))
                .unwrap()
                .set_len(CAP * 2)
                .unwrap();
            assert!(matches!(job.check(), Err(SpillError::Quota)));
            assert!(matches!(job.finish(), Err(SpillError::Quota)));
            assert!(!path.exists());
            let job = pool.allocate(&scope(), "job", 2).unwrap();
            let path = job.path().to_owned();
            fs::write(path.join("private"), b"interrupted").unwrap();
            drop(job);
            drop(pool);
            assert!(matches!(
                SpillPool::open(config(&root), OTHER),
                Err(SpillError::Changed)
            ));
            assert_eq!(fs::read(path.join("private")).unwrap(), b"interrupted");
            let recovered = SpillPool::open(config(&root), STORE).unwrap();
            assert!(!path.exists());
            let job = recovered.allocate(&scope(), "job", 3).unwrap();
            let path = job.path().to_owned();
            fs::write(path.join("small"), b"ok").unwrap();
            let usage = job.check().unwrap();
            assert_eq!(usage.logical_bytes, 2);
            fs::remove_file(path.join("small")).unwrap();
            let final_usage = job.finish().unwrap();
            assert_eq!(final_usage.logical_bytes, 0);
            assert_eq!(final_usage.peak_logical_bytes, 2);
            assert_eq!(final_usage.peak_allocated_bytes, usage.allocated_bytes);
            assert!(!path.exists());
        }

        #[test]
        #[ignore = "requires actual 20 GiB internal and selected-volume reserve"]
        fn inherited_worker_lock_prevents_finish_and_restart_cleanup_until_child_exit() {
            let (_base, root) = root_fixture();
            let pool = pool(&root);
            let job = pool.allocate(&scope(), "orphan", 1).unwrap();
            let path = job.path().to_owned();
            fs::write(path.join("spill"), b"preserve until exit").unwrap();
            let fd = job.inherited_lock_fd();
            let mut command = Command::new("/bin/sleep");
            command
                .arg("10")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            // SAFETY: fcntl is async-signal-safe, and the parent owns fd
            // throughout spawn. Only this descriptor becomes inheritable.
            unsafe {
                command.pre_exec(move || {
                    if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let mut child = command.spawn().unwrap();
            let finish_blocked = matches!(job.finish(), Err(SpillError::Busy));
            drop(pool);
            let blocked = matches!(SpillPool::open(config(&root), STORE), Err(SpillError::Busy));
            let preserved =
                fs::read(path.join("spill")).ok().as_deref() == Some(b"preserve until exit");
            let _ = child.kill();
            child.wait().unwrap();
            assert!(finish_blocked);
            assert!(blocked);
            assert!(preserved);
            let _recovered = SpillPool::open(config(&root), STORE).unwrap();
            assert!(!path.exists());
        }

        #[test]
        #[ignore = "requires actual 20 GiB internal and selected-volume reserve"]
        fn replaced_root_and_unverified_leaf_are_never_deleted() {
            let (base, root) = root_fixture();
            let pool = pool(&root);
            let job = pool.allocate(&scope(), "job", 1).unwrap();
            let leaf = job.path().parent().unwrap().file_name().unwrap().to_owned();
            fs::write(job.path().join("contents"), b"real spill").unwrap();
            let moved_root = base.path().join("original");
            fs::rename(&root, &moved_root).unwrap();
            private(&root);
            fs::write(root.join("sentinel"), b"not our allocation").unwrap();
            assert!(matches!(job.check(), Err(SpillError::Changed)));
            assert!(matches!(job.finish(), Err(SpillError::Changed)));
            drop(pool);
            assert_eq!(
                fs::read(root.join("sentinel")).unwrap(),
                b"not our allocation"
            );
            assert_eq!(
                fs::read(moved_root.join(&leaf).join(SCRATCH).join("contents")).unwrap(),
                b"real spill"
            );
            fs::remove_file(root.join("sentinel")).unwrap();
            fs::remove_dir(&root).unwrap();
            fs::rename(&moved_root, &root).unwrap();
            let moved_leaf = base.path().join("moved-leaf");
            fs::rename(root.join(&leaf), &moved_leaf).unwrap();
            private(&root.join(&leaf));
            fs::write(root.join(&leaf).join("sentinel"), b"replacement leaf").unwrap();
            assert!(matches!(
                SpillPool::open(config(&root), STORE),
                Err(SpillError::Changed)
            ));
            assert_eq!(
                fs::read(root.join(&leaf).join("sentinel")).unwrap(),
                b"replacement leaf"
            );
            assert_eq!(
                fs::read(moved_leaf.join(SCRATCH).join("contents")).unwrap(),
                b"real spill"
            );
            fs::remove_file(root.join(&leaf).join("sentinel")).unwrap();
            fs::remove_dir(root.join(&leaf)).unwrap();
            fs::rename(moved_leaf, root.join(&leaf)).unwrap();
            let _recovered = SpillPool::open(config(&root), STORE).unwrap();
            assert!(!root.join(&leaf).exists());
        }

        #[test]
        #[ignore = "requires actual 20 GiB internal and selected-volume reserve"]
        fn durable_reservation_recovers_empty_create_window_but_preserves_unpinned_content() {
            let (_base, root) = root_fixture();
            let pool = pool(&root);
            let leaf = new_leaf().unwrap();
            {
                let db = pool.inner.db.lock().unwrap();
                db.execute(
                    "INSERT INTO spill_allocations(leaf,tenant,actor,workspace,job,fence,max_bytes)
                    VALUES(?1,'tenant','actor','workspace','job',1,?2)",
                    params![leaf, CAP],
                )
                .unwrap();
                mkdir_at(&pool.inner.root, &name(&leaf).unwrap()).unwrap();
            }
            drop(pool);
            let pool = SpillPool::open(config(&root), STORE).unwrap();
            assert!(!root.join(&leaf).exists());
            let leaf = new_leaf().unwrap();
            {
                let db = pool.inner.db.lock().unwrap();
                db.execute(
                    "INSERT INTO spill_allocations(leaf,tenant,actor,workspace,job,fence,max_bytes)
                    VALUES(?1,'tenant','actor','workspace','job',2,?2)",
                    params![leaf, CAP],
                )
                .unwrap();
                mkdir_at(&pool.inner.root, &name(&leaf).unwrap()).unwrap();
            }
            fs::write(root.join(&leaf).join("unknown"), b"unverified bytes").unwrap();
            drop(pool);
            assert!(matches!(
                SpillPool::open(config(&root), STORE),
                Err(SpillError::Changed)
            ));
            assert_eq!(
                fs::read(root.join(&leaf).join("unknown")).unwrap(),
                b"unverified bytes"
            );
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::{SpillAllocation, SpillPool};

#[cfg(not(target_os = "macos"))]
pub struct SpillPool;
#[cfg(not(target_os = "macos"))]
pub enum SpillAllocation {}
#[cfg(not(target_os = "macos"))]
impl SpillPool {
    pub fn open(_: SpillConfig, _: &str) -> Result<Self> {
        Err(SpillError::Unavailable)
    }
    pub fn max_job_bytes(&self) -> u64 {
        0
    }
    pub fn allocate(&self, _: &Scope, _: &str, _: i64) -> Result<SpillAllocation> {
        Err(SpillError::Unavailable)
    }
}
#[cfg(not(target_os = "macos"))]
impl SpillAllocation {
    pub fn path(&self) -> &Path {
        match *self {}
    }
    pub fn max_bytes(&self) -> u64 {
        match *self {}
    }
    pub fn inherited_lock_fd(&self) -> i32 {
        match *self {}
    }
    pub fn check(&self) -> Result<SpillUsage> {
        match *self {}
    }
    pub fn finish(self) -> Result<SpillUsage> {
        match self {}
    }
}
