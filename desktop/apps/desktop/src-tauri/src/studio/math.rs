//! One offline symbolic calculation at a time. The fixed worker accepts a
//! restricted math grammar on stdin. No Python program comes from a turn.
use super::{key, Reply};
use serde_json::Value;
use std::{
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

const WORKER: &str = include_str!("../../../scripts/calculate.py");
const INPUT: &str = "math_input";
const FAILED: &str = "math_unavailable";
static ACTIVE: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);

struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut slot) = ACTIVE.lock() {
            *slot = None;
        }
    }
}

async fn solve(payload: &[u8]) -> Reply {
    let mut child = Command::new("/opt/homebrew/bin/python3.11")
        .env_clear()
        .env("HOME", "/nonexistent")
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .args(["-IBS", "-c", WORKER])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAILED)?;
    child
        .stdin
        .take()
        .ok_or(FAILED)?
        .write_all(payload)
        .await
        .map_err(|_| FAILED)?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or(FAILED)?
        .take(32_769)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| FAILED)?;
    if bytes.len() > 32_768 || !child.wait().await.is_ok_and(|s| s.success()) {
        return Err(FAILED);
    }
    serde_json::from_slice(&bytes).map_err(|_| FAILED)
}

pub(super) async fn handle(message: &Value) -> Reply {
    let id = key(&message["id"]).map_err(|_| INPUT)?;
    if message["op"] == "math_stop" {
        let slot = ACTIVE.lock().map_err(|_| FAILED)?;
        if let Some((_, cancel)) = slot.as_ref().filter(|(key, _)| key == id) {
            cancel.store(true, Ordering::Release);
        }
        return Ok(Value::Null);
    }
    let request = &message["request"];
    let payload = serde_json::to_vec(request).map_err(|_| INPUT)?;
    if message["op"] != "math" || !request.is_object() || payload.len() > 4096 {
        return Err(INPUT);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut slot = ACTIVE.lock().map_err(|_| FAILED)?;
        if slot.is_some() {
            return Err("math_busy");
        }
        *slot = Some((id.to_owned(), cancelled.clone()));
    }
    let _guard = Guard;
    let mut task = std::pin::pin!(solve(&payload));
    for _ in 0..120 {
        if cancelled.load(Ordering::Acquire) {
            return Err("math_stopped");
        }
        if let Ok(reply) = timeout(Duration::from_millis(50), &mut task).await {
            return reply;
        }
    }
    Err("math_timeout")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the installed local symbolic computation runtime"]
    fn exact_local_integral() {
        let reply = tauri::async_runtime::block_on(handle(&serde_json::json!({
            "op":"math","id":"a".repeat(32),
            "request":{"action":"integral","expression":"x^2","variable":"x","bounds":["0","1"]}
        })))
        .unwrap();
        assert_eq!(reply["exact"], "1/3");
    }
}
