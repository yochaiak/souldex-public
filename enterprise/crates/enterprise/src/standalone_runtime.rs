//! Explicitly entrusted standalone managed runtime inventory. The manifest's
//! expected digest comes from the operator, never from the runtime directory.
//! Everything granted beyond the system trust boundary is inventoried/pinned.
use super::mac::{file_pin, pin_directory, safe_path, valid_pin, Pin};
use super::RunnerFailure;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
};

const MANIFEST: &str = "runtime-manifest.json";
const LIMIT: usize = 6000;
const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DEPTH: usize = 32;

// This is the authorized Apple Silicon Homebrew CPython 3.11 support
// contract, not a general linker discovery mechanism. Anything not granted
// here or by the system trust boundary is unavailable inside the sandbox.
const HOST_LIBRARIES: [(&str, &str, &str); 5] = [
    (
        "mpdecimal",
        "/opt/homebrew/opt/mpdecimal/lib/libmpdec.4.dylib",
        "libmpdec.4.dylib",
    ),
    (
        "openssl@3",
        "/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib",
        "libcrypto.3.dylib",
    ),
    (
        "openssl@3",
        "/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib",
        "libssl.3.dylib",
    ),
    (
        "sqlite",
        "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib",
        "libsqlite3.dylib",
    ),
    (
        "xz",
        "/opt/homebrew/opt/xz/lib/liblzma.5.dylib",
        "liblzma.5.dylib",
    ),
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    bytes: u64,
    sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: String,
    platform: String,
    files: Vec<Entry>,
    host_files: Vec<Entry>,
}

fn digest_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn safe_label(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && path
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != "..")
        && !path.chars().any(|c| c.is_control() || c == '\\')
}

fn map_entries(entries: Vec<Entry>) -> Result<BTreeMap<String, Entry>, RunnerFailure> {
    if entries.is_empty() || entries.len() > LIMIT {
        return Err(RunnerFailure::Unavailable);
    }
    let mut result = BTreeMap::new();
    let mut total = 0u64;
    for entry in entries {
        if !safe_label(&entry.path) || !digest_id(&entry.sha256) {
            return Err(RunnerFailure::Unavailable);
        }
        total = total
            .checked_add(entry.bytes)
            .ok_or(RunnerFailure::Unavailable)?;
        if total > MAX_BYTES || result.insert(entry.path.clone(), entry).is_some() {
            return Err(RunnerFailure::Unavailable);
        }
    }
    Ok(result)
}

fn local_owner(path: &Path, directory: bool) -> Result<(), RunnerFailure> {
    let meta = safe_path(path, directory)?;
    // The local operator or system administrator must control the assets.
    if meta.uid() != 0 && meta.uid() != unsafe { libc::geteuid() } {
        return Err(RunnerFailure::Unavailable);
    }
    Ok(())
}

fn protected_root(root: &Path) -> Result<(), RunnerFailure> {
    local_owner(root, true)?;
    // An ordinary writable ancestor could redirect the root after validation.
    // A system-owned sticky temporary directory is acceptable for an owned
    // private child; trusted local owner/root remain the administrative boundary.
    for path in root.ancestors().skip(1) {
        let meta = fs::symlink_metadata(path).map_err(|_| RunnerFailure::Unavailable)?;
        if !meta.is_dir() || (meta.uid() != 0 && meta.uid() != unsafe { libc::geteuid() }) {
            return Err(RunnerFailure::Unavailable);
        }
        let mode = meta.permissions().mode();
        if mode & 0o022 != 0 && !(meta.uid() == 0 && mode & 0o1000 != 0) {
            return Err(RunnerFailure::Unavailable);
        }
    }
    Ok(())
}

#[derive(Default)]
struct Inventory {
    files: BTreeMap<String, PathBuf>,
    directories: BTreeSet<String>,
}

impl Inventory {
    fn collect(
        &mut self,
        path: &Path,
        label: &str,
        depth: usize,
        pins: &mut Vec<Pin>,
    ) -> Result<(), RunnerFailure> {
        if depth > MAX_DEPTH || self.files.len() + self.directories.len() >= LIMIT {
            return Err(RunnerFailure::Unavailable);
        }
        let metadata = fs::symlink_metadata(path).map_err(|_| RunnerFailure::Unavailable)?;
        if metadata.is_dir() {
            local_owner(path, true)?;
            if !self.directories.insert(label.into()) {
                return Err(RunnerFailure::Unavailable);
            }
            pin_directory(path, pins)?;
            for entry in fs::read_dir(path).map_err(|_| RunnerFailure::Unavailable)? {
                let entry = entry.map_err(|_| RunnerFailure::Unavailable)?;
                let name = entry.file_name();
                let name = name.to_str().ok_or(RunnerFailure::Unavailable)?;
                let next = if label.is_empty() {
                    name.to_owned()
                } else {
                    format!("{label}/{name}")
                };
                if !safe_label(&next) {
                    return Err(RunnerFailure::Unavailable);
                }
                self.collect(&entry.path(), &next, depth + 1, pins)?;
            }
        } else {
            // This rejects symlinks, devices, FIFOs and sockets, including
            // symlinks whose targets happen to have the right bytes.
            local_owner(path, false)?;
            if self.files.insert(label.into(), path.into()).is_some() {
                return Err(RunnerFailure::Unavailable);
            }
        }
        Ok(())
    }

    fn verify(
        self,
        expected: BTreeMap<String, Entry>,
        pins: &mut Vec<Pin>,
    ) -> Result<(), RunnerFailure> {
        let expected_dirs: BTreeSet<_> = expected
            .keys()
            .flat_map(|p| {
                let path = Path::new(p);
                path.ancestors()
                    .skip(1)
                    .map(|a| a.to_string_lossy().into_owned())
            })
            .collect();
        // Empty or otherwise undeclared directories are not part of the closed
        // inventory either. Virtual host labels have ancestors that need not
        // correspond to one physical directory, so only actual host dirs are
        // compared by the caller when validating a physical tree.
        if self.files.keys().ne(expected.keys()) || !self.directories.is_subset(&expected_dirs) {
            return Err(RunnerFailure::RuntimeChanged);
        }
        for (label, path) in self.files {
            let entry = &expected[&label];
            let (pin, hash, size) = file_pin(&path, entry.bytes)?;
            if size != entry.bytes || format!("{hash:x}") != entry.sha256 {
                return Err(RunnerFailure::RuntimeChanged);
            }
            pins.push(pin);
        }
        Ok(())
    }
}

fn literal(path: &Path) -> Result<String, RunnerFailure> {
    path.to_str()
        .filter(|s| !s.chars().any(char::is_control))
        .ok_or(RunnerFailure::Unavailable)
        .and_then(|s| serde_json::to_string(s).map_err(|_| RunnerFailure::Unavailable))
}

fn allow_file(profile: &mut String, path: &Path) -> Result<(), RunnerFailure> {
    profile.push_str(&format!(
        "(allow file-read* (literal {}))\n",
        literal(path)?
    ));
    Ok(())
}

struct HostInventory {
    inventory: Inventory,
    policy: String,
    aliases: Vec<(PathBuf, PathBuf)>,
}

fn host_inventory(python: &Path, pins: &mut Vec<Pin>) -> Result<HostInventory, RunnerFailure> {
    let framework = python
        .ancestors()
        .nth(5)
        .ok_or(RunnerFailure::Unavailable)?;
    if framework.file_name().is_none_or(|n| n != "3.11")
        || !python.starts_with("/opt/homebrew/Cellar/python@3.11")
        || python != framework.join("Resources/Python.app/Contents/MacOS/Python")
    {
        return Err(RunnerFailure::Unavailable);
    }
    let stdlib = framework.join("lib/python3.11");
    local_owner(&stdlib, true)?;
    pin_directory(&stdlib, pins)?;
    let mut inventory = Inventory::default();
    let mut policy = String::new();
    let mut aliases = vec![(PathBuf::from(super::mac::PYTHON), python.to_owned())];
    for (label, path) in [
        ("python-executable", python.to_owned()),
        ("python-framework", framework.join("Python")),
        (
            "python-info",
            framework.join("Resources/Python.app/Contents/Info.plist"),
        ),
    ] {
        inventory.collect(&path, label, 0, pins)?;
        allow_file(&mut policy, &path)?;
    }
    // -I -S excludes site-packages. Do not grant the configuration tree or
    // the site-packages symlink. The ZIP path is also not in the sandbox.
    allow_file(&mut policy, &stdlib)?;
    for entry in fs::read_dir(&stdlib).map_err(|_| RunnerFailure::Unavailable)? {
        let entry = entry.map_err(|_| RunnerFailure::Unavailable)?;
        let name = entry.file_name();
        let name = name.to_str().ok_or(RunnerFailure::Unavailable)?;
        if name == "site-packages" || name == "config-3.11-darwin" {
            continue;
        }
        let path = entry.path();
        let label = format!("stdlib/{name}");
        if !safe_label(&label) {
            return Err(RunnerFailure::Unavailable);
        }
        inventory.collect(&path, &label, 0, pins)?;
        let clause = if fs::symlink_metadata(&path)
            .map_err(|_| RunnerFailure::Unavailable)?
            .is_dir()
        {
            "subpath"
        } else {
            "literal"
        };
        policy.push_str(&format!(
            "(allow file-read* ({clause} {}))\n",
            literal(&path)?
        ));
    }
    for (formula, alias, name) in HOST_LIBRARIES {
        let canonical = fs::canonicalize(alias).map_err(|_| RunnerFailure::Unavailable)?;
        if !canonical.starts_with(Path::new("/opt/homebrew/Cellar").join(formula)) {
            return Err(RunnerFailure::Unavailable);
        }
        inventory.collect(&canonical, &format!("libraries/{name}"), 0, pins)?;
        allow_file(&mut policy, &canonical)?;
        aliases.push((PathBuf::from(alias), canonical));
    }
    Ok(HostInventory {
        inventory,
        policy,
        aliases,
    })
}

pub(super) struct VerifiedStandalone {
    pub(super) pins: Vec<Pin>,
    pub(super) host_policy: String,
    pub(super) aliases: Vec<(PathBuf, PathBuf)>,
    pub(super) pdf: bool,
}

pub(super) fn verify(
    root: &Path,
    expected_sha256: &str,
    python: &Path,
    duckdb_version: &str,
    pypdf_version: Option<&str>,
) -> Result<VerifiedStandalone, RunnerFailure> {
    if !digest_id(expected_sha256) {
        return Err(RunnerFailure::Unavailable);
    }
    protected_root(root)?;
    let manifest_path = root.join(MANIFEST);
    local_owner(&manifest_path, false)?;
    let (manifest_pin, hash, _) = file_pin(&manifest_path, MAX_MANIFEST_BYTES)?;
    if format!("{hash:x}") != expected_sha256 {
        return Err(RunnerFailure::RuntimeChanged);
    }
    let mut bytes = Vec::new();
    super::mac::runtime_file(&manifest_path)?
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| RunnerFailure::Unavailable)?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES
        || !valid_pin(&manifest_pin)
        || format!("{:x}", Sha256::digest(&bytes)) != expected_sha256
    {
        return Err(RunnerFailure::RuntimeChanged);
    }
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| RunnerFailure::Unavailable)?;
    if manifest.schema != "souldex-enterprise-runtime-v1"
        || manifest.platform != "macos-arm64-cpython311"
    {
        return Err(RunnerFailure::Unavailable);
    }
    let expected = map_entries(manifest.files)?;
    let host = map_entries(manifest.host_files)?;
    let data = ".private/data-1";
    let scripts = "apps/desktop/scripts";
    let duckdb = format!("{data}/duckdb/");
    let duckdb_wheel = format!("{data}/duckdb-{duckdb_version}.dist-info/");
    let pypdf = format!("{data}/pypdf/");
    let pypdf_wheel = pypdf_version.map(|v| format!("{data}/pypdf-{v}.dist-info/"));
    let required = [
        format!("{scripts}/data-requirements.txt"),
        format!("{scripts}/data_worker.py"),
        format!("{scripts}/data_readers.py"),
        format!("{scripts}/data_query.py"),
        format!("{data}/_duckdb.cpython-311-darwin.so"),
        format!("{duckdb}__init__.py"),
        format!("{duckdb_wheel}METADATA"),
    ];
    if required.iter().any(|name| !expected.contains_key(name)) {
        return Err(RunnerFailure::Unavailable);
    }
    let has_pdf = expected.keys().any(|name| name.starts_with(&pypdf));
    if has_pdf {
        let wheel = pypdf_wheel.as_ref().ok_or(RunnerFailure::Unavailable)?;
        if !expected.contains_key(&format!("{pypdf}__init__.py"))
            || !expected.contains_key(&format!("{wheel}METADATA"))
        {
            return Err(RunnerFailure::Unavailable);
        }
    }
    if expected.keys().any(|name| {
        !required.contains(name)
            && !name.starts_with(&duckdb)
            && !name.starts_with(&duckdb_wheel)
            && !(has_pdf
                && (name.starts_with(&pypdf)
                    || pypdf_wheel.as_ref().is_some_and(|w| name.starts_with(w))))
    }) {
        return Err(RunnerFailure::Unavailable);
    }
    let mut pins = vec![manifest_pin];
    let mut payload = Inventory::default();
    payload.collect(root, "", 0, &mut pins)?;
    if payload.files.remove(MANIFEST).is_none() {
        return Err(RunnerFailure::RuntimeChanged);
    }
    payload.verify(expected, &mut pins)?;
    let HostInventory {
        inventory,
        policy,
        aliases,
    } = host_inventory(python, &mut pins)?;
    inventory.verify(host, &mut pins)?;
    if !pins.iter().all(valid_pin) || !valid_aliases(&aliases) {
        return Err(RunnerFailure::RuntimeChanged);
    }
    Ok(VerifiedStandalone {
        pins,
        host_policy: policy,
        aliases,
        pdf: has_pdf,
    })
}

pub(super) fn valid_aliases(aliases: &[(PathBuf, PathBuf)]) -> bool {
    aliases.iter().all(|(alias, expected)| {
        fs::canonicalize(alias).ok().as_deref() == Some(expected.as_path())
    })
}
