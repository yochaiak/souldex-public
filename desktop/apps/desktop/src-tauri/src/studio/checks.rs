//! A disposable copy, never the user's checkout. Fixed Node and Python
//! entry points only. No shell, package manager, config command,
//! externally resolved dependencies, network, writable files or child forks.
use super::{tree, Reply, Result};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    mem::size_of,
    os::{fd::AsRawFd, unix::process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

pub(super) static SLOT: Mutex<()> = Mutex::new(());
const SYNTAX: &str = include_str!("../../../scripts/project-check.cjs");
pub(super) const TYPESCRIPT: &str = include_str!("../../../scripts/project-typescript.cjs");
const PYTHON: &str = "/opt/homebrew/opt/python@3.14/Frameworks/Python.framework/Versions/3.14";
const PY_SYNTAX: &str = include_str!("../../../scripts/project-python.py");
const PY_TESTS: &str = include_str!("../../../scripts/project-unittest.py");
const PROFILE: &str = include_str!("checks.sb");
const RUN: &str = "studio_check";
const CAP: usize = 64 * 1024;
const RSS: u64 = 320 * 1024 * 1024;

pub(super) fn compiler_libraries() -> Result<[PathBuf; 3]> {
    super::runtime_assets::compiler_libraries().map_err(|_| "typescript_unavailable")
}

fn sample(pid: u32) -> Option<u64> {
    let mut task = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let n = size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: the exact output type and size for PROC_PIDTASKINFO; read only
    // after the kernel filled that many bytes, for this child exclusively.
    unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            task.as_mut_ptr().cast(),
            n,
        ) != n
        {
            return None;
        }
        Some(task.assume_init().pti_resident_size)
    }
}

fn drain(pipe: &mut (impl Read + AsRawFd), bytes: &mut Vec<u8>, cap: usize) -> Result<()> {
    // SAFETY: live, dedicated pipe. Never wait indefinitely for a writer.
    if unsafe { libc::fcntl(pipe.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } < 0 {
        return Err(RUN);
    }
    let mut chunk = [0; 4096];
    loop {
        match pipe.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) if bytes.len() + n <= cap => bytes.extend_from_slice(&chunk[..n]),
            Ok(_) => return Err("check_output_limit"),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(_) => return Err(RUN),
        }
    }
    Ok(())
}

enum Task<'a> {
    Syntax(bool),
    TypeScript(bool),
    Symbols(&'a [&'a str]),
    Python,
    PythonTests(&'a [String]),
    Tests(&'a [String]),
    Probe(&'a [u8]),
}

// The login supervisor owns cancellation and the identity of its live child.
// Foreground checks retain the same limits and sandbox profile.
pub(super) trait CheckControl {
    fn stopped(&self) -> bool { false }
    fn started(&self, _pid: u32) -> Result<()> { Ok(()) }
    fn finished(&self, _pid: u32) {}
    fn scratch_base(&self) -> &Path { Path::new("/private/tmp") }
}
struct OrdinaryCheck;
impl CheckControl for OrdinaryCheck {}

pub(super) fn probe(cwd: &Path, payload: &[u8], nonce: &str) -> Result<String> {
    let node = super::runtime_assets::node().map_err(|_| "syntax_unavailable")?;
    let node = node.to_str().ok_or(RUN)?;
    let (success, output) = run(cwd, Task::Probe(payload), &OrdinaryCheck)?;
    if !success {
        return Err("probe_runtime");
    }
    // Ignore ordinary logs, including cwd. Do not alter or expose runtime
    // locations through the actual result, even on a deliberately noisy module.
    let root = cwd.to_str().ok_or(RUN)?;
    if output
        .lines()
        .filter(|line| line.starts_with(nonce))
        .any(|line| line.contains(root) || line.contains(node))
    {
        return Err("probe_output");
    }
    Ok(output)
}

fn run(cwd: &Path, task: Task<'_>, control: &dyn CheckControl) -> Result<(bool, String)> {
    if control.stopped() { return Err("check_stopped"); }
    let root = cwd.to_str().ok_or(RUN)?;
    let python = matches!(task, Task::Python | Task::PythonTests(_));
    let node = if python {
        None
    } else {
        let unavailable = if matches!(task, Task::TypeScript(_) | Task::Symbols(_)) {
            "typescript_unavailable"
        } else {
            "syntax_unavailable"
        };
        Some(super::runtime_assets::node().map_err(|_| unavailable)?)
    };
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command
        .current_dir(cwd)
        .env_clear()
        .env("HOME", cwd)
        .env("TMPDIR", cwd)
        .args(["-D", &format!("ROOT={root}")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if python {
        // Call the fixed framework interpreter directly without its launcher.
        // Only this child can read the isolated Python runtime.
        let runtime = Path::new(PYTHON)
            .canonicalize()
            .map_err(|_| "syntax_unavailable")?;
        if !runtime.starts_with("/opt/homebrew/Cellar/python@3.14") {
            return Err("syntax_unavailable");
        }
        let exe = runtime.join("Resources/Python.app/Contents/MacOS/Python");
        let profile = format!("{PROFILE}\n(allow file-read* (subpath (param \"PYTHON\")))");
        command
            .args([
                "-D",
                &format!("EXEC={}", exe.display()),
                "-D",
                &format!("PYTHON={}", runtime.display()),
                "-p",
                &profile,
            ])
            .arg(exe);
    } else {
        let node = node.as_deref().and_then(Path::to_str).ok_or(RUN)?;
        let mut profile = PROFILE.to_owned();
        let mut libraries = Vec::new();
        if matches!(task, Task::TypeScript(_) | Task::Symbols(_)) {
            // Only this non-executing compiler task can read its own fixed
            // libraries. Test and probe children retain the narrower profile.
            for (key, path) in ["TSC", "TYPES", "UNDICI"]
                .into_iter()
                .zip(compiler_libraries()?)
            {
                command.args(["-D", &format!("{key}={}", path.display())]);
                profile.push_str(&format!("\n(allow file-read* (subpath (param \"{key}\")))"));
                libraries.push(path);
            }
        }
        command.args([
            "-D",
            &format!("EXEC={node}"),
            "-p",
            &profile,
            node,
            "--permission",
            &format!("--allow-fs-read={root}"),
            "--no-warnings",
            "--no-addons",
            "--max-old-space-size=128",
            "--max-semi-space-size=4",
        ]);
        for path in &libraries {
            command.arg(format!("--allow-fs-read={}", path.display()));
        }
        if matches!(task, Task::TypeScript(_) | Task::Symbols(_)) {
            command
                .args([
                    "--preserve-symlinks",
                    "--input-type=commonjs",
                    "-e",
                    TYPESCRIPT,
                ])
                .args(libraries);
            match task {
                Task::TypeScript(true) => { command.arg("tests"); }
                Task::Symbols(args) => { command.args(["symbols", "tsconfig.json"]).args(args); }
                _ => (),
            }
        }
    }
    match task {
        Task::Probe(_) => {
            command.stdin(Stdio::piped()).args([
                "--experimental-transform-types",
                "--input-type=commonjs",
                "-e",
                include_str!("../../../scripts/project-probe.cjs"),
            ]);
        }
        Task::Syntax(configured) => {
            command.args([
                "--input-type=commonjs",
                "--experimental-vm-modules",
                "-e",
                SYNTAX,
            ]);
            if configured {
                command.arg("configured");
            }
        }
        Task::TypeScript(_) | Task::Symbols(_) => {}
        Task::Python => {
            command.args(["-IBS", "-W", "ignore", "-c", PY_SYNTAX]);
        }
        Task::PythonTests(tests) => {
            command
                .args(["-IBS", "-W", "ignore", "-c", PY_TESTS])
                .args(tests);
        }
        Task::Tests(tests) => {
            command
                .args([
                    "--experimental-transform-types",
                    "--test",
                    "--test-concurrency=1",
                    "--experimental-test-isolation=none",
                    "--test-reporter=tap",
                    "--test-timeout=2000",
                    "--",
                ])
                .args(tests);
        }
    }
    // SAFETY: this hook runs in the child only and performs no allocations.
    unsafe {
        command.pre_exec(|| {
            for (key, max) in [
                (libc::RLIMIT_CPU, 5),
                (libc::RLIMIT_NOFILE, 128),
                (libc::RLIMIT_CORE, 0),
                (libc::RLIMIT_FSIZE, 0),
            ] {
                if libc::setrlimit(
                    key,
                    &libc::rlimit {
                        rlim_cur: max,
                        rlim_max: max,
                    },
                ) != 0
                {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|_| RUN)?;
    let pid = child.id();
    let result = (|| {
        control.started(pid)?;
        let mut bytes = Vec::new();
        let mut err = Vec::new();
        let mut out = child.stdout.take().ok_or(RUN)?;
        let mut stderr = child.stderr.take().ok_or(RUN)?;
        let start = Instant::now();
        if let Task::Probe(payload) = task {
            child
                .stdin
                .take()
                .ok_or(RUN)?
                .write_all(payload)
                .map_err(|_| RUN)?;
        }
        // A compiled test tree can exceed the ordinary diagnostic cap.
        // Only the compiler emits code. The parent revalidates the entire
        // tree with the original file, path and aggregate size limits.
        let cap = if matches!(task, Task::TypeScript(true)) {
            12 * 1024 * 1024
        } else {
            CAP
        };
        let mut unreadable = 0;
        loop {
            if control.stopped() { return Err("check_stopped"); }
            drain(&mut out, &mut bytes, cap)?;
            drain(&mut stderr, &mut err, CAP)?;
            if let Some(status) = child.try_wait().map_err(|_| RUN)? {
                drain(&mut out, &mut bytes, cap)?;
                drain(&mut stderr, &mut err, CAP)?;
                if matches!(
                    task,
                    Task::Probe(_) | Task::TypeScript(_) | Task::Symbols(_) | Task::PythonTests(_)
                ) {
                    let raw = String::from_utf8(bytes).map_err(|_| "probe_output")?;
                    return Ok((status.success(), raw));
                }
                let mut output = String::from_utf8_lossy(&bytes).replace(root, ".");
                if let Some(path) = node.as_deref().and_then(Path::to_str) {
                    output = output.replace(path, "node");
                }
                return Ok((status.success(), output));
            }
            if start.elapsed() > Duration::from_secs(7) {
                return Err("check_timeout");
            }
            let over = match sample(child.id()) {
                Some(rss) => {
                    unreadable = 0;
                    rss > RSS
                }
                // A PID can briefly lack task info during exec or exit.
                None => {
                    unreadable += 1;
                    unreadable > 3
                }
            };
            if over {
                if child.try_wait().map_err(|_| RUN)?.is_some() {
                    continue;
                }
                return Err("check_memory");
            }
            std::thread::sleep(Duration::from_millis(12));
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    control.finished(pid);
    result
}

fn node_test_file(name: &str) -> bool {
    // Match changeSet.isTest for executable JS/TS. Directory conventions
    // apply to descendants; suffix conventions apply only to the basename.
    let lower = name.to_ascii_lowercase();
    let Some((_, ext)) = lower.rsplit_once('.') else {
        return false;
    };
    if !matches!(ext, "js" | "mjs" | "cjs" | "ts" | "mts" | "cts") {
        return false;
    }
    let mut segments = lower.rsplit('/');
    let leaf = segments.next().unwrap();
    leaf.starts_with("test.")
        || [".test.", ".spec.", "_test."]
            .iter()
            .any(|marker| leaf.contains(marker))
        || lower
            .split('/')
            .any(|s| s.starts_with("test-") || s.starts_with("test_"))
        || segments.any(|s| matches!(s, "test" | "tests" | "__tests__" | "spec" | "specs"))
}

fn python_test_file(name: &str) -> bool {
    let leaf = name
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    leaf.strip_suffix(".py")
        .is_some_and(|stem| stem == "test" || stem.starts_with("test_") || stem.ends_with("_test"))
}

pub(super) fn test_file(name: &str) -> bool {
    node_test_file(name) || python_test_file(name)
}

// Node's reporter shares the VM with untrusted tests. Require a complete,
// internally consistent TAP run. This is execution evidence, never authority.
fn passed(raw: &str, implicit: usize) -> bool {
    fn count(raw: &str, prefix: &str) -> Option<usize> {
        let mut lines = raw.lines().filter_map(|s| s.strip_prefix(prefix));
        let n = lines.next()?.parse().ok()?;
        lines.next().is_none().then_some(n)
    }
    let (Some(tests), Some(pass), Some(skip), Some(todo), Some(plan)) = (
        count(raw, "# tests "),
        count(raw, "# pass "),
        count(raw, "# skipped "),
        count(raw, "# todo "),
        count(raw, "1.."),
    ) else {
        return false;
    };
    pass > implicit
        && pass.checked_add(skip).and_then(|n| n.checked_add(todo)) == Some(tests)
        && plan > 0
        && raw.lines().filter(|s| s.starts_with("ok ")).count() == plan
        && count(raw, "# fail ") == Some(0)
        && count(raw, "# cancelled ") == Some(0)
        && raw.lines().filter(|s| *s == "TAP version 13").count() == 1
        && raw
            .lines()
            .last()
            .and_then(|s| s.strip_prefix("# duration_ms "))
            .and_then(|v| v.parse::<f64>().ok())
            .is_some_and(|n| n.is_finite() && n >= 0.)
}

fn clean(s: &str, limit: usize) -> String {
    if [
        "/Users/",
        "/private/",
        "/tmp/",
        "/var/",
        "/Library/",
        "/opt/",
        "file://",
        "/.souldex-",
    ]
    .iter()
    .any(|p| s.contains(p))
    {
        return "[path omitted]".to_owned();
    }
    s.chars()
        .filter(|c| !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(limit)
        .collect()
}

fn diagnostics(raw: &str, success: bool) -> Vec<String> {
    let lines: Vec<_> = raw.lines().collect();
    let mut messages = Vec::new();
    for (i, line) in lines
        .iter()
        .enumerate()
        .filter(|(_, s)| s.trim_start().starts_with("not ok "))
        .take(4)
    {
        let indent = line.len() - line.trim_start().len();
        let block: Vec<_> = lines[i + 1..]
            .iter()
            .map(|l| l.get(indent..).unwrap_or_default())
            .take_while(|l| *l != "  ...")
            .take(150)
            .collect();
        let field = |key: &str, cap: usize| {
            let (n, start) = block
                .iter()
                .enumerate()
                .find_map(|(n, l)| l.strip_prefix(key).map(|v| (n, v.trim())))?;
            let text = if matches!(start, "|-" | "|" | ">-" | "") {
                block[n + 1..]
                    .iter()
                    .take_while(|v| v.starts_with("    ") || v.is_empty())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .take(5)
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                start.to_owned()
            };
            if text.is_empty() {
                return None;
            }
            Some(clean(&text, cap))
        };
        let mut message = clean(line.trim(), 96);
        if let Some(loc) = field("  location:", 132) {
            message.push_str(&format!(" · {}", loc.trim_matches('\'')))
        }
        if let Some(error) = field("  error:", 160) {
            message.push_str(&format!(" · {error}"))
        }
        for name in ["expected", "actual"] {
            if let Some(v) = field(&format!("  {name}:"), 88) {
                message.push_str(&format!(" · {name}: {v}"))
            }
        }
        messages.push(message);
    }
    if messages.is_empty() {
        messages.push(
            if success {
                "no_passing_tests"
            } else {
                "tests_failed"
            }
            .to_owned(),
        )
    }
    messages
}

fn python_test_result(
    raw: &str,
    selected: usize,
    files: &tree::Files,
) -> Result<(Value, Vec<String>)> {
    let result: Value = serde_json::from_str(raw).map_err(|_| "python_test_runtime")?;
    if result["limitExceeded"] == true {
        return Err("check_test_limit");
    }
    let mut receipt = serde_json::Map::new();
    for name in [
        "files",
        "discovered",
        "started",
        "passed",
        "skipped",
        "expectedFailures",
        "unexpectedSuccesses",
        "failures",
        "errors",
    ] {
        let count = result[name]
            .as_u64()
            .filter(|n| *n <= 65_536)
            .ok_or("python_test_runtime")?;
        receipt.insert(name.to_owned(), json!(count));
    }
    let mut receipt = Value::Object(receipt);
    let count = |name: &str| receipt[name].as_u64().unwrap_or_default();
    if count("files") != selected as u64
        || count("discovered") > 4096
        || count("started") > count("discovered")
        || count("passed") + count("expectedFailures") + count("unexpectedSuccesses")
            > count("started")
    {
        return Err("python_test_runtime");
    }
    // A fixture skip, import error or subtest failure can be an outcome
    // without one corresponding start. Do not force those events into a
    // misleading arithmetic equality against individual cases started.
    let unexplained_stop = count("started") < count("discovered") && count("skipped") == 0;
    let ok = count("passed") > 0
        && count("failures") == 0
        && count("errors") == 0
        && count("unexpectedSuccesses") == 0
        && !unexplained_stop;
    let mut errors = Vec::new();
    let diagnostics = result["diagnostics"]
        .as_array()
        .filter(|v| v.len() <= 8)
        .ok_or("python_test_runtime")?;
    if !ok {
        for row in diagnostics {
            let path = row["path"].as_str().ok_or("python_test_runtime")?;
            let line = row["line"].as_u64().ok_or("python_test_runtime")?;
            let reason = clean(row["reason"].as_str().ok_or("python_test_runtime")?, 250);
            let where_at = if files.contains_key(path) {
                if line > 0 && line <= 524_288 {
                    format!("{path}:{line}")
                } else {
                    path.to_owned()
                }
            } else {
                "Python unittest".to_owned()
            };
            errors.push(format!("{where_at} · {reason}"));
        }
        if errors.is_empty() {
            errors.push(
                if count("failures") + count("errors") + count("unexpectedSuccesses") > 0 {
                    "python_tests_failed".to_owned()
                } else if unexplained_stop && count("passed") > 0 {
                    "python_test_suite_incomplete".to_owned()
                } else {
                    "no_passing_python_tests".to_owned()
                },
            );
        }
    }
    receipt["ok"] = json!(ok);
    Ok((receipt, errors))
}

fn python_tests_retained(before: &Value, after: &Value) -> bool {
    let Some(prior) = before.get("pythonTests") else {
        return true;
    };
    ["files", "discovered", "started", "passed"]
        .iter()
        .all(|name| {
            prior[*name]
                .as_u64()
                .zip(after["pythonTests"][*name].as_u64())
                .is_some_and(|(a, b)| b >= a)
        })
}

// Hints never become test results or failures. Keep both paths tied to the
// checked snapshot and discard malformed optional evidence independently.
fn contract_hint(row: &Value, files: &tree::Files) -> Option<Value> {
    let caller = row["caller"].as_str()?;
    let provider = row["provider"].as_str()?;
    let line = row["line"].as_u64()?;
    let reason = clean(row["reason"].as_str()?, 360);
    if !files.contains_key(caller)
        || !files.contains_key(provider)
        || !(1..=524_288).contains(&line)
        || reason.trim().is_empty()
    {
        return None;
    }
    Some(json!({"caller":caller,"provider":provider,"line":line,"reason":reason}))
}

// The compiler cannot write to either tree. Accept a source-keyed output map
// and derive every destination here. No compiler path or project-configured
// directory is ever used to open a file. The original snapshot stays intact.
fn typecheck(
    cwd: &Path,
    files: &tree::Files,
    tests: &mut [String],
    errors: &mut Vec<Value>,
    control: &dyn CheckControl,
) -> Result<(Value, Option<tree::Scratch>)> {
    let (ok, raw) = run(cwd, Task::TypeScript(!tests.is_empty()), control)?;
    if !ok {
        return Err("typescript_unavailable");
    }
    let result: Value = serde_json::from_str(&raw).map_err(|_| RUN)?;
    let count = result["count"]
        .as_u64()
        .filter(|n| *n <= files.len() as u64)
        .ok_or(RUN)?;
    for error in result["errors"].as_array().ok_or(RUN)?.iter().take(8) {
        errors.push(json!(clean(error.as_str().ok_or(RUN)?, 400)));
    }
    if !errors.is_empty() || tests.is_empty() {
        return Ok((
            json!({"files":count,"ok":errors.is_empty(),"compiled":0}),
            None,
        ));
    }
    let output = result["output"].as_object().ok_or(RUN)?;
    let mut staged = json!(files);
    for (source, body) in output {
        if !files.contains_key(source) || !body.is_string() {
            return Err(RUN);
        }
        let (stem, extension) = source.rsplit_once('.').ok_or(RUN)?;
        let ext = match extension {
            "ts" | "tsx" => "js",
            "cts" => "cjs",
            "mts" => "mjs",
            _ => return Err(RUN),
        };
        let path = format!("{stem}.{ext}");
        if staged.get(&path).is_some() {
            errors.push(json!(format!("TypeScript output would overwrite {path}.")));
            return Ok((json!({"files":count,"ok":false,"compiled":0}), None));
        }
        staged[&path] = body.clone();
        if let Some(test) = tests
            .iter_mut()
            .find(|name| name.strip_prefix("./") == Some(source.as_str()))
        {
            *test = format!("./{path}");
        }
    }
    let tree = tree::files(&staged).map_err(|_| "typescript_output_limit")?;
    let stage = tree::Scratch::new(control.scratch_base())?;
    tree::populate(&stage.0, &tree, false)?;
    Ok((
        json!({"files":count,"ok":true,"compiled":output.len()}),
        Some(stage),
    ))
}

fn assess(files: &tree::Files) -> Result<Value> {
    assess_controlled(files, &OrdinaryCheck)
}

fn assess_controlled(files: &tree::Files, control: &dyn CheckControl) -> Result<Value> {
    if control.stopped() { return Err("check_stopped"); }
    let work = tree::Scratch::new(control.scratch_base())?;
    tree::populate(&work.0, files, false)?;
    let configured = files.contains_key("tsconfig.json")
        && files.keys().any(|p| {
            p.rsplit_once('.')
                .is_some_and(|(_, s)| matches!(s, "ts" | "tsx" | "cts" | "mts"))
        });
    let (ok, raw) = run(&work.0, Task::Syntax(configured), control)?;
    if !ok {
        return Err("syntax_unavailable");
    }
    let result: Value = serde_json::from_str(&raw).map_err(|_| RUN)?;
    let mut syntax = result["syntax"].as_u64().ok_or(RUN)?;
    let mut errors = result["errors"].as_array().ok_or(RUN)?.clone();
    let mut contracts = Vec::new();
    let python = files
        .keys()
        .filter(|name| {
            name.rsplit_once('.')
                .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("py"))
        })
        .count();
    if python > 0 {
        let (ok, raw) = run(&work.0, Task::Python, control)?;
        if !ok {
            return Err("syntax_unavailable");
        }
        let checked: Value = serde_json::from_str(&raw).map_err(|_| RUN)?;
        if checked["syntax"].as_u64() != Some(python as u64) {
            return Err("syntax_unavailable");
        }
        syntax += python as u64;
        errors.extend_from_slice(checked["errors"].as_array().ok_or(RUN)?);
        errors.truncate(8);
        if let Some(rows) = checked["contracts"].as_array() {
            contracts.extend(
                rows.iter()
                    .take(10)
                    .filter_map(|row| contract_hint(row, files)),
            );
        }
    }
    if syntax == 0 {
        return Ok(
            json!({"ok":false,"kind":"none","syntax":0,"tests":0,"errors":["no_supported_files"]}),
        );
    }
    let mut tests: Vec<_> = files
        .keys()
        .filter(|name| node_test_file(name))
        .map(|name| format!("./{name}"))
        .collect();
    let python_tests: Vec<_> = files
        .keys()
        .filter(|name| python_test_file(name))
        .cloned()
        .collect();
    let compiled = if configured && errors.is_empty() {
        Some(typecheck(&work.0, files, &mut tests, &mut errors, control)?)
    } else {
        None
    };
    let test_root = compiled
        .as_ref()
        .and_then(|(_, tree)| tree.as_ref())
        .unwrap_or(&work);
    let report = |mut result: Value| {
        if let Some((receipt, _)) = &compiled {
            result["typescript"] = receipt.clone();
        }
        if !contracts.is_empty() {
            result["contracts"] = Value::Array(contracts);
        }
        Ok(result)
    };
    if !errors.is_empty() || tests.is_empty() && python_tests.is_empty() {
        return report(
            json!({"ok":errors.is_empty(),"kind":"syntax","syntax":syntax,"tests":0,"errors":errors}),
        );
    }
    if tests.len() + python_tests.len() > 128
        || tests
            .iter()
            .chain(&python_tests)
            .map(|s| s.len())
            .sum::<usize>()
            > 65536
    {
        return Err("check_test_limit");
    }
    let mut tested = 0;
    let mut failures = Vec::<String>::new();
    if !tests.is_empty() {
        match run(&test_root.0, Task::Tests(&tests), control) {
            Ok((success, raw)) => {
                tested += tests.len();
                // With isolation=none the Node runner registers a synthetic pass
                // named after a file that registered no tests. A clean exit alone
                // does not establish that an assertion ran.
                let implicit = raw
                    .lines()
                    .filter_map(|line| line.strip_prefix("# Subtest: "))
                    .filter(|name| {
                        tests
                            .iter()
                            .any(|s| name.trim_start_matches("./") == &s[2..])
                    })
                    .count();
                if !(success && passed(&raw, implicit)) {
                    if success && implicit > 0 {
                        failures.push("unverified_file_only".to_owned());
                    } else {
                        failures.extend(diagnostics(&raw, success));
                    }
                }
            }
            Err(code) => failures.push(code.to_owned()),
        }
    }
    let mut python_receipt = None;
    if !python_tests.is_empty() {
        // Keep the Python runner on the original source tree even for a mixed
        // project with TypeScript outputs staged separately for Node.
        let python_result =
            run(&work.0, Task::PythonTests(&python_tests), control).and_then(|(success, raw)| {
                if !success {
                    return Err("python_test_runtime");
                }
                python_test_result(&raw, python_tests.len(), files)
            });
        match python_result {
            Ok((receipt, issues)) => {
                tested += python_tests.len();
                failures.extend(issues);
                python_receipt = Some(receipt);
            }
            Err(code) => failures.push(code.to_owned()),
        }
    }
    let mut result = json!({"ok":failures.is_empty(),"kind":"tests","syntax":syntax,"tests":tested,"errors":failures});
    if let Some(receipt) = python_receipt {
        result["pythonTests"] = receipt;
    }
    report(result)
}

pub(super) fn background(files: &tree::Files, control: &dyn CheckControl) -> Reply {
    let _guard = SLOT.try_lock().map_err(|_| "studio_busy")?;
    let report = assess_controlled(files, control)?;
    if control.stopped() { return Err("check_stopped"); }
    Ok(report)
}

pub(super) fn symbols(files: &tree::Files, args: &[&str]) -> Reply {
    let _guard=SLOT.try_lock().map_err(|_|"studio_busy")?;
    let work=tree::Scratch::new(Path::new("/private/tmp"))?;
    tree::populate(&work.0,files,false)?;
    let (ok,raw)=run(&work.0,Task::Symbols(args),&OrdinaryCheck)?;
    if !ok { return Err("project_symbols_unavailable"); }
    serde_json::from_str(&raw).map_err(|_|"project_symbols_unavailable")
}

pub(crate) fn check(q: &Value) -> Reply {
    if !q.as_object().is_some_and(|obj| {
        obj.keys()
            .all(|k| matches!(k.as_str(), "op" | "files" | "baseline"))
    }) {
        return Err(RUN);
    }
    let _guard = SLOT.try_lock().map_err(|_| "studio_busy")?;
    let files = tree::files(&q["files"])?;
    let baseline = q.get("baseline").map(tree::files).transpose()?;
    let perform = |files: &tree::Files| {
        assess(files)
            .unwrap_or_else(|e| json!({"ok":false,"kind":"none","syntax":0,"tests":0,"errors":[e]}))
    };
    let prior = baseline.as_ref().map(perform);
    let mut current = perform(&files);
    if let Some(prior) = prior {
        if current["ok"] == true && !python_tests_retained(&prior, &current) {
            current["ok"] = json!(false);
            current["errors"]
                .as_array_mut()
                .ok_or(RUN)?
                .push(json!("python_test_coverage_regressed"));
        }
        current["baseline"] = prior
    }
    Ok(current)
}

#[cfg(test)]
mod typescript_checks {
    use super::*;

    #[test]
    fn configured_project_compiles_and_tests_only_disposable_outputs() {
        let mut files = json!({
            "tsconfig.json":"{ // project\n\"compilerOptions\":{\"strict\":true,\"module\":\"NodeNext\",\"target\":\"ES2022\",},}",
            "src/math.ts":"export enum Unit { Days=2 }\nexport function scale(x:number){return x*Unit.Days}",
            "tests/scale.test.ts":"import {test} from 'node:test';import {strictEqual} from 'node:assert';import {scale} from '../src/math.js';test('double',()=>strictEqual(scale(3),6))"
        });
        let check = |f: &Value| assess(&tree::files(f).unwrap()).unwrap();
        let good = check(&files);
        assert_eq!(
            good["typescript"],
            json!({"ok":true,"files":2,"compiled":2}),
            "{good}"
        );
        assert_eq!(good["tests"], 1);
        assert_eq!(good["ok"], true, "{good}");
        files["src/math.ts"] = json!("export function scale(x:string){return x+x}");
        let bad = check(&files);
        assert_eq!(bad["typescript"]["ok"], false, "{bad}");
        assert_eq!(bad["tests"], 0);
        assert!(
            bad["errors"][0].as_str().unwrap().contains("TS2345"),
            "{bad}"
        );
        files["src/math.ts"] = json!("export function scale(x:number){return x}");
        let wrong = check(&files);
        assert_eq!(wrong["typescript"]["ok"], true);
        assert_eq!(wrong["ok"], false, "{wrong}");
        assert_eq!(wrong["tests"], 1);
    }

    #[test]
    fn typecheck_never_runs_source_or_reads_external_config() {
        let mut files = json!({"tsconfig.json":"{}","mod.ts":"throw Error('must not run')"});
        let good = assess(&tree::files(&files).unwrap()).unwrap();
        assert_eq!(
            good["typescript"],
            json!({"ok":true,"files":1,"compiled":0}),
            "{good}"
        );
        assert_eq!(good["tests"], 0);
        files["tsconfig.json"] = json!("{\"extends\":\"../../outside.json\"}");
        let missing = assess(&tree::files(&files).unwrap()).unwrap();
        assert_eq!(missing["ok"], false, "{missing}");
        assert_eq!(missing["typescript"]["ok"], false);
    }
}

#[cfg(test)]
mod python_checks {
    use super::*;

    fn fragments(files: Value) -> Value {
        assess(&tree::files(&files).unwrap()).unwrap()
    }

    #[test]
    fn compiles_without_running_or_importing_local_sources() {
        let result = fragments(json!({
            "json.py":"raise SystemExit(7)",
            "ast.py":"raise SystemExit(8)",
            "check.py":"from absent_vendor import sample\nraise RuntimeError()",
            "tests/sample.py":"assert False",
            "marker.json":"{}"
        }));
        assert_eq!(
            result,
            json!({"ok":true,"kind":"syntax","syntax":5,"tests":0,"errors":[]})
        );
        let bad = fragments(
            json!({"bad.py":"return 3", "lib/broken.py":"if True\n    pass", "data.json":"{}"}),
        );
        assert_eq!(bad["syntax"], 3);
        assert_eq!(bad["ok"], false);
        let issues = bad["errors"].as_array().unwrap();
        assert_eq!(issues.len(), 2);
        assert!(issues[0].as_str().unwrap().starts_with("bad.py:1:"));
        assert!(issues[1].as_str().unwrap().starts_with("lib/broken.py:1:"));
        assert!(!bad.to_string().contains("/private/"));
    }

    #[test]
    fn diagnoses_direct_local_imports_and_skips_unknowns() {
        let result = fragments(json!({
            "plain.py":"from other import a as b\nx: int = 7\ndef f(): pass",
            "pkg/__init__.py":"",
            "pkg/tools.py":"class Marker: pass",
            "pkg/client.py":"from .tools import Marker as Label\nfrom .tools import typo as Other\nfrom .absent import f",
            "nested/plain.py":"local_only = 1",
            "nested/client.py":"from plain import local_only",
            "caller.py":"from plain import f as call, b, x\nfrom plain import missing as alias\nimport pkg.unknown as pkg_alias",
            "conditional.py":"if True: x = 1",
            "dynamic.py":"def __getattr__(key): return key",
            "star.py":"from somewhere import *",
            "valid.py":"from third_party.deep import function\nfrom pkg import tools\nfrom conditional import x\nfrom dynamic import field\nfrom star import name\ntry:\n    from plain import optional\nexcept ImportError:\n    pass"
        }));
        assert_eq!(result["ok"], false);
        assert_eq!(
            result["errors"],
            json!([
                "caller.py:2: plain.py does not define missing",
                "caller.py:3: missing local module pkg/unknown.py",
                "pkg/client.py:2: pkg/tools.py does not define typo",
                "pkg/client.py:3: missing local module pkg/absent.py"
            ])
        );
    }

    #[test]
    fn mixed_project_keeps_node_tests_and_counts_both_languages() {
        let result = fragments(json!({"valid.py":"raise AssertionError()",
            "tests/example.test.cjs":"require('node:test')('arithmetic',()=>require('node:assert').equal(1+2,3))"}));
        assert_eq!(
            result,
            json!({"ok":true,"kind":"tests","syntax":2,"tests":1,"errors":[]})
        );
    }

    #[test]
    fn unittest_executes_imported_project_behavior_and_counts_outcomes() {
        let mut files = json!({
            "src/inventory.py": "def amount(quantity):\n    return quantity * 3",
            "tests/test_inventory.py": r#"import unittest
from inventory import amount

class Inventory(unittest.TestCase):
    def test_amount(self):
        self.assertEqual(amount(7), 21)

    @unittest.skip('unavailable fixture')
    def test_deferred(self):
        self.fail('must skip')

    @unittest.expectedFailure
    def test_expected_failure(self):
        self.assertEqual(1, 2)
"#,
            "tests/example.test.cjs":"require('node:test')('arithmetic',()=>require('node:assert').equal(1+2,3))"
        });
        let good = fragments(files.clone());
        assert_eq!(good["ok"], true, "{good}");
        assert_eq!(good["kind"], "tests");
        assert_eq!(good["tests"], 2);
        assert_eq!(
            good["pythonTests"],
            json!({"files":1,"discovered":3,"started":3,"passed":1,"skipped":1,
            "expectedFailures":1,"unexpectedSuccesses":0,"failures":0,"errors":0,"ok":true})
        );
        files["src/inventory.py"] = json!("def amount(quantity):\n    return quantity * 2");
        let bad = fragments(files);
        assert_eq!(bad["ok"], false, "{bad}");
        assert_eq!(bad["tests"], 2);
        assert_eq!(bad["pythonTests"]["passed"], 0);
        assert_eq!(bad["pythonTests"]["failures"], 1);
        assert!(
            bad["errors"][0]
                .as_str()
                .unwrap()
                .starts_with("tests/test_inventory.py:6 ·"),
            "{bad}"
        );
        assert!(!bad.to_string().contains("/private/"));
    }

    #[test]
    fn empty_skipped_and_unimportable_python_suites_cannot_verify_a_project() {
        let empty = fragments(json!({"test_empty.py":"x = 1"}));
        assert_eq!(empty["ok"], false, "{empty}");
        assert_eq!(empty["pythonTests"]["discovered"], 0);
        assert_eq!(empty["errors"], json!(["no_passing_python_tests"]));
        let skipped = fragments(json!({"test_skip.py":r#"import unittest
@unittest.skip('pending')
class Pending(unittest.TestCase):
    def test_pending(self): self.fail()
"#}));
        assert_eq!(skipped["ok"], false, "{skipped}");
        assert_eq!(skipped["pythonTests"]["skipped"], 1);
        assert_eq!(skipped["pythonTests"]["passed"], 0);
        let missing =
            fragments(json!({"test_missing.py":"from missing_test_dependency import value"}));
        assert_eq!(missing["ok"], false, "{missing}");
        assert_eq!(missing["pythonTests"]["errors"], 1);
        assert!(missing["errors"][0]
            .as_str()
            .unwrap()
            .contains("ModuleNotFoundError"));
        let stopped = fragments(json!({"test_stopped.py":r#"import unittest
class EarlyStop(unittest.TestCase):
    def test_a(self): self._outcome.result.stop()
    def test_b(self): self.fail('not executed')
"#}));
        assert_eq!(stopped["pythonTests"]["passed"], 1, "{stopped}");
        assert_eq!(stopped["pythonTests"]["started"], 1);
        assert_eq!(stopped["pythonTests"]["discovered"], 2);
        assert_eq!(stopped["ok"], false);
        assert_eq!(stopped["errors"], json!(["python_test_suite_incomplete"]));
    }

    #[test]
    fn unittest_in_the_native_check_has_no_host_read_write_network_or_child_process_privileges() {
        let result = fragments(
            json!({"test_boundary.py":r#"import os, socket, subprocess, sys, unittest
class Boundary(unittest.TestCase):
    def test_boundary(self):
        for action in (
            lambda: open('/etc/passwd','rb'),
            lambda: open('created.txt','w'),
            lambda: socket.create_connection(('127.0.0.1', 9), timeout=0.2),
            lambda: subprocess.run([sys.executable,'-c','pass'],check=True),
        ):
            with self.assertRaises(OSError): action()
        self.assertFalse(os.path.exists('created.txt'))
"#}),
        );
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["pythonTests"]["passed"], 1);
    }

    #[test]
    fn skipping_previous_passing_cases_is_not_a_verified_revision() {
        let _serial = super::super::tests::ISOLATION_TEST.lock().unwrap();
        let mut files = json!({
            "feature.py":"enabled = True",
            "test_feature.py":r#"import unittest
from feature import enabled
class Feature(unittest.TestCase):
    def test_current(self): self.assertIsNotNone(enabled)
    @unittest.skipUnless(enabled, 'disabled')
    def test_retained(self): self.assertTrue(enabled)
"#
        });
        let before = files.clone();
        files["feature.py"] = json!("enabled = False");
        let result = check(&json!({"op":"check","files":files,"baseline":before})).unwrap();
        assert_eq!(result["baseline"]["pythonTests"]["passed"], 2, "{result}");
        assert_eq!(result["pythonTests"]["passed"], 1);
        assert_eq!(result["pythonTests"]["skipped"], 1);
        assert_eq!(result["ok"], false);
        assert_eq!(result["errors"], json!(["python_test_coverage_regressed"]));
    }

    #[test]
    fn local_contracts_find_the_caller_and_name_the_provider_without_executing_it() {
        let result = fragments(json!({
            "stock/__init__.py":"",
            "stock/catalog.py":r#"class Catalog:
    def __init__(self, region, *, currency="hidden default"): pass
    def open_store(self, group, /, *, day): pass
    def prices(self): pass
raise SystemExit(8)"#,
            "stock/report.py":r#"from .catalog import Catalog as Store
class Report:
    def __init__(self):
        self.book = Store()
    def run(self):
        self.book.load_store("hidden input")
        self.book.open_store("group")
        self.book.prices()
"#
        }));
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["kind"], "syntax");
        assert_eq!(result["tests"], 0);
        assert_eq!(result["errors"], json!([]));
        let hints = result["contracts"].as_array().unwrap();
        assert_eq!(hints.len(), 3, "{hints:?}");
        for (i, hint) in hints.iter().enumerate() {
            assert_eq!(hint["caller"], "stock/report.py");
            assert_eq!(hint["provider"], "stock/catalog.py");
            assert_eq!(hint["line"], [4, 6, 7][i]);
            assert_eq!(hint.as_object().unwrap().len(), 4);
        }
        let reason = |i: usize| hints[i]["reason"].as_str().unwrap();
        assert!(reason(0).contains("missing required argument region"));
        assert!(reason(0).contains("Catalog.__init__(self, region, *, currency=...) at line 2"));
        assert!(reason(1).contains("no declared method load_store"));
        assert!(reason(1).contains("open_store(self, group, /, *, day) at line 3"));
        assert!(reason(2).contains("missing required argument day"));
        assert!(!result.to_string().contains("hidden"));
    }

    #[test]
    fn known_receivers_check_exact_binding_rules_and_keep_real_test_results() {
        let result = fragments(json!({
            "orders.py":r#"class Basket:
    def add(self, key, /, price=1, *, count=1): pass
    async def commit(self, tag, *args, day, **options): pass
"#,
            "desk.py":r#"import orders as inventory
cart = inventory.Basket()
cart.add(4)
cart.add(4, 5, count=7)
cart.add(key=4)
cart.add(4, 5, price=4)
cart.add(4, 5, 6)
inventory.Basket(1)
async def checkout():
    await cart.commit('label', 3, 4, day=7, optional=True)
    await cart.commit('label')
    inventory.Basket().unknown()
"#,
            "demo.test.cjs":"require('node:test')('demo',()=>require('node:assert').strictEqual(2,2))"
        }));
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["tests"], 1);
        assert_eq!(result["kind"], "tests");
        let hints = result["contracts"].as_array().unwrap();
        assert_eq!(hints.len(), 6, "{hints:?}");
        for (i, (line, reason)) in [
            (5, "unexpected keyword key"),
            (6, "multiple values for price"),
            (7, "too many positional arguments"),
            (8, "takes no arguments"),
            (11, "missing required argument day"),
            (12, "no declared method unknown"),
        ]
        .iter()
        .enumerate()
        {
            assert_eq!(hints[i]["line"], *line);
            assert!(
                hints[i]["reason"].as_str().unwrap().contains(reason),
                "{hints:?}"
            );
        }
    }

    #[test]
    fn ambiguous_bindings_dynamic_receivers_and_inheritance_are_not_contracts() {
        let result = fragments(json!({
            "providers.py":r#"class Plain:
    def __init__(self, name): self.handler = name
    @staticmethod
    def join(value): pass
class Proxy:
    def __getattr__(self, key): pass
class Dynamic:
    def __init__(self): setattr(self, 'run', 1)
class Derived(Base): pass
@decorated
class Record: pass
class Factory:
    def __new__(cls): pass
"#,
            "consumer.py":r#"from providers import Plain, Proxy, Dynamic, Derived, Record, Factory
def local(Plain): Plain().run()
def other():
    Plain = elsewhere
    Plain().run()
def caller(*args, **kwargs):
    Plain(*args)
    Plain(**kwargs)
    Plain("x").join()
    Plain("x").handler()
    Proxy().run()
    Derived(42).run()
    Record(1).run()
    Dynamic().run()
    Factory().run()
    if test: maybe = Plain("x")
    maybe.run()
    variable = Plain("x")
    variable = elsewhere
    variable.run()
class Page:
    def __init__(self): self.book = Plain("x")
    def swap(self): self.book = elsewhere
    def show(self): self.book.run()
"#
        }));
        assert_eq!(
            result,
            json!({"ok":true,"kind":"syntax","syntax":2,"tests":0,"errors":[]})
        );
    }

    #[test]
    fn package_members_and_explicit_aliases_resolve_without_following_dynamic_exports() {
        let result = fragments(json!({
            "parts/__init__.py":"class Box: pass",
            "parts/factory.py":"class Bin:\n    def write(self, text): pass",
            "client.py":r#"import parts as module
from parts import factory as shop
module.Box(1)
shop.Bin().write()
shop.Bin.injected = lambda self: None
shop.Bin().injected()
def reader(shop):
    shop.Bin().write()
"#
        }));
        assert_eq!(result["ok"], true, "{result}");
        let hints = result["contracts"].as_array().unwrap();
        assert_eq!(hints.len(), 2, "{result}");
        assert_eq!(hints[0]["provider"], "parts/__init__.py");
        assert_eq!(hints[0]["line"], 3);
        assert_eq!(hints[1]["provider"], "parts/factory.py");
        assert_eq!(hints[1]["line"], 4);
    }

    #[test]
    fn hints_are_bounded_optional_and_independent_of_javascript_failures() {
        let result = fragments(json!({
            "tools.py":"class Meter: pass",
            "read.py":format!("from tools import Meter\n{}","Meter(42)\n".repeat(30)),
            "failed.test.cjs":"require('node:test')('real failure',()=>{throw Error('actual')})",
        }));
        assert_eq!(result["ok"], false);
        assert_eq!(result["kind"], "tests");
        assert!(result["errors"].to_string().contains("actual"));
        assert_eq!(result["contracts"].as_array().unwrap().len(), 10);
        let oversized = fragments(json!({"tools.py":"class Meter: pass",
            "read.py":format!("from tools import Meter\nMeter(42)\nvalues=[{}]\n","1,".repeat(45000))}));
        assert_eq!(
            oversized,
            json!({"ok":true,"kind":"syntax","syntax":2,"tests":0,"errors":[]})
        );
    }
}
