//! A model, attachment or renderer cannot approve a network transfer.
//! Only a fresh native confirmation for a pinned pack enables a GET.
use super::{
    storage, MainThreadMarker, NSString, Reply, Result, Value, WebviewWindow, ASSISTANT, MANAGER,
    PY, UNAVAILABLE,
};
use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn};
use serde_json::json;
use std::{
    collections::HashSet,
    fs,
    os::unix::fs::MetadataExt,
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, sync::oneshot, time::timeout};

const WORKER: &str = include_str!("../../../../../../adapters/model_download.py");
const SHA: &str = "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b";
const BYTES: u64 = 487601967;
const PART: &str = ".whisper-small.download";
const CHAT_NAME: &str = "qwen3:4b-instruct";
const CHAT_SHA: &str = "0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0";
const CHAT_BYTES: u64 = 2497294662;
const CHAT_FOLDER: &str = ".qwen3-4b-instruct-download";

#[derive(Clone, Copy, Eq, PartialEq)]
enum Pack {
    Speech,
    Chat,
}
impl Pack {
    fn sha(self) -> &'static str {
        match self {
            Self::Speech => SHA,
            Self::Chat => CHAT_SHA,
        }
    }
    fn folder(self) -> &'static str {
        match self {
            Self::Speech => "speech",
            Self::Chat => CHAT_FOLDER,
        }
    }
}
struct Job {
    id: String,
    stop: Arc<AtomicBool>,
    pack: Pack,
}
static JOB: Mutex<Option<Job>> = Mutex::new(None);
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut job) = JOB.lock() {
            *job = None
        }
    }
}

fn confirm(he: bool, pack: Pack) -> Result<bool> {
    let alert = NSAlert::new(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    let (title, note, cancel, yes) = match (pack, he) {
        (Pack::Speech, true) => (
            "להוריד את Whisper small?",
            "קובץ ggml-small.bin יישמר במחשב. גודל ההורדה וההתקנה הוא 487,601,967 בתים. ההורדה תתבצע מ־Hugging Face ומשרתי ההפצה שלה. אומדן זיכרון ההפעלה הוא 852 MB. רישיון MIT מתיר שימוש מסחרי בכפוף לשמירת הודעות הרישיון והזכויות. נדרש גם whisper-cli. לא יישלחו הקלטות או שיחות.",
            "ביטול", "הורדה ואימות"),
        (Pack::Speech, false) => (
            "Download Whisper small?",
            "Download ggml-small.bin from Hugging Face and its delivery servers. Download and installed size are 487,601,967 bytes each. Estimated working memory is 852 MB. MIT permits commercial use with the copyright and license notices. You also need whisper-cli. Audio and chats stay on this Mac.",
            "Cancel", "Download and verify"),
        (Pack::Chat, true) => (
            "להוריד את Qwen3 4B Instruct?",
            "החבילה המקומית המאושרת qwen3:4b-instruct כוללת 2,497,294,662 בתים ותורד מ־registry.ollama.ai ומשרת ההפצה המאושר שלה. כל קובץ יאומת לפני הייבוא לספריית Ollama המקומית. בזמן האימות וההתקנה עשוי להידרש מקום זמני עד פי שניים מגודל החבילה, בנוסף ל־20 GiB פנויים. רישיון Apache 2.0. לא יישלחו שיחות, מסמכים או הקלטות.",
            "ביטול", "הורדה ואימות"),
        (Pack::Chat, false) => (
            "Download Qwen3 4B Instruct?",
            "The approved local qwen3:4b-instruct pack contains 2,497,294,662 bytes from registry.ollama.ai and its approved delivery server. Every file is verified before import into the local Ollama library. Verification and installation may temporarily require up to twice the pack size, in addition to 20 GiB free. Apache 2.0 license. No chats, documents or recordings are sent.",
            "Cancel", "Download and verify"),
    };
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(note));
    let _ = alert.addButtonWithTitle(&NSString::from_str(cancel));
    let _ = alert.addButtonWithTitle(&NSString::from_str(yes));
    Ok(alert.runModal() == NSAlertSecondButtonReturn)
}

pub(super) fn valid(q: &Value) -> bool {
    if crate::studio::key(&q["job"]).is_err() {
        return false;
    }
    let n = q.as_object().map(|o| o.len());
    match q["action"].as_str() {
        Some("download_speech") => {
            n == Some(6) && q["name"] == "ggml-small.bin" && q["sha256"] == SHA
        }
        Some("download_chat") => n == Some(6) && q["name"] == CHAT_NAME && q["sha256"] == CHAT_SHA,
        Some("download_status" | "cancel_download") => n == Some(4),
        _ => false,
    }
}

fn chat_progress(root: &Path) -> u64 {
    // Status is metadata only. A cancelled handover may have two names
    // for one verified inode; count it once and never follow aliases.
    if super::super::tree::dir(root).is_err() {
        return 0;
    }
    let mut seen = HashSet::new();
    let mut bytes = 0u64;
    let parent = root.join("manifests/registry.ollama.ai/library/qwen3");
    if super::super::tree::dir(&parent).is_ok() {
        if let Ok(meta) = parent.join("4b-instruct").symlink_metadata() {
            if meta.is_file() && meta.len() <= 65536 {
                bytes = meta.len();
            }
        }
    }
    let blobs = root.join("blobs");
    if super::super::tree::dir(&blobs).is_ok() {
        if let Ok(entries) = fs::read_dir(&blobs) {
            for entry in entries.take(66).flatten() {
                let name = entry.file_name();
                let Some(name) = name.to_str() else { continue };
                let base = name
                    .strip_prefix('.')
                    .and_then(|s| s.strip_suffix(".download"))
                    .unwrap_or(name);
                let Some(sha) = base.strip_prefix("sha256-") else {
                    continue;
                };
                if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
                    continue;
                }
                if let Ok(meta) = entry.path().symlink_metadata() {
                    if meta.is_file() && seen.insert((meta.dev(), meta.ino())) {
                        bytes = bytes.saturating_add(meta.len());
                    }
                }
            }
        }
    }
    bytes.min(CHAT_BYTES)
}

fn progress(pack: Pack) -> Result<u64> {
    let folder = storage()?.join(pack.folder());
    Ok(match pack {
        Pack::Speech => folder
            .join(PART)
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && m.len() <= BYTES)
            .map_or(0, |m| m.len()),
        Pack::Chat => chat_progress(&folder),
    })
}

fn checked_reply(pack: Pack, phase: &str, reply: Value) -> Reply {
    let fields = reply.as_object().ok_or(UNAVAILABLE)?;
    let valid = if reply["cancelled"] == true || reply["error"].is_string() {
        fields.len() == 1
    } else if reply["sha256"] != pack.sha() || fields.len() != 2 {
        false
    } else {
        match (pack, phase) {
            (Pack::Chat, "download_chat") => reply["ready"] == true,
            (Pack::Chat, "import_chat") => reply["bytes"].as_u64().is_some_and(|n| n <= CHAT_BYTES),
            (Pack::Speech, "speech") => reply["bytes"].as_u64().is_some_and(|n| n <= BYTES),
            _ => false,
        }
    };
    if valid {
        Ok(reply)
    } else {
        Err(UNAVAILABLE)
    }
}

async fn worker(pack: Pack, folder: &Path, phase: &str, stop: &AtomicBool) -> Reply {
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    if phase != "import_chat" && crate::studio::local_only() {
        return Err("offline");
    }
    let input = serde_json::to_vec(&json!({
        "manager":MANAGER,"folder":folder,"phase":phase,"parent":std::process::id(),
        "adapter":if pack==Pack::Chat {ASSISTANT} else {""}
    }))
    .map_err(|_| UNAVAILABLE)?;
    let mut child = Command::new(PY)
        .args(["-IBSu", "-c", WORKER])
        .env_clear()
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let pid = child.id().ok_or(UNAVAILABLE)? as i32;
    let mut pipe = child.stdin.take().ok_or(UNAVAILABLE)?;
    pipe.write_all(&input).await.map_err(|_| UNAVAILABLE)?;
    drop(pipe);
    let mut pending = Box::pin(child.wait_with_output());
    let limit = if pack == Pack::Speech { 6000 } else { 36000 };
    for _ in 0..limit {
        if let Ok(answer) = timeout(Duration::from_millis(200), pending.as_mut()).await {
            let result = answer.map_err(|_| UNAVAILABLE)?;
            if !result.status.success() || result.stdout.len() > 1024 {
                return Err(UNAVAILABLE);
            }
            let reply: Value = serde_json::from_slice(&result.stdout).map_err(|_| UNAVAILABLE)?;
            return checked_reply(pack, phase, reply);
        }
        let offline = phase != "import_chat" && crate::studio::local_only();
        if stop.load(Ordering::Acquire) || offline {
            if pack == Pack::Chat {
                // Only this child is signalled. Give its Python import
                // finally blocks time to unlink any temporary copy, then
                // kill-on-drop remains the bounded fallback.
                unsafe {
                    libc::kill(pid, libc::SIGTERM);
                }
                let _ = timeout(Duration::from_secs(2), pending.as_mut()).await;
            }
            if offline {
                return Err("offline");
            }
            return Ok(json!({"cancelled":true}));
        }
    }
    if pack == Pack::Chat {
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
        let _ = timeout(Duration::from_secs(2), pending.as_mut()).await;
    }
    Err(UNAVAILABLE)
}

pub(super) async fn handle(window: WebviewWindow, q: Value) -> Reply {
    let key = crate::studio::key(&q["job"])?;
    let pack = match q["action"].as_str() {
        Some("download_speech") => Pack::Speech,
        Some("download_chat") => Pack::Chat,
        _ => {
            let jobs = JOB.lock().map_err(|_| UNAVAILABLE)?;
            let Some(job) = jobs.as_ref() else {
                return Ok(json!({"active":false}));
            };
            if key != job.id {
                return Ok(json!({"active":false}));
            }
            if q["action"] == "cancel_download" {
                job.stop.store(true, Ordering::Release);
            }
            return Ok(json!({"active":true,"bytes":progress(job.pack)?}));
        }
    };
    if crate::studio::local_only() {
        return Err("offline");
    }
    let stop = Arc::new(AtomicBool::new(false));
    let _slot = {
        let mut jobs = JOB.lock().map_err(|_| UNAVAILABLE)?;
        if jobs.is_some() {
            return Err("data_busy");
        }
        *jobs = Some(Job {
            id: key.to_owned(),
            stop: stop.clone(),
            pack,
        });
        Slot
    };
    let he = q["locale"] == "he";
    let (tx, rx) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(confirm(he, pack));
        })
        .map_err(|_| UNAVAILABLE)?;
    if !rx.await.map_err(|_| UNAVAILABLE)?? || stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    if crate::studio::local_only() {
        return Err("offline");
    }
    let folder = storage()?.join(pack.folder());
    let phase = if pack == Pack::Speech {
        "speech"
    } else {
        "download_chat"
    };
    let reply = worker(pack, &folder, phase, &stop).await?;
    if pack == Pack::Speech || reply.get("error").is_some() || reply["cancelled"] == true {
        return Ok(reply);
    }
    if reply["ready"] != true || reply["sha256"] != CHAT_SHA {
        return Err(UNAVAILABLE);
    }
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    if crate::studio::local_only() {
        return Err("offline");
    }
    // Long network transfers do not occupy the analysis slot. Only the
    // offline import uses the same reservation as the manual pack picker.
    let _guard = crate::harness::reserve_analysis()?;
    worker(pack, &folder, "import_chat", &stop).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_status_counts_only_recognized_staging_files_once() {
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "souldex-download-progress-{}",
            super::super::super::tree::nonce()
        ));
        let blobs = root.join("blobs");
        let manifest = root.join("manifests/registry.ollama.ai/library/qwen3");
        for path in [&blobs, &manifest] {
            fs::DirBuilder::new()
                .mode(0o700)
                .recursive(true)
                .create(path)
                .unwrap();
        }
        let dest = blobs.join(format!("sha256-{}", "a".repeat(64)));
        fs::write(&dest, b"123456789").unwrap();
        fs::hard_link(
            &dest,
            blobs.join(format!(".sha256-{}.download", "a".repeat(64))),
        )
        .unwrap();
        fs::write(
            blobs.join(format!(".sha256-{}.download", "b".repeat(64))),
            b"abc",
        )
        .unwrap();
        fs::write(blobs.join("unrelated"), b"not counted").unwrap();
        fs::write(manifest.join("4b-instruct"), b"12345").unwrap();
        let actual = chat_progress(&root);
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(actual, 17);
    }

    #[test]
    fn phase_replies_cannot_claim_install_before_offline_import() {
        assert!(checked_reply(
            Pack::Chat,
            "download_chat",
            json!({"ready":true,"sha256":CHAT_SHA})
        )
        .is_ok());
        assert!(checked_reply(
            Pack::Chat,
            "import_chat",
            json!({"bytes":CHAT_BYTES,"sha256":CHAT_SHA})
        )
        .is_ok());
        assert!(checked_reply(
            Pack::Chat,
            "import_chat",
            json!({"bytes":0,"sha256":CHAT_SHA})
        )
        .is_ok());
        assert!(checked_reply(Pack::Speech, "speech", json!({"bytes":BYTES,"sha256":SHA})).is_ok());
        for reply in [
            json!({"ready":true,"sha256":CHAT_SHA}),
            json!({"bytes":CHAT_BYTES+1,"sha256":CHAT_SHA}),
            json!({"bytes":-1,"sha256":CHAT_SHA}),
            json!({"bytes":1,"sha256":SHA}),
            json!({"bytes":1,"sha256":CHAT_SHA,"ready":true}),
            json!({"cancelled":true,"sha256":CHAT_SHA}),
        ] {
            assert!(checked_reply(Pack::Chat, "import_chat", reply).is_err());
        }
        assert!(checked_reply(
            Pack::Chat,
            "download_chat",
            json!({"bytes":CHAT_BYTES,"sha256":CHAT_SHA})
        )
        .is_err());
        assert!(checked_reply(Pack::Chat, "download_chat", json!({"error":"disk"})).is_ok());
        assert!(checked_reply(Pack::Chat, "import_chat", json!({"cancelled":true})).is_ok());
    }

    #[test]
    fn pinned_downloads_only() {
        for (action, name, sha) in [
            ("download_speech", "ggml-small.bin", SHA),
            ("download_chat", CHAT_NAME, CHAT_SHA),
        ] {
            let q = json!({"op":"local_models","action":action,"locale":"he","name":name,"sha256":sha,"job":"d".repeat(32)});
            assert!(super::super::validate(&q).is_ok());
            for (k, v) in [
                ("name", "other"),
                ("url", "https://example.org"),
                ("sha256", ""),
                ("job", "1"),
                ("approved", "true"),
                ("path", "/tmp/model"),
                ("bytes", "1"),
            ] {
                let mut bad = q.clone();
                bad[k] = json!(v);
                assert!(super::super::validate(&bad).is_err());
            }
            let mut bad = q.clone();
            bad["action"] = json!("download_status");
            assert!(super::super::validate(&bad).is_err());
        }
        for action in ["download_status", "cancel_download"] {
            assert!(
                super::super::validate(&json!({"op":"local_models","action":action,
                "locale":"en","job":"e".repeat(32)}))
                .is_ok()
            );
        }
        assert!(MANAGER.contains(&format!("VOICE_SHA = \"{SHA}\"")));
        assert!(MANAGER.contains(&format!("VOICE_BYTES = {BYTES}")));
        assert!(WORKER.contains(PART));
        assert!(WORKER.contains(CHAT_FOLDER));
        assert!(WORKER.contains(CHAT_SHA));
        assert!(ASSISTANT.contains(&format!("\"{CHAT_NAME}\": \"{CHAT_SHA}\"")));
        assert!(MANAGER.contains(&format!("\"{CHAT_NAME}\": {CHAT_BYTES}")));
    }
}
