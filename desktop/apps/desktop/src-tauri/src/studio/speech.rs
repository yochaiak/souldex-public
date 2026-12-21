//! Read one short, explicit message fragment through an installed macOS
//! voice. The renderer supplies no paths, process arguments or voice names.
use super::{key, Reply};
use serde_json::Value;
use std::{
    collections::VecDeque,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const INVALID: &str = "speech_input";
const FAILED: &str = "speech_unavailable";
const STOPPED: &str = "speech_stopped";
const PROFILE: &str =
    "(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)";

struct Slot {
    active: Option<(String, Arc<AtomicBool>)>,
    // A stop can reach IPC before its play request. Keep only opaque IDs.
    stopped: VecDeque<String>,
}
static SLOT: Mutex<Slot> = Mutex::new(Slot {
    active: None,
    stopped: VecDeque::new(),
});

impl Slot {
    fn stop(&mut self, id: &str) {
        if let Some((_, cancel)) = self.active.as_ref().filter(|(key, _)| key == id) {
            cancel.store(true, Ordering::Release);
        } else {
            if self.stopped.len() >= 32 {
                self.stopped.pop_front();
            }
            self.stopped.push_back(id.to_owned());
        }
    }

    fn start(&mut self, id: &str) -> Result<Arc<AtomicBool>, &'static str> {
        if self.stopped.iter().any(|old| old == id) {
            return Err(STOPPED);
        }
        if self.active.is_some() {
            return Err("speech_busy");
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.active = Some((id.to_owned(), cancel.clone()));
        Ok(cancel)
    }
}

struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut slot) = SLOT.lock() {
            slot.active = None;
        }
    }
}

fn fragment(q: &Value) -> Result<(&'static str, &str), &'static str> {
    if q["op"] != "speech" || q.as_object().map(|o| o.len()) != Some(4) {
        return Err(INVALID);
    }
    let voice = match q["language"].as_str() {
        Some("en") => "Samantha",
        Some("he") => "Carmit",
        _ => return Err(INVALID),
    };
    // Speech Synthesis Manager supports inline [[...]] commands. Permit
    // only plain text, even if a modified renderer bypasses normalization.
    let text = q["text"].as_str().ok_or(INVALID)?;
    if text.len() > 2048
        || text.trim().is_empty()
        || text.contains("[[")
        || text.contains("]]")
        || text.chars().any(char::is_control)
    {
        return Err(INVALID);
    }
    Ok((voice, text))
}

fn speaker(voice: &str, profile: &str) -> Command {
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.env_clear()
        .env("LANG", "en_US.UTF-8")
        .env("PATH", "/usr/bin:/bin")
        .current_dir("/")
        .args(["-p", profile, "/usr/bin/say", "-v", voice, "-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

async fn run(mut cmd: Command, text: &str) -> Reply {
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    let mut input = child.stdin.take().ok_or(FAILED)?;
    input.write_all(text.as_bytes()).await.map_err(|_| FAILED)?;
    drop(input);
    let status = child.wait().await.map_err(|_| FAILED)?;
    if !status.success() {
        return Err(FAILED);
    }
    Ok(Value::Null)
}

pub(super) async fn handle(q: &Value) -> Reply {
    let id = key(&q["id"]).map_err(|_| INVALID)?;
    if q["op"] == "speech_stop" && q.as_object().map(|o| o.len()) == Some(2) {
        SLOT.lock().map_err(|_| FAILED)?.stop(id);
        return Ok(Value::Null);
    }
    let (voice, text) = fragment(q)?;
    let cancelled = SLOT.lock().map_err(|_| FAILED)?.start(id)?;
    let _guard = Guard;
    // Unit tests may only render a private file via the explicit test below.
    if cfg!(test) {
        return Err(FAILED);
    }
    let mut task = std::pin::pin!(run(speaker(voice, PROFILE), text));
    for _ in 0..3600 {
        if cancelled.load(Ordering::Acquire) {
            return Err(STOPPED);
        }
        if let Ok(answer) = timeout(Duration::from_millis(50), &mut task).await {
            return answer;
        }
    }
    Err("speech_timeout")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn speech_allows_only_plain_text_and_fixed_local_voices() {
        let request = json!({"op":"speech","id":"a".repeat(32),"language":"he","text":"דוגמה"});
        assert_eq!(fragment(&request), Ok(("Carmit", "דוגמה")));
        let mut q = request.clone();
        q["language"] = json!("en");
        q["text"] = json!("-n localhost is plain text");
        assert_eq!(fragment(&q).unwrap().0, "Samantha");
        for (field, bad) in [
            ("text", json!("[[rate 90]]")),
            ("text", json!("bad\ninput")),
            ("text", json!("א".repeat(1025))),
            ("text", json!(" ")),
            ("language", json!("custom")),
            ("path", json!("/tmp/file")),
            ("op", json!("speech_stop")),
        ] {
            let mut test = request.clone();
            test[field] = bad;
            assert_eq!(fragment(&test), Err(INVALID));
        }
    }

    #[test]
    fn speech_stops_only_the_requested_session_in_either_ipc_order() {
        let mut slot = Slot {
            active: None,
            stopped: VecDeque::new(),
        };
        slot.stop("early");
        assert_eq!(slot.start("early").unwrap_err(), STOPPED);
        let active = slot.start("new").unwrap();
        assert_eq!(slot.start("other").unwrap_err(), "speech_busy");
        slot.stop("old");
        assert!(!active.load(Ordering::Acquire));
        slot.stop("new");
        assert!(active.load(Ordering::Acquire));
    }

    #[test]
    #[ignore = "Synthesizes English and Hebrew into temporary private files without audio playback."]
    fn offline_voice_files() {
        let work =
            super::super::tree::Scratch::new(&crate::harness::root().join(".private")).unwrap();
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                for (language, text) in [("en", "The document is ready."), ("he", "המסמך מוכן.")]
                {
                    let path = work.0.join(format!("{language}.aiff"));
                    let dest = path.to_str().unwrap();
                    assert!(!dest.contains(['"', '\\', '\n']));
                    let profile = format!("{PROFILE}(allow file-write* (literal \"{dest}\"))");
                    let q =
                        json!({"op":"speech","id":"a".repeat(32),"language":language,"text":text});
                    let (voice, plain) = fragment(&q).unwrap();
                    let mut cmd = speaker(voice, &profile);
                    cmd.args(["-o", dest]);
                    timeout(Duration::from_secs(60), run(cmd, plain))
                        .await
                        .unwrap()
                        .unwrap();
                    let audio = std::fs::read(path).unwrap();
                    assert!(audio.starts_with(b"FORM") && audio.len() > 8192);
                    assert!(audio.windows(4).any(|w| w == b"SSND"));
                    assert!(audio[4096..].iter().any(|b| *b != 0));
                }
            });
    }
}
