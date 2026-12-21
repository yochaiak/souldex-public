//! Public web reader. The chat webview remains offline and never executes a
//! remote page. The worker receives a single validated operation on stdin.
use super::{key, Reply};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

const COMMONS_READER: &str = include_str!("../../../scripts/commons.py");
pub(super) const COMMONS: bool = !COMMONS_READER.is_empty();
const READER: &str = concat!(
    include_str!("../../../scripts/commons.py"),
    "\n",
    include_str!("../../../scripts/web-reader.py")
);
const FAILED: &str = "web_unavailable";
const INVALID: &str = "web_input";
const MAX: u64 = 6 * 1024 * 1024;
type Jobs = HashMap<String, Arc<AtomicBool>>;
static JOBS: LazyLock<Mutex<Jobs>> = LazyLock::new(Default::default);

struct Pending(String);
impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.remove(&self.0);
        }
    }
}

async fn run(op: &str, value: &str) -> Reply {
    let mut cmd = Command::new("/opt/homebrew/bin/python3.14");
    cmd.env_clear()
        .env("HOME", "/nonexistent")
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .args(["-IBS", "-c", READER])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // SAFETY: only async-signal-safe system calls between fork and exec.
    unsafe {
        cmd.pre_exec(|| {
            let limit = libc::rlimit {
                rlim_cur: 5,
                rlim_max: 5,
            };
            if libc::setrlimit(libc::RLIMIT_CPU, &limit) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    let payload = serde_json::to_vec(&json!({"op":op,"value":value})).map_err(|_| INVALID)?;
    child
        .stdin
        .take()
        .ok_or(FAILED)?
        .write_all(&payload)
        .await
        .map_err(|_| FAILED)?;
    let mut output = Vec::new();
    child
        .stdout
        .take()
        .ok_or(FAILED)?
        .take(MAX + 1)
        .read_to_end(&mut output)
        .await
        .map_err(|_| FAILED)?;
    if output.len() as u64 > MAX || !child.wait().await.is_ok_and(|s| s.success()) {
        return Err(FAILED);
    }
    let mut result: Value = serde_json::from_slice(&output).map_err(|_| FAILED)?;
    match op {
        "web_open" => {
            let url = result
                .as_str()
                .filter(|s| s.starts_with("https://") && s.len() <= 2048)
                .ok_or(INVALID)?;
            if !Command::new("/usr/bin/open")
                .arg(url)
                .status()
                .await
                .is_ok_and(|s| s.success())
            {
                return Err(FAILED);
            }
            Ok(Value::Null)
        }
        "web_search" if result.is_array() => Ok(result),
        "web_photo" | "web_photo_2" if COMMONS && result.is_object() => Ok(result),
        "web_read" if result.is_object() => {
            if let Some(pdf) = result.as_object_mut().and_then(|map| map.remove("pdf")) {
                // Reuse the isolated, bounded document reader. The network
                // process never invokes a document parser or writes a file.
                let data = tauri::async_runtime::spawn_blocking(move || {
                    super::intake::extract(&json!({"op":"read_document","data":pdf,"format":"pdf"}))
                })
                .await
                .map_err(|_| FAILED)?
                .map_err(|_| FAILED)?;
                let sections = data["sections"].as_array().ok_or(FAILED)?;
                let text = sections
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n");
                result["text"] = json!(text.chars().take(100000).collect::<String>());
            }
            Ok(result)
        }
        _ => Err(FAILED),
    }
}

pub(super) async fn handle(q: &Value) -> Reply {
    let id = key(&q["id"]).map_err(|_| INVALID)?;
    let op = q["op"].as_str().ok_or(INVALID)?;
    if op == "web_stop" {
        if let Some(cancelled) = JOBS.lock().map_err(|_| FAILED)?.get(id) {
            cancelled.store(true, Ordering::Release)
        }
        return Ok(Value::Null);
    }
    let value = q["value"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 8192
                && !s.chars().any(char::is_control)
                && s.chars().count()
                    <= if matches!(op, "web_search" | "web_photo" | "web_photo_2") {
                        240
                    } else {
                        2048
                    }
        })
        .ok_or(INVALID)?;
    if !matches!(
        op,
        "web_read" | "web_search" | "web_open" | "web_photo" | "web_photo_2"
    ) || q.as_object().is_none_or(|m| m.len() != 3)
    {
        return Err(INVALID);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = JOBS.lock().map_err(|_| FAILED)?;
        if jobs.len() >= 6 || jobs.contains_key(id) {
            return Err("web_busy");
        }
        jobs.insert(id.to_owned(), cancelled.clone());
    }
    let _pending = Pending(id.to_owned());
    let mut work = std::pin::pin!(run(op, value));
    let deadline = Instant::now() + Duration::from_secs(if op == "web_read" { 18 } else { 12 });
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("web_stopped");
        }
        if Instant::now() >= deadline {
            return Err("web_timeout");
        }
        if let Ok(result) = timeout(Duration::from_millis(80), &mut work).await {
            return result;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_urls_and_secrets_are_refused() {
        tauri::async_runtime::block_on(async {
            for value in [
                "file:///etc/hosts",
                "http://example.org",
                "https://localhost",
                "https://127.0.0.1/",
                "https://[::1]/",
                "https://name:password@example.org/",
                "https://example.org/?token=secret",
            ] {
                assert!(run("web_read", value).await.is_err(), "{value}")
            }
            assert!(run("web_search", "/Users/author/notes").await.is_err());
        })
    }
    #[test]
    #[ignore = "uses a public image query and no local user data"]
    fn live_commons_image() {
        tauri::async_runtime::block_on(async {
            let photo = handle(&json!({"op":"web_photo","id":"a".repeat(32),"value":"red fox"}))
                .await
                .unwrap();
            assert!(photo["source"]
                .as_str()
                .unwrap()
                .starts_with("https://commons.wikimedia.org/wiki/File:"));
            assert!(photo["licenseUrl"]
                .as_str()
                .unwrap()
                .starts_with("https://creativecommons.org/"));
            assert!(photo["data"].as_str().unwrap().starts_with("/9j/"));
            assert!(photo["width"].as_u64().unwrap() >= 120);
        });
    }
    #[test]
    #[ignore = "reads public pages, without using the user's conversation database"]
    fn live_public_pages() {
        tauri::async_runtime::block_on(async {
            let id = "a".repeat(32);
            let hits =
                handle(&json!({"id":id,"op":"web_search","value":"Mars seasons axial tilt NASA"}))
                    .await
                    .unwrap();
            assert!(hits.as_array().unwrap().len() >= 2);
            let mut pages = 0;
            for hit in hits.as_array().unwrap().iter().take(5) {
                if let Ok(item) = handle(&json!({"id":id,"op":"web_read","value":hit["url"]})).await
                {
                    let text = item["text"].as_str().unwrap().to_lowercase();
                    if text.contains("mars") && text.contains("season") {
                        println!("{}  {} chars", item["url"], text.len());
                        pages += 1;
                        if pages >= 2 {
                            break;
                        }
                    }
                }
            }
            assert!(pages >= 2);
        })
    }
}
