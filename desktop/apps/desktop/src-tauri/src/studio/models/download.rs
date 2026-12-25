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
    time::{Duration, Instant},
};
use tokio::{io::AsyncWriteExt, process::Command, sync::oneshot, time::timeout};

const WORKER: &str = include_str!("../../../../../../adapters/model_download.py");
const SHA: &str = "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b";
const BYTES: u64 = 487601967;
const PART: &str = ".whisper-small.download";
// The worker ends a connection after 25 seconds without data. Reading the
// whole file back takes longer, so allow this much time without a new byte.
const STALL: Duration = Duration::from_secs(600);
const IMPORT: Duration = Duration::from_secs(1800);

/// A chat pack that people can download. The page names an entry and never
/// supplies a value. The worker takes the address from the same entry of its
/// own table, CHAT_PACKS in model_manager.py, and a test compares the two.
#[derive(Eq, PartialEq)]
struct ChatPack {
    name: &'static str,
    title: &'static str,
    sha: &'static str,
    bytes: u64,
    folder: &'static str,
    library: &'static str,
    tag: &'static str,
    /// The smallest Mac that may fetch it, in bytes of memory.
    minimum: u64,
    he: &'static str,
    en: &'static str,
}

static CHAT_PACKS: [ChatPack; 2] = [
    ChatPack {
        name: "qwen3:4b-instruct",
        title: "Qwen3 4B",
        sha: "0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0",
        bytes: 2497294662,
        folder: ".qwen3-4b-instruct-download",
        library: "manifests/registry.ollama.ai/library/qwen3",
        tag: "4b-instruct",
        minimum: 0,
        he: "ההורדה היא 2.5 GB, וזה גם המקום שהמודל תופס בדיסק. אחריה צריכים להישאר לפחות 21.5 GB פנויים. בזמן הכתיבה המודל משתמש בכ־4 GB זיכרון. מכתב לוקח כמה שניות.",
        en: "The download is 2.5 GB, and the model takes the same space on the disk. At least 21.5 GB have to stay free. While it writes, the model uses about 4 GB of memory. A letter takes a few seconds.",
    },
    ChatPack {
        name: "gemma4:12b",
        title: "Gemma 4 12B",
        sha: "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b",
        bytes: 8021620240,
        folder: ".gemma4-12b-download",
        library: "manifests/registry.ollama.ai/library/gemma4",
        tag: "12b",
        minimum: 24 << 30,
        he: "ההורדה היא 8.0 GB, וזה גם המקום שהמודל תופס בדיסק. אחריה צריכים להישאר לפחות 21.5 GB פנויים. בזמן הכתיבה המודל משתמש בכ־9 GB זיכרון. מכתב לוקח כחצי דקה, ובמחשב איטי יותר כמה דקות.",
        en: "The download is 8.0 GB, and the model takes the same space on the disk. At least 21.5 GB have to stay free. While it writes, the model uses about 9 GB of memory. A letter takes about half a minute, on a slower Mac a few minutes.",
    },
];
const SOURCE_HE: &str = "המודל מגיע מ־registry.ollama.ai ומשרת ההפצה שלו, וכל קובץ נבדק לפני השימוש. רישיון Apache 2.0. שיחות, מסמכים והקלטות לא נשלחים. אפשר לעצור בכל רגע ולהמשיך אחר כך.";
const SOURCE_EN: &str = "It comes from registry.ollama.ai and its delivery server, and every file is checked before it is used. License: Apache 2.0. No chats, documents or recordings are sent. You can stop at any time and continue later.";

fn chat_pack(q: &Value) -> Option<&'static ChatPack> {
    CHAT_PACKS
        .iter()
        .find(|pack| q["name"] == pack.name && q["sha256"] == pack.sha)
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Pack {
    Speech,
    Chat(&'static ChatPack),
}
impl Pack {
    fn sha(self) -> &'static str {
        match self {
            Self::Speech => SHA,
            Self::Chat(pack) => pack.sha,
        }
    }
    fn folder(self) -> &'static str {
        match self {
            Self::Speech => "speech",
            Self::Chat(pack) => pack.folder,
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

fn question(he: bool, pack: Pack) -> (String, String) {
    let (title, note) = match (pack, he) {
        (Pack::Speech, true) => (
            "Whisper small",
            "קובץ ggml-small.bin יישמר במחשב. גודל ההורדה וההתקנה הוא 487,601,967 בתים. ההורדה תתבצע מ־Hugging Face ומשרתי ההפצה שלה. אומדן זיכרון ההפעלה הוא 852 MB. רישיון MIT מתיר שימוש מסחרי בכפוף לשמירת הודעות הרישיון והזכויות. נדרש גם whisper-cli. לא יישלחו הקלטות או שיחות.".to_owned(),
        ),
        (Pack::Speech, false) => (
            "Whisper small",
            "Download ggml-small.bin from Hugging Face and its delivery servers. Download and installed size are 487,601,967 bytes each. Estimated working memory is 852 MB. MIT permits commercial use with the copyright and license notices. You also need whisper-cli. Audio and chats stay on this Mac.".to_owned(),
        ),
        (Pack::Chat(pack), true) => (pack.title, format!("{}\n\n{SOURCE_HE}", pack.he)),
        (Pack::Chat(pack), false) => (pack.title, format!("{}\n\n{SOURCE_EN}", pack.en)),
    };
    let title = if he {
        format!("להוריד את {title}?")
    } else {
        format!("Download {title}?")
    };
    (title, note)
}

fn confirm(he: bool, pack: Pack) -> Result<bool> {
    let alert = NSAlert::new(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    let (cancel, yes) = if he {
        ("ביטול", "הורדה ואימות")
    } else {
        ("Cancel", "Download and verify")
    };
    let (title, note) = question(he, pack);
    alert.setMessageText(&NSString::from_str(&title));
    alert.setInformativeText(&NSString::from_str(&note));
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
        Some("download_chat" | "discard_chat") => n == Some(6) && chat_pack(q).is_some(),
        Some("download_status" | "cancel_download") => n == Some(4),
        _ => false,
    }
}

fn chat_progress(root: &Path, pack: &ChatPack) -> u64 {
    // Status is metadata only. A cancelled handover may have two names
    // for one verified inode; count it once and never follow aliases.
    if super::super::tree::dir(root).is_err() {
        return 0;
    }
    let mut seen = HashSet::new();
    let mut bytes = 0u64;
    let parent = root.join(pack.library);
    if super::super::tree::dir(&parent).is_ok() {
        if let Ok(meta) = parent.join(pack.tag).symlink_metadata() {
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
    bytes.min(pack.bytes)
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
        Pack::Chat(pack) => chat_progress(&folder, pack),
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
            (Pack::Chat(_), "download_chat") => reply["ready"] == true,
            (Pack::Chat(pack), "import_chat") => {
                reply["bytes"].as_u64().is_some_and(|n| n <= pack.bytes)
            }
            (Pack::Chat(_), "discard_chat") => reply["bytes"] == 0,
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
    let network = matches!(phase, "speech" | "download_chat");
    if network && !crate::studio::model_downloads() {
        return Err("offline");
    }
    let (adapter, name) = match pack {
        Pack::Speech => ("", None),
        Pack::Chat(pack) => (ASSISTANT, Some(pack.name)),
    };
    let input = serde_json::to_vec(&json!({
        "manager":MANAGER,"folder":folder,"phase":phase,"parent":std::process::id(),
        "adapter":adapter,"pack":name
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
    // A slow connection may take hours. Only a transfer without a new byte ends.
    let limit = if network { STALL } else { IMPORT };
    let mut moved = (0, Instant::now());
    while moved.1.elapsed() < limit {
        if let Ok(answer) = timeout(Duration::from_millis(200), pending.as_mut()).await {
            let result = answer.map_err(|_| UNAVAILABLE)?;
            if !result.status.success() || result.stdout.len() > 1024 {
                return Err(UNAVAILABLE);
            }
            let reply: Value = serde_json::from_slice(&result.stdout).map_err(|_| UNAVAILABLE)?;
            return checked_reply(pack, phase, reply);
        }
        if network {
            let bytes = progress(pack).unwrap_or(moved.0);
            if bytes != moved.0 {
                moved = (bytes, Instant::now());
            }
        }
        let offline = network && !crate::studio::model_downloads();
        if stop.load(Ordering::Acquire) || offline {
            if pack != Pack::Speech {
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
    if pack != Pack::Speech {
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
        Some("download_chat" | "discard_chat") => Pack::Chat(chat_pack(&q).ok_or(UNAVAILABLE)?),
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
    let discard = q["action"] == "discard_chat";
    if !discard && !crate::studio::model_downloads() {
        return Err("offline");
    }
    // The page does not offer it on a smaller Mac. Never rely on the page.
    if !discard
        && matches!(pack, Pack::Chat(pack) if crate::studio::capabilities::memory() < pack.minimum)
    {
        return Ok(json!({"error":"memory"}));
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
    if discard {
        // Never beside a transfer, which holds the same slot.
        let folder = storage()?.join(pack.folder());
        return worker(pack, &folder, "discard_chat", &stop).await;
    }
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
    if !crate::studio::model_downloads() {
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
    if reply["ready"] != true || reply["sha256"] != pack.sha() {
        return Err(UNAVAILABLE);
    }
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    if !crate::studio::model_downloads() {
        return Err("offline");
    }
    // Long network transfers do not occupy the analysis slot. Only the
    // offline import uses the same reservation as the manual pack picker.
    // An answer that is being written goes first. A download that took an hour
    // must not end with an error because of it.
    let began = Instant::now();
    let _guard = loop {
        match crate::harness::reserve_analysis() {
            Ok(guard) => break guard,
            Err(busy) if began.elapsed() >= IMPORT => return Err(busy),
            Err(_) => tokio::time::sleep(Duration::from_millis(500)).await,
        }
        if stop.load(Ordering::Acquire) {
            return Ok(json!({"cancelled":true}));
        }
    };
    worker(pack, &folder, "import_chat", &stop).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(label: &str) -> std::path::PathBuf {
        let nonce = super::super::super::tree::nonce();
        std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("souldex-{label}-{nonce}"))
    }

    #[test]
    fn chat_status_counts_only_recognized_staging_files_once() {
        use std::os::unix::fs::DirBuilderExt;
        for pack in &CHAT_PACKS {
            let root = folder("download-progress");
            let blobs = root.join("blobs");
            let manifest = root.join(pack.library);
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
            fs::write(manifest.join(pack.tag), b"12345").unwrap();
            let actual = chat_progress(&root, pack);
            fs::remove_dir_all(&root).unwrap();
            assert_eq!(actual, 17);
        }
    }

    #[test]
    fn phase_replies_cannot_claim_install_before_offline_import() {
        assert!(checked_reply(Pack::Speech, "speech", json!({"bytes":BYTES,"sha256":SHA})).is_ok());
        for (chat, other) in [
            (&CHAT_PACKS[0], &CHAT_PACKS[1]),
            (&CHAT_PACKS[1], &CHAT_PACKS[0]),
        ] {
            let pack = Pack::Chat(chat);
            let (bytes, sha) = (chat.bytes, chat.sha);
            for (phase, reply) in [
                ("download_chat", json!({"ready":true,"sha256":sha})),
                ("download_chat", json!({"error":"disk"})),
                ("import_chat", json!({"bytes":bytes,"sha256":sha})),
                ("import_chat", json!({"bytes":0,"sha256":sha})),
                ("import_chat", json!({"cancelled":true})),
                ("discard_chat", json!({"bytes":0,"sha256":sha})),
                ("discard_chat", json!({"error":"storage"})),
            ] {
                assert!(checked_reply(pack, phase, reply).is_ok());
            }
            for (phase, reply) in [
                ("import_chat", json!({"ready":true,"sha256":sha})),
                ("import_chat", json!({"bytes":bytes+1,"sha256":sha})),
                ("import_chat", json!({"bytes":-1,"sha256":sha})),
                ("import_chat", json!({"bytes":1,"sha256":SHA})),
                ("import_chat", json!({"bytes":1,"sha256":other.sha})),
                ("import_chat", json!({"bytes":1,"sha256":sha,"ready":true})),
                ("import_chat", json!({"cancelled":true,"sha256":sha})),
                ("download_chat", json!({"bytes":bytes,"sha256":sha})),
                ("download_chat", json!({"ready":true,"sha256":other.sha})),
                ("discard_chat", json!({"bytes":1,"sha256":sha})),
                ("discard_chat", json!({"ready":true,"sha256":sha})),
                ("discard_chat", json!({"bytes":0,"sha256":other.sha})),
            ] {
                assert!(checked_reply(pack, phase, reply).is_err());
            }
        }
    }

    #[test]
    fn pinned_downloads_only() {
        let packs = CHAT_PACKS
            .iter()
            .flat_map(|p| ["download_chat", "discard_chat"].map(|action| (action, p.name, p.sha)));
        for (action, name, sha) in packs.chain([("download_speech", "ggml-small.bin", SHA)]) {
            let q = json!({"op":"local_models","action":action,"locale":"he","name":name,"sha256":sha,"job":"d".repeat(32)});
            assert!(super::super::validate(&q).is_ok());
            for (k, v) in [
                ("name", "other"),
                ("name", "qwen3:14b"),
                ("name", "gemma4:27b"),
                ("url", "https://example.org"),
                ("sha256", ""),
                ("sha256", &"0".repeat(64)),
                ("job", "1"),
                ("approved", "true"),
                ("path", "/tmp/model"),
                ("bytes", "1"),
                ("pack", "gemma4:12b"),
                ("memory", "99"),
            ] {
                let mut bad = q.clone();
                bad[k] = json!(v);
                assert!(super::super::validate(&bad).is_err(), "{k} {v}");
            }
            // The name of one entry never opens another one.
            for other in CHAT_PACKS.iter().filter(|p| p.name != name) {
                for (k, v) in [("name", other.name), ("sha256", other.sha)] {
                    let mut bad = q.clone();
                    bad[k] = json!(v);
                    assert!(super::super::validate(&bad).is_err());
                }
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
    }

    #[test]
    fn both_tables_hold_the_same_two_entries() {
        let script = "import json,sys,types\ndef load(name,source):\n m=types.ModuleType(name);sys.modules[name]=m;exec(source,m.__dict__);return m\nq=json.load(sys.stdin);m=load('m',q[0]);a=load('a',q[1])\nprint(json.dumps([[p.name,p.title,p.sha,p.bytes,p.folder,str(p.manifest.parent),p.manifest.name,a.LARGE_PACK_MEMORY if p.name==a.LARGE_PACK else 0,a.PINS[p.name],m.PACK_BYTES[p.name]] for p in m.CHAT_PACKS.values()]))";
        let mut child = std::process::Command::new(PY)
            .args(["-IBS", "-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), &json!([MANAGER, ASSISTANT])).unwrap();
        let out = child.wait_with_output().unwrap();
        let theirs: Value = serde_json::from_slice(&out.stdout).unwrap();
        let ours: Vec<Value> = CHAT_PACKS
            .iter()
            .map(|p| {
                json!([
                    p.name, p.title, p.sha, p.bytes, p.folder, p.library, p.tag, p.minimum, p.sha,
                    p.bytes
                ])
            })
            .collect();
        assert_eq!(theirs, json!(ours));
    }

    #[test]
    fn the_question_names_size_memory_time_license_and_source() {
        for pack in &CHAT_PACKS {
            let size = format!("{:.1} GB", pack.bytes as f64 / 1e9);
            for he in [true, false] {
                let (title, note) = question(he, Pack::Chat(pack));
                assert!(title.contains(pack.title));
                for part in [&size, "21.5 GB", "Apache 2.0", "registry.ollama.ai"] {
                    assert!(note.contains(part), "{part}");
                }
                let words = if he {
                    ["זיכרון", "מכתב", "לא נשלחים"]
                } else {
                    ["memory", "letter", "No chats"]
                };
                assert!(words.iter().all(|word| note.contains(word)));
            }
        }
    }

    #[test]
    fn a_smaller_mac_is_below_the_minimum_of_the_larger_pack_only() {
        assert!(crate::studio::capabilities::memory() > 0);
        let allowed = |memory: u64| CHAT_PACKS.each_ref().map(|p| memory >= p.minimum);
        assert_eq!(allowed(8 << 30), [true, false]);
        assert_eq!(allowed(16 << 30), [true, false]);
        assert_eq!(allowed(24 << 30), [true, true]);
        // Unknown memory counts as too little.
        assert_eq!(allowed(0), [true, false]);
    }
}
