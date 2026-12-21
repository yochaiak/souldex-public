//! A bounded, user-recorded mono PCM clip. The renderer supplies samples only;
//! the native broker creates and removes its own private WAV and work folder.
use super::{storage, Reply, Result, Value, ASSISTANT, MANAGER, PY, UNAVAILABLE};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

const MAX_PCM: usize = 60 * 16_000 * 2;
const MAX_ENCODED: usize = MAX_PCM.div_ceil(3) * 4;
const DEADLINE: Duration = Duration::from_secs(300);
type Active = (String, Arc<AtomicBool>);
struct Jobs {
    active: Option<Active>,
    cancelled: Option<String>,
}
static JOBS: Mutex<Jobs> = Mutex::new(Jobs {
    active: None,
    cancelled: None,
});

struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.active = None;
        }
    }
}
struct Group(Option<i32>);
impl Group {
    fn stop(&mut self) {
        // SAFETY: the child was spawned as the leader of a new process group.
        if let Some(pid) = self.0.take() {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
}
impl Drop for Group {
    fn drop(&mut self) {
        self.stop();
    }
}

pub(super) fn valid(q: &Value) -> bool {
    if crate::studio::key(&q["job"]).is_err() {
        return false;
    }
    let keys = q.as_object().map(|o| o.len());
    match q["action"].as_str() {
        Some("speech_cancel") => keys == Some(4),
        Some("mic_transcribe") => {
            keys == Some(6)
                && q["fingerprint"]
                    .as_str()
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
                && q["pcm"]
                    .as_str()
                    .is_some_and(|s| (4..=MAX_ENCODED).contains(&s.len()) && s.len() % 4 == 0)
        }
        _ => false,
    }
}

fn write_wav(path: &Path, encoded: &str) -> Result<()> {
    if encoded.len() > MAX_ENCODED {
        return Err("audio");
    }
    let pcm = STANDARD.decode(encoded).map_err(|_| "audio")?;
    if pcm.is_empty() || pcm.len() % 2 != 0 || pcm.len() > MAX_PCM {
        return Err("audio");
    }
    super::audio::write_pcm_wav(path, &pcm).map_err(|_| "storage")
}

async fn run_worker(
    mut command: Command,
    payload: &[u8],
    stop: &AtomicBool,
    budget: Duration,
) -> Reply {
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let mut group = Group(Some(child.id().ok_or(UNAVAILABLE)? as i32));
    let mut pipe = child.stdin.take().ok_or(UNAVAILABLE)?;
    let mut pending = Box::pin(async {
        let write = pipe.write_all(payload).await;
        drop(pipe);
        let result = child.wait_with_output().await;
        write?;
        result
    });
    let start = Instant::now();
    loop {
        let cancelled = stop.load(Ordering::Acquire);
        if cancelled || start.elapsed() >= budget {
            group.stop();
            // Keep the native compute slot and private scratch until the
            // process group is stopped and the child has been reaped.
            let _ = pending.as_mut().await;
            return if cancelled {
                Ok(json!({"cancelled":true}))
            } else {
                Err("timeout")
            };
        }
        if let Ok(output) = timeout(Duration::from_millis(100), pending.as_mut()).await {
            group.0 = None; // wait_with_output has reaped the trusted worker.
            let output = output.map_err(|_| UNAVAILABLE)?;
            if stop.load(Ordering::Acquire) {
                return Ok(json!({"cancelled":true}));
            }
            if !output.status.success() || output.stdout.len() > 1024 * 1024 {
                return Err(UNAVAILABLE);
            }
            return serde_json::from_slice(&output.stdout).map_err(|_| UNAVAILABLE);
        }
    }
}

pub(super) async fn handle(q: Value) -> Reply {
    let id = crate::studio::key(&q["job"])?;
    if q["action"] == "speech_cancel" {
        let mut jobs = JOBS.lock().map_err(|_| UNAVAILABLE)?;
        if let Some((current, stop)) = jobs.active.as_ref() {
            if current == id {
                stop.store(true, Ordering::Release);
            }
        }
        jobs.cancelled = Some(id.to_owned());
        return Ok(json!({"cancelled":true}));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let _slot = {
        let mut jobs = JOBS.lock().map_err(|_| UNAVAILABLE)?;
        if jobs.cancelled.as_deref() == Some(id) {
            return Ok(json!({"cancelled":true}));
        }
        if jobs.active.is_some() {
            return Err("data_busy");
        }
        jobs.active = Some((id.to_owned(), stop.clone()));
        Slot
    };
    let _compute = crate::harness::reserve_analysis()?;
    let home = storage()?;
    let _home = super::super::tree::dir(&home)?;
    if super::super::data::available_space(&home).unwrap_or(0) < (20 << 30) + (100 << 20) {
        return Ok(json!({"error":"disk"}));
    }
    let scratch = super::super::tree::Scratch::new(&home)?;
    let wav = scratch.0.join("recorded.wav");
    write_wav(&wav, q["pcm"].as_str().ok_or("audio")?)?;
    let request = json!({"op":"local_models","action":"transcribe","locale":q["locale"],"fingerprint":q["fingerprint"]});
    drop(q);
    let payload = serde_json::to_vec(&json!({"request":request,"selected":wav,
        "adapter":ASSISTANT,"folder":home.join("speech"),"scratch":scratch.0,"stagedImage":null}))
    .map_err(|_| UNAVAILABLE)?;
    let mut cmd = Command::new(PY);
    cmd.args(["-IBSu", "-c", MANAGER])
        .env_clear()
        .env("LANG", "en_US.UTF-8")
        .current_dir("/");
    run_worker(cmd, &payload, &stop, DEADLINE).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recording_schema_and_private_mono_wav() {
        let pcm = [0u8, 128, 255, 127];
        let q = json!({"op":"local_models","action":"mic_transcribe","locale":"he",
            "job":"a".repeat(32),"fingerprint":"b".repeat(64),"pcm":STANDARD.encode(pcm)});
        assert_eq!(super::super::validate(&q), Ok("mic_transcribe"));
        let mut injected = q.clone();
        injected["path"] = json!("/tmp/file");
        assert!(super::super::validate(&injected).is_err());
        let scratch = super::super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let wav = scratch.0.join("recorded.wav");
        assert!(write_wav(&wav, "AAAA").is_err()); // three bytes
        assert!(write_wav(&wav, "!!!!").is_err());
        assert!(write_wav(&wav, &"A".repeat(MAX_ENCODED + 4)).is_err());
        write_wav(&wav, q["pcm"].as_str().unwrap()).unwrap();
        let bytes = std::fs::read(&wav).unwrap();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[24..28], &16_000u32.to_le_bytes());
        assert_eq!(&bytes[40..44], &4u32.to_le_bytes());
        assert_eq!(&bytes[44..], &pcm);
        assert!(write_wav(&wav, q["pcm"].as_str().unwrap()).is_err());
        drop(scratch);
        assert!(!wav.exists());
    }
    #[test]
    fn cancellation_stops_the_worker_group() {
        let stop = AtomicBool::new(false);
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "/bin/sleep 60 & wait"]);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(250));
                stop.store(true, Ordering::Release);
            });
            let answer = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(run_worker(cmd, b"", &stop, Duration::from_secs(10)));
            assert_eq!(answer.unwrap(), json!({"cancelled":true}));
        });
    }
}
