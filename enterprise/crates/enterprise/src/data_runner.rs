//! Managed CSV operations use the installed production DuckDB worker,
//! executed inside a single macOS literal-file sandbox. This is a broker
//! interface, never a renderer- or model-supplied command/argument surface.
#[path = "verified_counts.rs"]
mod verified_counts;

use crate::schema_runner::CsvSchemaReport;
use crate::source_objects::ObjectIdentity;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
pub use verified_counts::{QualityField, QualityReport, QualityValidationError};

// The signed CSV worker configures DuckDB at 512 MiB/one thread;
// the native supervisor additionally enforces the observed-process limit.
pub const MANAGED_ENGINE_MEMORY_BYTES: u64 = 512 * 1024 * 1024;
pub const MANAGED_FINANCE_SPILL_MEMORY_BYTES: u64 = 256 * 1024 * 1024;
pub const MANAGED_WORKER_RSS_LIMIT_BYTES: u64 = 768 * 1024 * 1024;
pub const MANAGED_INTERNAL_RESERVE_BYTES: u64 = 20 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QualityFormat {
    Csv,
    Pdf,
}

#[derive(Debug, Clone)]
pub struct QualitySource {
    pub path: PathBuf,
    pub id: String,
    pub version: String,
    pub bytes: u64,
    pub format: QualityFormat,
    pub(crate) identity: Option<ObjectIdentity>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunnerFailure {
    InvalidSource,
    SchemaMismatch,
    InvalidMetric,
    SourceChanged,
    RuntimeChanged,
    Unavailable,
    Timeout,
    Memory,
    Disk,
    InvalidOutput,
    Worker(&'static str),
}
#[derive(Debug)]
pub enum RunnerError<E> {
    Failure(RunnerFailure),
    Interrupted(E),
}
impl<E> From<RunnerFailure> for RunnerError<E> {
    fn from(error: RunnerFailure) -> Self {
        Self::Failure(error)
    }
}

#[cfg(not(target_os = "macos"))]
pub struct DataRunner;
#[cfg(not(target_os = "macos"))]
impl DataRunner {
    pub fn open(_: &Path) -> Result<Self, RunnerFailure> {
        Err(RunnerFailure::Unavailable)
    }
    pub fn open_standalone(_: &Path, _: &str) -> Result<Self, RunnerFailure> {
        Err(RunnerFailure::Unavailable)
    }
    pub fn runtime_sha256(&self) -> &str {
        ""
    }
    pub fn finance_runtime_sha256(&self) -> &str {
        ""
    }
    pub fn finance_spill_runtime_sha256(&self) -> &str {
        ""
    }
    pub fn finance_batch_runtime_sha256(&self) -> &str {
        ""
    }
    pub fn finance_batch_spill_runtime_sha256(&self) -> &str {
        ""
    }
    pub fn record_runtime_sha256(&self) -> &str { "" }
    pub fn record_spill_runtime_sha256(&self) -> &str { "" }
    pub fn schema_runtime_sha256(&self) -> &str {
        ""
    }
    pub fn pdf_runtime_sha256(&self) -> Option<&str> { None }
    pub fn quality<E>(
        &self,
        _: &QualitySource,
        _: Duration,
        _: impl FnMut() -> Result<(), E>,
    ) -> Result<QualityReport, RunnerError<E>> {
        Err(RunnerFailure::Unavailable.into())
    }
    pub fn csv_schema<E>(
        &self,
        _: &QualitySource,
        _: Duration,
        _: impl FnMut() -> Result<(), E>,
    ) -> Result<CsvSchemaReport, RunnerError<E>> {
        Err(RunnerFailure::Unavailable.into())
    }
    pub(crate) fn execute_pdf<E>(&self, _: &QualitySource, _: &str, _: usize,
        _: Option<&[crate::pdf_reader::ReviewPage]>, _: Duration, _: impl FnMut() -> Result<(), E>) -> Result<crate::pdf_reader::PdfOutput, RunnerError<E>> {
        Err(RunnerFailure::Unavailable.into())
    }
}

#[cfg(target_os = "macos")]
#[path = "standalone_runtime.rs"]
mod standalone_runtime;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::runtime_probe::RuntimeProbeStage;
    use crate::spill::{SpillAllocation, SpillError};
    use serde::{de::DeserializeOwned, Deserialize};
    use sha2::{Digest, Sha256};
    use std::{
        collections::BTreeSet,
        ffi::CStr,
        fs::{self, File, Metadata, OpenOptions},
        io::{self, BufRead, BufReader, Read, Write},
        mem::MaybeUninit,
        os::unix::{
            fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
            process::CommandExt,
        },
        process::{Child, Command, ExitStatus, Stdio},
        sync::mpsc,
        thread,
        time::Instant,
    };

    pub(super) const PYTHON: &str = "/opt/homebrew/opt/python@3.11/Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python";
    const FRAME_BYTES: usize = 384 * 1024;
    const MAX_RSS: u64 = MANAGED_WORKER_RSS_LIMIT_BYTES;
    const INTERNAL_RESERVE: u64 = MANAGED_INTERNAL_RESERVE_BYTES;
    const POLL: Duration = Duration::from_millis(50);
    const HEARTBEAT: Duration = Duration::from_millis(200);
    const PARENT_GUARD: &str = r#"import os,threading,time
def _watch():
    parent=os.getppid()
    while parent>1 and os.getppid()==parent:
        time.sleep(1)
    os._exit(1)
threading.Thread(target=_watch,daemon=True).start()
"#;
    const BOOT: &str = "import sys,runpy; sys.path.extend(sys.argv[1:]); runpy.run_module('data_worker',run_name='__main__')";
    enum CsvOperation {
        Quality,
        Schema,
        Finance(crate::finance_runner::Recipe),
        FinanceBatch(crate::finance_runner::BatchRecipe),
        Record(crate::record_runner::Recipe),
    }
    const PROFILE: &str = r#"(version 1)
(deny default)
(allow file-read* (literal "/") (subpath "/usr/lib") (subpath "/System/Library")
    (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
    (subpath "/opt/homebrew/Cellar/python@3.11")
    (regex #"^/opt/homebrew/Cellar/[^/]+/[^/]+/lib/"))
(allow file-read-metadata (subpath "/opt/homebrew"))
(allow sysctl-read)
(allow process-info* (target self))
"#;

    const STANDALONE_PROFILE: &str = r#"(version 1)
(deny default)
(allow file-read* (literal "/") (subpath "/usr/lib") (subpath "/System/Library")
    (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))
(allow file-read-metadata (subpath "/opt/homebrew"))
(allow sysctl-read)
(allow process-info* (target self))
"#;

    // Match the desktop native broker's system-wide memory pressure check.
    // Warning retains the single-thread 512MiB DuckDB budget; critical pauses
    // or cancels the job. The RSS watchdog still runs when pressure is unknown.
    fn memory_pressure() -> Option<u64> {
        let mut bytes = [0u8; 8];
        let mut length = bytes.len();
        // SAFETY: fixed NUL-terminated key and live bounded read-only buffers.
        let rc = unsafe {
            libc::sysctlbyname(
                c"kern.memorystatus_vm_pressure_level".as_ptr(),
                bytes.as_mut_ptr().cast(),
                &mut length,
                std::ptr::null_mut(),
                0,
            )
        };
        if rc != 0 {
            return None;
        }
        match length {
            4 => Some(u32::from_ne_bytes(bytes[..4].try_into().ok()?) as u64),
            8 => Some(u64::from_ne_bytes(bytes)),
            _ => None,
        }
    }
    fn free_bytes(path: &CStr) -> Result<u64, RunnerFailure> {
        let mut stats = MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: statvfs writes the OS-defined struct on success only.
        unsafe {
            if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
                return Err(RunnerFailure::Disk);
            }
            let stats = stats.assume_init();
            Ok((stats.f_bavail as u64).saturating_mul(stats.f_frsize))
        }
    }
    fn host_ready() -> Result<(), RunnerFailure> {
        if memory_pressure() == Some(4) {
            return Err(RunnerFailure::Memory);
        }
        // The policy scratch resides on the Mac's internal volume. The
        // read-only worker has no spill path; the gateway protects its own
        // separately selected artifact store.
        if free_bytes(c"/private/tmp")? < INTERNAL_RESERVE {
            return Err(RunnerFailure::Disk);
        }
        Ok(())
    }

    fn spill_ready(spill: Option<&SpillAllocation>) -> Result<(), RunnerFailure> {
        if let Some(allocation) = spill {
            allocation.check().map_err(|error| match error {
                SpillError::Disk | SpillError::Quota => RunnerFailure::Disk,
                SpillError::Invalid
                | SpillError::Busy
                | SpillError::Changed
                | SpillError::Unavailable => RunnerFailure::Unavailable,
            })?;
        }
        Ok(())
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Stamp {
        device: u64,
        inode: u64,
        bytes: u64,
        mode: u32,
        modified: (i64, i64),
        changed: (i64, i64),
    }
    impl Stamp {
        fn of(meta: &Metadata) -> Self {
            Self {
                device: meta.dev(),
                inode: meta.ino(),
                bytes: meta.len(),
                mode: meta.mode(),
                modified: (meta.mtime(), meta.mtime_nsec()),
                changed: (meta.ctime(), meta.ctime_nsec()),
            }
        }
    }

    pub(super) struct Pin {
        path: PathBuf,
        stamp: Stamp,
    }
    pub(super) fn safe_path(path: &Path, directory: bool) -> Result<Metadata, RunnerFailure> {
        let meta = path
            .symlink_metadata()
            .map_err(|_| RunnerFailure::Unavailable)?;
        if !path.is_absolute()
            || path.canonicalize().ok().as_deref() != Some(path)
            || (if directory {
                !meta.is_dir()
            } else {
                !meta.is_file()
            })
            || meta.permissions().mode() & 0o022 != 0
        {
            return Err(RunnerFailure::Unavailable);
        }
        Ok(meta)
    }
    pub(super) fn runtime_file(path: &Path) -> Result<File, RunnerFailure> {
        let expected = Stamp::of(&safe_path(path, false)?);
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_CLOEXEC | libc::O_NONBLOCK)
            .open(path)
            .map_err(|_| RunnerFailure::Unavailable)?;
        if Stamp::of(&file.metadata().map_err(|_| RunnerFailure::Unavailable)?) != expected {
            return Err(RunnerFailure::RuntimeChanged);
        }
        Ok(file)
    }
    pub(super) fn pin_directory(path: &Path, pins: &mut Vec<Pin>) -> Result<(), RunnerFailure> {
        let stamp = Stamp::of(&safe_path(path, true)?);
        if !pins.iter().any(|pin| pin.path == path) {
            pins.push(Pin {
                path: path.to_owned(),
                stamp,
            });
        }
        Ok(())
    }
    fn pin_file(
        path: &Path,
        label: &str,
        pins: &mut Vec<Pin>,
        digest: &mut Sha256,
    ) -> Result<(), RunnerFailure> {
        let (pin, hash, _) = file_pin(path, u64::MAX)?;
        digest.update((label.len() as u64).to_be_bytes());
        digest.update(label.as_bytes());
        digest.update(hash);
        pins.push(pin);
        Ok(())
    }

    pub(super) fn file_pin(path: &Path, max_bytes: u64) -> Result<(Pin, sha2::digest::Output<Sha256>, u64), RunnerFailure> {
        let mut file = runtime_file(path)?;
        let stamp = Stamp::of(&file.metadata().map_err(|_| RunnerFailure::Unavailable)?);
        if stamp.bytes > max_bytes {
            return Err(RunnerFailure::RuntimeChanged);
        }
        let mut bytes = 0u64;
        let mut hash = Sha256::new();
        let mut buffer = [0u8; 128 * 1024];
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|_| RunnerFailure::Unavailable)?;
            if n == 0 {
                break;
            }
            bytes = bytes.checked_add(n as u64).ok_or(RunnerFailure::RuntimeChanged)?;
            if bytes > max_bytes {
                return Err(RunnerFailure::RuntimeChanged);
            }
            hash.update(&buffer[..n]);
        }
        if bytes != stamp.bytes || Stamp::of(&file.metadata().map_err(|_| RunnerFailure::Unavailable)?) != stamp {
            return Err(RunnerFailure::RuntimeChanged);
        }
        Ok((Pin {
            path: path.to_owned(),
            stamp,
        }, hash.finalize(), bytes))
    }
    fn pin_tree(
        path: &Path,
        base: &Path,
        pins: &mut Vec<Pin>,
        digest: &mut Sha256,
    ) -> Result<(), RunnerFailure> {
        pin_directory(path, pins)?;
        let mut entries = fs::read_dir(path)
            .map_err(|_| RunnerFailure::Unavailable)?
            .map(|entry| entry.map(|item| item.path()))
            .collect::<io::Result<Vec<_>>>()
            .map_err(|_| RunnerFailure::Unavailable)?;
        entries.sort();
        for entry in entries {
            let meta = entry
                .symlink_metadata()
                .map_err(|_| RunnerFailure::Unavailable)?;
            if meta.is_dir() {
                pin_tree(&entry, base, pins, digest)?;
            } else {
                let label = entry
                    .strip_prefix(base)
                    .ok()
                    .and_then(Path::to_str)
                    .ok_or(RunnerFailure::Unavailable)?;
                pin_file(&entry, label, pins, digest)?;
            }
        }
        Ok(())
    }
    pub(super) fn valid_pin(pin: &Pin) -> bool {
        pin.path
            .symlink_metadata()
            .is_ok_and(|m| Stamp::of(&m) == pin.stamp)
            && pin.path.canonicalize().ok().as_deref() == Some(pin.path.as_path())
    }
    fn verify_app_signature(app: &Path) -> Result<(), RunnerFailure> {
        let mut child = Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(app)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| RunnerFailure::Unavailable)?;
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return if status.success() {
                        Ok(())
                    } else {
                        Err(RunnerFailure::Unavailable)
                    }
                }
                Ok(None) if start.elapsed() < Duration::from_secs(120) => {
                    thread::sleep(Duration::from_millis(50))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunnerFailure::Unavailable);
                }
            }
        }
    }
    fn app_root(root: &Path) -> Result<PathBuf, RunnerFailure> {
        let resources = root
            .parent()
            .filter(|p| p.file_name().is_some_and(|n| n == "Resources"))
            .ok_or(RunnerFailure::Unavailable)?;
        let contents = resources
            .parent()
            .filter(|p| p.file_name().is_some_and(|n| n == "Contents"))
            .ok_or(RunnerFailure::Unavailable)?;
        let app = contents
            .parent()
            .filter(|p| p.file_name().is_some_and(|n| n == "SOULDEX.app"))
            .ok_or(RunnerFailure::Unavailable)?;
        if !root.file_name().is_some_and(|n| n == "DataRuntime") {
            return Err(RunnerFailure::Unavailable);
        }
        Ok(app.to_owned())
    }

    struct PdfAssets {package:PathBuf,wheel:PathBuf,pins:Vec<Pin>,runtime_sha256:String}

    fn pin_pdf_assets(root:&Path,app:&Path,python:&Path,requirements:&Path,version_text:&str)->Result<PdfAssets,RunnerFailure>{
        let versions:Vec<_>=version_text.lines().filter_map(|line|line.strip_prefix("pypdf==")).collect();
        if versions.len()!=1||versions[0].is_empty()||versions[0].len()>32||!versions[0].bytes().all(|b|b.is_ascii_digit()||b==b'.'){
            return Err(RunnerFailure::Unavailable);
        }
        let data=root.join(".private/data-1");let package=data.join("pypdf");let wheel=data.join(format!("pypdf-{}.dist-info",versions[0]));
        let contents=app.join("Contents");let signature=contents.join("_CodeSignature/CodeResources");
        let mut pins=Vec::new();let mut digest=Sha256::new();digest.update(b"enterprise-pdf-text-layer-runtime-v1");
        for directory in [app.to_owned(),contents.clone(),contents.join("Resources"),contents.join("_CodeSignature"),root.to_owned(),root.join(".private"),data] {
            pin_directory(&directory,&mut pins)?;
        }
        for (path,label) in [(signature.as_path(),"app/CodeResources"),(python,"python/executable"),(requirements,"scripts/data-requirements.txt")]{
            pin_file(path,label,&mut pins,&mut digest)?;
        }
        pin_tree(&package,root,&mut pins,&mut digest)?;
        pin_tree(&wheel,root,&mut pins,&mut digest)?;
        digest.update(crate::pdf_reader::BOOT);
        Ok(PdfAssets{package,wheel,pins,runtime_sha256:format!("{:x}",digest.finalize())})
    }

    pub struct DataRunner {
        python: PathBuf,
        data: PathBuf,
        scripts: PathBuf,
        package: PathBuf,
        wheel: PathBuf,
        extension: PathBuf,
        worker: PathBuf,
        readers: PathBuf,
        query: PathBuf,
        pins: Vec<Pin>,
        standalone_host_policy: Option<String>,
        standalone_aliases: Vec<(PathBuf, PathBuf)>,
        runtime_sha256: String,
        finance_runtime_sha256: String,
        finance_spill_runtime_sha256: String,
        finance_batch_runtime_sha256: String,
        finance_batch_spill_runtime_sha256: String,
        record_runtime_sha256: String,
        record_spill_runtime_sha256: String,
        schema_runtime_sha256: String,
        pdf: Option<PdfAssets>,
    }
    impl DataRunner {
        /// The caller selects the approved signed local release at startup.
        /// Validate the app seal and hash precisely the executed runtime files.
        /// The external Homebrew interpreter binary is also pinned; this is not
        /// a claim that the whole host operating system is attested.
        pub fn open(root: &Path) -> Result<Self, RunnerFailure> {
            Self::open_with_stage(root, &mut RuntimeProbeStage::HostResources)
        }

        /// The operator's diagnostic uses the same checks as service startup,
        /// with a bounded stage label instead of a path or raw system error.
        pub(crate) fn open_with_stage(
            root: &Path,
            stage: &mut RuntimeProbeStage,
        ) -> Result<Self, RunnerFailure> {
            Self::open_runtime(root, None, stage)
        }

        /// The operator independently pins the trusted manifest digest. This
        /// mode never attempts a sealed-app fallback or trusts a supplied file's own digest.
        pub fn open_standalone(root: &Path, expected_manifest_sha256: &str) -> Result<Self, RunnerFailure> {
            Self::open_standalone_with_stage(root, expected_manifest_sha256, &mut RuntimeProbeStage::Platform)
        }

        pub(crate) fn open_standalone_with_stage(root: &Path, expected_manifest_sha256: &str, stage: &mut RuntimeProbeStage) -> Result<Self, RunnerFailure> {
            *stage = RuntimeProbeStage::Platform;
            if !cfg!(target_arch = "aarch64") { return Err(RunnerFailure::Unavailable); }
            Self::open_runtime(root, Some(expected_manifest_sha256), stage)
        }

        fn open_runtime(root: &Path, standalone: Option<&str>, stage: &mut RuntimeProbeStage) -> Result<Self, RunnerFailure> {
            *stage = RuntimeProbeStage::HostResources;
            host_ready()?;
            *stage = RuntimeProbeStage::AppLayout;
            let app = if standalone.is_none() { Some(app_root(root)?) } else { None };
            let data = root.join(".private/data-1");
            let scripts = root.join("apps/desktop/scripts");
            let worker = scripts.join("data_worker.py");
            let readers = scripts.join("data_readers.py");
            let query = scripts.join("data_query.py");
            let requirements = scripts.join("data-requirements.txt");
            *stage = RuntimeProbeStage::RuntimeRequirements;
            let mut version_text = String::new();
            runtime_file(&requirements)?
                .take(64 * 1024 + 1)
                .read_to_string(&mut version_text)
                .map_err(|_| RunnerFailure::Unavailable)?;
            if version_text.len() > 64 * 1024 {
                return Err(RunnerFailure::Unavailable);
            }
            let versions: Vec<_> = version_text
                .lines()
                .filter_map(|line| line.strip_prefix("duckdb=="))
                .collect();
            if versions.len() != 1
                || versions[0].is_empty()
                || versions[0].len() > 32
                || !versions[0].bytes().all(|b| b.is_ascii_digit() || b == b'.')
            {
                return Err(RunnerFailure::Unavailable);
            }
            let package = data.join("duckdb");
            let wheel = data.join(format!("duckdb-{}.dist-info", versions[0]));
            let extension = data.join("_duckdb.cpython-311-darwin.so");
            *stage = RuntimeProbeStage::HostPython;
            let python = crate::data_python::interpreter().ok_or(RunnerFailure::Unavailable)?;
            if !python.starts_with("/opt/homebrew/Cellar/python@3.11")
                || safe_path(&python, false)?.mode() & 0o111 == 0
            {
                return Err(RunnerFailure::Unavailable);
            }

            let pypdf_versions: Vec<_> = version_text.lines().filter_map(|s| s.strip_prefix("pypdf==")).collect();
            let pypdf_version = if pypdf_versions.len()==1 && !pypdf_versions[0].is_empty()
                && pypdf_versions[0].len()<=32 && pypdf_versions[0].bytes().all(|b|b.is_ascii_digit()||b==b'.')
            { Some(pypdf_versions[0]) } else { None };
            *stage = RuntimeProbeStage::RuntimePins;
            let (mut pins, runtime_sha256, standalone_host_policy, standalone_aliases, standalone_pdf) = if let Some(expected) = standalone {
                *stage = RuntimeProbeStage::StandaloneManifest;
                let verified = super::standalone_runtime::verify(root, expected, &python, versions[0], pypdf_version)?;
                let mut digest = Sha256::new();
                digest.update(b"enterprise-standalone-csv-quality-runtime-v1");
                digest.update(expected.as_bytes());
                digest.update(BOOT);
                digest.update(STANDALONE_PROFILE);
                (verified.pins, format!("{:x}", digest.finalize()), Some(verified.host_policy), verified.aliases, verified.pdf)
            } else {
                let app = app.as_ref().ok_or(RunnerFailure::Unavailable)?;
                let mut pins = Vec::new();
                let app_contents = app.join("Contents");
                let signature = app_contents.join("_CodeSignature/CodeResources");
                let mut digest = Sha256::new();
                digest.update(b"enterprise-csv-quality-runtime-v1");
                for directory in [
                    app.to_owned(),
                    app_contents.clone(),
                    app_contents.join("Resources"),
                    app_contents.join("_CodeSignature"),
                    root.to_owned(),
                    root.join(".private"),
                    data.clone(),
                    root.join("apps"),
                    root.join("apps/desktop"),
                    scripts.clone(),
                ] {
                    pin_directory(&directory, &mut pins)?;
                }
                for (path, label) in [
                    (&signature, "app/CodeResources"),
                    (&worker, "scripts/data_worker.py"),
                    (&readers, "scripts/data_readers.py"),
                    (&requirements, "scripts/data-requirements.txt"),
                    (&extension, "data/_duckdb.cpython-311-darwin.so"),
                    (&python, "python/executable"),
                ] {
                    pin_file(path, label, &mut pins, &mut digest)?;
                }
                pin_tree(&package, root, &mut pins, &mut digest)?;
                pin_tree(&wheel, root, &mut pins, &mut digest)?;
                // Quality never imports the comparison compiler. Its original
                // digest and literal grants must survive the addition of finance.
                let runtime_sha256 = format!("{:x}", digest.finalize());
                (pins, runtime_sha256, None, Vec::new(), false)
            };
            let mut finance = Sha256::new();
            finance.update(b"enterprise-csv-finance-runtime-v1");
            finance.update(runtime_sha256.as_bytes());
            finance.update(crate::finance_runner::BOOT);
            pin_file(&query, "scripts/data_query.py", &mut pins, &mut finance)?;
            let finance_runtime_sha256 = format!("{:x}", finance.finalize());
            let mut spill = Sha256::new();
            spill.update(b"enterprise-csv-finance-spill-runtime-v1");
            spill.update(finance_runtime_sha256.as_bytes());
            spill.update(crate::finance_runner::SPILL_BOOT);
            spill.update(MANAGED_FINANCE_SPILL_MEMORY_BYTES.to_be_bytes());
            spill.update(b"threads=1;temp_directory=private_allocation;max_temp_directory_size=allocation_max_bytes;native_aggregate_watchdog_v1");
            let finance_spill_runtime_sha256 = format!("{:x}", spill.finalize());
            let mut batch = Sha256::new();
            batch.update(b"enterprise-csv-finance-batch-runtime-v1");
            batch.update(finance_runtime_sha256.as_bytes());
            batch.update(crate::finance_runner::BATCH_BOOT);
            let finance_batch_runtime_sha256 = format!("{:x}", batch.finalize());
            let mut batch_spill = Sha256::new();
            batch_spill.update(b"enterprise-csv-finance-batch-spill-runtime-v1");
            batch_spill.update(finance_batch_runtime_sha256.as_bytes());
            batch_spill.update(crate::finance_runner::BATCH_SPILL_BOOT);
            batch_spill.update(MANAGED_FINANCE_SPILL_MEMORY_BYTES.to_be_bytes());
            batch_spill.update(b"threads=1;temp_directory=private_allocation;max_temp_directory_size=allocation_max_bytes;native_aggregate_watchdog_v1");
            let finance_batch_spill_runtime_sha256 = format!("{:x}", batch_spill.finalize());
            let mut record = Sha256::new();
            record.update(b"enterprise-csv-record-reconciliation-runtime-v1");
            record.update(finance_runtime_sha256.as_bytes());
            record.update(crate::record_runner::BOOT);
            let record_runtime_sha256 = format!("{:x}", record.finalize());
            let mut record_spill = Sha256::new();
            record_spill.update(b"enterprise-csv-record-reconciliation-spill-runtime-v1");
            record_spill.update(record_runtime_sha256.as_bytes());
            record_spill.update(crate::record_runner::SPILL_BOOT);
            record_spill.update(MANAGED_FINANCE_SPILL_MEMORY_BYTES.to_be_bytes());
            record_spill.update(b"threads=1;temp_directory=private_allocation;max_temp_directory_size=allocation_max_bytes;native_aggregate_watchdog_v1");
            let record_spill_runtime_sha256 = format!("{:x}", record_spill.finalize());
            let mut schema = Sha256::new();
            schema.update(b"enterprise-csv-schema-runtime-v1");
            schema.update(runtime_sha256.as_bytes());
            schema.update(crate::schema_runner::BOOT);
            let schema_runtime_sha256 = format!("{:x}", schema.finalize());
            // PDF extraction is optional and never changes the existing CSV
            // fingerprints. Its executable and installed pure-Python package
            // are verified against the same signed release, using separate pins.
            let pdf = if let Some(app) = &app {
                let pdf = pin_pdf_assets(root,app,&python,&requirements,&version_text).ok();
                *stage = RuntimeProbeStage::AppSignature;
                verify_app_signature(app)?;
                pdf
            } else if standalone_pdf {
                let version=pypdf_version.ok_or(RunnerFailure::Unavailable)?;
                let mut digest=Sha256::new();
                digest.update(b"enterprise-standalone-pdf-text-layer-runtime-v1");
                digest.update(standalone.ok_or(RunnerFailure::Unavailable)?.as_bytes());
                digest.update(crate::pdf_reader::BOOT);
                digest.update(STANDALONE_PROFILE);
                Some(PdfAssets {package:data.join("pypdf"), wheel:data.join(format!("pypdf-{version}.dist-info")),
                    pins:Vec::new(), runtime_sha256:format!("{:x}",digest.finalize())})
            } else { None };
            *stage = RuntimeProbeStage::RuntimeIntegrity;
            if !pins.iter().all(valid_pin) || !super::standalone_runtime::valid_aliases(&standalone_aliases) {
                return Err(RunnerFailure::RuntimeChanged);
            }
            let pdf = pdf.filter(|assets|assets.pins.iter().all(valid_pin));
            Ok(Self {
                python,
                data,
                scripts,
                package,
                wheel,
                extension,
                worker,
                readers,
                query,
                pins,
                standalone_host_policy,
                standalone_aliases,
                runtime_sha256,
                finance_runtime_sha256,
                finance_spill_runtime_sha256,
                finance_batch_runtime_sha256,
                finance_batch_spill_runtime_sha256,
                record_runtime_sha256,
                record_spill_runtime_sha256,
                schema_runtime_sha256,
                pdf,
            })
        }
        pub fn runtime_sha256(&self) -> &str {
            &self.runtime_sha256
        }
        pub fn finance_runtime_sha256(&self) -> &str {
            &self.finance_runtime_sha256
        }
        pub fn finance_spill_runtime_sha256(&self) -> &str {
            &self.finance_spill_runtime_sha256
        }
        pub fn finance_batch_runtime_sha256(&self) -> &str {
            &self.finance_batch_runtime_sha256
        }
        pub fn finance_batch_spill_runtime_sha256(&self) -> &str {
            &self.finance_batch_spill_runtime_sha256
        }
        pub fn record_runtime_sha256(&self) -> &str { &self.record_runtime_sha256 }
        pub fn record_spill_runtime_sha256(&self) -> &str { &self.record_spill_runtime_sha256 }
        pub fn schema_runtime_sha256(&self) -> &str {
            &self.schema_runtime_sha256
        }
        pub fn pdf_runtime_sha256(&self) -> Option<&str> {self.pdf.as_ref().map(|assets|assets.runtime_sha256.as_str())}

        fn check_pdf_runtime<E>(&self,heartbeat:&mut impl FnMut()->Result<(),E>)->Result<(),RunnerError<E>>{
            let assets=self.pdf.as_ref().ok_or(RunnerFailure::Unavailable)?;
            if self.standalone_host_policy.is_some() {self.check_runtime(heartbeat)?;}
            let mut last=Instant::now();heartbeat().map_err(RunnerError::Interrupted)?;
            for pin in &assets.pins {
                if !valid_pin(pin){return Err(RunnerFailure::RuntimeChanged.into());}
                if last.elapsed()>=HEARTBEAT {heartbeat().map_err(RunnerError::Interrupted)?;last=Instant::now();}
            }
            heartbeat().map_err(RunnerError::Interrupted)?;Ok(())
        }

        fn check_runtime<E>(
            &self,
            heartbeat: &mut impl FnMut() -> Result<(), E>,
        ) -> Result<(), RunnerError<E>> {
            let mut last = Instant::now();
            heartbeat().map_err(RunnerError::Interrupted)?;
            for pin in &self.pins {
                if !valid_pin(pin) {
                    return Err(RunnerFailure::RuntimeChanged.into());
                }
                if last.elapsed() >= HEARTBEAT {
                    heartbeat().map_err(RunnerError::Interrupted)?;
                    last = Instant::now();
                }
            }
            if !super::standalone_runtime::valid_aliases(&self.standalone_aliases) {
                return Err(RunnerFailure::RuntimeChanged.into());
            }
            heartbeat().map_err(RunnerError::Interrupted)?;
            Ok(())
        }

        fn command(
            &self,
            profile: &Path,
            sources: &[&Path],
            code: &str,
            spill: Option<&SpillAllocation>,
            timeout: Duration,
        ) -> Result<Command, RunnerFailure> {
            self.command_mode(profile,sources,code,spill,timeout,code==crate::pdf_reader::BOOT)
        }

        fn command_mode(&self,profile:&Path,sources:&[&Path],code:&str,spill:Option<&SpillAllocation>,timeout:Duration,pdf:bool)->Result<Command,RunnerFailure>{
            spill_ready(spill)?;
            if pdf&&(sources.len()!=1||spill.is_some()){return Err(RunnerFailure::InvalidSource);}
            fn literal(path: &Path) -> Result<String, RunnerFailure> {
                let text = path
                    .to_str()
                    .filter(|s| !s.chars().any(char::is_control))
                    .ok_or(RunnerFailure::InvalidSource)?;
                serde_json::to_string(text).map_err(|_| RunnerFailure::InvalidSource)
            }
            let mut policy = if let Some(host_policy) = &self.standalone_host_policy {
                format!("{STANDALONE_PROFILE}{host_policy}")
            } else {
                PROFILE.to_owned()
            };
            policy += &format!("(allow process-exec (literal {}))\n", literal(&self.python)?);
            if pdf {
                let assets=self.pdf.as_ref().ok_or(RunnerFailure::Unavailable)?;
                policy+=&format!("(allow file-read* (literal {}))\n",literal(&self.data)?);
                for path in [&assets.package,&assets.wheel]{policy+=&format!("(allow file-read* (subpath {}))\n",literal(path)?);}
            } else {
                // Existing CSV worker module and package grants.
                for path in [&self.data,&self.scripts,&self.worker,&self.readers,&self.extension] {
                    policy += &format!("(allow file-read* (literal {}))\n", literal(path)?);
                }
                for path in [&self.package, &self.wheel] {policy += &format!("(allow file-read* (subpath {}))\n", literal(path)?);}
                if matches!(
                code,
                crate::finance_runner::BOOT
                    | crate::finance_runner::SPILL_BOOT
                    | crate::finance_runner::BATCH_BOOT
                    | crate::finance_runner::BATCH_SPILL_BOOT
                    | crate::record_runner::BOOT
                    | crate::record_runner::SPILL_BOOT
                ) { policy += &format!("(allow file-read* (literal {}))\n", literal(&self.query)?); }
            }
            let mut ancestors = BTreeSet::new();
            for source in sources {
                policy += &format!("(allow file-read* (literal {}))\n", literal(source)?);
            }
            for start in sources.iter().copied().chain([self.data.as_path(), self.scripts.as_path()]) {
                for part in start.ancestors().skip(1) {
                    ancestors.insert(part);
                }
            }
            let (spill_fd, file_limit) = if let Some(allocation) = spill {
                let scratch = allocation.path();
                policy += &format!(
                    "(allow file-read* file-write* (subpath {}))\n",
                    literal(scratch)?
                );
                for part in scratch.ancestors().skip(1) {
                    ancestors.insert(part);
                }
                (Some(allocation.inherited_lock_fd()), allocation.max_bytes())
            } else {
                (None, 0)
            };
            for part in ancestors {
                policy += &format!("(allow file-read-metadata (literal {}))\n", literal(part)?);
            }
            OpenOptions::new()
                .create_new(true)
                .mode(0o600)
                .write(true)
                .open(profile)
                .and_then(|mut file| file.write_all(policy.as_bytes()))
                .map_err(|_| RunnerFailure::Unavailable)?;
            let mut command = Command::new("/usr/bin/sandbox-exec");
            command
                .arg("-f")
                .arg(profile)
                .arg(&self.python)
                .args(["-IBSu", "-c"])
                .arg(format!("{PARENT_GUARD}{code}"))
                .arg(&self.data);
            if !pdf {command.arg(&self.scripts);}
            command.env_clear()
                .current_dir("/")
                .env("HOME", "/nonexistent")
                .env("LANG", "en_US.UTF-8")
                .env("TMPDIR", "/nonexistent")
                .env("OPENBLAS_NUM_THREADS", "1")
                .env("VECLIB_MAXIMUM_THREADS", "1")
                .env("OMP_NUM_THREADS", "1")
                .env("MKL_NUM_THREADS", "1")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            let cpu = timeout.as_secs().saturating_add(1).min(12 * 3600);
            // SAFETY: only async-signal-safe syscalls after fork.
            unsafe {
                command.pre_exec(move || {
                    if libc::setpgid(0, 0) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                    // Only the trusted worker's per-allocation lock is
                    // inherited. Leave the parent descriptor CLOEXEC.
                    if let Some(fd) = spill_fd {
                        if libc::fcntl(fd, libc::F_SETFD, 0) == -1 {
                            return Err(io::Error::last_os_error());
                        }
                    }
                    for (resource, value) in [
                        (libc::RLIMIT_CORE, 0),
                        (libc::RLIMIT_NOFILE, 512),
                        (libc::RLIMIT_FSIZE, file_limit),
                        (libc::RLIMIT_CPU, cpu),
                    ] {
                        let limit = libc::rlimit {
                            rlim_cur: value,
                            rlim_max: value,
                        };
                        if libc::setrlimit(resource, &limit) != 0 {
                            return Err(io::Error::last_os_error());
                        }
                    }
                    Ok(())
                });
            }
            Ok(command)
        }

        /// The gateway verifies the actual source SHA before launch. A pinned
        /// descriptor and pre/post path identity checks protect against ordinary
        /// replacement while the trusted immutable object is being scanned.
        pub fn quality<E>(
            &self,
            source: &QualitySource,
            timeout: Duration,
            heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<QualityReport, RunnerError<E>> {
            let report: QualityReport = self.execute_csv(source, None, None, timeout, heartbeat)?;
            report
                .validate(&source.version)
                .map_err(|_| RunnerFailure::InvalidOutput)?;
            Ok(report)
        }

        pub fn csv_schema<E>(
            &self,
            source: &QualitySource,
            timeout: Duration,
            heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<CsvSchemaReport, RunnerError<E>> {
            let report: CsvSchemaReport =
                self.execute_csv_operation(&[source], CsvOperation::Schema, None, timeout, heartbeat)?;
            if !report.validate(&source.version) {
                return Err(RunnerFailure::InvalidOutput.into());
            }
            Ok(report)
        }

        pub(crate) fn execute_csv<E, T: DeserializeOwned + Send + 'static>(
            &self,
            source: &QualitySource,
            finance: Option<crate::finance_runner::Recipe>,
            spill: Option<&SpillAllocation>,
            timeout: Duration,
            heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<T, RunnerError<E>> {
            let operation = finance.map_or(CsvOperation::Quality, CsvOperation::Finance);
            self.execute_csv_operation(&[source], operation, spill, timeout, heartbeat)
        }

        pub(crate) fn execute_csv_batch<E, T: DeserializeOwned + Send + 'static>(
            &self,
            source: &QualitySource,
            finance: crate::finance_runner::BatchRecipe,
            spill: Option<&SpillAllocation>,
            timeout: Duration,
            heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<T, RunnerError<E>> {
            self.execute_csv_operation(
                &[source],
                CsvOperation::FinanceBatch(finance),
                spill,
                timeout,
                heartbeat,
            )
        }

        pub(crate) fn execute_record<E, T: DeserializeOwned + Send + 'static>(
            &self, sources: [&QualitySource; 2], recipe: crate::record_runner::Recipe,
            spill: Option<&SpillAllocation>, timeout: Duration, heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<T, RunnerError<E>> {
            self.execute_csv_operation(&sources, CsvOperation::Record(recipe), spill, timeout, heartbeat)
        }

        pub(crate) fn execute_pdf<E>(&self,source:&QualitySource,query:&str,limit:usize,review:Option<&[crate::pdf_reader::ReviewPage]>,
            timeout:Duration,mut heartbeat:impl FnMut()->Result<(),E>)->Result<crate::pdf_reader::PdfOutput,RunnerError<E>>{
            if source.format!=QualityFormat::Pdf||!verified_counts::sha256_id(&source.version)||source.bytes==0||source.bytes>crate::pdf_reader::MAX_SOURCE_BYTES
                || !crate::document_reader::valid_query(query)||limit>crate::pdf_reader::MAX_PASSAGES||timeout.is_zero(){return Err(RunnerFailure::InvalidSource.into());}
            host_ready()?;
            self.check_pdf_runtime(&mut heartbeat)?;
            let file=open_source(source)?;
            let stamp=Stamp::of(&file.metadata().map_err(|_|RunnerFailure::SourceChanged)?);
            let directory=tempfile::Builder::new().prefix("souldex-pdf-policy-").tempdir_in("/private/tmp").map_err(|_|RunnerFailure::Unavailable)?;
            let command=self.command(&directory.path().join("worker.sb"),&[source.path.as_path()],crate::pdf_reader::BOOT,None,timeout)?;
            let input=serde_json::to_vec(&serde_json::json!({"path":source.path,"version":source.version,"bytes":source.bytes,
                "query":query,"limit":limit,"review":review})).map_err(|_|RunnerFailure::InvalidSource)?;
            heartbeat().map_err(RunnerError::Interrupted)?;
            let result=run_worker(command,input,timeout,None,&mut heartbeat)?;
            let current=open_source(source)?;
            if Stamp::of(&file.metadata().map_err(|_|RunnerFailure::SourceChanged)?)!=stamp||Stamp::of(&current.metadata().map_err(|_|RunnerFailure::SourceChanged)?)!=stamp{return Err(RunnerFailure::SourceChanged.into());}
            self.check_pdf_runtime(&mut heartbeat)?;
            Ok(result)
        }

        fn execute_csv_operation<E, T: DeserializeOwned + Send + 'static>(
            &self,
            sources: &[&QualitySource],
            operation: CsvOperation,
            spill: Option<&SpillAllocation>,
            timeout: Duration,
            mut heartbeat: impl FnMut() -> Result<(), E>,
        ) -> Result<T, RunnerError<E>> {
            if timeout.is_zero() {
                return Err(RunnerFailure::Timeout.into());
            }
            if spill.is_some()
                && !matches!(
                    &operation,
                    CsvOperation::Finance(_) | CsvOperation::FinanceBatch(_) | CsvOperation::Record(_)
                )
            {
                return Err(RunnerFailure::InvalidMetric.into());
            }
            if sources.len() != if matches!(&operation, CsvOperation::Record(_)) { 2 } else { 1 } {
                return Err(RunnerFailure::InvalidSource.into());
            }
            if sources.iter().any(|source| source.format != QualityFormat::Csv
                || !verified_counts::sha256_id(&source.version)
                || source.bytes == 0
                || source.id.is_empty()
                || source.id.len() > 128
                || !source
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b)))
            {
                return Err(RunnerFailure::InvalidSource.into());
            }
            host_ready()?;
            spill_ready(spill)?;
            self.check_runtime(&mut heartbeat)?;
            let mut opened = Vec::with_capacity(sources.len());
            for source in sources {
                let file = open_source(source)?;
                let stamp = Stamp::of(&file.metadata().map_err(|_| RunnerFailure::SourceChanged)?);
                opened.push((file, stamp));
            }
            let directory = tempfile::Builder::new()
                .prefix("souldex-data-policy-")
                .tempdir_in("/private/tmp")
                .map_err(|_| RunnerFailure::Unavailable)?;
            let command = self.command(
                &directory.path().join("worker.sb"),
                &sources.iter().map(|source| source.path.as_path()).collect::<Vec<_>>(),
                match &operation {
                    CsvOperation::Finance(_) if spill.is_some() => {
                        crate::finance_runner::SPILL_BOOT
                    }
                    CsvOperation::Finance(_) => crate::finance_runner::BOOT,
                    CsvOperation::FinanceBatch(_) if spill.is_some() => {
                        crate::finance_runner::BATCH_SPILL_BOOT
                    }
                    CsvOperation::FinanceBatch(_) => crate::finance_runner::BATCH_BOOT,
                    CsvOperation::Record(_) if spill.is_some() => crate::record_runner::SPILL_BOOT,
                    CsvOperation::Record(_) => crate::record_runner::BOOT,
                    CsvOperation::Schema => crate::schema_runner::BOOT,
                    CsvOperation::Quality => BOOT,
                },
                spill,
                timeout,
            )?;
            let source_value = |source: &QualitySource| serde_json::json!({"id":source.id,"name":"source.csv",
                "path":source.path,"bytes":source.bytes,"version":source.version});
            let mut request = serde_json::json!({"op":"quality", "file":source_value(sources[0]), "version":sources[0].version});
            match operation {
                CsvOperation::Finance(recipe) => {
                    request["op"] = "recheck".into();
                    request["finance"] =
                        serde_json::to_value(recipe).map_err(|_| RunnerFailure::InvalidMetric)?;
                }
                CsvOperation::FinanceBatch(recipe) => {
                    request["op"] = "recheck".into();
                    request["finance_batch"] =
                        serde_json::to_value(recipe).map_err(|_| RunnerFailure::InvalidMetric)?;
                }
                CsvOperation::Record(recipe) => {
                    request["op"] = "record_reconciliation".into();
                    request["comparison_file"] = source_value(sources[1]);
                    request["record_reconciliation"] = serde_json::to_value(recipe).map_err(|_| RunnerFailure::InvalidMetric)?;
                }
                CsvOperation::Schema => request["op"] = "schema".into(),
                CsvOperation::Quality => {}
            }
            if let Some(allocation) = spill {
                request["spill"] = serde_json::json!({
                    "path": allocation.path(),
                    "max_bytes": allocation.max_bytes(),
                });
            }
            let input = serde_json::to_vec(&request).map_err(|_| RunnerFailure::InvalidSource)?;
            heartbeat().map_err(RunnerError::Interrupted)?;
            host_ready()?;
            let report = run_worker(command, input, timeout, spill, &mut heartbeat)?;
            for (source,(file,stamp)) in sources.iter().zip(opened) {
                let current = open_source(source)?;
                if Stamp::of(&file.metadata().map_err(|_| RunnerFailure::SourceChanged)?) != stamp
                    || Stamp::of(&current.metadata().map_err(|_| RunnerFailure::SourceChanged)?) != stamp {
                    return Err(RunnerFailure::SourceChanged.into());
                }
            }
            self.check_runtime(&mut heartbeat)?;
            spill_ready(spill)?;
            Ok(report)
        }
    }

    fn open_source(source: &QualitySource) -> Result<File, RunnerFailure> {
        if !source.path.is_absolute()
            || source.path.canonicalize().ok().as_deref() != Some(source.path.as_path())
        {
            return Err(RunnerFailure::InvalidSource);
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(&source.path)
            .map_err(|_| RunnerFailure::SourceChanged)?;
        let meta = file.metadata().map_err(|_| RunnerFailure::SourceChanged)?;
        if !meta.is_file() || meta.len() != source.bytes {
            return Err(RunnerFailure::SourceChanged);
        }
        if let Some(expected) = &source.identity {
            if &ObjectIdentity::file(&file).map_err(|_| RunnerFailure::SourceChanged)? != expected {
                return Err(RunnerFailure::SourceChanged);
            }
        }
        Ok(file)
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct ResultFrame<T> {
        result: T,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct ErrorFrame {
        error: String,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct ProgressFrame {
        phase: String,
        current: u64,
        total: u64,
    }
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Frame<T = QualityReport> {
        Result(ResultFrame<T>),
        Error(ErrorFrame),
        Progress(ProgressFrame),
    }
    fn worker_error(error: &str) -> RunnerFailure {
        match error {
            "data_memory" => RunnerFailure::Memory,
            "data_disk" => RunnerFailure::Disk,
            "data_changed" => RunnerFailure::SourceChanged,
            "finance_schema" => RunnerFailure::SchemaMismatch,
            "finance_invalid" => RunnerFailure::InvalidMetric,
            "pdf_invalid" => RunnerFailure::InvalidOutput,
            "data_schema" => RunnerFailure::Worker("data_schema"),
            "data_table" => RunnerFailure::Worker("data_table"),
            "data_column" => RunnerFailure::Worker("data_column"),
            "data_columns" => RunnerFailure::Worker("data_columns"),
            "data_numeric" => RunnerFailure::Worker("data_numeric"),
            "data_types" => RunnerFailure::Worker("data_types"),
            "data_empty" => RunnerFailure::Worker("data_empty"),
            "data_limit" => RunnerFailure::Worker("data_limit"),
            "data_invalid" => RunnerFailure::Worker("data_invalid"),
            _ => RunnerFailure::InvalidOutput,
        }
    }
    fn read_frames<T: DeserializeOwned>(
        mut output: impl BufRead,
        tx: mpsc::SyncSender<Result<Frame<T>, RunnerFailure>>,
    ) {
        loop {
            let mut bytes = Vec::new();
            let read = (&mut output)
                .take((FRAME_BYTES + 2) as u64)
                .read_until(b'\n', &mut bytes);
            let frame = match read {
                Ok(0) => break,
                Ok(n) if n <= FRAME_BYTES + 1 && bytes.last() == Some(&b'\n') => {
                    serde_json::from_slice(&bytes).map_err(|_| RunnerFailure::InvalidOutput)
                }
                _ => Err(RunnerFailure::InvalidOutput),
            };
            let invalid = frame.is_err();
            if tx.send(frame).is_err() || invalid {
                break;
            }
        }
    }

    struct Process {
        child: Child,
        status: Option<ExitStatus>,
        stop_requested: bool,
    }
    impl Process {
        fn poll(&mut self) -> Result<bool, RunnerFailure> {
            if self.status.is_none() {
                self.status = self
                    .child
                    .try_wait()
                    .map_err(|_| RunnerFailure::Unavailable)?;
            }
            Ok(self.status.is_some())
        }
        fn stop(&mut self) -> Result<(), RunnerFailure> {
            if self.status.is_some() {
                return Ok(());
            }
            if !self.stop_requested {
                // The process established its own group in pre_exec. Kill only
                // that private group once; retries of wait never signal a
                // possibly reused process identifier.
                self.stop_requested = true;
                unsafe {
                    libc::killpg(self.child.id() as i32, libc::SIGKILL);
                }
                let _ = self.child.kill();
            }
            loop {
                match self.child.wait() {
                    Ok(status) => {
                        self.status = Some(status);
                        return Ok(());
                    }
                    Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => return Err(RunnerFailure::Unavailable),
                }
            }
        }
    }
    impl Drop for Process {
        fn drop(&mut self) {
            let _ = self.stop();
        }
    }
    fn resident(pid: u32) -> Option<u64> {
        let mut value = MaybeUninit::<libc::proc_taskinfo>::uninit();
        let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
        // SAFETY: fixed initialized output size on success, queried only
        // for the spawned process.
        unsafe {
            if libc::proc_pidinfo(
                pid as i32,
                libc::PROC_PIDTASKINFO,
                0,
                value.as_mut_ptr().cast(),
                size,
            ) != size
            {
                return None;
            }
            Some(value.assume_init().pti_resident_size)
        }
    }
    fn supervise<E, T>(
        process: &mut Process,
        rx: &mpsc::Receiver<Result<Frame<T>, RunnerFailure>>,
        timeout: Duration,
        spill: Option<&SpillAllocation>,
        heartbeat: &mut impl FnMut() -> Result<(), E>,
    ) -> Result<T, RunnerError<E>> {
        let start = Instant::now();
        let mut beat = start;
        let mut end = None;
        let mut eof = false;
        let mut missed = 0;
        loop {
            if start.elapsed() > timeout {
                return Err(RunnerFailure::Timeout.into());
            }
            if beat.elapsed() >= HEARTBEAT {
                heartbeat().map_err(RunnerError::Interrupted)?;
                host_ready()?;
                spill_ready(spill)?;
                beat = Instant::now();
            }
            if !eof {
                match rx.recv_timeout(POLL) {
                    Ok(_) if end.is_some() => return Err(RunnerFailure::InvalidOutput.into()),
                    Ok(Err(error)) => return Err(error.into()),
                    Ok(Ok(Frame::Result(frame))) => end = Some(Ok(frame.result)),
                    Ok(Ok(Frame::Error(frame))) => end = Some(Err(worker_error(&frame.error))),
                    Ok(Ok(Frame::Progress(frame))) => {
                        if frame.phase.is_empty()
                            || frame.phase.len() > 40
                            || !frame
                                .phase
                                .bytes()
                                .all(|c| c.is_ascii_lowercase() || c == b'_')
                            || frame.current > frame.total
                        {
                            return Err(RunnerFailure::InvalidOutput.into());
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => eof = true,
                    Err(mpsc::RecvTimeoutError::Timeout) => (),
                }
            } else {
                thread::sleep(POLL)
            }
            if process.poll()? {
                if !process.status.as_ref().is_some_and(ExitStatus::success) {
                    return Err(RunnerFailure::Unavailable.into());
                }
                if eof {
                    heartbeat().map_err(RunnerError::Interrupted)?;
                    host_ready()?;
                    spill_ready(spill)?;
                    return end.ok_or(RunnerFailure::InvalidOutput)?.map_err(Into::into);
                }
            } else {
                match resident(process.child.id()) {
                    Some(bytes) if bytes > MAX_RSS => return Err(RunnerFailure::Memory.into()),
                    Some(_) => missed = 0,
                    None if missed >= 4 => return Err(RunnerFailure::Unavailable.into()),
                    None => missed += 1,
                }
                if eof && end.is_none() {
                    return Err(RunnerFailure::InvalidOutput.into());
                }
            }
        }
    }
    fn run_worker<E, T: DeserializeOwned + Send + 'static>(
        mut command: Command,
        input: Vec<u8>,
        timeout: Duration,
        spill: Option<&SpillAllocation>,
        heartbeat: &mut impl FnMut() -> Result<(), E>,
    ) -> Result<T, RunnerError<E>> {
        spill_ready(spill)?;
        let mut process = Process {
            child: command.spawn().map_err(|_| RunnerFailure::Unavailable)?,
            status: None,
            stop_requested: false,
        };
        let mut stdin = process
            .child
            .stdin
            .take()
            .ok_or(RunnerFailure::Unavailable)?;
        let stdout = process
            .child
            .stdout
            .take()
            .ok_or(RunnerFailure::Unavailable)?;
        let (tx, rx) = mpsc::sync_channel(4);
        // Pipe writes and reads cannot block the supervising heartbeat.
        let writer = thread::spawn(move || stdin.write_all(&input));
        let reader = thread::spawn(move || read_frames(BufReader::new(stdout), tx));
        let result = supervise(&mut process, &rx, timeout, spill, heartbeat);
        drop(rx);
        let reaped = process.stop();
        let sent = writer.join().map_err(|_| RunnerFailure::Unavailable)?;
        reader.join().map_err(|_| RunnerFailure::Unavailable)?;
        reaped?;
        if result.is_ok() {
            sent.map_err(|_| RunnerFailure::Unavailable)?;
        }
        result
    }
    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn protocol_rejects_duplicate_unknown_and_unbounded_frames() {
            assert!(serde_json::from_str::<Frame>(
                r#"{"result":{"version":"x","rows":"1","header":true,"fields":[],"extra":3}}"#
            )
            .is_err());
            assert!(serde_json::from_str::<Frame>(
                r#"{"error":"data_invalid","error":"data_memory"}"#
            )
            .is_err());
            assert!(serde_json::from_str::<Frame>(r#"{"result":{"version":"x","rows":"1","header":true,"fields":[]},"error":"data_memory"}"#).is_err());
            let (tx, rx) = mpsc::sync_channel(1);
            let malformed = vec![b'x'; FRAME_BYTES + 2];
            read_frames::<QualityReport>(BufReader::new(&malformed[..]), tx);
            assert!(matches!(
                rx.recv().unwrap(),
                Err(RunnerFailure::InvalidOutput)
            ));
        }

        fn test_runner() -> DataRunner {
            // The ignored fixture is explicitly pointed at a signed,
            // administrator-selected DataRuntime by the QA executor.
            let path = std::env::var_os("SOULDEX_ENTERPRISE_DATA_RUNTIME")
                .expect("signed runtime required");
            let root = PathBuf::from(path).canonicalize().unwrap();
            if let Ok(digest) = std::env::var("SOULDEX_ENTERPRISE_STANDALONE_MANIFEST_SHA256") {
                DataRunner::open_standalone(&root, &digest).unwrap()
            } else {
                DataRunner::open(&root).unwrap()
            }
        }

        fn test_source(dir: &Path) -> QualitySource {
            let body = b"region,amount,note
East,2,x
West,,
North,-1,y
";
            let version = format!("{:x}", Sha256::digest(body));
            let path = dir.join(&version);
            fs::write(&path, body).unwrap();
            QualitySource {
                path,
                id: "fixture".into(),
                version,
                bytes: body.len() as u64,
                format: QualityFormat::Csv,
                identity: None,
            }
        }

        #[test]
        #[ignore = "requires administrator-approved signed SOULDEX DataRuntime"]
        fn actual_signed_worker_quality_and_literal_sandbox() {
            let runner = test_runner();
            let directory = tempfile::tempdir_in("/private/tmp").unwrap();
            let source = test_source(directory.path());
            let sentinel = directory.path().join("neighbor.txt");
            fs::write(&sentinel, b"do not read").unwrap();
            let mut calls = 0;
            let checked = runner
                .quality(&source, Duration::from_secs(30), || {
                    calls += 1;
                    Ok::<(), ()>(())
                })
                .unwrap();
            assert!(calls >= 2);
            assert_eq!(checked.rows, "3");
            assert!(checked.header);
            assert_eq!(
                checked.fields,
                vec![
                    QualityField {
                        name: "region".into(),
                        present: "3".into(),
                        missing: "0".into()
                    },
                    QualityField {
                        name: "amount".into(),
                        present: "2".into(),
                        missing: "1".into()
                    },
                    QualityField {
                        name: "note".into(),
                        present: "2".into(),
                        missing: "1".into()
                    },
                ]
            );
            let mut wrong = source.clone();
            wrong.bytes += 1;
            assert!(matches!(
                runner.quality(&wrong, Duration::from_secs(30), || Ok::<(), ()>(())),
                Err(RunnerError::Failure(RunnerFailure::SourceChanged))
            ));

            // Test the same literal-file launch profile with synthetic hostile
            // operations. All targets are in this fixture's private directory
            // or a fixture-owned loopback listener.
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let profile_dir = tempfile::tempdir_in("/private/tmp").unwrap();
            let probe = r#"import json,sys,socket,subprocess
q=json.load(sys.stdin)
ok=True
try:
    with open(q['source'],'rb') as f:
        ok=bool(f.read())
except OSError:
    ok=False
for path,mode in [(q['neighbor'],'rb'),(q['source'],'ab'),(q['new'],'wb')]:
    try:
        with open(path,mode): pass
        ok=False
    except OSError: pass
try:
    s=socket.create_connection(('127.0.0.1',q['port']),timeout=1)
    s.close()
    ok=False
except OSError: pass
try:
    subprocess.run(['/usr/bin/true'],check=False)
    ok=False
except OSError: pass
print(json.dumps({'result':{'version':q['version'],'rows':'1','header':True,'fields':[{'name':'denied','present':'1','missing':'0'}]}} if ok else {'error':'data_invalid'}),flush=True)
"#;
            let command = runner
                .command(
                    &profile_dir.path().join("probe.sb"),
                    &[source.path.as_path()],
                    probe,
                    None,
                    Duration::from_secs(10),
                )
                .unwrap();
            let output: QualityReport=run_worker(command,serde_json::to_vec(&serde_json::json!({"source":source.path,"neighbor":sentinel,
                "new":directory.path().join("write.txt"),"port":listener.local_addr().unwrap().port(),"version":source.version})).unwrap(),
                Duration::from_secs(10),None,&mut ||Ok::<(),()>(())).unwrap();
            output.validate(&source.version).unwrap();
            assert_eq!(output.fields[0].name, "denied");
            assert!(!directory.path().join("write.txt").exists());

            // A blocking child is promptly interrupted by the real supervision
            // loop on a failed authorization heartbeat, and reaped.
            let command = runner
                .command(
                    &profile_dir.path().join("cancel.sb"),
                    &[source.path.as_path()],
                    "import time; time.sleep(10)",
                    None,
                    Duration::from_secs(15),
                )
                .unwrap();
            let start = Instant::now();
            let out = run_worker::<_, QualityReport>(
                command,
                Vec::new(),
                Duration::from_secs(15),
                None,
                &mut || Err::<(), _>("lease_revoked"),
            );
            assert!(matches!(
                out,
                Err(RunnerError::Interrupted("lease_revoked"))
            ));
            assert!(start.elapsed() < Duration::from_secs(3));
        }

        #[test]
        #[ignore = "requires signed SOULDEX DataRuntime and actual PDF sandbox"]
        fn actual_signed_pdf_worker_literal_source_only() {
            let runner=test_runner();
            assert!(runner.pdf_runtime_sha256().is_some());
            let directory=tempfile::tempdir_in("/private/tmp").unwrap();
            let source=test_source(directory.path());
            let neighbor=directory.path().join("neighbor.txt");
            fs::write(&neighbor,b"private").unwrap();
            let listener=std::net::TcpListener::bind(("127.0.0.1",0)).unwrap();
            let probe=r#"import json,sys,socket,subprocess
sys.path.extend(sys.argv[1:])
from pypdf import PdfReader
q=json.load(sys.stdin)
with open(q['source'],'rb') as source: ok=bool(source.read())
for path,mode in [(q['neighbor'],'rb'),(q['csv_package'],'rb'),(q['source'],'ab'),(q['new'],'wb')]:
    try:
        with open(path,mode): pass
        ok=False
    except OSError: pass
try:
    socket.create_connection(('127.0.0.1',q['port']),timeout=1).close()
    ok=False
except OSError: pass
try:
    subprocess.run(['/usr/bin/true'],check=False)
    ok=False
except OSError: pass
print(json.dumps({'result':{'version':q['version'],'rows':'1','header':True,'fields':[{'name':'denied','present':'1','missing':'0'}]}} if ok else {'error':'data_invalid'}),flush=True)
"#;
            let command=runner.command_mode(&directory.path().join("pdf-probe.sb"),&[source.path.as_path()],probe,None,
                Duration::from_secs(10),true).unwrap();
            let created=directory.path().join("created.txt");
            let request=serde_json::json!({"source":source.path,"neighbor":neighbor,"csv_package":runner.extension,
                "new":created,"port":listener.local_addr().unwrap().port(),"version":source.version});
            let output:QualityReport=run_worker(command,serde_json::to_vec(&request).unwrap(),
                Duration::from_secs(10),None,&mut ||Ok::<(),()>(())).unwrap();
            output.validate(&source.version).unwrap();
            assert!(!created.exists());
        }

        #[test]
        #[ignore = "requires signed SOULDEX DataRuntime and actual two-file sandbox"]
        fn actual_signed_record_worker_two_literal_sources_only() {
            let runner = test_runner();
            let directory = tempfile::tempdir_in("/private/tmp").unwrap();
            let primary = test_source(directory.path());
            let comparison = directory.path().join("comparison.csv");
            let neighbor = directory.path().join("neighbor.csv");
            fs::write(&comparison, b"comparison bytes").unwrap();
            fs::write(&neighbor, b"private neighbor").unwrap();
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let probe = r#"import json,sys,socket,subprocess
q=json.load(sys.stdin)
ok=True
for path in q['sources']:
    try:
        with open(path,'rb') as source: ok=ok and bool(source.read())
    except OSError: ok=False
for path,mode in [(q['neighbor'],'rb'),(q['sources'][0],'ab'),(q['sources'][1],'ab'),(q['new'],'wb')]:
    try:
        with open(path,mode): pass
        ok=False
    except OSError: pass
try:
    s=socket.create_connection(('127.0.0.1',q['port']),timeout=1); s.close(); ok=False
except OSError: pass
try:
    subprocess.run(['/usr/bin/true'],check=False); ok=False
except OSError: pass
print(json.dumps({'result':{'version':q['version'],'rows':'1','header':True,'fields':[{'name':'isolated','present':'1','missing':'0'}]}} if ok else {'error':'data_invalid'}),flush=True)
"#;
            let command = runner.command(&directory.path().join("two-source.sb"), &[primary.path.as_path(), comparison.as_path()], probe, None, Duration::from_secs(10)).unwrap();
            let input = serde_json::to_vec(&serde_json::json!({"sources":[primary.path,comparison],"neighbor":neighbor,
                "new":directory.path().join("write.txt"),"port":listener.local_addr().unwrap().port(),"version":primary.version})).unwrap();
            let result: QualityReport = run_worker(command, input, Duration::from_secs(10), None, &mut || Ok::<(),()>(())).unwrap();
            result.validate(&primary.version).unwrap();
            assert_eq!(result.fields[0].name, "isolated");
            assert!(!directory.path().join("write.txt").exists());
        }

        #[test]
        #[ignore = "requires signed SOULDEX DataRuntime and actual 20 GiB spill reserve"]
        fn actual_signed_worker_spill_sandbox_and_inherited_lock() {
            use crate::{
                auth::Scope,
                spill::{SpillConfig, SpillPool},
            };
            use std::os::unix::fs::DirBuilderExt;

            let runner = test_runner();
            assert_ne!(
                runner.finance_runtime_sha256(),
                runner.finance_spill_runtime_sha256()
            );
            let directory = tempfile::tempdir_in("/private/tmp").unwrap();
            let source = test_source(directory.path());
            let neighbor = directory.path().join("neighbor");
            fs::write(&neighbor, b"do not read or write").unwrap();
            let spill_root = directory.path().join("spill");
            fs::DirBuilder::new()
                .mode(0o700)
                .create(&spill_root)
                .unwrap();
            let pool = SpillPool::open(
                SpillConfig {
                    root: spill_root.clone(),
                    max_job_bytes: 8 * 1024 * 1024,
                },
                &"a".repeat(64),
            )
            .unwrap();
            let allocation = pool
                .allocate(
                    &Scope::new("tenant", "actor", "workspace").unwrap(),
                    "job",
                    1,
                )
                .unwrap();
            let scratch = allocation.path().to_owned();
            let leaf = scratch.parent().unwrap().to_owned();
            let ledger = spill_root.join(".souldex-enterprise-spill.sqlite");
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();

            let probe = r#"import json,sys,os,stat,socket,subprocess,resource
q=json.load(sys.stdin)
ok=True
fd=q['fd']
try:
    lock=os.fstat(fd)
    leaf=os.stat(q['leaf'])
    ok=stat.S_ISDIR(lock.st_mode) and (lock.st_dev,lock.st_ino)==(leaf.st_dev,leaf.st_ino)
    ok=ok and resource.getrlimit(resource.RLIMIT_FSIZE)==(q['limit'],q['limit'])
    with open(os.path.join(q['scratch'],'allowed'),'wb') as out: out.write(b'private spill')
    with open(os.path.join(q['scratch'],'allowed'),'rb') as inp: ok=ok and inp.read()==b'private spill'
    inside=os.open('scratch/relative',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=fd)
    try: os.write(inside,b'relative spill')
    finally: os.close(inside)
except OSError:
    ok=False

def denied(operation):
    global ok
    try:
        opened=operation()
        if isinstance(opened,int): os.close(opened)
        ok=False
    except OSError: pass

for path in [q['neighbor'],q['ledger']]:
    denied(lambda: os.open(path,os.O_RDONLY))
    denied(lambda: os.open(path,os.O_WRONLY))
denied(lambda: os.open(q['source'],os.O_WRONLY))
denied(lambda: os.open(q['outside'],os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600))
denied(lambda: os.listdir(q['root']))
denied(lambda: os.open('../.souldex-enterprise-spill.sqlite',os.O_RDONLY,dir_fd=fd))
denied(lambda: os.open('../.souldex-enterprise-spill.sqlite',os.O_WRONLY,dir_fd=fd))
denied(lambda: os.open('../blocked',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=fd))
denied(lambda: os.open('blocked',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=fd))
def list_root():
    root=os.open('..',os.O_RDONLY|os.O_DIRECTORY,dir_fd=fd)
    try: return os.listdir(root)
    finally: os.close(root)
denied(list_root)
try:
    connection=socket.create_connection(('127.0.0.1',q['port']),timeout=1)
    connection.close()
    ok=False
except OSError: pass
try:
    subprocess.run(['/usr/bin/true'],check=False)
    ok=False
except OSError: pass
print(json.dumps({'result':{'version':q['version'],'rows':'1','header':True,'fields':[{'name':'spill_isolated','present':'1','missing':'0'}]}} if ok else {'error':'data_invalid'}),flush=True)
"#;
            let command = runner
                .command(
                    &directory.path().join("spill-probe.sb"),
                    &[source.path.as_path()],
                    probe,
                    Some(&allocation),
                    Duration::from_secs(10),
                )
                .unwrap();
            let input = serde_json::to_vec(&serde_json::json!({
                "source":source.path,"neighbor":neighbor,"root":spill_root,"ledger":ledger,
                "outside":directory.path().join("outside"),"leaf":leaf,"scratch":scratch,
                "fd":allocation.inherited_lock_fd(),"limit":allocation.max_bytes(),
                "port":listener.local_addr().unwrap().port(),"version":source.version,
            }))
            .unwrap();
            let result: QualityReport = run_worker(
                command,
                input,
                Duration::from_secs(10),
                Some(&allocation),
                &mut || Ok::<(), ()>(()),
            )
            .unwrap();
            result.validate(&source.version).unwrap();
            assert_eq!(result.fields[0].name, "spill_isolated");
            assert_eq!(fs::read(scratch.join("allowed")).unwrap(), b"private spill");
            assert_eq!(
                fs::read(scratch.join("relative")).unwrap(),
                b"relative spill"
            );
            assert_eq!(fs::read(neighbor).unwrap(), b"do not read or write");
            assert!(!directory.path().join("outside").exists());
            assert!(!leaf.join("blocked").exists());
            assert!(!spill_root.join("blocked").exists());
            let usage = allocation.finish().unwrap();
            assert!(usage.peak_logical_bytes >= 27);
            assert!(!scratch.exists());
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::DataRunner;
