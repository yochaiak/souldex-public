//! Offline, single-job worker. Only the fixed local Python environment,
//! selected sources and two broker-owned directories are visible to it.
use super::*;
use crate::studio::capabilities::hardware;
use std::{
    ffi::CString,
    io::{self, BufRead, BufReader, Read, Write},
    mem::MaybeUninit,
    os::{
        fd::AsRawFd,
        unix::{ffi::OsStrExt, process::CommandExt},
    },
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};

#[path = "data_citation.rs"]
pub(super) mod citation;
#[path = "data_rules.rs"]
pub(super) mod rules;

const MIB: u64 = 1 << 20;
const GIB: u64 = 1 << 30;
const INTERNAL_RESERVE: u64 = 20 * GIB;
const DEFAULT_QUOTA: u64 = 2 * GIB;
const INDEX_QUOTA: u64 = 4 * GIB;

pub(super) fn workspace_limits(internal: bool, large: bool) -> Value {
    let quota = if large { INDEX_QUOTA } else { DEFAULT_QUOTA };
    json!({
        "indexWorkspace":large,
        "quotaBytes":internal.then_some(quota),
        "reserveBytes":if internal { INTERNAL_RESERVE } else { GIB },
    })
}


// If the GUI exits during a long import, stop its worker even while Python
// is between IPC messages. Atomic staging is reaped on the next invocation.
const WATCH_PARENT: &str = r#"import os,threading,time
def _watch():
    parent=os.getppid()
    while parent>1 and os.getppid()==parent:
        time.sleep(1)
    os._exit(1)
threading.Thread(target=_watch,daemon=True).start()
"#;
const BOOT:&str="import sys,runpy; sys.path.extend(sys.argv[1:]); runpy.run_module('data_worker',run_name='__main__')";
const STREAM_BOOT: &str =
    "import sys; sys.path.extend(sys.argv[1:]); import data_worker; data_worker.main(framed=True)";
const PROBE:&str="import sys; sys.path.extend(sys.argv[1:]); import duckdb, data_worker; assert duckdb.connect(config={'threads':'1','enable_external_access':'false'}).execute('SELECT 1').fetchone()==(1,)";
const PROFILE: &str = r#"(version 1)
(deny default)
(allow file-read* (literal "/") (subpath "/usr/lib") (subpath "/System/Library")
    (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
    (subpath "/opt/homebrew/Cellar/python@3.11")
    (regex #"^/opt/homebrew/Cellar/[^/]+/[^/]+/lib/"))
(allow sysctl-read)
(allow process-info* (target self))
(allow file-read-metadata (subpath "/opt/homebrew"))
(allow file-read* (regex #"^/opt/homebrew/Cellar/tesseract/[^/]+/share/tessdata/eng[.]traineddata$"))
"#;

fn literal(path: &Path) -> Result<String> {
    let raw = path
        .to_str()
        .filter(|v| !v.chars().any(char::is_control))
        .ok_or(INVALID)?;
    serde_json::to_string(raw).map_err(|_| INVALID)
}
fn launch(
    profile: &Path,
    roots: &[PathBuf],
    work: Option<(&Path, &Path)>,
    port: Option<u16>,
    code: &str,
) -> Result<Command> {
    let exe = crate::data_python::interpreter().ok_or(UNAVAILABLE)?;
    if !exe.starts_with("/opt/homebrew/Cellar/python@3.11") {
        return Err(UNAVAILABLE);
    }
    let libs = crate::studio::runtime_assets::data().map_err(|_| UNAVAILABLE)?;
    let mut policy = format!(
        "{}(allow process-exec (literal {}))\n",
        PROFILE,
        literal(&exe)?
    );
    for lib in &libs {
        if lib.canonicalize().as_ref().ok() != Some(lib) {
            return Err(UNAVAILABLE);
        }
        policy += &format!("(allow file-read* (subpath {}))\n", literal(lib)?);
    }
    if port.is_none() {
        if let Some(hebrew) = crate::studio::runtime_assets::hebrew().map_err(|_| UNAVAILABLE)? {
            policy += &format!("(allow file-read* (literal {}))\n", literal(&hebrew)?);
        }
    }
    if let Some(port) = port {
        if port == 0 {
            return Err(INVALID);
        }
        policy += &format!(r#"(allow network-outbound (remote ip "localhost:{port}"))"#);
        policy.push('\n');
    }
    // SQLite checks ancestor identity on open. Permit stat on these
    // particular directories, without granting enumeration or sibling reads.
    let mut ancestors = HashSet::new();
    for root in roots
        .iter()
        .map(PathBuf::as_path)
        .chain(work.into_iter().flat_map(|(a, b)| [a, b]))
    {
        for part in root.ancestors().skip(1) {
            if ancestors.insert(part) {
                policy += &format!("(allow file-read-metadata (literal {}))\n", literal(part)?);
            }
        }
    }
    for root in roots {
        let access = if metadata(root)?.is_dir() {
            // A scheduled literal grant must never widen to a directory.
            if work.is_none() && code == BOOT { return Err(CHANGED); }
            "subpath"
        } else {
            "literal"
        };
        policy += &format!("(allow file-read* ({} {}))\n", access, literal(root)?);
        // SQLite checks for sidecars even on a read-only source. The broker
        // rejects live journals before launch and after the process returns.
        if access == "literal" {
            for suffix in ["-wal", "-journal", "-shm", ".wal"] {
                let mut side = root.as_os_str().to_owned();
                side.push(suffix);
                policy += &format!(
                    "(allow file-read-metadata (literal {}))\n",
                    literal(Path::new(&side))?
                );
            }
        }
    }
    if let Some((cache, scratch)) = work {
        for dir in [cache, scratch] {
            policy += &format!(
                "(allow file-read* file-write* (subpath {}))\n",
                literal(dir)?
            );
        }
    }
    // An inherited argument list must not disclose the selected file paths.
    OpenOptions::new()
        .create_new(true)
        .mode(0o600)
        .write(true)
        .open(profile)
        .and_then(|mut f| f.write_all(policy.as_bytes()))
        .map_err(|_| DISK)?;
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.arg("-f")
        .arg(profile)
        .arg(&exe)
        .args(["-IBSu", "-c"])
        .arg(format!("{WATCH_PARENT}{code}"))
        .args(&libs)
        .env_clear()
        .current_dir("/")
        .env("HOME", "/nonexistent")
        .env("LANG", "en_US.UTF-8")
        .env(
            "TMPDIR",
            work.map(|(_, s)| s).unwrap_or(Path::new("/nonexistent")),
        )
        .env("OPENBLAS_NUM_THREADS", "1")
        .env("VECLIB_MAXIMUM_THREADS", "1")
        .env("OMP_NUM_THREADS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

pub(crate) fn available() -> bool {
    let Ok(dir) = tree::Scratch::new(Path::new("/private/tmp")) else {
        return false;
    };
    let Ok(mut cmd) = launch(&dir.0.join("worker.sb"), &[], None, None, PROBE) else {
        return false;
    };
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Err(_) => break,
            _ => std::thread::sleep(Duration::from_millis(15)),
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

pub(super) fn free(path: &Path) -> Result<u64> {
    let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| DISK)?;
    let mut stats = MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: valid local path, read the complete record only on success.
    let s = unsafe {
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return Err(DISK);
        }
        stats.assume_init()
    };
    Ok((s.f_bavail as u64).saturating_mul(s.f_frsize as u64))
}
fn usage(root: &Path, depth: u8) -> Result<u64> {
    if depth > 16 {
        return Err(DISK);
    }
    let mut bytes = 0_u64;
    for entry in fs::read_dir(root).map_err(|_| DISK)? {
        let e = entry.map_err(|_| DISK)?;
        let meta = match e.metadata() {
            Ok(meta) => meta,
            // DuckDB and Parquet staging may retire a temporary file while
            // its parent directory is being measured.
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err(DISK),
        };
        let n = if meta.is_dir() {
            usage(&e.path(), depth + 1)?
        } else if meta.is_file() {
            meta.len()
        } else {
            return Err(DISK);
        };
        bytes = bytes.saturating_add(n);
    }
    Ok(bytes)
}
fn resident(pid: u32) -> Option<u64> {
    let mut data = MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: query the spawned worker, never other applications.
    unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            data.as_mut_ptr().cast(),
            size,
        ) != size
        {
            return None;
        }
        Some(data.assume_init().pti_resident_size)
    }
}

struct Budget {
    started: Instant,
    timeout: Duration,
    threads: u64,
    constrained: bool,
    warning: bool,
    memory: u64,
    watchdog: u64,
    batch: u64,
    spill: u64,
    max_file_size: u64,
    internal: bool,
    quota: u64,
    inactive: u64,
    tracked: Vec<PathBuf>,
}

#[derive(Clone, Copy)]
pub(super) struct AppliedBudget {
    pub(super) threads: u64,
    pub(super) batch: u64,
    pub(super) constrained: bool,
    pub(super) watchdog: u64,
}

impl AppliedBudget {
    pub(super) fn combined(self, other: Self) -> Self {
        Self {
            threads: self.threads.min(other.threads),
            batch: self.batch.min(other.batch),
            constrained: self.constrained || other.constrained,
            watchdog: self.watchdog.min(other.watchdog),
        }
    }

    pub(super) fn receipt(self) -> Value {
        json!({
            "threads":self.threads, "batch":self.batch, "constrained":self.constrained,
            "rssWatchdogBytes":self.watchdog
        })
    }
}

impl Budget {
    fn applied(&self) -> AppliedBudget {
        AppliedBudget {
            threads: self.threads,
            batch: self.batch,
            constrained: self.constrained,
            watchdog: self.watchdog,
        }
    }

    fn index_base(&self) -> u64 {
        (self.memory / 4).clamp(192 * MIB, 512 * MIB)
    }

    fn index_budget(&self, peaks: [u64; 2]) -> u64 {
        let base = self.index_base();
        // ru_maxrss includes interpreter and manifest setup. Two short,
        // committed warning passes may earn one small margin over that
        // observed cost. Leave at least half the worker budget as headroom
        // on a probe. A single large document can still trip the watchdog.
        let cap = (self.memory / 2).min(384 * MIB);
        let eligible = base..=cap.saturating_sub(32 * MIB);
        if !self.warning || !peaks.iter().all(|p| eligible.contains(p)) {
            return base;
        }
        peaks[0].max(peaks[1]) + 32 * MIB
    }

    fn resume_cache(&mut self, current: u64, free_bytes: u64) {
        // RLIMIT_FSIZE caps the final file offset. Existing bytes already
        // count against the quota, so an index larger than the remaining
        // growth allowance must still be able to receive a small update.
        let reserve = if self.internal { INTERNAL_RESERVE } else { GIB };
        self.max_file_size = self.spill.saturating_add(current)
            .min(free_bytes.saturating_sub(reserve));
    }

    fn over_quota(&self) -> Result<bool> {
        if !self.internal {
            return Ok(false);
        }
        let mut total = self.inactive;
        for dir in &self.tracked {
            total = total.saturating_add(usage(dir, 0)?);
        }
        Ok(total > self.quota)
    }
}

fn budget(q: &Value, hw: &Value, internal: bool, free_bytes: u64, used: u64) -> Result<Budget> {
    workspace_budget(q, hw, internal, free_bytes, used, false)
}

fn workspace_budget(
    q: &Value,
    hw: &Value,
    internal: bool,
    free_bytes: u64,
    used: u64,
    large: bool,
) -> Result<Budget> {
    let quota = if large && internal { INDEX_QUOTA } else { DEFAULT_QUOTA };
    if hw["memoryPressure"] == "critical" {
        return Err("data_memory");
    }
    let pressure = hw["memoryPressure"] == "warning";
    let mem = hw["memoryBytes"].as_u64().unwrap_or(8 * GIB);
    let cores = hw["performanceCores"]
        .as_u64()
        .or_else(|| hw["physicalCores"].as_u64())
        .unwrap_or(2);
    let cap = if pressure { 1 } else { (cores / 2).clamp(1, 4) };
    let threads = q["threads"].as_u64().unwrap_or(4).clamp(1, cap);
    let memory = (mem / if pressure { 32 } else { 10 }).clamp(256 * MIB, 2 * GIB);
    let batch = q["batch"]
        .as_u64()
        .unwrap_or(32768)
        .clamp(8192, if pressure { 8192 } else { 65536 });
    let reserve = if internal { INTERNAL_RESERVE } else { GIB };
    let mut spill = free_bytes.saturating_sub(reserve);
    if internal {
        spill = spill.min(quota.saturating_sub(used))
    }
    if spill < 8 * MIB {
        return Err(DISK);
    }
    Ok(Budget {
        started: Instant::now(),
        timeout: Duration::from_secs(8 * 3600),
        threads,
        warning: pressure,
        constrained: pressure
            || q["threads"].as_u64().is_some_and(|n| n > threads)
            || q["batch"].as_u64().is_some_and(|n| n > batch),
        memory,
        watchdog: memory * 3 / 2,
        batch,
        spill,
        max_file_size: spill,
        internal,
        quota,
        inactive: used,
        tracked: Vec::new(),
    })
}

fn read_output(mut out: impl BufRead, tx: mpsc::SyncSender<Value>) -> Result<()> {
    loop {
        let mut bytes = Vec::new();
        if (&mut out)
            .take(512 * 1024)
            .read_until(b'\n', &mut bytes)
            .map_err(|_| UNAVAILABLE)?
            == 0
        {
            return Ok(());
        }
        if bytes.last() != Some(&b'\n') {
            return Err(LIMIT);
        }
        let msg: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        tx.send(msg).map_err(|_| CANCELLED)?;
    }
}
fn error(code: &str) -> &'static str {
    [
        "data_archive_limit",
        "data_date",
        "data_duplicate_field",
        "data_encoding",
        "data_locked",
        "data_nested_table",
        "data_no_text",
        "data_record",
        "data_unsafe_xml",
        "data_connection",
        "data_credentials",
        "data_readonly",
        "data_keychain",
        "data_changed",
        "data_column",
        "data_columns",
        "data_currency",
        "data_disk",
        "data_duplicate_join",
        "data_empty",
        "data_expression",
        "data_filename",
        "data_filter",
        "data_formats",
        "data_invalid",
        "data_join",
        "data_limit",
        "data_memory",
        "data_metric",
        "data_numeric",
        "data_plan",
        "data_query",
        "data_record_limit",
        "data_rule_format",
        "data_coverage",
        "data_schema",
        "data_sort",
        "data_sql",
        "data_sql_function",
        "data_sql_column",
        "data_sql_type",
        "data_sql_complex",
        "data_program",
        "data_program_result",
        "data_program_limit",
        "data_program_stream",
        "data_statistics",
        "data_table",
        "data_types",
        "data_unavailable",
        "data_unsupported",
    ]
    .into_iter()
    .find(|v| *v == code)
    .unwrap_or(INVALID)
}

fn execute(
    mut command: Command,
    bytes: Vec<u8>,
    manifest: Option<Vec<Value>>,
    root: &Path,
    limits: &Budget,
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
) -> Reply {
    let cap = limits.max_file_size;
    // SAFETY: only async-signal-safe syscalls after fork.
    unsafe {
        command.pre_exec(move || {
            for (key, max) in [
                (libc::RLIMIT_CORE, 0),
                (libc::RLIMIT_NOFILE, 512),
                (libc::RLIMIT_CPU, 12 * 3600),
                (libc::RLIMIT_FSIZE, cap),
            ] {
                let lim = libc::rlimit {
                    rlim_cur: max,
                    rlim_max: max,
                };
                if libc::setrlimit(key, &lim) != 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let mut input = child.stdin.take().ok_or(UNAVAILABLE)?;
    let output = child.stdout.take().ok_or(UNAVAILABLE)?;
    let (tx, rx) = mpsc::sync_channel(16);
    // A large catalog is needed only for a cache miss. Keep all pipe
    // writes off the supervisor so it can still cancel a stalled reader.
    let framed = manifest.is_some();
    let (request, ready) = mpsc::channel::<bool>();
    let mut request = framed.then_some(request);
    let writer = std::thread::spawn(move || -> io::Result<()> {
        input.write_all(&bytes)?;
        if let Some(files) = manifest {
            if let Ok(names_only) = ready.recv() {
                let mut frame = Vec::new();
                for chunk in files.chunks(SCAN_BATCH) {
                    frame.clear();
                    if names_only {
                        let names: Vec<_> = chunk.iter().map(|f| &f["name"]).collect();
                        serde_json::to_writer(&mut frame, &names)?;
                    } else {
                        serde_json::to_writer(&mut frame, chunk)?;
                    }
                    frame.push(b'\n');
                    input.write_all(&frame)?;
                }
            }
        }
        Ok(())
    });
    let reader = std::thread::spawn(move || read_output(BufReader::new(output), tx));
    let result = (|| {
        let mut end: Option<Reply> = None;
        let start = limits.started;
        let mut last = Instant::now();
        let mut missed = 0;
        let mut eof = false;
        loop {
            check(cancelled)?;
            match rx.recv_timeout(Duration::from_millis(70)) {
                Ok(_) if end.is_some() => return Err(INVALID),
                Ok(row) if row["requestManifest"] == true => {
                    if !row["namesOnly"].is_boolean() || row.as_object().map(|r| r.len()) != Some(2)
                    {
                        return Err(INVALID);
                    }
                    request
                        .take()
                        .ok_or(INVALID)?
                        .send(row["namesOnly"] == true)
                        .map_err(|_| UNAVAILABLE)?;
                }
                Ok(mut row) if row["result"].is_object() => {
                    let mut answer = row["result"].take();
                    if framed {
                        let sent = request.take().is_none();
                        if !sent && answer["cached"] != true {
                            return Err(INVALID);
                        }
                        answer["manifestRead"] = json!(sent);
                    }
                    end = Some(Ok(answer));
                }
                Ok(row) if row["error"].is_string() => {
                    request.take();
                    end = Some(Err(error(row["error"].as_str().unwrap())))
                }
                Ok(row) => {
                    let phase = row["phase"]
                        .as_str()
                        .filter(|p| {
                            p.len() <= 40 && p.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
                        })
                        .ok_or(INVALID)?;
                    notify(
                        events,
                        phase,
                        row["current"].as_u64().ok_or(INVALID)?,
                        row["total"].as_u64().ok_or(INVALID)?,
                    );
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => eof = true,
                Err(mpsc::RecvTimeoutError::Timeout) => (),
            }
            if let Some(status) = child.try_wait().map_err(|_| UNAVAILABLE)? {
                if !status.success() {
                    return Err(UNAVAILABLE);
                }
                if eof {
                    return end.ok_or(UNAVAILABLE)?;
                }
                continue;
            }
            if eof {
                // The reader may have rejected a malformed frame while
                // the worker is still waiting for its manifest on stdin.
                if end.is_none() {
                    return Err(INVALID);
                }
                std::thread::sleep(Duration::from_millis(10))
            }
            match resident(child.id()) {
                Some(n) if n > limits.watchdog => return Err("data_memory"),
                Some(_) => missed = 0,
                None if missed > 4 => return Err(UNAVAILABLE),
                None => missed += 1,
            }
            if start.elapsed() > limits.timeout {
                return Err("data_timeout");
            }
            if last.elapsed() > Duration::from_millis(400) {
                last = Instant::now();
                if hardware()["memoryPressure"] == "critical" {
                    return Err("data_memory");
                }
                if free(root)? < if limits.internal { INTERNAL_RESERVE } else { GIB }
                    || limits.over_quota()?
                {
                    return Err(DISK);
                }
            }
        }
    })();
    drop(rx);
    drop(request);
    if result.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    let read = reader.join().map_err(|_| UNAVAILABLE)?;
    let sent = writer.join().map_err(|_| UNAVAILABLE)?;
    if result.is_ok() {
        read?;
        sent.map_err(|_| UNAVAILABLE)?;
    }
    result
}

// The fixed connector alone has access to a user-authorized loopback
// endpoint. No selected files, shell, general network or shared cache.
pub(super) fn run_connector(
    port: u16,
    scratch: &Path,
    bytes: Vec<u8>,
    cancelled: &AtomicBool,
) -> Reply {
    let policy = tree::Scratch::new(Path::new("/private/tmp"))?;
    let command=launch(&policy.0.join("connector.sb"),&[],Some((scratch,scratch)),Some(port),
        "import sys,runpy; sys.path.extend(sys.argv[1:]); runpy.run_module('data_database',run_name='__main__')")?;
    // A probe is in /private/tmp. An active query stages its database
    // snapshot under the same disk quota as the main offline worker.
    let root = scratch
        .parent()
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n == "datasets" || n.starts_with(".souldex-data-"))
        })
        .unwrap_or(scratch);
    let internal = metadata(&storage()?)?.dev() == metadata(root)?.dev();
    let used = if internal { usage(root, 0)? } else { 0 };
    let mut limits = budget(&Value::Null, &hardware(), internal, free(root)?, used)?;
    if internal {
        limits.inactive = used.saturating_sub(usage(scratch, 0)?);
        limits.tracked.push(scratch.to_owned());
    }
    let result = execute(command, bytes, None, root, &limits, cancelled, &None)?;
    if limits.over_quota()? {
        return Err(DISK);
    }
    Ok(result)
}

// A working location may be a removable volume, and names alone are never
// authority to delete or reuse its contents. The local journal binds each
// allocation to the creating Studio directory, volume and directory identity.
struct Allocation {
    scope: String,
    root: PathBuf,
    area_stamp: String,
    leaf: String,
    stamp: String,
    owner: String,
    tag: String,
    version: String,
    device: u64,
}
impl Allocation {
    fn path(&self) -> PathBuf {
        self.root.join(&self.leaf)
    }

    fn verify(&self) -> Result<()> {
        key(&json!(self
            .leaf
            .strip_prefix(".souldex-allocation-")
            .ok_or(INVALID)?))?;
        let root = private_directory(&self.root)?;
        let dir = private_directory(&self.path())?;
        if identity(&root) != self.area_stamp
            || identity(&dir) != self.stamp
            || root.dev() != self.device
            || dir.dev() != self.device
        {
            return Err(CHANGED);
        }
        Ok(())
    }

    fn create(
        home: &Path,
        db: &Connection,
        root: &Path,
        owner: &str,
        tag: &str,
        version: &str,
    ) -> Result<Self> {
        let meta = private_directory(root)?;
        let area_stamp = identity(&meta);
        area(home, db, root, &area_stamp)?;
        let leaf = format!(".souldex-allocation-{}", token());
        let path = root.join(&leaf);
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| DISK)?;
        let record = Self {
            scope: scope(home)?,
            root: root.into(),
            area_stamp,
            leaf,
            stamp: identity(&private_directory(&path)?),
            owner: owner.into(),
            tag: tag.into(),
            version: version.into(),
            device: meta.dev(),
        };
        record.verify()?;
        db.execute(
            "INSERT INTO data_allocations(scope,root,device,leaf,stamp,owner,tag,version,accessed)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,unixepoch())",
            params![
                record.scope,
                root.to_str().ok_or(INVALID)?,
                record.device,
                record.leaf,
                record.stamp,
                owner,
                tag,
                version
            ],
        )
        .map_err(|_| DISK)?;
        Ok(record)
    }

    fn remove(&self, db: &Connection) -> Result<()> {
        self.verify()?;
        fs::remove_dir_all(self.path()).map_err(|_| DISK)?;
        db.execute(
            "DELETE FROM data_allocations WHERE scope=?1 AND root=?2 AND leaf=?3 AND stamp=?4",
            params![self.scope, self.root.to_str(), self.leaf, self.stamp],
        )
        .map_err(|_| DISK)?;
        Ok(())
    }
}

fn allocations(home: &Path, db: &Connection) -> Result<Vec<Allocation>> {
    let mut stmt = db
        .prepare(
            "SELECT a.scope,a.root,r.stamp,a.leaf,a.stamp,a.owner,a.tag,a.version,a.device
        FROM data_allocations a JOIN data_areas r USING(scope,root)
        WHERE a.scope=?1 ORDER BY a.accessed ASC,a.rowid ASC",
        )
        .map_err(|_| DISK)?;
    let rows = stmt
        .query_map([scope(home)?], |r| {
            Ok(Allocation {
                scope: r.get(0)?,
                root: PathBuf::from(r.get::<_, String>(1)?),
                area_stamp: r.get(2)?,
                leaf: r.get(3)?,
                stamp: r.get(4)?,
                owner: r.get(5)?,
                tag: r.get(6)?,
                version: r.get(7)?,
                device: r.get(8)?,
            })
        })
        .map_err(|_| DISK)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_| DISK)
}

// A cut-off worker may still hold the home lock when the user removes a
// dataset. Dispose of its revoked cache as soon as the process has stopped.
struct ReapRevoked<'a>(&'a Allocation, &'a Connection);
impl Drop for ReapRevoked<'_> {
    fn drop(&mut self) {
        let record = self.0;
        if self.1.query_row(
            "SELECT 1 FROM data_allocations WHERE scope=?1 AND root=?2 AND leaf=?3 AND stamp=?4 AND tag=''",
            params![record.scope,record.root.to_str(),record.leaf,record.stamp],|_|Ok(()),
        ).is_ok(){
            let _=record.remove(self.1);
        }
    }
}

struct JobDir<'a>(PathBuf, Allocation, &'a Connection);
impl Drop for JobDir<'_> {
    fn drop(&mut self) {
        let _ = self.1.remove(self.2);
    }
}

pub(super) fn lock(path: &Path) -> Result<fs::File> {
    let handle = tree::dir(path)?;
    // SAFETY: the live directory descriptor anchors this cross-process lock.
    if unsafe { libc::flock(handle.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(BUSY);
    }
    Ok(handle)
}

pub(super) fn revoke(home: &Path, db: &Connection, owner: &str) -> Result<()> {
    // Persist invalidation before trying the lock. Disconnected and busy
    // allocations remain marked as disposable until recovery can verify them.
    db.execute(
        "UPDATE data_allocations SET tag='' WHERE scope=?1 AND owner=?2",
        params![scope(home)?, owner],
    )
    .map_err(|_| DISK)?;
    let _guard = lock(home)?;
    for record in allocations(home, db)? {
        if record.owner == owner && record.tag.is_empty() {
            let _ = record.remove(db);
        }
    }
    Ok(())
}

// The home lock serializes cleanup and quota accounting across working
// locations. Reuse unchanged partitions for new versions unless space is tight.
fn recover(
    home: &Path,
    db: &Connection,
    root: &Path,
    owner: &str,
    tag: &str,
    version: &str,
    cancelled: &AtomicBool,
) -> Result<(Allocation, u64)> {
    let device = metadata(root)?.dev();
    let internal = metadata(home)?.dev() == device;
    let large = index_workspace(home, db, root)?;
    let mut active = None;
    let mut older = Vec::new();
    let mut used = 0_u64;
    for record in allocations(home, db)? {
        check(cancelled)?;
        if record.tag.is_empty() {
            let _ = record.remove(db);
            continue;
        }
        if record.root != root && (!internal || record.device != device) {
            continue;
        }
        if record.verify().is_err() {
            continue;
        }
        // All explicitly chosen large workspaces share a separate ceiling.
        // Never evict them while rotating ordinary disposable caches.
        if internal && index_workspace(home, db, &record.root)? != large {
            continue;
        }
        let bytes = if internal {
            usage(&record.path(), 0)?
        } else {
            0
        };
        used = used.saturating_add(bytes);
        if record.root == root && record.owner == owner && record.tag == tag && active.is_none() {
            active = Some((record, bytes));
        } else if internal && !large {
            older.push((record, bytes));
        }
    }
    if internal && !large {
        for (old, bytes) in older {
            check(cancelled)?;
            if used <= DEFAULT_QUOTA - 256 * MIB && free(root)? >= INTERNAL_RESERVE + 8 * MIB {
                break;
            }
            old.remove(db)?;
            used = used.saturating_sub(bytes);
        }
        // Interrupted work can leave valid partitions but no room for the
        // next query. Rebuilding is preferable to permanently wedging it.
        if used > DEFAULT_QUOTA - 8 * MIB
            || free(root)? < INTERNAL_RESERVE + 8 * MIB
            || used > DEFAULT_QUOTA - 256 * MIB
                && active.as_ref().is_some_and(|(a, _)| a.version != version)
        {
            if let Some((old, bytes)) = active.take() {
                old.remove(db)?;
                used = used.saturating_sub(bytes);
            }
        }
    }
    let cache = match active {
        Some((record, _)) => record,
        None => Allocation::create(home, db, root, owner, tag, version)?,
    };
    Ok((cache, used))
}

// A scheduled count has a single literal read grant and no writable
// directory. It cannot populate, invalidate or evict a conversation cache.
pub(super) fn quality(
    home: &Path,
    scan: &Scan,
    cancelled: &AtomicBool,
    calculation: Option<(&Value, bool)>,
) -> Reply {
    check(cancelled)?;
    if scan.files.len() != 1
        || scan.roots.len() != 1
        || scan.skipped != 0
        || scan.files[0]["live"] == true
        || !metadata(&scan.roots[0])?.is_file()
    {
        return Err(INVALID);
    }
    let mut limits = budget(
        &json!({"threads":1,"batch":8192}),
        &hardware(),
        true,
        free(home)?,
        0,
    )?;
    limits.watchdog = 768 * MIB;
    limits.max_file_size = 0;
    let policy = tree::Scratch::new(Path::new("/private/tmp"))?;
    let command = launch(&policy.0.join("worker.sb"), &scan.roots, None, None, BOOT)?;
    let request = match calculation {
        Some((recipe, baseline)) => {
            json!({"op":"recheck","file":scan.files[0],"version":scan.version(),"recipe":recipe,"baseline":baseline})
        }
        None => json!({"op":"quality","file":scan.files[0],"version":scan.version()}),
    };
    let bytes = serde_json::to_vec(&request).map_err(|_| INVALID)?;
    check(cancelled)?;
    execute(command, bytes, None, home, &limits, cancelled, &None)
}

pub(super) fn run(
    home: &Path,
    root: &Path,
    db: &Connection,
    q: &Value,
    scan: &mut Scan,
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
    progress: &IndexPasses,
    started: Instant,
) -> Result<(Value, bool, AppliedBudget)> {
    let owner = key(&q["owner"])?;
    let _home_lock = lock(home)?;
    let _work_lock = lock(root)?;
    if work_root(home, db)? != root {
        return Err(CHANGED);
    }
    let large = index_workspace(home, db, root)?;
    let internal = metadata(home)?.dev() == metadata(root)?.dev();
    let tag = format!("{:x}", Sha256::digest(q["sources"].to_string()));
    let version = scan.version();
    let (record, used) = recover(home, db, root, owner, &tag, &version, cancelled)?;
    let _reap = ReapRevoked(&record, db);
    check(cancelled)?;
    let mut limits = workspace_budget(q, &hardware(), internal, free(root)?, used, large)?;
    let cache = record.path();
    let job = Allocation::create(home, db, root, owner, "", "")?;
    let scratch = JobDir(job.path(), job, db);
    let indices: Vec<usize> = scan
        .files
        .iter()
        .enumerate()
        .filter_map(|(i, f)| (f["live"] == true).then_some(i))
        .collect();
    let framed = indices.is_empty() && scan.files.len() >= SCAN_BATCH;
    if !indices.is_empty() {
        notify(events, "read", 0, indices.len() as u64);
        let mut request = q.clone();
        request["dbIndices"] = json!(indices);
        // The network-enabled connector receives only table selection.
        // User and model programs run exclusively in the offline sandbox.
        if q["plan"]["kind"] == "investigate" {
            request["plan"] = json!({"kind":"investigate","tables":q["plan"]["tables"]});
        }
        let ids = indices
            .iter()
            .map(|i| key(&scan.files[*i]["id"]).map(str::to_owned))
            .collect::<Result<Vec<_>>>()?;
        let tables = db::prepare(db, &request, &ids, &scratch.0, cancelled)?;
        if tables.len() != indices.len() {
            return Err(INVALID);
        }
        for (index, table) in indices.into_iter().zip(tables) {
            if table["id"] != scan.files[index]["id"] || table["live"] != true {
                return Err(INVALID);
            }
            scan.files[index] = table;
        }
        limits = workspace_budget(
            q,
            &hardware(),
            internal,
            free(root)?,
            if internal {
                used.saturating_add(usage(&scratch.0, 0)?)
            } else {
                0
            },
            large,
        )?;
    }
    record.verify()?;
    scratch.1.verify()?;
    if internal {
        // Other allocations cannot change under the exclusive home lock.
        let current = usage(&cache, 0)?;
        limits.inactive = used.saturating_sub(current);
        limits.resume_cache(current, free(root)?);
        limits.tracked = vec![cache.clone(), scratch.0.clone()];
    }
    let policy = tree::Scratch::new(Path::new("/private/tmp"))?;
    let command = launch(
        &policy.0.join("worker.sb"),
        &scan.roots,
        Some((&cache, &scratch.0)),
        None,
        if framed { STREAM_BOOT } else { BOOT },
    )?;
    let mut data = json!({"op":q["op"],"plan":q["plan"],"version":version,"skipped":scan.skipped,
        "scratch":scratch.0,"cache":cache,"threads":limits.threads,"memory":limits.memory,"batch":limits.batch,
        "maxSpill":limits.spill});
    // json! serializes expressions through to_value, which would duplicate
    // the full manifest even with mem::take. Move the existing values once.
    let files = std::mem::take(&mut scan.files);
    let mut handoff = None;
    let manifest = if framed {
        let pdf = scan
            .refs
            .iter()
            .any(|r| r["formats"]["pdf"].as_u64().unwrap_or(0) > 0);
        data["manifest"] = json!({"count":files.len(), "pdf":pdf});
        // A decoder can retain hundreds of MiB after close. Recycle at a
        // document boundary with headroom for a single large next file.
        if pdf && q["op"] == "query"
            && matches!(q["plan"]["kind"].as_str(), Some("search" | "summary" | "overview"))
        {
            let limit = limits.index_budget(progress.short_peaks);
            data["indexBudget"] = json!(limit);
            data["indexOffset"] = json!(progress.completed);
            handoff = Some(limit);
        }
        let mut formats = std::collections::BTreeSet::new();
        for r in &scan.refs {
            formats.extend(r["formats"].as_object().ok_or(INVALID)?.keys());
        }
        data["manifest"]["formats"] = json!(formats);
        Some(files)
    } else {
        data["files"] = Value::Array(files);
        None
    };
    if q["op"] == "inspect" {
        data["hint"] = q["hint"].clone();
    }
    let mut bytes = serde_json::to_vec(&data).map_err(|_| INVALID)?;
    drop(data);
    if framed {
        bytes.push(b'\n');
    }
    if bytes.len() > (if framed { MIB } else { 64 * MIB }) as usize {
        return Err(LIMIT);
    }
    check(cancelled)?;
    limits.started = started;
    if started.elapsed() > Duration::from_secs(8 * 3600) {
        return Err("data_timeout");
    }
    let answer = execute(command, bytes, manifest, root, &limits, cancelled, events);
    drop(scratch);
    record.verify()?;
    limits.tracked.pop();
    if limits.over_quota()? {
        record.remove(db)?;
        return Err(DISK);
    }
    let mut result = answer?;
    if result["version"] != version {
        return Err(CHANGED);
    }
    if result.get("resumeIndex").is_some()
        && result["peakBytes"].as_u64().ok_or(INVALID)? < handoff.ok_or(INVALID)?
    {
        return Err(INVALID);
    }
    // Only the native supervisor knows which limits it actually granted.
    // Cached results have no new scan on which to base scheduling decisions.
    let applied = limits.applied();
    if q["op"] == "query" && result["cached"] == false {
        result["executionBudget"] = applied.receipt();
    }
    check(cancelled)?;
    if db
        .execute(
            "UPDATE data_allocations SET accessed=unixepoch(),version=?1
            WHERE scope=?2 AND root=?3 AND leaf=?4 AND stamp=?5 AND tag=?6",
            params![
                version,
                record.scope,
                root.to_str(),
                record.leaf,
                record.stamp,
                tag
            ],
        )
        .map_err(|_| DISK)?
        != 1
    {
        return Err(EXPIRED);
    }
    // Never train on an elevated probe. Two fresh ordinary warning
    // passes must support the next one, even if this one was short.
    let sample = limits.warning && handoff == Some(limits.index_base());
    Ok((result, sample, applied))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recover_only_owned_allocations_on_upgrade_and_revoke() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let second = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE data_work(slot INTEGER PRIMARY KEY,path TEXT NOT NULL,identity TEXT NOT NULL)").unwrap();
        let root = home.0.join(format!(".souldex-data-{}", token()));
        directory(&root).unwrap();
        db.execute(
            "INSERT INTO data_work(path,identity) VALUES(?1,?2)",
            params![root.to_str(), identity(&metadata(&root).unwrap())],
        )
        .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        assert_eq!(work_root(&home.0, &db).unwrap(), root);
        // A copied journal or another session may not reuse its bindings.
        assert_eq!(work_root(&second.0, &db), Err(CHANGED));
        let owner = token();
        let foreign = root.join(format!(".souldex-{}", token()));
        directory(&foreign).unwrap();
        let legacy = root.join(token());
        directory(&legacy).unwrap();
        let abandoned = Allocation::create(&home.0, &db, &root, &owner, "", "").unwrap();
        let swapped = Allocation::create(&home.0, &db, &root, &owner, "", "").unwrap();
        fs::rename(swapped.path(), root.join("original")).unwrap();
        directory(&swapped.path()).unwrap();
        fs::write(swapped.path().join("protected"), "private").unwrap();
        let (cache, _) = recover(
            &home.0,
            &db,
            &root,
            &owner,
            "tag",
            "v1",
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(!abandoned.path().exists());
        revoke(&second.0, &db, &owner).unwrap();
        assert!(cache.path().exists());
        revoke(&home.0, &db, &owner).unwrap();
        assert!(!cache.path().exists());
        assert!(foreign.is_dir() && legacy.is_dir() && swapped.path().join("protected").is_file());
    }

    #[test]
    fn stale_cache_quota_and_recovery_after_busy_revoke() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let db = database(&home.0).unwrap();
        let root = work_root(&home.0, &db).unwrap();
        let owner = token();
        let flag = AtomicBool::new(false);
        let stale = Allocation::create(&home.0, &db, &root, &owner, "tag", "v1").unwrap();
        // Logical size only. No large test data is physically written.
        fs::File::create(stale.path().join("sparse"))
            .unwrap()
            .set_len(2 * GIB)
            .unwrap();
        let (fresh, bytes) = recover(&home.0, &db, &root, &owner, "tag", "v2", &flag).unwrap();
        assert_eq!(bytes, 0);
        assert!(!stale.path().exists());
        fs::File::create(fresh.path().join("interrupted"))
            .unwrap()
            .set_len(2 * GIB)
            .unwrap();
        let (active, bytes) = recover(&home.0, &db, &root, &owner, "tag", "v2", &flag).unwrap();
        assert_eq!(bytes, 0);
        assert!(!fresh.path().exists());
        let guard = lock(&home.0).unwrap();
        let reap = ReapRevoked(&active, &db);
        assert_eq!(revoke(&home.0, &db, &owner), Err(BUSY));
        assert!(active.path().exists());
        drop(reap);
        assert!(!active.path().exists());
        drop(guard);
    }

    #[test]
    fn workspace_aggregate_cap_and_downgrade_preserve_historical_indexes() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let first = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let second = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let mut db = database(&home.0).unwrap();
        let owner = token();
        let stop = AtomicBool::new(false);
        let select = |db: &mut Connection, base: &Path| {
            set_work(&home.0, db, Some(base), true).unwrap();
            work_root(&home.0, db).unwrap()
        };
        let root = select(&mut db, &first.0);
        let (prior, _) = recover(&home.0, &db, &root, &owner, "tag", "v1", &stop).unwrap();
        // Sparse files have the same logical quota cost as a finished index.
        let file = prior.path().join("index");
        fs::File::create(&file).unwrap().set_len(3 * GIB).unwrap();
        let other = select(&mut db, &second.0);
        let (_, used) = recover(&home.0, &db, &other, &owner, "tag", "v1", &stop).unwrap();
        assert_eq!(used, 3 * GIB);
        let hw = json!({"memoryPressure":"normal"});
        let q = json!({"indexWorkspace":true, "quotaBytes":u64::MAX});
        assert!(matches!(budget(&q, &hw, true, 39 * GIB, used), Err(DISK)));
        let mut limits = workspace_budget(&q, &hw, true, 39 * GIB, used, true).unwrap();
        assert_eq!(limits.spill, GIB);
        limits.resume_cache(used, 39 * GIB);
        assert_eq!(limits.max_file_size, INDEX_QUOTA);
        assert!(!limits.over_quota().unwrap());
        limits.inactive = INDEX_QUOTA + 1;
        assert!(limits.over_quota().unwrap());
        for (free, used) in [(INTERNAL_RESERVE + 8 * MIB - 1, 0), (39 * GIB, INDEX_QUOTA)] {
            assert!(matches!(workspace_budget(&q, &hw, true, free, used, true), Err(DISK)));
        }
        let held = lock(&home.0).unwrap();
        assert_eq!(set_work(&home.0, &mut db, None, false), Err(BUSY));
        drop(held);
        set_work(&home.0, &mut db, None, false).unwrap();
        let default = work_root(&home.0, &db).unwrap();
        let (_, bytes) = recover(&home.0, &db, &default, &owner, "tag", "v2", &stop).unwrap();
        assert_eq!(bytes, 0);
        assert!(file.exists());
        assert_eq!(select(&mut db, &first.0), root);
        let (again, bytes) = recover(&home.0, &db, &root, &owner, "tag", "v2", &stop).unwrap();
        assert_eq!(bytes, 3 * GIB);
        assert_eq!(again.path(), prior.path());
        revoke(&home.0, &db, &owner).unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn short_warning_passes_adjust_only_the_boundary_recycle_trigger() {
        let mut hw = json!({"memoryBytes":24*GIB,"memoryPressure":"warning"});
        let b = budget(&Value::Null, &hw, true, 29 * GIB, 0).unwrap();
        let low = [224 * MIB, 205 * MIB];
        assert_eq!(b.index_budget([0, low[1]]), 192 * MIB);
        assert_eq!(b.index_budget(low), 256 * MIB);
        assert_eq!(b.index_budget([low[0], 290 * MIB]), 322 * MIB);
        assert_eq!(b.index_budget([low[0], 298 * MIB]), 330 * MIB);
        assert_eq!(b.index_budget([low[0], 352 * MIB]), 384 * MIB);
        assert_eq!(b.index_budget([low[0], 352 * MIB + 1]), 192 * MIB);
        assert_eq!(b.index_budget([u64::MAX, low[1]]), 192 * MIB);
        assert_eq!((b.memory, b.watchdog), (768 * MIB, 1152 * MIB));
        assert_eq!((b.threads, b.batch), (1, 8192));
        hw["memoryBytes"] = json!(16 * GIB);
        let small = budget(&Value::Null, &hw, true, 29 * GIB, 0).unwrap();
        assert_eq!(small.index_budget(low), 256 * MIB);
        assert_eq!(small.index_budget([225 * MIB; 2]), 192 * MIB);
        hw["memoryPressure"] = json!("normal");
        hw["memoryBytes"] = json!(24 * GIB);
        let normal = budget(&Value::Null, &hw, true, 29 * GIB, 0).unwrap();
        assert_eq!(normal.index_budget(low), 512 * MIB);
    }

    #[test]
    fn resource_policy_cannot_be_overridden() {
        let options = json!({"threads":120,"batch":8000000});
        let mut hw = json!({"memoryBytes":24*GIB,"performanceCores":10,"memoryPressure":"normal"});
        let b = budget(&options, &hw, true, 39 * GIB, 900 * MIB).unwrap();
        assert!(b.constrained);
        let ordinary = json!({"threads":2,"batch":32768});
        assert!(!budget(&ordinary, &hw, true, 39 * GIB, 0).unwrap().constrained);
        assert_eq!(
            (b.threads, b.batch, b.memory, b.watchdog, b.spill),
            (4, 65536, 2 * GIB, 3 * GIB, 2 * GIB - 900 * MIB)
        );
        assert_eq!(b.applied().receipt(), json!({
            "threads":4,"batch":65536,"constrained":true,"rssWatchdogBytes":3*GIB
        }));
        for free in [5 * GIB, 19 * GIB, 20 * GIB, 20 * GIB + 8 * MIB - 1] {
            assert!(matches!(budget(&options, &hw, true, free, 0), Err(DISK)));
        }
        let tight = budget(&options, &hw, true, 20 * GIB + 8 * MIB, 0).unwrap();
        assert_eq!(tight.spill, 8 * MIB);
        assert!(matches!(
            budget(&options, &hw, true, 39 * GIB, 2 * GIB),
            Err(DISK)
        ));
        let mut resumed = budget(&ordinary, &hw, true, 39 * GIB, 1600 * MIB).unwrap();
        resumed.resume_cache(1400 * MIB, 39 * GIB);
        assert_eq!(resumed.max_file_size, 2 * GIB - 200 * MIB);
        assert_eq!(resumed.spill, 2 * GIB - 1600 * MIB);
        resumed.resume_cache(1400 * MIB, 21 * GIB);
        assert_eq!(resumed.max_file_size, GIB);
        let external = budget(&options, &hw, false, 200 * GIB, 0).unwrap();
        assert_eq!(external.spill, 199 * GIB);
        hw["memoryPressure"] = json!("warning");
        let b = budget(&options, &hw, true, 29 * GIB, 0).unwrap();
        assert_eq!(b.threads, 1);
        assert!(b.constrained);
        assert!(b.memory < GIB);
        assert_eq!(b.applied().receipt()["rssWatchdogBytes"], 1152 * MIB);
        hw["memoryBytes"] = json!(8 * GIB);
        let small = budget(&ordinary, &hw, true, 29 * GIB, 0).unwrap();
        assert_eq!(small.applied().receipt(), json!({
            "threads":1,"batch":8192,"constrained":true,"rssWatchdogBytes":384*MIB
        }));
        hw["memoryPressure"] = json!("critical");
        assert!(matches!(
            budget(&options, &hw, true, 29 * GIB, 0),
            Err("data_memory")
        ));
    }

    #[test]
    #[ignore = "requires a local Python 3.11 data environment"]
    fn offline_sandbox_denies_neighbors_and_writes() {
        let data = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let grant = data.0.join("table ' \".csv");
        fs::write(data.0.join("unselected.txt"), "private").unwrap();
        fs::write(&grant, "source").unwrap();
        let work = tree::Scratch::new(&data.0).unwrap();
        let script = r#"
from pathlib import Path
import sys,socket,subprocess
grant=Path(sys.argv[-2])
scratch=Path(sys.argv[-1])
assert grant.read_text()=='source'
for operation in [lambda: grant.with_name('unselected.txt').read_text(),
                  lambda: grant.write_text('modification'),
                  lambda: socket.create_connection(('127.0.0.1',9)),
                  lambda: subprocess.run(['/usr/bin/true'])]:
    try:
        operation()
    except PermissionError:
        continue
    raise ValueError('unexpected permission')
(scratch/'probe').write_text('ok')
"#;
        let mut cmd = launch(
            &data.0.join("worker.sb"),
            std::slice::from_ref(&grant),
            Some((&work.0, &work.0)),
            None,
            script,
        )
        .unwrap();
        assert!(cmd
            .arg(grant)
            .arg(&work.0)
            .stderr(Stdio::inherit())
            .status()
            .unwrap()
            .success());
        assert_eq!(fs::read_to_string(work.0.join("probe")).unwrap(), "ok");
    }

    #[test]
    #[ignore = "requires a local Python 3.11 data environment"]
    fn sandboxed_manifest_rejects_invalid_or_missing_requests() {
        let dir = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let stop = AtomicBool::new(false);
        let limits = budget(&Value::Null, &json!({}), true, INTERNAL_RESERVE + GIB, 0).unwrap();
        for (i, message) in [
            r#"{"requestManifest":true}"#,
            r#"{"result":{"cached":false}}"#,
            r#"{"requestManifest":true,"namesOnly":false,"result":{}}"#,
            r#"{"requestManifest":true,"namesOnly":false}\n{"requestManifest":true,"namesOnly":true}"#,
            "unframed output",
        ].iter().enumerate() {
            let script = format!("import sys; print('{message}',flush=True); sys.stdin.read()");
            let cmd = launch(&dir.0.join(format!("{i}.sb")), &[], None, None, &script).unwrap();
            assert_eq!(
                execute(cmd, vec![], Some(vec![]), &dir.0, &limits, &stop, &None),
                Err(INVALID)
            );
        }
    }

    #[test]
    #[ignore = "requires a local Python 3.11 data environment"]
    fn sandboxed_manifest_cancellation_interrupts_both_sides_of_the_pipe() {
        let dir = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let limits = budget(&Value::Null, &json!({}), true, INTERNAL_RESERVE + GIB, 0).unwrap();
        for (i, script) in [
            "import time; time.sleep(15)",
            r#"import time; print('{"requestManifest":true,"namesOnly":false}',flush=True); time.sleep(15)"#,
        ].iter().enumerate() {
            let cmd = launch(&dir.0.join(format!("{i}.sb")), &[], None, None, script).unwrap();
            let stop = AtomicBool::new(false);
            // Exercise a write larger than the pipe without reading any user files.
            let files = vec![json!({"name":include_str!("../../../README.md")}); SCAN_BATCH];
            let started = Instant::now();
            std::thread::scope(|s| {
                s.spawn(|| {
                    std::thread::sleep(Duration::from_millis(250));
                    stop.store(true, Ordering::Release)
                });
                assert_eq!(
                    execute(cmd, vec![], Some(files), &dir.0, &limits, &stop, &None),
                    Err(CANCELLED)
                );
            });
            assert!(started.elapsed() < Duration::from_secs(3));
        }
    }

    #[test]
    #[ignore = "requires a local Python 3.11 data environment"]
    fn cancellation_interrupts_a_blocked_worker() {
        let dir = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let cmd = launch(
            &dir.0.join("worker.sb"),
            &[],
            None,
            None,
            "import time; time.sleep(15)",
        )
        .unwrap();
        let stop = AtomicBool::new(false);
        let limits = budget(&Value::Null, &json!({}), true, INTERNAL_RESERVE + GIB, 0).unwrap();
        let started = Instant::now();
        std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(250));
                stop.store(true, Ordering::Release)
            });
            assert_eq!(
                execute(cmd, vec![], None, &dir.0, &limits, &stop, &None),
                Err(CANCELLED)
            );
        });
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
