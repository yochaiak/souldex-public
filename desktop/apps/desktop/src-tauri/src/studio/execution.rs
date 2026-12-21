//! A project is staged from a validated immutable snapshot. A model can
//! propose arguments, but never select the host directory or issue grants.
use super::{checks, key, outputs, package_scripts, restart, tree, Reply, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

const RUNNER: &str = include_str!("../../../scripts/execute-project.py");
const FAILED: &str = "runtime_unavailable";
const INVALID: &str = "runtime_invalid";
const BUSY: &str = "runtime_busy";
const APPROVAL_TTL: Duration = Duration::from_secs(900);
const INVALID_GRANT: &str = "permission_invalid";
static POLICY: Mutex<Policy> = Mutex::new(Policy {
    mode: "auto",
    pending: None,
});
static ACTIVE: Mutex<Option<Session>> = Mutex::new(None);
struct Grant {
    session: String,
    token: String,
    fingerprint: [u8; 32],
    expires: Instant,
}
struct Policy {
    mode: &'static str,
    pending: Option<Grant>,
}
struct Process(Child);
impl Process {
    fn finish(&mut self) -> bool {
        // The trusted supervisor exits normally only after its server has
        // been reaped. A forced or uncertain stop cannot produce a snapshot.
        self.0.stdin.take();
        let deadline = Instant::now() + Duration::from_secs(1);
        while Instant::now() < deadline {
            match self.0.try_wait() {
                Ok(Some(status)) => return status.success(),
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                Err(_) => return false,
            }
        }
        false
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        self.0.stdin.take();
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            // Only our private supervisor. It cleans up its worker on EOF
            // or TERM. Escalate only to its own process group on timeout.
            let pid = self.0.id() as i32;
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
            let since = Instant::now();
            while since.elapsed() < Duration::from_secs(2) {
                if matches!(self.0.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            unsafe {
                libc::killpg(pid, libc::SIGKILL);
            }
            let _ = self.0.wait();
        }
    }
}
struct Session {
    id: String,
    digest: [u8; 32],
    process: Option<Process>,
    port: Option<u16>,
    stage: tree::Scratch,
    invoked: bool,
    installed: bool,
    logs: Arc<Mutex<Diagnostics>>,
    launch: Option<restart::Launch>,
    replay: Option<restart::Ticket>,
    restored: bool,
    reader: Option<std::thread::JoinHandle<()>>,
}

impl Session {
    // The stage is disposable. Inspect only after the authorized worker
    // has stopped and the supervisor's last diagnostic has been consumed.
    // Restored data must never count as a fresh output.
    fn observe_on_close(&mut self) -> Option<outputs::Counts> {
        if self.restored || self.port.is_none() {
            return None;
        }
        let launch = self.launch.as_ref()?;
        let process = self.process.as_mut()?;
        if process.0.try_wait().ok()?.is_some() {
            return None;
        }
        process.0.stdin.as_mut()?.write_all(b"F").ok()?;
        if !process.finish() {
            return None;
        }
        self.reader.take()?.join().ok()?;
        let logs = self.logs.lock().ok()?;
        if !logs.stopped || logs.terminal.is_some() {
            return None;
        }
        outputs::observe(&self.stage.0, &launch.files)
    }

    fn prepare_restart(&mut self) -> Result<usize> {
        let launch = self.launch.take().ok_or(INVALID)?;
        let mut process = self.process.take().ok_or(INVALID)?;
        if !process.finish() {
            return Err(FAILED);
        }
        let ticket = restart::Ticket::capture(&self.stage.0, &launch, self.installed)?;
        let count = ticket.count();
        // The new scratch contains only the original source until the next
        // command has independently passed approval. Never reuse dependencies.
        let stage = tree::Scratch::new(Path::new("/private/tmp"))?;
        tree::populate(&stage.0, &launch.files, false)?;
        self.stage = stage;
        self.port = None;
        self.invoked = false;
        self.installed = false;
        self.logs = Default::default();
        self.replay = Some(ticket);
        self.restored = true;
        self.reader = None;
        Ok(count)
    }
}

fn store(id: &str) -> Reply {
    let mut active = ACTIVE.lock().map_err(|_| FAILED)?;
    let Some(session) = active
        .as_mut()
        .filter(|s| s.id == id && s.launch.is_some() && s.port.is_some())
    else {
        return Ok(json!({"ok":false,"stored":0}));
    };
    match session.prepare_restart() {
        Ok(n) => Ok(json!({"ok":true,"stored":n})),
        Err(_) => {
            active.take();
            Ok(json!({"ok":false,"stored":0}))
        }
    }
}

// The project never owns either side of this channel. The supervisor
// answers a single-byte request, or sends a last record on unexpected exit.
#[derive(Default)]
struct Diagnostics {
    stopped: bool,
    terminal: Option<Value>,
    waiter: Option<mpsc::Sender<Value>>,
}
fn read_record(reader: &mut impl BufRead) -> Option<Value> {
    let mut bytes = Vec::new();
    reader.take(128 * 1024).read_until(b'\n', &mut bytes).ok()?;
    if bytes.last() != Some(&b'\n') {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}
fn monitor_logs(mut reader: impl BufRead, logs: Arc<Mutex<Diagnostics>>) {
    while let Some(data) = read_record(&mut reader) {
        let Some(output) = data["output"]
            .as_str()
            .filter(|s| s.chars().count() <= 3000)
        else {
            break;
        };
        if data["diagnostic"] != true {
            break;
        }
        let Ok(mut state) = logs.lock() else { break };
        if data["stopped"] == true && data["terminal"] == false && output.is_empty() {
            state.stopped = true;
            break;
        }
        let result =
            json!({"ok":true,"output":output,"peakRssBytes":data["peakRssBytes"].as_u64()});
        if let Some(waiting) = state.waiter.take() {
            let _ = waiting.send(result.clone());
        }
        if data["terminal"] == true {
            state.terminal = Some(result);
            break;
        }
    }
    if let Ok(mut state) = logs.lock() {
        state.waiter.take();
    }
}
fn diagnostics(id: &str) -> Reply {
    let empty = json!({"ok":false,"output":""});
    let (tx, rx) = mpsc::channel();
    let logs = {
        let mut active = ACTIVE.lock().map_err(|_| FAILED)?;
        let Some(session) = active.as_mut().filter(|s| s.id == id && s.port.is_some()) else {
            return Ok(empty);
        };
        let mut state = session.logs.lock().map_err(|_| FAILED)?;
        if let Some(last) = &state.terminal {
            return Ok(last.clone());
        }
        if state.waiter.is_some() {
            return Ok(empty);
        }
        state.waiter = Some(tx);
        // At most one byte is outstanding. A failed write may race a
        // terminal record already on its way from the supervisor.
        if let Some(stdin) = session.process.as_mut().and_then(|p| p.0.stdin.as_mut()) {
            let _ = stdin.write_all(b"D");
        }
        session.logs.clone()
    };
    // Never hold ACTIVE while waiting. Cancellation must remain immediate.
    let result = rx
        .recv_timeout(Duration::from_millis(500))
        .unwrap_or_else(|_| empty.clone());
    if ACTIVE
        .lock()
        .map_err(|_| FAILED)?
        .as_ref()
        .is_some_and(|s| Arc::ptr_eq(&s.logs, &logs))
    {
        Ok(result)
    } else {
        Ok(empty)
    }
}

pub(crate) fn port(id: &str) -> Result<u16> {
    let mut state = ACTIVE.lock().map_err(|_| FAILED)?;
    let session = state.as_mut().filter(|s| s.id == id).ok_or(INVALID)?;
    let port = session.port.ok_or(INVALID)?;
    match session.process.as_mut().ok_or(INVALID)?.0.try_wait() {
        Ok(None) => Ok(port),
        _ => Err("runtime_exited"),
    }
}

impl Policy {
    fn update(&mut self, q: &Value) -> Reply {
        if let Some(mode) = q.get("mode") {
            self.mode = match mode.as_str() {
                Some("ask") => "ask",
                Some("auto") => "auto",
                Some("full") => "full",
                _ => return Err(INVALID),
            };
            self.pending = None;
        }
        Ok(
            json!({"mode":self.mode,"isolated":std::env::var_os("SOULDEX_STUDIO_NAMESPACE").is_some()}),
        )
    }
    fn permit(
        &mut self,
        q: &Value,
        files: &tree::Files,
        action: &str,
        lease: Option<&(u16, String)>,
    ) -> Result<Option<Value>> {
        // Only a challenge needs the extra fingerprint. Hash borrowed values
        // directly, without copying the entire project or its serialized form.
        let fingerprint = || -> Result<[u8; 32]> {
            let body = q
                .as_object()
                .ok_or(INVALID)?
                .iter()
                .filter(|(key, _)| key.as_str() != "ticket")
                .collect::<BTreeMap<_, _>>();
            let mut hash = Sha256::new();
            serde_json::to_writer(&mut hash, &(body, lease)).map_err(|_| INVALID)?;
            Ok(hash.finalize().into())
        };
        if self
            .pending
            .as_ref()
            .is_some_and(|grant| Instant::now() >= grant.expires)
        {
            self.pending = None;
        }
        if let Some(ticket) = q.get("ticket") {
            // A late reply for an older request must not consume the current
            // one. A valid token is single-use even when the job has changed.
            let grant = self
                .pending
                .take_if(|p| ticket.as_str() == Some(p.token.as_str()))
                .ok_or(INVALID_GRANT)?;
            if grant.fingerprint != fingerprint()? {
                return Err(INVALID_GRANT);
            }
            return Ok(None);
        }
        if action == "discover" {
            return Ok(None);
        }
        if self.pending.is_some() {
            return Err("permission_busy");
        }
        let standard = action == "install"
            || matches!(
                q["command"][0].as_str(),
                Some("node" | "python" | "python3" | "python3.13" | "python3.14")
            );
        if self.mode == "full" || (standard && self.mode == "auto") {
            return Ok(None);
        }
        let token = tree::nonce();
        let mut request =
            json!({"ticket":token,"reason":action,"command":q["command"],"scope":"workspace"});
        if let Some(script) = package_scripts::resolve(&q["command"], files, action)? {
            request["resolvedCommand"] = json!(script.command);
        }
        if action == "install" {
            request["scope"] = json!("registry");
            request["command"] = json!(["uv", "pip", "install", "-r", "requirements.txt"]);
            request["packages"] = json!(files
                .get("requirements.txt")
                .into_iter()
                .flat_map(|v| v.lines())
                .map(|v| v.split_once('#').map_or(v, |(s, _)| s).trim())
                .filter(|v| !v.is_empty())
                .take(48)
                .collect::<Vec<_>>());
        }
        if let Some((_, model)) = lease {
            request["model"] = json!(model);
        }
        self.pending = Some(Grant {
            session: key(&q["id"])?.to_owned(),
            token,
            fingerprint: fingerprint()?,
            expires: Instant::now() + APPROVAL_TTL,
        });
        Ok(Some(json!({"approval":request})))
    }
}

pub(crate) fn handle(q: &Value) -> Reply {
    match q["op"].as_str() {
        Some("permissions") => return POLICY.lock().map_err(|_| FAILED)?.update(q),
        Some("runtime_diagnostics") => return diagnostics(key(&q["id"])?),
        Some("runtime_store") => return store(key(&q["id"])?),
        Some("runtime_alive") => {
            let id = key(&q["id"])?;
            return Ok(json!({"ok": port(id).is_ok()}));
        }
        Some("revoke_approval") => {
            let mut p = POLICY.lock().map_err(|_| FAILED)?;
            if p.pending.as_ref().is_some_and(|a| q["ticket"] == a.token) {
                p.pending = None
            }
            return Ok(json!({"ok":true}));
        }
        Some("runtime_end") => {
            let id = key(&q["id"])?;
            let mut state = ACTIVE.lock().map_err(|_| FAILED)?;
            // An approval can be outstanding before any scratch directory
            // exists. Keep lock order identical to the execution path.
            POLICY
                .lock()
                .map_err(|_| FAILED)?
                .pending
                .take_if(|grant| grant.session == id);
            if let Some(mut session) = state.take_if(|s| s.id == id) {
                if q["observeOutputs"] == true {
                    if let Some(outputs) = session.observe_on_close() {
                        return Ok(json!({"ok":true,"outputs":outputs}));
                    }
                }
            }
            return Ok(json!({"ok":true}));
        }
        Some("execute") => {}
        _ => return Err(INVALID),
    }
    let id = key(&q["id"])?;
    let action = q["action"]
        .as_str()
        .filter(|v| matches!(*v, "discover" | "install" | "run" | "launch"))
        .ok_or(INVALID)?;
    let args = q["command"]
        .as_array()
        .filter(|a| {
            a.len() <= 32
                && a.iter().all(|v| {
                    v.as_str().is_some_and(|x| {
                        !x.is_empty() && x.len() <= 500 && !x.chars().any(char::is_control)
                    })
                })
        })
        .ok_or(INVALID)?;
    if matches!(action, "install" | "discover") != args.is_empty() {
        return Err(INVALID);
    }
    let files = if action == "discover" {
        tree::Files::new()
    } else {
        tree::files(&q["files"])?
    };
    let digest = tree::digest(&files);
    let package = package_scripts::resolve(&q["command"], &files, action)?;
    if q.get("compiler").is_some() || args.first().is_some_and(|arg| arg == "tsc") {
        return Err(INVALID);
    }
    let mut job = json!({"op":action,"command":args});
    if let Some(script) = &package {
        job["command"] = json!(script.command);
    }
    // Do not allow even the discovery worker's internal Node default to turn
    // an incomplete installed release into a checkout-dependent route.
    // Python-only and system utility jobs remain usable without Node.
    let node = super::runtime_assets::node();
    if node.is_err() {
        match job["command"][0].as_str() {
            Some("tsc") => return Err("typescript_unavailable"),
            Some("node") => return Err("syntax_unavailable"),
            _ => (),
        }
    }
    let compiler = if job["command"][0] == "tsc" {
        Some(checks::compiler_libraries()?)
    } else {
        None
    };
    let lease = if matches!(action, "run" | "launch") {
        crate::harness::leased_model(id)
    } else {
        None
    };
    if package.is_some() && lease.is_some() {
        return Err(INVALID);
    }
    if let Some(port) = q.get("port") {
        if action != "launch" || !port.as_u64().is_some_and(|n| (1024..=65535).contains(&n)) {
            return Err(INVALID);
        }
        job["port"] = port.clone();
    }
    let lease_key = lease
        .as_ref()
        .map(|_| crate::harness::lease_key(id).ok_or(FAILED))
        .transpose()?;
    let identity = if action == "launch" {
        let mut hash = Sha256::new();
        serde_json::to_writer(&mut hash, &(id, digest, &job, &lease, &lease_key))
            .map_err(|_| INVALID)?;
        hash.finalize().into()
    } else {
        [0; 32]
    };
    let mut link = ACTIVE.lock().map_err(|_| FAILED)?;
    if link
        .as_ref()
        .is_some_and(|s| s.id != id || s.process.is_some() || s.digest != digest)
    {
        return Err(BUSY);
    }
    if link.as_ref().is_some_and(|s| {
        s.replay
            .as_ref()
            .is_some_and(|t| !t.permits(action, identity, s.installed))
    }) {
        return Err(INVALID);
    }
    {
        let mut policy = POLICY.lock().map_err(|_| FAILED)?;
        if let Some(pause) = policy.permit(q, &files, action, lease.as_ref())? {
            return Ok(pause);
        }
        if (policy.mode == "full" || q.get("ticket").is_some())
            && matches!(action, "run" | "discover")
        {
            job["full"] = json!(true)
        }
    }
    // This payload is constructed solely for a resolved package build,
    // after approval. Renderer/model-supplied commands cannot supply the
    // compiler text, runtime paths or the additional read grants.
    if let Some(libraries) = compiler {
        job["compiler"] = json!({
            "helper":checks::TYPESCRIPT,
            "libraries":libraries
        });
    }
    if link.is_none() {
        let stage = tree::Scratch::new(Path::new("/private/tmp"))?;
        if !files.is_empty() {
            tree::populate(&stage.0, &files, false)?
        }
        *link = Some(Session {
            id: id.to_owned(),
            digest,
            process: None,
            port: None,
            stage,
            invoked: false,
            installed: false,
            logs: Default::default(),
            launch: None,
            replay: None,
            restored: false,
            reader: None,
        })
    }
    let session = link.as_mut().ok_or(FAILED)?;
    if action == "install" && session.installed {
        return Err(INVALID);
    }
    // Never let a run alter the tree that will later be approved. Each
    // run ends this session. Only a trusted wheels install may precede it.
    if session.invoked {
        return Err(INVALID);
    }
    session.invoked = true;
    if action == "launch" {
        if let Some(ticket) = session.replay.take() {
            if ticket.restore(&session.stage.0).is_err() {
                link.take();
                return Err(INVALID);
            }
        }
    }
    let mut cmd = Command::new("/opt/homebrew/bin/python3.14");
    cmd.env_clear()
        .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin")
        .env("LANG", "en_US.UTF-8")
        // An empty value resolves to the disposable working directory in the
        // worker, never an executable or its fixed host Node default.
        .env("SOULDEX_NODE", node.unwrap_or_default())
        .env("HOME", &session.stage.0)
        .env("TMPDIR", &session.stage.0)
        .current_dir(&session.stage.0)
        .args(["-IBSu", "-c", RUNNER])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0);
    if let Some((port, model)) = &lease {
        cmd.env("SOULDEX_LOCAL_PORT", port.to_string())
            .env("SOULDEX_LOCAL_MODEL", model);
        cmd.env("SOULDEX_LOCAL_KEY", lease_key.ok_or(FAILED)?);
    }
    if action == "launch" {
        cmd.env("SOULDEX_DIAGNOSTICS", "1");
    }
    let mut child = Process(cmd.spawn().map_err(|_| FAILED)?);
    writeln!(child.0.stdin.as_mut().ok_or(FAILED)?, "{job}").map_err(|_| FAILED)?;
    let out = child.0.stdout.take().ok_or(FAILED)?;
    session.process = Some(child);
    let logs = session.logs.clone();
    let original = Arc::downgrade(&logs);
    drop(link);
    let (tx, rx) = mpsc::sync_channel(1);
    let monitor = std::thread::spawn(move || {
        let mut reader = BufReader::new(out);
        let parsed = read_record(&mut reader).filter(|r| r["ok"].is_boolean());
        let launched = parsed
            .as_ref()
            .is_some_and(|r| r["ok"] == true && r["port"].is_u64());
        if tx.send(parsed).is_ok() && launched {
            monitor_logs(reader, logs);
        }
    });
    let reply = rx
        .recv_timeout(Duration::from_secs(if lease.is_some() {
            225
        } else if action == "install" {
            120
        } else {
            65
        }))
        .ok()
        .flatten();
    let mut link = ACTIVE.lock().map_err(|_| FAILED)?;
    let session = link
        .as_mut()
        .filter(|s| s.id == id && original.ptr_eq(&Arc::downgrade(&s.logs)))
        .ok_or("runtime_cancelled")?;
    let Some(mut result) = reply else {
        link.take();
        return Err(FAILED);
    };
    if action == "launch" && result["ok"] == true {
        let port = result["port"]
            .as_u64()
            .filter(|n| (1024..=65535).contains(n))
            .ok_or(INVALID)?;
        session.port = Some(port as u16);
        session.launch = Some(restart::Launch { files, identity });
        session.reader = Some(monitor);
        result.as_object_mut().ok_or(FAILED)?.remove("port");
    } else {
        if let Some(script) = package {
            let stopped = session.process.as_mut().is_some_and(Process::finish);
            session.process.take();
            monitor.join().map_err(|_| FAILED)?;
            let mut receipt = script.receipt();
            if result["ok"] == true && (!stopped || result["exitCode"] != 0) {
                result["ok"] = json!(false);
                result["output"] = json!("The package script's termination could not be verified.");
            } else if result["ok"] == true && script.kind == "build" {
                if let Some(artifacts) = package_scripts::build_artifacts(&session.stage.0) {
                    receipt["artifacts"] = json!(artifacts);
                } else {
                    result["ok"] = json!(false);
                    let text = result["output"].as_str().unwrap_or_default();
                    result["output"] = json!(format!("{text}\nNo nonempty, safely inspectable build artifacts were verified in dist or build."));
                }
            }
            result["packageScript"] = receipt;
        } else {
            session.process.take();
        }
        if action == "install" && result["ok"] == true {
            session.invoked = false;
            session.installed = true;
        } else {
            link.take();
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "a00a0000a00a0000a00a0000a00a0000";
    static DISPATCH: Mutex<()> = Mutex::new(());

    fn ask() -> Policy {
        Policy {
            mode: "ask",
            pending: None,
        }
    }

    #[test]
    fn approvals_are_explicit_single_use_and_bound_to_content() {
        let mut p = Policy {
            mode: "auto",
            pending: None,
        };
        let files = tree::Files::from([("example.py".into(), "print(1)".into())]);
        let mut q = json!({"id":ID,"action":"run","command":["python","example.py"],"files":files});
        assert!(p.permit(&q, &files, "run", None).unwrap().is_none());
        p.update(&json!({"mode":"ask"})).unwrap();
        let request = p.permit(&q, &files, "run", None).unwrap().unwrap();
        q["ticket"] = request["approval"]["ticket"].clone();
        let mut changed = q.clone();
        changed["files"]["example.py"] = json!("print(2)");
        assert_eq!(p.permit(&changed, &files, "run", None), Err(INVALID_GRANT));
        assert_eq!(p.permit(&q, &files, "run", None), Err(INVALID_GRANT));
        q.as_object_mut().unwrap().remove("ticket");
        let permit = p.permit(&q, &files, "run", None).unwrap().unwrap();
        q["ticket"] = permit["approval"]["ticket"].clone();
        assert!(p.permit(&q, &files, "run", None).unwrap().is_none());
        assert_eq!(p.permit(&q, &files, "run", None), Err(INVALID_GRANT));
        assert!(p.update(&json!({"mode":"none"})).is_err());
        assert_eq!(p.mode, "ask");
    }

    #[test]
    fn mode_changes_and_expiry_revoke_only_the_right_ticket() {
        let mut p = ask();
        let files = tree::Files::from([("index.mjs".into(), "console.log('ok')".into())]);
        let q = json!({"id":ID,"action":"launch","command":["node","index.mjs"],"files":files});
        let issue = |p: &mut Policy| {
            let mut answer = q.clone();
            answer["ticket"] = p.permit(&q, &files, "launch", None).unwrap().unwrap()["approval"]
                ["ticket"]
                .clone();
            answer
        };
        let stale = issue(&mut p);
        assert_eq!(p.permit(&q, &files, "launch", None), Err("permission_busy"));
        p.update(&json!({"mode":"full"})).unwrap();
        assert_eq!(p.permit(&stale, &files, "launch", None), Err(INVALID_GRANT));
        assert_eq!(p.permit(&q, &files, "launch", None), Ok(None));
        p.update(&json!({"mode":"ask"})).unwrap();
        let fresh = issue(&mut p);
        assert_eq!(p.permit(&stale, &files, "launch", None), Err(INVALID_GRANT));
        assert_eq!(p.permit(&fresh, &files, "launch", None), Ok(None));
        let expired = issue(&mut p);
        p.pending.as_mut().unwrap().expires = Instant::now();
        assert_eq!(
            p.permit(&expired, &files, "launch", None),
            Err(INVALID_GRANT)
        );
        assert!(p.pending.is_none());
    }

    #[test]
    fn approval_covers_local_model_and_registry_scope() {
        let mut p = ask();
        let files = tree::Files::from([(
            "requirements.txt".into(),
            "# Notes\nclick==8.2.1 # optional\n".into(),
        )]);
        let mut q = json!({"id":ID,"action":"install","command":[],"files":files});
        let request = p.permit(&q, &files, "install", None).unwrap().unwrap();
        assert_eq!(request["approval"]["scope"], "registry");
        assert_eq!(request["approval"]["packages"], json!(["click==8.2.1"]));
        q["ticket"] = request["approval"]["ticket"].clone();
        assert_eq!(p.permit(&q, &files, "install", None), Ok(None));
        let mut run = json!({"id":ID,"action":"run","command":["python","app.py"]});
        let local = (4200, "local".into());
        let request = p
            .permit(&run, &files, "run", Some(&local))
            .unwrap()
            .unwrap();
        assert_eq!(request["approval"]["model"], "local");
        run["ticket"] = request["approval"]["ticket"].clone();
        assert_eq!(
            p.permit(&run, &files, "run", Some(&(4201, "other".into()))),
            Err(INVALID_GRANT)
        );
    }

    #[test]
    fn auto_pauses_extra_commands_until_approved_and_runtime_end_cancels_them() {
        let _guard = DISPATCH.lock().unwrap();
        // Exercise the real dispatcher, policy, scratch tree and isolated utility.
        // Keep the global mode unchanged so other tests need no reset.
        let q = json!({"op":"execute","action":"run","command":["cat","sample.txt"],
            "files":{"sample.txt":"Local check"},"id":ID,"full":true});
        let challenge = || {
            let ticket = handle(&q).unwrap()["approval"]["ticket"].clone();
            assert!(ticket.is_string());
            let mut answer = q.clone();
            answer["ticket"] = ticket;
            answer
        };
        let aborted = challenge();
        handle(&json!({"op":"runtime_end","id":ID})).unwrap();
        assert_eq!(handle(&aborted), Err(INVALID_GRANT));
        let denied = challenge();
        handle(&json!({"op":"revoke_approval","ticket":denied["ticket"]})).unwrap();
        assert_eq!(handle(&denied), Err(INVALID_GRANT));
        let approved = challenge();
        handle(&json!({"op":"runtime_end","id":tree::nonce()})).unwrap();
        handle(&json!({"op":"revoke_approval","ticket":denied["ticket"]})).unwrap();
        assert_eq!(handle(&aborted), Err(INVALID_GRANT));
        let result = handle(&approved).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["output"], "Local check");
        assert_eq!(handle(&approved), Err(INVALID_GRANT));
        assert_eq!(
            handle(&json!({"op":"permissions"})).unwrap()["mode"],
            "auto"
        );
    }

    #[test]
    fn local_package_build_is_approved_against_its_manifest_and_verifies_real_artifacts() {
        let _guard = DISPATCH.lock().unwrap();
        let q = json!({"op":"execute","id":ID,"action":"run","command":["npm","run","build"],
            "files":{"package.json":"{\"scripts\":{\"build\":\"node scripts/build.cjs\"}}",
                "src/value.txt":"verified local input",
                "scripts/build.cjs":r#"const fs=require('node:fs');fs.mkdirSync('dist');fs.writeFileSync('dist/result.txt',fs.readFileSync('src/value.txt'))"#}});
        let approval = handle(&q).unwrap();
        assert_eq!(
            approval["approval"]["command"],
            json!(["npm", "run", "build"])
        );
        assert_eq!(
            approval["approval"]["resolvedCommand"],
            json!(["node", "scripts/build.cjs"])
        );
        let mut changed = q.clone();
        changed["ticket"] = approval["approval"]["ticket"].clone();
        changed["files"]["src/value.txt"] = json!("different input");
        assert_eq!(handle(&changed), Err(INVALID_GRANT));
        let mut approved = q.clone();
        approved["ticket"] = handle(&q).unwrap()["approval"]["ticket"].clone();
        let result = handle(&approved).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(
            result["packageScript"]["artifacts"],
            json!([{
            "path":"dist/result.txt","bytes":20,"sha256":format!("{:x}",Sha256::digest(b"verified local input"))}])
        );
        assert!(ACTIVE.lock().unwrap().is_none());
        let mut empty = q.clone();
        empty["files"]["scripts/build.cjs"] = json!("console.log('pretend build completed')");
        empty["ticket"] = handle(&empty).unwrap()["approval"]["ticket"].clone();
        let failed = handle(&empty).unwrap();
        assert_eq!(failed["ok"], false, "{failed}");
        assert_eq!(failed["exitCode"], 0);
        assert!(failed["packageScript"]["artifacts"].is_null());
        assert!(ACTIVE.lock().unwrap().is_none());
    }

    #[test]
    fn local_typescript_package_build_checks_the_exact_config_and_emits_real_files() {
        let _guard = DISPATCH.lock().unwrap();
        let q = json!({"op":"execute","id":ID,"action":"run","command":["npm","run","build"],
            "files":{"package.json":r#"{"type":"module","scripts":{"build":"tsc -p tsconfig.build.json"}}"#,
                "tsconfig.json":r#"{"compilerOptions":{"noEmit":true}}"#,
                "tsconfig.build.json":r#"{"extends":"./config/base.json","include":["src/**/*.ts"]}"#,
                "config/base.json":r#"{"compilerOptions":{"target":"ES2022","module":"NodeNext","strict":true,"rootDir":"../src","outDir":"../dist","declaration":true}}"#,
                "src/value.ts":"export const triple=(n:number)=>n*3;\n",
                "src/index.ts":"import {triple} from './value.js';\nexport const result=triple(4);\nthrow new Error('compile only');\n"}});
        let expected = json!(["tsc", "-p", "tsconfig.build.json"]);
        let approve = |request: &Value| {
            let approval = handle(request).unwrap();
            assert_eq!(approval["approval"]["resolvedCommand"], expected);
            let mut approved = request.clone();
            approved["ticket"] = approval["approval"]["ticket"].clone();
            approved
        };
        let mut altered = approve(&q);
        altered["files"]["config/base.json"] =
            json!(r#"{"compilerOptions":{"outDir":"../build"}}"#);
        assert_eq!(handle(&altered), Err(INVALID_GRANT));
        let result = handle(&approve(&q)).unwrap();
        assert_eq!(result["ok"], true, "{result}");
        assert_eq!(result["packageScript"]["command"], expected);
        let artifact = |path: &str, content: &str| json!({"path":path,"bytes":content.len(),"sha256":format!("{:x}",Sha256::digest(content))});
        assert_eq!(result["packageScript"]["artifacts"], json!([
            artifact("dist/index.d.ts", "export declare const result: number;\n"),
            artifact("dist/index.js", "import { triple } from './value.js';\nexport const result = triple(4);\nthrow new Error('compile only');\n"),
            artifact("dist/value.d.ts", "export declare const triple: (n: number) => number;\n"),
            artifact("dist/value.js", "export const triple = (n) => n * 3;\n")
        ]));
        for (path, contents, diagnosis) in [
            (
                "src/value.ts",
                "export const triple=(n:number):number=>'wrong';",
                "TS2322",
            ),
            (
                "tsconfig.build.json",
                r#"{"extends":"../unreviewed.json"}"#,
                "TS5083",
            ),
            (
                "tsconfig.build.json",
                r#"{"compilerOptions":{"outDir":"../unreviewed"},"include":["src/**/*.ts"]}"#,
                "inside dist or build",
            ),
            (
                "tsconfig.build.json",
                r#"{"compilerOptions":{"noEmit":true,"outDir":"dist"},"include":["src/**/*.ts"]}"#,
                "file emission",
            ),
        ] {
            let mut invalid = q.clone();
            invalid["files"][path] = json!(contents);
            let result = handle(&approve(&invalid)).unwrap();
            assert_eq!(result["ok"], false, "{result}");
            assert_eq!(result["exitCode"], 1, "{result}");
            assert!(
                result["output"].as_str().unwrap().contains(diagnosis),
                "{result}"
            );
            assert!(result["packageScript"]["artifacts"].is_null());
        }
        let mut direct = q.clone();
        direct["command"] = expected;
        assert_eq!(handle(&direct), Err(INVALID));
        let mut forged = q.clone();
        forged["compiler"] = json!({"helper":"untrusted"});
        assert_eq!(handle(&forged), Err(INVALID));
        assert!(ACTIVE.lock().unwrap().is_none());
    }

    #[test]
    fn cancelled_package_script_retires_its_worker_and_requires_a_new_grant() {
        let _guard = DISPATCH.lock().unwrap();
        for q in [
            json!({"op":"execute","id":ID,"action":"run","command":["npm","run","slow"],
                "files":{"package.json":r#"{"scripts":{"slow":"node slow.cjs"}}"#,
                    "slow.cjs":"setTimeout(()=>console.log('finished'),15000)"}}),
            json!({"op":"execute","id":ID,"action":"run","command":["npm","run","build"],
                "files":{"package.json":r#"{"scripts":{"build":"tsc"}}"#,
                    "tsconfig.json":r#"{"compilerOptions":{"outDir":"dist"},"files":["value.ts"]}"#,
                    "value.ts":"export const value:number=3;"}}),
        ] {
            let mut approved = q.clone();
            approved["ticket"] = handle(&q).unwrap()["approval"]["ticket"].clone();
            let running = std::thread::spawn(move || handle(&approved));
            let started = Instant::now();
            loop {
                if ACTIVE
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|s| s.process.is_some())
                {
                    break;
                }
                assert!(started.elapsed() < Duration::from_secs(5));
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(
                handle(&json!({"op":"runtime_end","id":ID})).unwrap()["ok"],
                true
            );
            assert_eq!(running.join().unwrap(), Err("runtime_cancelled"));
            assert!(ACTIVE.lock().unwrap().is_none());
            assert!(handle(&q).unwrap()["approval"]["ticket"].is_string());
            handle(&json!({"op":"runtime_end","id":ID})).unwrap();
        }
    }

    #[test]
    #[ignore = "Opt-in developer bridge for the isolated package command workflow"]
    fn offline_package_script_bridge() {
        let _guard = DISPATCH.lock().unwrap();
        let stdin = std::io::stdin();
        let mut input = stdin.lock();
        let mut line = Vec::new();
        loop {
            line.clear();
            if (&mut input)
                .take(20 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut line)
                .unwrap()
                == 0
            {
                break;
            }
            assert!(line.len() <= 20 * 1024 * 1024 && line.last() == Some(&b'\n'));
            let q: Value = serde_json::from_slice(&line).unwrap();
            let op = q["op"].as_str().unwrap_or_default();
            assert!(
                matches!(op, "execute" | "runtime_end" | "revoke_approval")
                    && (op != "execute" || q["action"] == "run" && q["command"][0] == "npm")
            );
            let result = match handle(&q) {
                Ok(v) => json!({"reply":v}),
                Err(e) => json!({"error":e}),
            };
            println!("\nPACKAGE_SCRIPT_RESULT={result}");
            std::io::stdout().flush().unwrap();
        }
    }

    #[test]
    fn output_observation_is_opt_in_and_scoped_to_a_finished_launch() {
        let _guard = DISPATCH.lock().unwrap();
        let program = r#"from pathlib import Path
import socket, os, time
Path('notes.json').write_text('[]')
Path('result.py').write_text('print(1)')
Path('blank.txt').touch()
s=socket.socket()
s.bind(('127.0.0.1',int(os.environ['PORT'])))
s.listen()
time.sleep(12)"#;
        let run = json!({"op":"execute","action":"launch","command":["python","entry.py"],"id":ID,
            "files":{"entry.py":program}});
        let collect = json!({"op":"runtime_end","id":ID,"observeOutputs":true});
        let empty = json!({"ok":true});
        let started = handle(&run).unwrap();
        assert_eq!(started["ok"], true, "{started}");
        assert_eq!(
            handle(&json!({"op":"runtime_end","id":tree::nonce(),"observeOutputs":true})).unwrap(),
            empty
        );
        assert_eq!(
            handle(&collect).unwrap(),
            json!({"ok":true,"outputs":{"files":2,"sources":1,"data":1,"empty":1}})
        );
        assert_eq!(handle(&collect).unwrap(), empty);
        assert_eq!(handle(&run).unwrap()["ok"], true);
        assert_eq!(handle(&json!({"op":"runtime_end","id":ID})).unwrap(), empty);
    }

    #[test]
    fn live_preview_health_belongs_to_one_running_session() {
        let _guard = DISPATCH.lock().unwrap();
        let status = json!({"op":"runtime_alive","id":ID});
        let off = json!({"ok":false});
        assert_eq!(handle(&status).unwrap(), off);
        let run = json!({"op":"execute","action":"launch","command":["python","probe.py"],"id":ID,
          "files":{"probe.py":"import socket, os, time\ns=socket.socket()\ns.bind(('127.0.0.1',int(os.environ['PORT'])))\ns.listen()\ntime.sleep(12)"}});
        let receipt = handle(&run).unwrap();
        assert_eq!(receipt["ok"], true, "{receipt}");
        assert!(receipt.get("port").is_none());
        assert_eq!(handle(&status).unwrap(), json!({"ok":true}));
        assert_eq!(
            handle(&json!({"op":"runtime_alive","id":tree::nonce()})).unwrap(),
            off
        );
        handle(&json!({"op":"runtime_end","id":ID})).unwrap();
        assert_eq!(handle(&status).unwrap(), off);
    }

    #[test]
    fn only_a_clean_supervisor_stop_acknowledges_output_observation() {
        for (line, confirmed) in [
            ("", false),
            ("bad input\n", false),
            (
                "{\"diagnostic\":true,\"terminal\":false,\"output\":\"\"}\n",
                false,
            ),
            (
                "{\"diagnostic\":true,\"terminal\":true,\"stopped\":true,\"output\":\"\"}\n",
                false,
            ),
            (
                "{\"diagnostic\":true,\"terminal\":false,\"stopped\":true,\"output\":\"\"}\n",
                true,
            ),
        ] {
            let logs = Arc::new(Mutex::new(Diagnostics::default()));
            monitor_logs(line.as_bytes(), logs.clone());
            assert_eq!(logs.lock().unwrap().stopped, confirmed);
        }
    }

    #[test]
    fn diagnostics_are_session_bound_and_survive_unexpected_exit() {
        let _guard = DISPATCH.lock().unwrap();
        let q = json!({"op":"runtime_diagnostics","id":ID});
        let missing = json!({"ok":false,"output":""});
        assert_eq!(handle(&q).unwrap(), missing);
        let file = r#"import os, traceback
from http.server import HTTPServer, BaseHTTPRequestHandler
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        print("Authorization: Bearer private-value")
        try: raise ValueError("missing item")
        except ValueError: traceback.print_exc()
        self.send_response(500)
        self.end_headers()
        if self.path == "/exit":
            raise SystemExit(4)
HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()
"#;
        let receipt = handle(&json!({"op":"execute","action":"launch","id":ID,
            "command":["python","inventory.py"],"files":{"inventory.py":file}}))
        .unwrap();
        assert_eq!(receipt["ok"], true, "{receipt}");
        assert_eq!(receipt["output"], "");
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port(ID).unwrap()));
        let request = |path: &str| {
            let limit = Duration::from_secs(2);
            let mut stream = std::net::TcpStream::connect_timeout(&addr, limit).unwrap();
            stream.set_read_timeout(Some(limit)).unwrap();
            write!(
                &mut stream,
                "GET {path} HTTP/1.0\r\nHost: localhost\r\n\r\n"
            )
            .unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            assert!(response.contains("500"));
        };
        request("/missing");
        assert_eq!(
            handle(&json!({"op":"runtime_diagnostics","id":tree::nonce()})).unwrap(),
            missing
        );
        let logs = handle(&q).unwrap();
        let text = logs["output"].as_str().unwrap();
        assert!(text.contains("ValueError: missing item"), "{text}");
        assert!(!text.contains("private-value") && !text.contains("/private/"));
        assert!(logs["peakRssBytes"].as_u64().unwrap() > 0);
        request("/exit");
        let deadline = Instant::now() + Duration::from_secs(2);
        while port(ID).is_ok() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(port(ID).is_err());
        let logs = handle(&q).unwrap();
        assert!(
            logs["output"].as_str().unwrap().contains("code 4"),
            "{logs}"
        );
        assert_eq!(
            handle(&json!({"op":"runtime_end","id":ID,"observeOutputs":true})).unwrap(),
            json!({"ok":true})
        );
        assert_eq!(handle(&q).unwrap(), missing);
    }

    #[test]
    fn restart_reuses_only_new_data_in_a_fresh_process_after_approval() {
        let _guard = DISPATCH.lock().unwrap();
        // Exercise both media through the application's own HTTP server.
        // The trusted desktop never interprets a project database.
        let file = r#"from http.server import HTTPServer,BaseHTTPRequestHandler
from pathlib import Path
import os,json,sqlite3
p=Path("data")
db=p / "events.sqlite"
notes=p / "notes.json"
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=="/save":
            p.mkdir(exist_ok=True)
            notes.write_text(json.dumps(["observed",{"value":42}]))
            c=sqlite3.connect(db)
            c.execute("create table if not exists events(tag text)")
            c.execute("insert into events values('saved')")
            c.commit()
            c.close()
            Path("surplus.py").write_text("raise RuntimeError()")
            Path(".hidden").write_text("hidden")
            result="written"
        elif db.exists() and notes.exists():
            c=sqlite3.connect(db)
            result=c.execute("select tag from events").fetchone()[0]+str(json.loads(notes.read_text())[1]["value"])
            c.close()
            if Path("surplus.py").exists() or Path(".hidden").exists():
                result="stale"
        else:
            result="empty"
        self.send_response(200)
        self.end_headers()
        self.wfile.write(result.encode())
HTTPServer(("127.0.0.1",int(os.environ["PORT"])),Handler).serve_forever()
"#;
        let run = json!({"op":"execute","id":ID,"action":"launch","files":{"inventory.py":file},
            "command":["python","inventory.py"]});
        let checkpoint = json!({"op":"runtime_store","id":ID});
        let finish = json!({"op":"runtime_end","id":ID});
        let get = |path: &str| {
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port(ID).unwrap()));
            let timeout = Duration::from_secs(2);
            let mut stream = std::net::TcpStream::connect_timeout(&addr, timeout).unwrap();
            stream.set_read_timeout(Some(timeout)).unwrap();
            write!(
                &mut stream,
                "GET {path} HTTP/1.0\r\nHost: localhost\r\n\r\n"
            )
            .unwrap();
            let mut text = String::new();
            stream.read_to_string(&mut text).unwrap();
            text.split_once("\r\n\r\n").unwrap().1.to_owned()
        };
        let stage = || ACTIVE.lock().unwrap().as_ref().unwrap().stage.0.clone();
        assert_eq!(handle(&run).unwrap()["ok"], true);
        let first = stage();
        assert_eq!(get("/"), "empty");
        assert_eq!(get("/save"), "written");
        assert_eq!(
            handle(&json!({"op":"runtime_store","id":tree::nonce()})).unwrap()["ok"],
            false
        );
        assert_eq!(handle(&checkpoint).unwrap(), json!({"ok":true,"stored":2}));
        assert!(port(ID).is_err());
        assert!(!first.exists());
        let fresh = stage();
        assert_ne!(fresh, first);
        assert!(!fresh.join("data").exists());
        let mut different = run.clone();
        different["command"] = json!(["python3", "inventory.py"]);
        assert_eq!(handle(&different), Err(INVALID));
        different = run.clone();
        different["files"]["inventory.py"] = json!("print('changed')");
        assert_eq!(handle(&different), Err(BUSY));
        different = run.clone();
        different["action"] = json!("install");
        different["command"] = json!([]);
        assert_eq!(handle(&different), Err(INVALID));
        handle(&json!({"op":"permissions","mode":"ask"})).unwrap();
        let mut approved = run.clone();
        approved["ticket"] = handle(&run).unwrap()["approval"]["ticket"].clone();
        assert!(approved["ticket"].is_string());
        assert!(!fresh.join("data").exists());
        let second = handle(&approved);
        handle(&json!({"op":"permissions","mode":"auto"})).unwrap();
        let second = second.unwrap();
        assert_eq!(second["ok"], true, "{second}");
        assert_eq!(get("/"), "saved42");
        assert!(ACTIVE
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .observe_on_close()
            .is_none());
        assert!(ACTIVE.lock().unwrap().as_ref().unwrap().replay.is_none());
        assert_eq!(handle(&checkpoint).unwrap()["stored"], 2);
        let unused = stage();
        handle(&finish).unwrap();
        assert!(!unused.exists());
        assert_eq!(handle(&run).unwrap()["ok"], true);
        assert_eq!(get("/"), "empty");
        assert_eq!(handle(&checkpoint).unwrap(), json!({"ok":false,"stored":0}));
        assert!(ACTIVE.lock().unwrap().is_none());
        handle(&finish).unwrap();
    }
}
