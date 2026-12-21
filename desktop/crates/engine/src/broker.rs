// Fixed capabilities only. Candidate data enters the guest over a pipe.
use super::*;
use std::{
    io::Read,
    os::unix::process::CommandExt,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
pub const PIN: &str = "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b";
pub const GUEST: &str = "bd20c30febf01f244e7de504f86c5696305e954d51ff15026be58b800203914c";
pub fn available() -> bool {
    let home = std::env::var_os("HOME").unwrap_or_default();
    runtime_layout::Layout::current(Path::new(ROOT))
        .and_then(|layout| layout.asset_file(Path::new("adapters/local.py")))
        .is_ok()
        && fs::read(
            Path::new(&home).join(".ollama/models/manifests/registry.ollama.ai/library/gemma4/12b"),
        )
        .is_ok_and(|b| hash(b) == PIN)
}

pub fn guest_available() -> bool {
    let Ok(layout) = runtime_layout::Layout::current(Path::new(ROOT)) else {
        return false;
    };
    let Ok(manifest) = layout.asset_file(Path::new("workers/guest/.local/identity.json")) else {
        return false;
    };
    let mut identity = Vec::new();
    if !File::open(manifest)
        .and_then(|f| f.take(4096).read_to_end(&mut identity))
        .is_ok_and(|len| len < 4096 && hash(identity) == GUEST)
    {
        return false;
    }
    // The runner still verifies the whole guest identity before launch. A
    // source-only package need not ship the separately prepared VM artifacts.
    [
        "workers/guest/VM.swift",
        "workers/guest/assets.json",
        "workers/guest/build",
        "workers/guest/fetch.py",
        "workers/guest/identity",
        "workers/guest/init.go",
        "workers/guest/pack.py",
        "workers/guest/run",
        "workers/guest/seal.py",
        "workers/guest/vz.entitlements",
        "workers/guest/.local/vm",
        "workers/guest/.local/vmlinux",
        "workers/guest/.local/boot.cpio",
    ]
        .iter().all(|path| layout.asset_file(Path::new(path)).is_ok())
}
pub trait Model {
    fn infer(
        &mut self,
        prompt: &str,
        seed: u64,
        output: u64,
        input: u64,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value>;
}
pub struct Local;
// Sample host pressure while a child is active. A warning revokes the job,
// even when the controller has not yet seen a model token.
#[cfg(target_os = "macos")]
fn normal_pressure() -> bool {
    let mut value: libc::c_int = 0;
    let mut n = std::mem::size_of_val(&value);
    // SAFETY: sysctl receives a writable int and its exact size. No new value.
    let rc = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&mut value as *mut libc::c_int).cast(),
            &mut n,
            std::ptr::null_mut(),
            0,
        )
    };
    rc == 0 && n == std::mem::size_of_val(&value) && value == 1
}
#[cfg(not(target_os = "macos"))]
fn normal_pressure() -> bool {
    false
}
pub fn process(
    cmd: &mut Command,
    q: &Value,
    timeout: u64,
    alive: &dyn Fn() -> bool,
) -> Result<(Value, Value)> {
    ensure!(alive(), "revoked");
    ensure!(normal_pressure(), "host memory pressure or missing counter");
    let mut p = cmd
        .env_clear()
        .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        .env("HOME", std::env::var_os("HOME").context("home")?)
        .env("LANG", "en_US.UTF-8")
        .env("SDX_GUEST_DIGEST", GUEST)
        .current_dir(runtime_layout::Layout::current(Path::new(ROOT))?.assets()?)
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut output = p.stdout.take().unwrap().take(262145);
    let mut errors = p.stderr.take().unwrap().take(16385);
    let mut input = p.stdin.take().unwrap();
    let mut bytes = serde_json::to_vec(q)?;
    bytes.push(b'\n');
    let writer = thread::spawn(move || input.write_all(&bytes));
    let rd = thread::spawn(move || {
        let mut s = Vec::new();
        output.read_to_end(&mut s).map(|_| s)
    });
    let er = thread::spawn(move || {
        let mut s = Vec::new();
        errors.read_to_end(&mut s).map(|_| s)
    });
    let start = Instant::now();
    let pid = p.id() as i32;
    let status = loop {
        if let Some(status) = p.try_wait()? {
            break status;
        }
        let healthy = normal_pressure();
        if !healthy || start.elapsed().as_millis() > timeout as u128 || !alive() {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
            let _ = p.wait();
            ensure!(healthy, "worker stopped under host memory pressure");
            bail!("worker cancelled or deadline exceeded")
        }
        thread::sleep(Duration::from_millis(40));
    };
    let _ = writer.join();
    let out = rd.join().unwrap()?;
    let err = er.join().unwrap()?;
    ensure!(
        out.len() <= 262144 && err.len() <= 16384,
        "worker output over budget"
    );
    let meta = serde_json::from_slice::<Value>(&err).unwrap_or_default();
    let v = serde_json::from_slice::<Value>(&out).unwrap_or_default();
    if !status.success() {
        if v["error"].is_string() {
            bail!("local adapter: {}", v["error"])
        }
        if meta["error"].as_str().is_some_and(|reason| {
            reason.starts_with("node:")
                || matches!(
                    reason,
                    "invalid job output"
                        | "invalid result"
                        | "output limit"
                        | "wall limit"
                        | "cpu limit"
                )
        }) && meta["guest_cpu_us"].as_u64().is_some_and(|n| n > 0)
        {
            return Ok((json!({"failure":"candidate did not run"}), meta));
        }
        bail!("worker unavailable or failed ({status}): {}", meta["error"])
    }
    ensure!(!v.is_null() && alive(), "empty or revoked response");
    Ok((v, meta))
}
impl Model for Local {
    fn infer(
        &mut self,
        prompt: &str,
        seed: u64,
        output: u64,
        input: u64,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value> {
        let schema = json!({"type":"object","additionalProperties":false,"required":["label","diagnosis","search","replacement"],
    "properties":{"label":{"type":"string","enum":["record","completion","echo","preservation","clean","repair"]},
       "diagnosis":{"type":"string"},"search":{"type":"string","pattern":"^(@L[1-9][0-9]*(-L[1-9][0-9]*)?)?$"},"replacement":{"type":"string"}}});
        let opts = json!({"model":MODEL,"digest":PIN,"prompt":prompt,"seed":seed,"max_output":output,"max_input":input,"schema":schema});
        let adapter = runtime_layout::Layout::current(Path::new(ROOT))?
            .asset_file(Path::new("adapters/local.py"))?;
        Ok(process(
            Command::new("/opt/homebrew/bin/python3")
                .args(["-I", "-B"])
                .arg(adapter),
            &opts,
            300000,
            alive,
        )?
        .0)
    }
}
pub fn guest(files: &Value, alive: &dyn Fn() -> bool) -> Result<(Value, Value)> {
    let mut cmd = Command::new(
        runtime_layout::Layout::current(Path::new(ROOT))?
            .asset_file(Path::new("workers/guest/run"))?,
    );
    let (observed, meta) = process(
        &mut cmd,
        &json!({"files":files,"entry":"check.ts","cpu_ms":8000,"wall_ms":30000}),
        32000,
        alive,
    )?;
    ensure!(
        meta["guest_cpu_us"].as_u64().is_some_and(|n| n > 0)
            && meta["guest_peak_kib"].as_u64().is_some_and(|v| v > 0),
        "unmetered check"
    );
    Ok((observed, meta))
}
