//! Narrow native boundary. No renderer-controlled process, working directory or URL.
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::Manager;
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    time::{timeout, timeout_at, Instant},
};

type Reply = Result<Value, &'static str>;
const PY: &str = "/opt/homebrew/bin/python3.14";
const ASSISTANT: &str = include_str!("../../../../adapters/assistant.py");

// The adapter knows the model and the Mac, and it ends a silent generation
// itself, see silence_before_text() and DataProgress in assistant.py. These
// limits are wider and only catch an adapter that is frozen. An answer that is
// still being written is never cut off, however slow the Mac is.
struct Silence {
    first: Duration,
    next: Duration,
    error: &'static str,
}

fn silence(message: &Value) -> Option<Silence> {
    if message["op"] != "generate" {
        return None;
    }
    let (first, error) = if data_generation(message) {
        (540, "data_model_stalled")
    } else {
        (1080, "model_timeout")
    };
    Some(Silence {
        first: Duration::from_secs(first),
        next: Duration::from_secs(240),
        error,
    })
}

// Last resort for output without an end. The output budget comes far earlier.
fn longest(op: &str) -> Duration {
    Duration::from_secs(if op == "generate" { 7200 } else { 480 })
}

// Match the adapter's definition of progress. Blank frames must neither
// shorten the cold-start allowance nor extend a stalled stream's deadline.
fn progress_deadline(previous: Instant, part: &str, now: Instant, next: Duration) -> Instant {
    if part.trim().is_empty() {
        previous
    } else {
        now + next
    }
}

struct Lease {
    _activity: Option<std::fs::File>,
    session: String,
    port: u16,
    model: String,
    key: String,
}
static LEASE: std::sync::Mutex<Option<Lease>> = std::sync::Mutex::new(None);
// Expensive local operations share one admission point. A project model
// lease also reserves inference until its worker has been released.
static COMPUTE: Mutex<()> = Mutex::const_new(());

pub(crate) struct AnalysisSlot {
    _compute: tokio::sync::MutexGuard<'static, ()>,
    _activity: Option<std::fs::File>,
}

pub(crate) fn reserve_analysis() -> Result<AnalysisSlot, &'static str> {
    let slot = COMPUTE.try_lock().map_err(|_| "data_busy")?;
    if LEASE.lock().map_err(|_| "data_busy")?.is_some() {
        return Err("data_busy");
    }
    Ok(AnalysisSlot {
        _compute: slot,
        _activity: crate::studio::watch::foreground(),
    })
}

// The caller holds the shared compute slot. Closing stdin lets the chat
// worker drain and terminate its private runner before image weights load.
pub(crate) async fn unload_for_image(window: &WebviewWindow) -> Result<(), &'static str> {
    let state = window.state::<Harness>();
    let mut slot = state.inference.lock().await;
    if let Some(mut worker) = slot.take() {
        worker.close_input().await?;
    }
    Ok(())
}

pub(crate) fn lease_key(id: &str) -> Option<String> {
    LEASE
        .lock()
        .ok()?
        .as_ref()
        .filter(|l| l.session == id)
        .map(|l| l.key.clone())
}
pub(crate) fn leased_model(id: &str) -> Option<(u16, String)> {
    LEASE
        .lock()
        .ok()?
        .as_ref()
        .filter(|l| l.session == id)
        .map(|l| (l.port, l.model.clone()))
}
const PREVIEW: &str = include_str!("../../scripts/preview.cjs");
// Compiled source root is for loose development and test fixtures only.
// Installed journal and asset paths use runtime_layout and runtime_assets.
pub(super) fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .unwrap()
        .to_owned()
}

#[derive(Default)]
pub struct Harness {
    inference: Mutex<Option<Worker>>,
    web: Mutex<Option<Worker>>,
    live: Mutex<Option<ActiveGeneration>>,
}

#[derive(Clone)]
struct ActiveGeneration {
    id: String,
    tx: Arc<Mutex<Option<ChildStdin>>>,
    stopped: Arc<AtomicBool>,
}

// The interface shows a chat answer while it is written, and watches both kinds
// of text for endless repetition.
fn shares_text(message: &Value) -> bool {
    matches!(message["purpose"].as_str(), Some("chat" | "writing"))
}

fn data_generation(message: &Value) -> bool {
    message["op"] == "generate"
        && message["purpose"]
            .as_str()
            .is_some_and(|purpose| purpose.starts_with("data_"))
}

struct Worker {
    session: Option<String>,
    child: Child,
    tx: Arc<Mutex<Option<ChildStdin>>>,
    rx: BufReader<ChildStdout>,
}

impl Worker {
    fn spawn(browser: bool) -> Result<Self, &'static str> {
        let mut cmd = if browser {
            let node = crate::studio::runtime_assets::node().map_err(|_| "preview_unavailable")?;
            let cwd = crate::studio::runtime_assets::browser_directory()
                .map_err(|_| "preview_unavailable")?;
            let mut c = Command::new(node);
            c.current_dir(cwd)
                .arg("-e")
                .arg(PREVIEW);
            c
        } else {
            let mut c = Command::new(PY);
            c.current_dir("/")
                .args(["-IBSu", "-c", ASSISTANT])
                .args(crate::studio::runtime_assets::ollama());
            c
        };
        cmd.env_clear()
            .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
            .env("LANG", "en_US.UTF-8");
        if !browser {
            let private = crate::runtime_layout::Layout::current(&root())
                .and_then(|layout| layout.private())
                .map_err(|_| "worker_start")?;
            cmd.env("SOULDEX_PRIVATE_STATE", private);
        }
        for k in ["HOME", "TMPDIR", "USER"] {
            if let Some(v) = std::env::var_os(k) {
                cmd.env(k, v);
            }
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "worker_start")?;
        let tx = Arc::new(Mutex::new(Some(child.stdin.take().ok_or("worker_input")?)));
        let rx = BufReader::new(child.stdout.take().ok_or("worker_output")?);
        Ok(Self {
            child,
            tx,
            rx,
            session: None,
        })
    }
    async fn close_input(&mut self) -> Result<(), &'static str> {
        // A Unix pipe's AsyncWrite::shutdown does not close its descriptor.
        // Remove the pipe from the shared slot so every retained sender
        // observes EOF, then wait for the adapter to unload its runner.
        drop(self.tx.lock().await.take());
        let status = timeout(Duration::from_secs(5), self.child.wait())
            .await
            .map_err(|_| "runtime_busy")?
            .map_err(|_| "runtime_busy")?;
        if !status.success() {
            return Err("runtime_busy");
        }
        Ok(())
    }
    async fn next(&mut self, id: &str) -> Reply {
        let mut line = Vec::new();
        (&mut self.rx)
            .take(3_145_728)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "worker_read")?;
        if line.last() != Some(&b'\n') {
            return Err("worker_disconnected");
        }
        let v: Value = serde_json::from_slice(&line).map_err(|_| "worker_invalid")?;
        if v["id"] != id {
            return Err("worker_sequence");
        }
        Ok(v)
    }
    async fn exchange(&mut self, q: &Value, id: &str, events: Option<&Channel<String>>) -> Reply {
        let limit = events.and_then(|_| silence(q));
        self.exchange_within(q, id, events, limit).await
    }
    async fn exchange_within(
        &mut self,
        q: &Value,
        id: &str,
        events: Option<&Channel<String>>,
        limit: Option<Silence>,
    ) -> Reply {
        let mut line = serde_json::to_vec(q).map_err(|_| "invalid_request")?;
        line.push(b'\n');
        if line.len() > if events.is_some() { 524288 } else { 2_500_000 } {
            return Err("request_limit");
        }
        self.tx
            .lock()
            .await
            .as_mut()
            .ok_or("worker_input")?
            .write_all(&line)
            .await
            .map_err(|_| "worker_write")?;
        let mut result = String::new();
        let mut progress = 0;
        let start = Instant::now();
        let mut deadline = limit.as_ref().map_or(start, |limit| start + limit.first);
        loop {
            // The adapter checks useful-token progress and memory pressure.
            // This second deadline also covers a completely frozen adapter.
            let mut v = if let Some(limit) = &limit {
                timeout_at(deadline, self.next(id))
                    .await
                    .map_err(|_| limit.error)??
            } else {
                self.next(id).await?
            };
            if v["type"] != "delta" {
                if v["type"] == "done" {
                    v["text"] = json!(result)
                }
                return Ok(v);
            }
            let part = v["text"].as_str().ok_or("worker_invalid")?;
            if let Some(limit) = &limit {
                deadline = progress_deadline(deadline, part, Instant::now(), limit.next);
            }
            result.push_str(part);
            if result.len() > 262144 {
                return Err("response_limit");
            }
            // Intermediate source text isn't rendered. Report its byte count
            // periodically and deliver the structured response once at EOF.
            let channel = events.ok_or("worker_invalid")?;
            let update = if shares_text(q) {
                part.to_owned()
            } else if q["purpose"] != "route" && result.len() >= progress + 384 {
                progress = result.len();
                progress.to_string()
            } else {
                continue;
            };
            channel.send(update).map_err(|_| "stream_closed")?;
        }
    }
}

fn identify<'a>(window: &WebviewWindow, q: &'a Value) -> Result<(&'a str, &'a str), &'static str> {
    let id = q["id"].as_str().ok_or("request_id")?;
    if window.label() != "main"
        || id.is_empty()
        || id.len() > 80
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("request_id");
    }
    Ok((id, q["op"].as_str().ok_or("operation")?))
}

#[tauri::command]
pub async fn infer(
    window: WebviewWindow,
    state: State<'_, Harness>,
    message: Value,
    events: Channel<String>,
) -> Reply {
    let (id, op) = identify(&window, &message)?;
    run_inference(&state, &message, id, op, &events).await
}

async fn wait_inference(
    exchange: impl std::future::Future<Output = Reply>,
    stopped: &AtomicBool,
    limit: Duration,
    grace: Duration,
) -> Reply {
    // Keep the same exchange future, including its partially read frame,
    // across checks. A stop must release COMPUTE even if the pipe is blocked.
    let mut exchange = Box::pin(exchange);
    let start = std::time::Instant::now();
    loop {
        if stopped.load(Ordering::Acquire) {
            return timeout(grace, exchange.as_mut())
                .await
                .unwrap_or(Err("model_cancel_timeout"));
        }
        let remaining = limit.checked_sub(start.elapsed()).ok_or("model_timeout")?;
        if let Ok(reply) =
            timeout(remaining.min(Duration::from_millis(250)), exchange.as_mut()).await
        {
            return reply;
        }
    }
}

async fn run_inference(
    state: &Harness,
    message: &Value,
    id: &str,
    op: &str,
    events: &Channel<String>,
) -> Reply {
    if op == "stop" {
        let active = state.live.lock().await.clone();
        if let Some(active) = active.filter(|a| a.id == id) {
            active.stopped.store(true, Ordering::Release);
            let frame = format!("{}\n", json!({"id":id,"op":"stop"}));
            timeout(Duration::from_secs(1), async {
                let mut input = active.tx.lock().await;
                let Some(pipe) = input.as_mut() else {
                    return Ok(());
                };
                pipe.write_all(frame.as_bytes()).await
            })
            .await
            .map_err(|_| "stop_failed")?
            .map_err(|_| "stop_failed")?;
        }
        return Ok(json!({"ok":true}));
    }
    if !matches!(op, "models" | "generate" | "lend" | "release") {
        return Err("unknown_request");
    }
    let mut slot = state.inference.lock().await;
    let _budget = if matches!(op, "generate" | "lend") {
        Some(COMPUTE.try_lock().map_err(|_| "runtime_busy")?)
    } else {
        None
    };
    let activity = _budget
        .as_ref()
        .and_then(|_| crate::studio::watch::foreground());
    if slot.is_none() {
        *slot = Some(Worker::spawn(false)?)
    }
    let worker = slot.as_mut().unwrap();
    let stopped = Arc::new(AtomicBool::new(false));
    *state.live.lock().await = Some(ActiveGeneration {
        id: id.into(),
        tx: worker.tx.clone(),
        stopped: stopped.clone(),
    });
    let data = data_generation(message);
    let mut result = wait_inference(
        worker.exchange(message, id, Some(events)),
        &stopped,
        longest(op),
        Duration::from_secs(3),
    )
    .await;
    *state.live.lock().await = None;
    if let Ok(v) = &mut result {
        if op == "models" && v.is_object() {
            v["localOnly"] = json!(crate::studio::local_only());
        }
        if v["type"] == "leased" {
            let port = v["port"]
                .as_u64()
                .filter(|p| (1024..=65535).contains(p))
                .ok_or("worker_invalid")?;
            let model = message["model"].as_str().ok_or("worker_invalid")?;
            let key = v["key"]
                .as_str()
                .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("worker_invalid")?
                .to_owned();
            *LEASE.lock().map_err(|_| "worker_invalid")? = Some(Lease {
                _activity: activity,
                session: id.into(),
                port: port as u16,
                model: model.into(),
                key,
            });
            *v = json!({"type":"leased","id":id});
        } else if v["type"] == "released" {
            *LEASE.lock().map_err(|_| "worker_invalid")? = None;
        }
    } else {
        *LEASE.lock().map_err(|_| "worker_invalid")? = None;
        slot.take();
        if stopped.load(Ordering::Acquire) {
            return Ok(json!({"type":"stopped","id":id}));
        }
        if data {
            let error = match result {
                Err("model_timeout" | "data_model_stalled") => "data_model_stalled",
                Err("worker_read" | "worker_write" | "worker_disconnected") => {
                    "data_model_interrupted"
                }
                _ => return result,
            };
            return Ok(json!({"type":"error","id":id,"error":error}));
        }
    }
    result
}

#[tauri::command]
pub async fn browser_tool(
    window: WebviewWindow,
    state: State<'_, Harness>,
    message: Value,
) -> Reply {
    let (id, op) = identify(&window, &message)?;
    run_browser(&state, &message, id, op).await
}

async fn run_browser(state: &Harness, message: &Value, id: &str, op: &str) -> Reply {
    if !matches!(
        op,
        "open"
            | "open_service"
            | "exercise"
            | "close"
            | "snapshot"
            | "click"
            | "text"
            | "key"
            | "scroll"
            | "inspect"
    ) {
        return Err("unknown_request");
    }
    let delegated = if op == "open_service" {
        let session = message["session"].as_str().ok_or("preview_closed")?;
        let port = crate::studio::execution::port(session)?;
        Some(json!({"id":id,"op":"open_service","port":port,"width":1120,"height":760}))
    } else {
        None
    };
    let mut slot = state.web.lock().await;
    if slot.is_none() {
        if op == "close" {
            return Ok(json!({"ok":true}));
        }
        if !matches!(op, "open" | "open_service") {
            return Err("preview_closed");
        }
        *slot = Some(Worker::spawn(true)?);
    }
    let worker = slot.as_mut().unwrap();
    if op == "open_service" || op == "open" {
        worker.session = if op == "open_service" {
            message["session"].as_str().map(String::from)
        } else {
            None
        };
    }
    let session = worker.session.clone();
    let result = {
        let mut exchange =
            Box::pin(worker.exchange(delegated.as_ref().unwrap_or(message), id, None));
        let limit = Duration::from_secs(if op == "exercise" { 270 } else { 30 });
        let began = std::time::Instant::now();
        loop {
            // Dropping the worker aborts all outstanding browser requests if
            // the backing process leaves. Never hold an unbounded stale port.
            if op != "close"
                && session
                    .as_deref()
                    .is_some_and(|s| crate::studio::execution::port(s).is_err())
            {
                break Err("runtime_exited");
            }
            if began.elapsed() >= limit {
                break Err("preview_timeout");
            }
            if let Ok(reply) = timeout(Duration::from_millis(120), exchange.as_mut()).await {
                break reply;
            }
        }
    };
    if op == "close" || result.is_err() {
        slot.take();
    }
    result
}

// Bounded SOUL contacts run inside the desktop process. Both commands
// receive numeric observations only. The core has no access to chat text,
// project paths, the model, the filesystem or a process launcher.
#[tauri::command]
pub fn soul_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::scope(&observation))
}

#[tauri::command]
pub fn context_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::context(&observation))
}

#[tauri::command]
pub fn affine_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::affine(&observation))
}

#[tauri::command]
pub fn polynomial_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::polynomial(&observation))
}

#[tauri::command]
pub fn projective_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::projective(&observation))
}

#[tauri::command]
pub fn relation_state(window: WebviewWindow, observation: Value) -> Reply {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    Ok(crate::soul::relation(&observation))
}

impl Drop for Worker {
    fn drop(&mut self) {
        // Both embedded workers own their descendants and drain on EOF.
        // On an unresponsive child, ask only this worker to shut down.
        if self.child.try_wait().ok().flatten().is_none() {
            #[cfg(target_os = "macos")]
            if let Some(pid) = self.child.id() {
                unsafe {
                    libc::kill(pid as i32, libc::SIGTERM);
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "development_replay.rs"]
mod replay;

#[cfg(test)]
mod inference_deadlines {
    use super::*;

    #[test]
    fn only_useful_content_changes_a_deadline() {
        let now = Instant::now();
        let limit = silence(&json!({"op":"generate","purpose":"data_step"})).unwrap();
        let first = now + limit.first;
        assert_eq!(progress_deadline(first, " \n", now, limit.next), first);
        let gap = progress_deadline(first, "{", now, limit.next);
        assert_eq!(gap, now + limit.next);
        let later = now + Duration::from_secs(45);
        assert_eq!(progress_deadline(gap, "\t", later, limit.next), gap);
    }

    #[test]
    fn outer_limits_are_wider_than_the_limits_of_the_adapter() {
        // 900 s of silence at most, after 35 s for the start and twice 30 s for
        // the check of the model. Data questions: 120 s and 45 s, four times
        // that for the largest models.
        let chat = silence(&json!({"op":"generate","purpose":"writing"})).unwrap();
        assert!(chat.first > Duration::from_secs(900 + 35 + 2 * 30));
        assert!(chat.next > Duration::from_secs(180));
        assert_eq!(chat.error, "model_timeout");
        let data = silence(&json!({"op":"generate","purpose":"data_step"})).unwrap();
        assert!(data.first > Duration::from_secs(4 * 120));
        assert!(data.next > Duration::from_secs(4 * 45));
        assert_eq!(data.error, "data_model_stalled");
        assert!(longest("generate") > 4 * chat.first);
        assert_eq!(longest("models"), Duration::from_secs(480));
        // Only a request that writes text can fall silent.
        for op in ["models", "lend", "stop"] {
            assert!(silence(&json!({"op":op,"purpose":"data_step"})).is_none());
        }
    }

    // A worker that speaks the protocol of the adapter, with a script for its replies.
    async fn answer(replies: &str) -> (Reply, Duration) {
        let mut child = Command::new("/bin/sh")
            .args(["-c", &format!("read -r request\n{replies}")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let tx = Arc::new(Mutex::new(child.stdin.take()));
        let rx = BufReader::new(child.stdout.take().unwrap());
        let mut worker = Worker {
            session: None,
            child,
            tx,
            rx,
        };
        let q = json!({"op":"generate","id":"a","purpose":"writing"});
        let limit = Silence {
            first: Duration::from_millis(1500),
            next: Duration::from_millis(1000),
            error: "stalled",
        };
        let start = Instant::now();
        let events = Channel::new(|_| Ok(()));
        let reply = timeout(
            Duration::from_secs(20),
            worker.exchange_within(&q, "a", Some(&events), Some(limit)),
        )
        .await
        .unwrap_or(Err("no end"));
        (reply, start.elapsed())
    }

    #[test]
    fn a_silent_worker_ends_and_a_slow_answer_does_not() {
        let word = r#"echo '{"id":"a","type":"delta","text":"word "}'"#;
        let blank = r#"echo '{"id":"a","type":"delta","text":" "}'"#;
        let done = r#"echo '{"id":"a","type":"done"}'"#;
        tauri::async_runtime::block_on(async {
            let (reply, time) = answer("exec sleep 30").await;
            assert_eq!(reply, Err("stalled"));
            assert!(time >= Duration::from_millis(1500) && time < Duration::from_secs(10));
            // One word and then nothing, or nothing but blanks.
            for more in [
                "exec sleep 30",
                &format!("while :; do {blank}; sleep 0.1; done"),
            ] {
                let (reply, time) = answer(&format!("{word}\n{more}")).await;
                assert_eq!(reply, Err("stalled"));
                assert!(time >= Duration::from_millis(1000) && time < Duration::from_secs(10));
            }
            // Longer than both limits together, and never silent.
            let slow = format!("for i in $(seq 30); do {word}; sleep 0.1; done\n{done}");
            let (reply, time) = answer(&slow).await;
            assert_eq!(reply.unwrap()["text"], "word ".repeat(30));
            assert!(time >= Duration::from_millis(2500));
        });
    }

    #[test]
    fn data_policy_is_scoped_to_analytical_generation() {
        assert!(data_generation(
            &json!({"op":"generate","purpose":"data_step"})
        ));
        assert!(!data_generation(&json!({"op":"generate","purpose":"chat"})));
        assert!(shares_text(&json!({"op":"generate","purpose":"chat"})));
        assert!(shares_text(&json!({"op":"generate","purpose":"writing"})));
        assert!(!shares_text(&json!({"op":"generate","purpose":"project_file"})));
        assert!(!data_generation(
            &json!({"op":"stop","purpose":"data_step"})
        ));
    }

    #[test]
    fn closing_the_idle_chat_worker_delivers_eof_even_with_a_retained_sender() {
        tauri::async_runtime::block_on(async {
            let mut worker = Worker::spawn(false).unwrap();
            let retained = worker.tx.clone();
            worker.close_input().await.unwrap();
            assert!(retained.lock().await.is_none());
            assert!(worker.child.try_wait().unwrap().unwrap().success());
        });
    }

    #[test]
    fn frozen_worker_or_stop_cannot_hold_the_model_slot() {
        tauri::async_runtime::block_on(async {
            let stopped = AtomicBool::new(false);
            let tick = Duration::from_millis(5);
            assert_eq!(
                wait_inference(std::future::pending(), &stopped, tick, tick).await,
                Err("model_timeout")
            );
            stopped.store(true, Ordering::Release);
            assert_eq!(
                wait_inference(
                    std::future::pending(),
                    &stopped,
                    Duration::from_secs(1),
                    tick
                )
                .await,
                Err("model_cancel_timeout")
            );
            let ready = std::future::ready(Ok(json!({"type":"stopped"})));
            assert_eq!(
                wait_inference(ready, &stopped, tick, tick).await.unwrap()["type"],
                "stopped"
            );
        });
    }
}
