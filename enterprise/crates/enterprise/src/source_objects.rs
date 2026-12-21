//! Trusted operator-selected file references. Managed workers continue to
//! resolve a content-addressed object and verify its exact physical identity.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    mem::MaybeUninit,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};

const CHUNK: usize = 128 * 1024;
const REFERENCE_LIMIT: u64 = 64 * 1024;
const CONNECTOR_DISK_RESERVE: u64 = 20 * 1024 * 1024 * 1024;

/// Keep the stored receipt representation compatible with existing objects.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ObjectIdentity {
    dev: u64,
    ino: u64,
    pub(crate) bytes: u64,
    mtime: i64,
    mtime_ns: i64,
    ctime: i64,
    ctime_ns: i64,
}

impl ObjectIdentity {
    pub(crate) fn file(file: &File) -> Result<Self> {
        let m = file.metadata().map_err(|_| ObjectError::Unavailable)?;
        if !m.is_file() {
            return Err(ObjectError::Changed);
        }
        Ok(Self {
            dev: m.dev(),
            ino: m.ino(),
            bytes: m.len(),
            mtime: m.mtime(),
            mtime_ns: m.mtime_nsec(),
            ctime: m.ctime(),
            ctime_ns: m.ctime_nsec(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObjectError {
    Invalid,
    Unavailable,
    Changed,
    Busy,
}
impl fmt::Display for ObjectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "invalid source reference",
            Self::Unavailable => "source or reference storage unavailable",
            Self::Changed => "source or reference changed",
            Self::Busy => "another source import is in progress",
        })
    }
}
impl std::error::Error for ObjectError {}
type Result<T> = std::result::Result<T, ObjectError>;

fn opaque_digest(version: &str) -> bool {
    version.len() == 64
        && version
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn nofollow() -> i32 {
    #[cfg(target_os = "macos")]
    {
        libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | libc::O_CLOEXEC
    }
    #[cfg(not(target_os = "macos"))]
    {
        libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC
    }
}
fn canonical_file(path: &Path) -> Result<File> {
    if !path.is_absolute()
        || path
            .to_str()
            .is_none_or(|p| p.chars().any(char::is_control))
    {
        return Err(ObjectError::Invalid);
    }
    if path.canonicalize().map_err(|_| ObjectError::Unavailable)? != path {
        return Err(ObjectError::Changed);
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(nofollow())
        .open(path)
        .map_err(|_| ObjectError::Unavailable)?;
    ObjectIdentity::file(&file)?;
    Ok(file)
}
fn metadata(path: &Path) -> Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(ObjectError::Unavailable),
    }
}
fn private_file(file: &File) -> Result<()> {
    let meta = file.metadata().map_err(|_| ObjectError::Unavailable)?;
    // SAFETY: geteuid is a fixed POSIX identity query.
    if !meta.is_file()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.permissions().mode() & 0o077 != 0
    {
        return Err(ObjectError::Changed);
    }
    Ok(())
}

fn import_lock(root: &Path) -> Result<File> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(nofollow())
        .open(root.join("reference-import.lock"))
        .map_err(|_| ObjectError::Unavailable)?;
    private_file(&lock)?;
    // SAFETY: lock is an owned descriptor, held for this import only.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(ObjectError::Busy);
    }
    Ok(lock)
}

fn require_connector_space(file: &File, remaining: u64) -> Result<()> {
    let mut stats = MaybeUninit::<libc::statvfs>::zeroed();
    // SAFETY: fstatvfs initializes the OS-defined struct on success.
    if unsafe { libc::fstatvfs(file.as_raw_fd(), stats.as_mut_ptr()) } != 0 {
        return Err(ObjectError::Unavailable);
    }
    let stats = unsafe { stats.assume_init() };
    let available = (stats.f_bavail as u128)
        .checked_mul(stats.f_frsize as u128)
        .ok_or(ObjectError::Unavailable)?;
    if available < u128::from(CONNECTOR_DISK_RESERVE) + u128::from(remaining) {
        return Err(ObjectError::Unavailable);
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reference {
    version: String,
    path: PathBuf,
    identity: ObjectIdentity,
}

fn reference_path(objects: &Path, version: &str) -> PathBuf {
    objects.join(format!("{version}.reference.json"))
}

fn read_reference(objects: &Path, version: &str) -> Result<(Reference, ObjectIdentity)> {
    let path = reference_path(objects, version);
    let file = canonical_file(&path)?;
    private_file(&file)?;
    let identity = ObjectIdentity::file(&file)?;
    let mut raw = Vec::new();
    (&file)
        .take(REFERENCE_LIMIT + 1)
        .read_to_end(&mut raw)
        .map_err(|_| ObjectError::Unavailable)?;
    if raw.len() as u64 > REFERENCE_LIMIT
        || identity != ObjectIdentity::file(&file)?
        || identity != ObjectIdentity::file(&canonical_file(&path)?)?
    {
        return Err(ObjectError::Changed);
    }
    let reference: Reference = serde_json::from_slice(&raw).map_err(|_| ObjectError::Changed)?;
    if reference.version != version {
        return Err(ObjectError::Changed);
    }
    Ok((reference, identity))
}

/// Both legacy content-addressed files and operator-imported references use
/// this same resolution boundary. Ambiguous storage and changed references
/// are refused, and paths never appear in a browser/API response.
pub(crate) fn resolve(objects: &Path, version: &str) -> Result<(PathBuf, File)> {
    if !opaque_digest(version) {
        return Err(ObjectError::Invalid);
    }
    let path = objects.join(version);
    let file = metadata(&path)?;
    let reference = metadata(&reference_path(objects, version))?;
    match (file, reference) {
        (Some(_), None) => Ok((path.clone(), canonical_file(&path)?)),
        (None, Some(_)) => {
            let (reference, _) = read_reference(objects, version)?;
            let file = canonical_file(&reference.path)?;
            if ObjectIdentity::file(&file)? != reference.identity {
                return Err(ObjectError::Changed);
            }
            Ok((reference.path, file))
        }
        (None, None) => Err(ObjectError::Unavailable),
        (Some(_), Some(_)) => Err(ObjectError::Changed),
    }
}

fn hash_file(
    mut file: &File,
    path: &Path,
    expected_bytes: Option<u64>,
) -> Result<(String, ObjectIdentity)> {
    let identity = ObjectIdentity::file(file)?;
    if expected_bytes.is_some_and(|expected| expected != identity.bytes) {
        return Err(ObjectError::Changed);
    }
    let mut hash = Sha256::new();
    let mut buffer = vec![0; CHUNK];
    let mut bytes = 0u64;
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|_| ObjectError::Unavailable)?;
        if n == 0 {
            break;
        }
        bytes = bytes.checked_add(n as u64).ok_or(ObjectError::Changed)?;
        if bytes > identity.bytes {
            return Err(ObjectError::Changed);
        }
        hash.update(&buffer[..n]);
    }
    if bytes != identity.bytes
        || identity != ObjectIdentity::file(file)?
        || identity != ObjectIdentity::file(&canonical_file(path)?)?
    {
        return Err(ObjectError::Changed);
    }
    Ok((format!("{:x}", hash.finalize()), identity))
}

enum ConnectorPublication {
    Existing {
        path: PathBuf,
        identity: ObjectIdentity,
    },
    Download {
        temporary: Option<tempfile::NamedTempFile>,
        received: u64,
        streamed_digest: Sha256,
        verified: Option<ObjectIdentity>,
    },
}

/// A connector may reuse an independently rehashed immutable object or stage
/// one bounded download. Neither path changes policy before the final CAS.
pub(crate) struct PreparedConnectorObject {
    objects: PathBuf,
    version: String,
    bytes: u64,
    publication: ConnectorPublication,
    _lock: File,
}

impl PreparedConnectorObject {
    pub(crate) fn prepare(root: &Path, version: &str, bytes: u64) -> Result<Self> {
        if !opaque_digest(version) {
            return Err(ObjectError::Invalid);
        }
        let root = root.canonicalize().map_err(|_| ObjectError::Unavailable)?;
        let objects = root.join("objects");
        if objects
            .canonicalize()
            .map_err(|_| ObjectError::Unavailable)?
            != objects
        {
            return Err(ObjectError::Changed);
        }
        let lock = import_lock(&root)?;
        let has_object = metadata(&objects.join(version))?.is_some()
            || metadata(&reference_path(&objects, version))?.is_some();
        let publication = if has_object {
            let (path, file) = resolve(&objects, version)?;
            let (actual, identity) = hash_file(&file, &path, Some(bytes))?;
            if actual != version || identity.bytes != bytes {
                return Err(ObjectError::Changed);
            }
            ConnectorPublication::Existing { path, identity }
        } else {
            let temporary = tempfile::Builder::new()
                .prefix(".connector-download-")
                .tempfile_in(&objects)
                .map_err(|_| ObjectError::Unavailable)?;
            private_file(temporary.as_file())?;
            require_connector_space(temporary.as_file(), bytes)?;
            ConnectorPublication::Download {
                temporary: Some(temporary),
                received: 0,
                streamed_digest: Sha256::new(),
                verified: None,
            }
        };
        Ok(Self {
            objects,
            version: version.into(),
            bytes,
            publication,
            _lock: lock,
        })
    }

    pub(crate) fn requires_download(&self) -> bool {
        matches!(self.publication, ConnectorPublication::Download { .. })
    }

    pub(crate) fn write_chunk(&mut self, chunk: &[u8]) -> Result<()> {
        let ConnectorPublication::Download {
            temporary,
            received,
            streamed_digest,
            verified,
        } = &mut self.publication
        else {
            return Err(ObjectError::Invalid);
        };
        let file = temporary
            .as_mut()
            .filter(|_| verified.is_none())
            .ok_or(ObjectError::Invalid)?;
        let next = received
            .checked_add(chunk.len() as u64)
            .filter(|n| *n <= self.bytes)
            .ok_or(ObjectError::Changed)?;
        // Check during long downloads as well as at admission.
        if next / (16 * 1024 * 1024) != *received / (16 * 1024 * 1024) {
            require_connector_space(file.as_file(), self.bytes - *received)?;
        }
        file.write_all(chunk)
            .map_err(|_| ObjectError::Unavailable)?;
        streamed_digest.update(chunk);
        *received = next;
        Ok(())
    }

    pub(crate) fn seal(&mut self) -> Result<()> {
        let ConnectorPublication::Download {
            temporary,
            received,
            streamed_digest,
            verified,
        } = &mut self.publication
        else {
            return Ok(());
        };
        let file = temporary.as_ref().ok_or(ObjectError::Invalid)?;
        if *received != self.bytes
            || format!("{:x}", streamed_digest.clone().finalize()) != self.version
        {
            return Err(ObjectError::Changed);
        }
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o400))
            .map_err(|_| ObjectError::Unavailable)?;
        file.as_file()
            .sync_all()
            .map_err(|_| ObjectError::Unavailable)?;
        require_connector_space(file.as_file(), 0)?;
        // Independently reread the staged physical bytes before publication.
        let (actual, identity) =
            hash_file(&canonical_file(file.path())?, file.path(), Some(self.bytes))?;
        if actual != self.version
            || identity.bytes != self.bytes
            || identity != ObjectIdentity::file(file.as_file())?
        {
            return Err(ObjectError::Changed);
        }
        *verified = Some(identity);
        Ok(())
    }

    /// Publish only a sealed content-addressed object. The import lock is
    /// retained by this value through the enclosing policy transaction.
    pub(crate) fn publish(&mut self) -> Result<bool> {
        match &mut self.publication {
            ConnectorPublication::Existing { path, identity } => {
                let (actual, file) = resolve(&self.objects, &self.version)?;
                if &actual != path || &ObjectIdentity::file(&file)? != identity {
                    return Err(ObjectError::Changed);
                }
                Ok(false)
            }
            ConnectorPublication::Download {
                temporary,
                verified,
                ..
            } => {
                let expected = verified.as_ref().ok_or(ObjectError::Changed)?;
                let staged = temporary.take().ok_or(ObjectError::Changed)?;
                if ObjectIdentity::file(staged.as_file())? != *expected
                    || metadata(&reference_path(&self.objects, &self.version))?.is_some()
                {
                    return Err(ObjectError::Changed);
                }
                let path = self.objects.join(&self.version);
                let persisted = staged
                    .persist_noclobber(&path)
                    .map_err(|_| ObjectError::Changed)?;
                File::open(&self.objects)
                    .and_then(|directory| directory.sync_all())
                    .map_err(|_| ObjectError::Unavailable)?;
                let (resolved, file) = resolve(&self.objects, &self.version)?;
                let actual = ObjectIdentity::file(&file)?;
                // Publication may change ctime by linking/renaming the
                // already verified inode. Its content identity must agree.
                if resolved != path
                    || actual != ObjectIdentity::file(&persisted)?
                    || actual.dev != expected.dev
                    || actual.ino != expected.ino
                    || actual.bytes != expected.bytes
                    || actual.mtime != expected.mtime
                    || actual.mtime_ns != expected.mtime_ns
                {
                    return Err(ObjectError::Changed);
                }
                Ok(true)
            }
        }
    }
}

enum Publish {
    Existing {
        path: PathBuf,
        identity: ObjectIdentity,
    },
    New,
    Restore {
        reference_identity: ObjectIdentity,
    },
}

/// Data is hashed before policy registration. Only bounded metadata is
/// published in the policy transaction, with a lock across concurrent imports.
pub struct PreparedReference {
    objects: PathBuf,
    reference: Reference,
    publication: Publish,
    _lock: File,
}

impl PreparedReference {
    pub fn prepare(root: &Path, path: &Path, restore: bool) -> Result<Self> {
        let root = root.canonicalize().map_err(|_| ObjectError::Unavailable)?;
        if path.starts_with(&root) {
            return Err(ObjectError::Invalid);
        }
        let objects = root.join("objects");
        if objects
            .canonicalize()
            .map_err(|_| ObjectError::Unavailable)?
            != objects
        {
            return Err(ObjectError::Changed);
        }
        let lock = import_lock(&root)?;
        let (version, identity) = hash_file(&canonical_file(path)?, path, None)?;
        let reference = Reference {
            version: version.clone(),
            path: path.into(),
            identity: identity.clone(),
        };
        let has_direct = metadata(&objects.join(&version))?.is_some();
        let has_ref = metadata(&reference_path(&objects, &version))?.is_some();
        let publication = if !has_direct && !has_ref {
            Publish::New
        } else {
            match resolve(&objects, &version) {
                Ok((existing, file)) => {
                    let existing_identity = ObjectIdentity::file(&file)?;
                    if existing_identity != identity {
                        let (actual, verified) = hash_file(&file, &existing, None)?;
                        if actual != version || verified != existing_identity {
                            return Err(ObjectError::Changed);
                        }
                    }
                    Publish::Existing {
                        path: existing,
                        identity: existing_identity,
                    }
                }
                Err(ObjectError::Unavailable | ObjectError::Changed)
                    if restore && !has_direct && has_ref =>
                {
                    // Restore only a protected, well-formed reference of the
                    // identical verified digest. Never replace an object file.
                    let (_, reference_identity) = read_reference(&objects, &version)?;
                    Publish::Restore { reference_identity }
                }
                Err(error) => return Err(error),
            }
        };
        Ok(Self {
            objects,
            reference,
            publication,
            _lock: lock,
        })
    }

    pub fn version(&self) -> &str {
        &self.reference.version
    }
    pub fn bytes(&self) -> u64 {
        self.reference.identity.bytes
    }
    pub fn storage(&self) -> &'static str {
        match &self.publication {
            Publish::Existing { path, .. }
                if path == &self.objects.join(&self.reference.version) =>
            {
                "stored_object"
            }
            _ => "reference",
        }
    }

    /// Returns whether this operation published or restored the reference.
    /// A stale source or conflicting destination cannot authorize a new grant.
    pub fn publish(&self) -> Result<bool> {
        let version = &self.reference.version;
        if ObjectIdentity::file(&canonical_file(&self.reference.path)?)? != self.reference.identity
        {
            return Err(ObjectError::Changed);
        }
        match &self.publication {
            Publish::Existing { path, identity } => {
                let (current, file) = resolve(&self.objects, version)?;
                if current != *path || ObjectIdentity::file(&file)? != *identity {
                    return Err(ObjectError::Changed);
                }
                return Ok(false);
            }
            Publish::New => {
                if metadata(&self.objects.join(version))?.is_some()
                    || metadata(&reference_path(&self.objects, version))?.is_some()
                {
                    return Err(ObjectError::Changed);
                }
            }
            Publish::Restore { reference_identity } => {
                if metadata(&self.objects.join(version))?.is_some()
                    || read_reference(&self.objects, version)?.1 != *reference_identity
                {
                    return Err(ObjectError::Changed);
                }
                // An external drive may have returned since preparation. In
                // that case its existing exact binding remains authoritative.
                if resolve(&self.objects, version).is_ok() {
                    return Ok(false);
                }
            }
        }
        let raw = serde_json::to_vec(&self.reference).map_err(|_| ObjectError::Invalid)?;
        if raw.len() as u64 > REFERENCE_LIMIT {
            return Err(ObjectError::Invalid);
        }
        let mut temporary =
            tempfile::NamedTempFile::new_in(&self.objects).map_err(|_| ObjectError::Unavailable)?;
        temporary
            .as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| ObjectError::Unavailable)?;
        temporary
            .write_all(&raw)
            .and_then(|_| temporary.as_file().sync_all())
            .map_err(|_| ObjectError::Unavailable)?;
        let path = reference_path(&self.objects, version);
        if matches!(&self.publication, Publish::Restore { .. }) {
            temporary
                .persist(path)
                .map_err(|_| ObjectError::Unavailable)?;
        } else {
            temporary
                .persist_noclobber(path)
                .map_err(|_| ObjectError::Changed)?;
        }
        File::open(&self.objects)
            .and_then(|f| f.sync_all())
            .map_err(|_| ObjectError::Unavailable)?;
        let (path, file) = resolve(&self.objects, version)?;
        if path != self.reference.path || ObjectIdentity::file(&file)? != self.reference.identity {
            return Err(ObjectError::Changed);
        }
        Ok(true)
    }
}
