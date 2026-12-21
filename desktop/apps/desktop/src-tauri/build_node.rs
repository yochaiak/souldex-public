//! Choose the local Node executable used by the native checks. Homebrew
//! builds can work in a shell but fail to load dylibs in the private sandbox.
use std::{
    collections::HashSet,
    env, fs,
    io::Read,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const PROFILE: &str = include_str!("src/studio/checks.sb");
const READY: &[u8] = b"souldex-node-ready\n";
const TEST_FILE: &str = "node-probe.test.cjs";
const TEST: &str = "const {test}=require('node:test');const assert=require('node:assert/strict');test('souldex runtime probe',()=>assert.equal(2+3,5));\n";
const PROBE: &str = r#"
const vm = require('node:vm');
const p = process.permission;
if (!p || p.has('child') || p.has('addons') ||
    p.has('fs.write', process.cwd()) || !p.has('fs.read', process.cwd())) process.exit(1);
new vm.SourceTextModule('export const verified = 1');
process.stdout.write('souldex-node-ready\n');
"#;

struct ProbeDir(PathBuf);
impl ProbeDir {
    fn new() -> std::io::Result<Self> {
        // Match the runtime's private copy. Never grant read access to the
        // checkout, target directory, home directory or installed libraries.
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = Path::new("/private/tmp")
            .join(format!(".souldex-node-probe-{}-{time}", std::process::id()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        let dir = Self(path);
        fs::write(dir.0.join(TEST_FILE), TEST)?;
        Ok(dir)
    }
}
impl Drop for ProbeDir {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join(TEST_FILE));
        let _ = fs::remove_dir(&self.0);
    }
}

fn version(name: &std::ffi::OsStr) -> Option<[u32; 3]> {
    let mut parts = name.to_str()?.strip_prefix('v')?.split('.');
    let result = [
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ];
    parts.next().is_none().then_some(result)
}

fn local_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(path) = env::var_os("PATH") {
        candidates.extend(
            env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join("node")),
        );
    }
    if let Some(dir) = env::var_os("NVM_BIN") {
        candidates.push(PathBuf::from(dir).join("node"));
    }
    // The active shell might not have been initialized by nvm (for example,
    // a Finder launch or a sanitized packaging PATH). Inspect only its
    // explicitly configured location and conventional per-user install dir.
    let mut roots: Vec<PathBuf> = env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .into_iter()
        .collect();
    if let Some(home) = env::var_os("HOME") {
        roots.push(PathBuf::from(home).join(".nvm"));
    }
    for root in roots.into_iter().filter(|path| path.is_absolute()) {
        let Ok(entries) = fs::read_dir(root.join("versions/node")) else {
            continue;
        };
        let mut bins: Vec<_> = entries
            .filter_map(|entry| {
                let entry = entry.ok()?;
                let release = version(&entry.file_name())?;
                Some((release, entry.path().join("bin/node")))
            })
            .collect();
        bins.sort_by(|a, b| b.0.cmp(&a.0));
        candidates.extend(bins.into_iter().map(|(_, path)| path));
    }
    candidates
}

// Finder's PATH may omit a package-manager installation. Installed app
// discovery admits standard current-host installations, explicit launcher
// configuration and the user's current nvm runtime. It does not search
// arbitrary project directories included in PATH.
fn host_candidates() -> Vec<PathBuf> {
    let home_nvm = env::var_os("HOME").map(|home| PathBuf::from(home).join(".nvm"));
    let configured_nvm = env::var_os("NVM_DIR").map(PathBuf::from);
    let roots: Vec<_> = [home_nvm, configured_nvm]
        .into_iter()
        .flatten()
        .filter(|path| path.is_absolute())
        .filter_map(|path| path.canonicalize().ok())
        .map(|path| path.join("versions/node"))
        .collect();
    let configured_bin = env::var_os("NVM_BIN")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .and_then(|path| path.canonicalize().ok());
    let mut candidates = local_candidates();
    candidates.extend(
        [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ]
        .map(PathBuf::from),
    );
    candidates.retain(|candidate| {
        let Some(path) = canonical_executable(candidate) else {
            return false;
        };
        if [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ]
        .iter()
        .any(|known| path == Path::new(known))
            || path.starts_with("/opt/homebrew/Cellar")
            || path.starts_with("/usr/local/Cellar")
            || configured_bin.as_deref() == path.parent()
        {
            return true;
        }
        roots.iter().any(|root| {
            let Ok(relative) = path.strip_prefix(root) else {
                return false;
            };
            let mut parts = relative.iter();
            parts.next().and_then(version).is_some()
                && parts.next().is_some_and(|name| name == "bin")
                && parts.next().is_some_and(|name| name == "node")
                && parts.next().is_none()
        })
    });
    candidates
}

fn canonical_executable(candidate: &Path) -> Option<PathBuf> {
    if !candidate.is_absolute() {
        return None;
    }
    let path = candidate.canonicalize().ok()?;
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file()
        || metadata.mode() & 0o111 == 0
        || metadata.mode() & 0o022 != 0
        || path.to_str()?.chars().any(char::is_control)
    {
        return None;
    }
    Some(path)
}

fn sandbox_output(
    node: &Path,
    root: &Path,
    args: &[&str],
    limit: Option<Instant>,
) -> Option<Vec<u8>> {
    if limit.is_some_and(|deadline| Instant::now() >= deadline) {
        return None;
    }
    let path = node.to_str()?;
    let root_text = root.to_str()?;
    let mut child = Command::new("/usr/bin/sandbox-exec")
        .args([
            "-D",
            &format!("EXEC={path}"),
            "-D",
            &format!("ROOT={root_text}"),
            "-p",
            PROFILE,
            path,
        ])
        .args([
            "--permission",
            &format!("--allow-fs-read={root_text}"),
            "--no-warnings",
            "--no-addons",
            "--max-old-space-size=128",
            "--max-semi-space-size=4",
        ])
        .args(args)
        .current_dir(root)
        .env_clear()
        .env("HOME", root)
        .env("TMPDIR", root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(3);
    let deadline = limit.map_or(deadline, |limit| limit.min(deadline));
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let mut output = Vec::new();
                child
                    .stdout
                    .take()?
                    .take(4097)
                    .read_to_end(&mut output)
                    .ok()?;
                return (output.len() <= 4096).then_some(output);
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(15)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

fn compatible(node: &Path, root: &Path, limit: Option<Instant>) -> bool {
    // Test the syntax/probe flags and APIs first, then the same explicit TAP
    // reporter contract consumed by the native static and executable checks.
    let ready = sandbox_output(
        node,
        root,
        &[
            "--experimental-transform-types",
            "--experimental-vm-modules",
            "--input-type=commonjs",
            "-e",
            PROBE,
        ],
        limit,
    );
    if ready.as_deref() != Some(READY) {
        return false;
    }
    let Some(output) = sandbox_output(
        node,
        root,
        &[
            "--test",
            "--experimental-test-isolation=none",
            "--test-concurrency=1",
            "--test-reporter=tap",
            "--",
            TEST_FILE,
        ],
        limit,
    ) else {
        return false;
    };
    let Ok(text) = std::str::from_utf8(&output) else {
        return false;
    };
    [
        "TAP version 13",
        "ok 1 - souldex runtime probe",
        "1..1",
        "# tests 1",
        "# pass 1",
        "# fail 0",
        "# skipped 0",
        "# cancelled 0",
        "# todo 0",
    ]
    .iter()
    .all(|expected| text.lines().filter(|line| line == expected).count() == 1)
}

pub fn select() -> Result<PathBuf, String> {
    select_from(local_candidates, None)
}

// This entry point is used by the installed runtime, not the build script.
#[allow(dead_code)]
pub fn select_host() -> Result<PathBuf, String> {
    select_from(
        host_candidates,
        Some(Instant::now() + Duration::from_secs(8)),
    )
}

fn select_from(
    candidates: impl FnOnce() -> Vec<PathBuf>,
    limit: Option<Instant>,
) -> Result<PathBuf, String> {
    let scratch = ProbeDir::new()
        .map_err(|_| "Could not create the private Node runtime probe directory".to_owned())?;
    let explicit = env::var_os("SOULDEX_NODE");
    let candidates = explicit
        .as_ref()
        .map(|path| vec![PathBuf::from(path)])
        .unwrap_or_else(candidates);
    let mut seen = HashSet::new();
    for candidate in candidates {
        if limit.is_some_and(|end| Instant::now() >= end) {
            break;
        }
        let Some(path) = canonical_executable(&candidate) else {
            continue;
        };
        if seen.insert(path.clone()) && compatible(&path, &scratch.0, limit) {
            return Ok(path);
        }
    }
    Err(if explicit.is_some() {
        "SOULDEX_NODE must name an absolute, sandbox-compatible Node executable. Choose a local standalone Node runtime.".to_owned()
    } else {
        "No installed Node executable passed the SOULDEX restricted sandbox probe. Put a compatible standalone Node on PATH or set SOULDEX_NODE to its absolute executable path.".to_owned()
    })
}
