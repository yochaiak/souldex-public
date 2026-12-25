//! Local prerequisites for the tools shipped in this binary. No workspace
//! files, chat database, model, browser session or network request is needed.
//! Availability describes an installed route, not a successful task.
use super::Reply;
use serde_json::json;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const PY: &str = "/opt/homebrew/bin/python3.14";
const CAS: &str = "/opt/homebrew/bin/python3.11";
const CLT: &str = "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python";
const PY_SERVER: &str = "/opt/homebrew/opt/python@3.14/Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python";
const SANDBOX: &str = "/usr/bin/sandbox-exec";
const PROFILE: &str =
    "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)";
const CHROME: &str = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// Load the embedded worker itself, including its version checks. Keep
// the process entry point inert and exercise a fixed, bounded operation.
const CHECK_MATH: &str = concat!(
    "__name__ = 'capability_probe'\n",
    include_str!("../../../scripts/calculate.py"),
    "\nassert compute({'action':'evaluate','expression':'1+1'}) == 2"
);
const CHECK_OFFICE: &str = "import sys; sys.path.append(sys.argv[1]); import defusedxml, lxml.etree, openpyxl, PIL.Image, pptx, xlsxwriter";

fn executable(path: &str) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// Drawings come from the chat model. It runs with the app's own Ollama and only
/// without such a folder with the one of this Mac, the same order as the worker.
fn chat_runtime(own: Option<std::path::PathBuf>) -> bool {
    match own.filter(|folder| folder.symlink_metadata().is_ok()) {
        Some(folder) => folder.join("ollama").to_str().is_some_and(executable),
        None => ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"].into_iter().any(executable),
    }
}

fn installed(path: &str, base: &str) -> bool {
    executable(path) && fs::canonicalize(path).is_ok_and(|p| p.starts_with(base))
}

fn library(root: &Path, package: &str, entry: &str) -> bool {
    let dir = root.join(package);
    dir.canonicalize().as_ref().ok() == Some(&dir) && dir.join(entry).is_file()
}

// Fixed startup/import probes run without network, child processes,
// writable files, user environment variables or arbitrary argument input.
fn probe(program: &str, args: &[&str]) -> bool {
    if !executable(program) {
        return false;
    }
    let Ok(mut child) = Command::new(SANDBOX)
        .args(["-p", PROFILE, program])
        .args(args)
        .current_dir("/")
        .env_clear()
        .env("HOME", "/nonexistent")
        .env("LANG", "en_US.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => thread::sleep(Duration::from_millis(15)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

fn office_ready(office: &Path) -> bool {
    office.to_str().is_some_and(|path| {
        library(office, "pptx", "__init__.py")
            && library(office, "xlsxwriter", "__init__.py")
            && probe(CAS, &["-IBS", "-c", CHECK_OFFICE, path])
    })
}

// The release probe exercises the same sandbox paths an installed app will
// use. Neither a missing wheel nor a failed import can activate a release.
pub(super) fn python_assets_ready() -> bool {
    super::runtime_assets::office().is_ok_and(|office| office_ready(&office))
        && super::data::available()
}

#[derive(Clone, Copy)]
struct Imports {
    data: bool,
    ssl: bool,
    node: bool,
    math: bool,
    office: bool,
    docx: bool,
}

fn imports(office: Option<&Path>, node: Option<&Path>) -> Result<Imports, &'static str> {
    // Coalesce concurrent reads and re-check costly imports after a short
    // interval. File, framework and permission checks below always run.
    static CACHE: Mutex<Option<(Instant, Imports)>> = Mutex::new(None);
    let mut slot = CACHE.lock().map_err(|_| "capability_probe")?;
    if let Some((at, result)) = *slot {
        if at.elapsed() < Duration::from_secs(30) {
            return Ok(result);
        }
    }
    let result = thread::scope(|scope| {
        let data = scope.spawn(super::data::available);
        let math = scope.spawn(|| probe(CAS, &["-IBS", "-c", CHECK_MATH]));
        let office = scope.spawn(|| office.is_some_and(office_ready));
        let ssl = probe(
            PY,
            &[
                "-IBS",
                "-c",
                "import ssl, http.client; assert ssl.create_default_context().get_ca_certs()",
            ],
        );
        let node = node.and_then(Path::to_str).is_some_and(|path| {
            probe(path, &["--permission", "--no-addons", "--version"])
        });
        let docx = probe(CLT, &["-IBS", "-c", "import zipfile, xml.parsers.expat"]);
        Imports {
            data: data.join().unwrap_or(false),
            ssl,
            node,
            docx,
            math: math.join().unwrap_or(false),
            office: office.join().unwrap_or(false),
        }
    });
    *slot = Some((Instant::now(), result));
    Ok(result)
}

#[cfg(target_os = "macos")]
fn vision() -> bool {
    use objc2::runtime::AnyClass;
    [
        c"VNImageRequestHandler",
        c"VNClassifyImageRequest",
        c"VNRecognizeTextRequest",
    ]
    .iter()
    .all(|name| AnyClass::get(name).is_some())
}

#[cfg(not(target_os = "macos"))]
fn vision() -> bool {
    false
}

// Query the running Mac. No machine identifiers, process list, paths or
// hardware claims inferred from the name of a model reach the renderer.
#[cfg(target_os = "macos")]
fn resource(name: &std::ffi::CStr) -> Option<u64> {
    let mut bytes = [0_u8; 8];
    let mut length = bytes.len();
    // SAFETY: NUL-terminated key, live bounded result buffer, read only.
    let status = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            bytes.as_mut_ptr().cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    };
    if status != 0 {
        return None;
    }
    match length {
        4 => Some(u32::from_ne_bytes(bytes[..4].try_into().ok()?) as u64),
        8 => Some(u64::from_ne_bytes(bytes)),
        _ => None,
    }
}

#[cfg(not(target_os = "macos"))]
fn resource(_: &std::ffi::CStr) -> Option<u64> {
    None
}

/// Memory of this Mac in bytes, or 0 when it cannot be read.
pub(super) fn memory() -> u64 {
    resource(c"hw.memsize").unwrap_or(0)
}

pub(super) fn hardware() -> serde_json::Value {
    let logical = resource(c"hw.logicalcpu")
        .or_else(|| thread::available_parallelism().ok().map(|n| n.get() as u64));
    let pressure = match resource(c"kern.memorystatus_vm_pressure_level") {
        Some(1) => "normal",
        Some(2) => "warning",
        Some(4) => "critical",
        _ => "unknown",
    };
    let mut values = json!({
        "memoryBytes": resource(c"hw.memsize"),
        "logicalCores": logical,
        "physicalCores": resource(c"hw.physicalcpu"),
        "performanceCores": resource(c"hw.perflevel0.physicalcpu"),
        "memoryPressure": pressure
    });
    if let Some(map) = values.as_object_mut() {
        map.retain(|_, value| !value.is_null());
    }
    values
}

pub(super) fn discover() -> Reply {
    let private = crate::runtime_layout::Layout::current(&crate::harness::root())
        .and_then(|layout| layout.journal(crate::runtime_layout::Journal::Studio)).ok();
    let office = super::runtime_assets::office().ok();
    let node_path = super::runtime_assets::node().ok();
    let loaded = imports(office.as_deref(), node_path.as_deref())?;
    let sandbox = executable(SANDBOX);
    let py = executable(PY);
    let python = py && sandbox && installed(PY_SERVER, "/opt/homebrew/Cellar/python@3.14");
    let node = loaded.node && node_path.is_some();
    let typescript = node
        && sandbox
        && super::runtime_assets::compiler_libraries().is_ok();
    let preview = node
        && executable(CHROME)
        && super::runtime_assets::browser_directory().is_ok();
    let poppler = "/opt/homebrew/Cellar/poppler";
    let pdf = sandbox
        && installed("/opt/homebrew/bin/pdfinfo", poppler)
        && installed("/opt/homebrew/bin/pdftotext", poppler);
    let docx = loaded.docx
        && sandbox
        && installed(
            CLT,
            "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework",
        );
    let math = loaded.math
        && executable(CAS)
        && Path::new("/opt/homebrew/lib/python3.11/site-packages/sympy/__init__.py").is_file();
    let office = !super::documents::OFFICE.is_empty()
        && loaded.office
        && sandbox
        && executable(CAS)
        && office.as_deref().is_some_and(|office| library(office, "pptx", "__init__.py")
            && library(office, "xlsxwriter", "__init__.py"));
    let web = !super::local_only() && loaded.ssl && py;
    let vision = vision();
    let memory = private.as_deref().and_then(|p| p.symlink_metadata().ok()).is_some_and(|m| {
        m.is_dir() && m.permissions().mode() & 0o077 == 0 && !m.permissions().readonly()
    }) && rusqlite::Connection::open_in_memory()
        .and_then(|db| db.execute_batch("CREATE TABLE probe (id INTEGER PRIMARY KEY)"))
        .is_ok();
    let soul = crate::soul::context(&json!({"channels":[[1]]}))["ok"] == true
        && crate::soul::scope(&json!({"scope":"logic","observations":[]}))["ok"] == true;
    let projective_law = crate::soul::projective(&json!({"anchors":[["1","12"],["2","6"],["3","4"],["4","3"]],
        "evaluate":["5","0"]}));
    let projective_law = projective_law["status"] == "learned"
        && projective_law["values"] == json!([["12","5"],null]);
    let os = match std::env::consts::OS {
        "macos" => "macOS",
        os => os,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        arch => arch,
    };
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "platform": format!("{os} {arch}"),
        "hardware": hardware(),
        "tools": {
            "data": loaded.data,
            "publicWeb": web,
            "commons": super::web::COMMONS && web && vision,
            "math": math,
            "illustration": py && sandbox && chat_runtime(super::runtime_assets::ollama()),
            "vision": vision,
            "imageEdit": vision && memory,
            "semantic": super::semantic::available(),
            "pdfRead": pdf,
            "docxRead": docx,
            "pdfWrite": preview,
            "docxWrite": sandbox && py,
            "office": office,
            "preview": preview,
            "project": sandbox && py && (python || node),
            "python": python,
            "typescript": typescript,
            "node": node,
            "soul": soul,
            "projectiveLaw": projective_law,
            "modelManager": py && memory,
            "readAloud": sandbox && executable("/usr/bin/say"),
            "backgroundChecks": memory && executable("/bin/launchctl")
                && std::env::current_exe().ok().and_then(|p|p.parent().map(|d|d.join("SOULDEX-Watch")))
                    .and_then(|p|p.to_str().map(executable)).unwrap_or(false),
            "memory": memory
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drawings_need_the_ollama_that_the_chat_uses() {
        let scratch = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let own = scratch.0.join("ollama");
        let mac = ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"].into_iter().any(executable);
        assert_eq!(chat_runtime(None), mac);
        assert_eq!(chat_runtime(Some(own.clone())), mac);
        // A folder of the app that lost its program never falls back to the Mac's.
        fs::create_dir(&own).unwrap();
        assert!(!chat_runtime(Some(own.clone())));
        fs::write(own.join("ollama"), "fixture").unwrap();
        assert!(!chat_runtime(Some(own.clone())));
        fs::set_permissions(own.join("ollama"), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(chat_runtime(Some(own)));
    }

    #[test]
    fn discovery_reports_only_installed_runtime_flags() {
        let result = discover().unwrap();
        assert_eq!(result["version"], env!("CARGO_PKG_VERSION"));
        let flags = result["tools"].as_object().unwrap();
        assert_eq!(flags.len(), 24);
        assert!(flags.values().all(|v| v.is_boolean()));
        assert_eq!(flags["soul"], true);
        assert_eq!(flags["projectiveLaw"], true);
        assert!(!result.to_string().contains('/'));
        assert!(!executable("/nonexistent/souldex/bin"));
        assert!(!library(Path::new("/nonexistent"), "pkg", "foo"));
        assert_eq!(discover().unwrap()["tools"], result["tools"]);
        assert!(result["hardware"]["logicalCores"].as_u64().unwrap() >= 1);
        #[cfg(target_os = "macos")]
        assert!(result["hardware"]["memoryBytes"].as_u64().unwrap() > 0);
        println!("{result}");
    }
}
