//! Local engines, single-use file pickers and one explicitly reviewed download.
mod audio;
mod download;
mod imagegen;
mod microphone;
mod staged_image;
use super::{storage, Reply, Result};
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSWindowFrameAutosaveName as NSString,
};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::{io::AsyncWriteExt, process::Command, sync::oneshot, time::timeout};

const ASSISTANT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../adapters/assistant.py"
));
const MANAGER: &str = include_str!("../../../../../adapters/model_manager.py");
const PY: &str = "/opt/homebrew/bin/python3.14";
const UNAVAILABLE: &str = "models_unavailable";

fn validate(q: &Value) -> Result<&str> {
    let action = q["action"].as_str().ok_or("models_request")?;
    let keys = q.as_object().ok_or("models_request")?;
    let name = q["name"].as_str().unwrap_or_default();
    let valid = match action {
        "inventory" | "speech_external" | "speech_internal" => keys.len() == 3,
        "image_import" | "image_status" => keys.len() == 3,
        "image_probe" | "image_generate" | "image_cancel" => imagegen::valid(q),
        "mic_transcribe" | "speech_cancel" => microphone::valid(q),
        "download_speech" | "download_chat" | "discard_chat" | "download_status"
        | "cancel_download" => download::valid(q),
        "verify" => {
            keys.len() == 4
                && !name.is_empty()
                && name.len() <= 196
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-:/".contains(&c))
        }
        "import" => {
            keys.len() == 4
                && matches!(
                    name,
                    "gemma4:12b" | "qwen3:14b" | "qwen3:4b-instruct" | "ggml-small.bin"
                )
        }
        "speech_probe" | "transcribe" => {
            keys.len() == 4
                && q["fingerprint"]
                    .as_str()
                    .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        }
        _ => false,
    };
    if !valid || q["op"] != "local_models" || !matches!(q["locale"].as_str(), Some("he" | "en")) {
        return Err("models_request");
    }
    Ok(action)
}

fn choose(q: Value) -> Result<Option<PathBuf>> {
    let audio = q["action"] == "transcribe";
    let external = q["action"] == "speech_external";
    let speech = q["name"] == "ggml-small.bin";
    let hebrew = q["locale"] == "he";
    let name = q["name"].as_str().unwrap_or_default();
    let text = match (audio, speech, hebrew) {
        (_, _, true) if q["action"] == "image_import" => "בחרו תיקיית models מקומית של Ollama הכוללת FLUX.2 Klein 4B לאימות ולהעתקה לאחסון הפרטי של SOULDEX".to_owned(),
        (_, _, false) if q["action"] == "image_import" => "Choose a local Ollama models folder containing FLUX.2 Klein 4B to verify and copy into private SOULDEX storage".to_owned(),
        (_, _, true) if external => "בחרו תיקייה בכונן חיצוני להעתקה ולאימות של מודל התמלול. המקור יישמר במחשב.".to_owned(),
        (_, _, false) if external => "Choose a folder on an external disk for the verified speech model. The original stays on this Mac.".to_owned(),
        (true, _, true) => "בחרו הקלטת שמע או וידאו מקומית אחת לתמלול במחשב, עד 15 דקות ו־256 MiB".to_owned(),
        (true, _, false) => "Choose one local audio or video recording to transcribe on this Mac, up to 15 minutes and 256 MiB".to_owned(),
        (_, true, true) => "בחרו ggml-small.bin לאימות ולהעתקה לאחסון הפרטי של SOULDEX".to_owned(),
        (_, true, false) => "Choose ggml-small.bin to verify and copy into private SOULDEX storage".to_owned(),
        (_, _, true) => format!("בחרו תיקיית models של Ollama לאימות ולהעתקת {name} לספרייה המקומית של Ollama"),
        _ => format!("Choose an Ollama models folder to verify and copy {name} into your local Ollama library"),
    };
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    panel.setMessage(Some(&NSString::from_str(&text)));
    panel.setAllowsMultipleSelection(false);
    panel.setCanChooseDirectories(!audio && !speech);
    panel.setCanChooseFiles(audio || speech);
    panel.setResolvesAliases(false);
    panel.setCanCreateDirectories(false);
    panel.setShowsHiddenFiles(!audio && !speech && !external);
    let result = panel.runModal();
    if result == NSModalResponseCancel {
        return Ok(None);
    }
    let urls = panel.URLs();
    if result != NSModalResponseOK || urls.count() != 1 {
        return Err(UNAVAILABLE);
    }
    let url = urls.objectAtIndex(0);
    if !url.isFileURL() {
        return Err(UNAVAILABLE);
    }
    let path = url.to_file_path().ok_or(UNAVAILABLE)?;
    if !path.is_absolute() || path.components().count() < 3 || path.to_str().is_none() {
        return Err(UNAVAILABLE);
    }
    Ok(Some(path))
}

async fn execute(
    q: Value,
    selected: Option<PathBuf>,
    folder: PathBuf,
    scratch: Option<PathBuf>,
) -> Reply {
    let staged = staged_image::descriptor(folder.parent().ok_or(UNAVAILABLE)?)
        .unwrap_or_else(|_| Some(json!({"invalid":true})));
    let mut child = Command::new(PY)
        .args(["-IBSu", "-c", MANAGER])
        .args(super::runtime_assets::ollama())
        .env_clear()
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let payload = serde_json::to_vec(&json!({
        "request":q, "selected":selected, "adapter":ASSISTANT, "folder":folder, "scratch":scratch,"stagedImage":staged
    }))
    .map_err(|_| UNAVAILABLE)?;
    let mut pipe = child.stdin.take().ok_or(UNAVAILABLE)?;
    pipe.write_all(&payload).await.map_err(|_| UNAVAILABLE)?;
    drop(pipe);
    let output = child.wait_with_output().await.map_err(|_| UNAVAILABLE)?;
    if !output.status.success() || output.stdout.len() > 1024 * 1024 {
        return Err(UNAVAILABLE);
    }
    serde_json::from_slice(&output.stdout).map_err(|_| UNAVAILABLE)
}

pub(super) async fn handle(window: WebviewWindow, q: Value) -> Reply {
    let action = validate(&q)?;
    if matches!(
        action,
        "download_speech"
            | "download_chat"
            | "discard_chat"
            | "download_status"
            | "cancel_download"
    ) {
        return download::handle(window, q).await;
    }
    if matches!(action, "image_probe" | "image_generate" | "image_cancel") {
        return imagegen::handle(window, q).await;
    }
    if matches!(action, "mic_transcribe" | "speech_cancel") {
        return microphone::handle(q).await;
    }
    let selected = if matches!(
        action,
        "import" | "transcribe" | "speech_external" | "image_import"
    ) {
        let (tx, rx) = oneshot::channel();
        let request = q.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(choose(request));
            })
            .map_err(|_| UNAVAILABLE)?;
        match rx.await.map_err(|_| UNAVAILABLE)?? {
            Some(path) if super::local_volume::permits(&path) => Some(path),
            Some(_) => return Ok(json!({"error":"storage"})),
            None => return Ok(json!({"cancelled":true})),
        }
    } else {
        None
    };
    let _guard = if matches!(action, "inventory" | "image_status") {
        None
    } else {
        Some(crate::harness::reserve_analysis()?)
    };
    let home = storage()?;
    let folder = home.join("speech");
    let image_staging = if action == "image_import" {
        Some(super::tree::Scratch::new(&home)?)
    } else {
        None
    };
    // Retain the private directory through inference and clean up on any return.
    let mut audio_staging = None;
    let selected = if action == "transcribe" {
        if super::data::available_space(&home).unwrap_or(0) < (20 << 30) + (100 << 20) {
            return Ok(json!({"error":"disk"}));
        }
        let _home = super::tree::dir(&home)?;
        let scratch = super::tree::Scratch::new(&home)?;
        let wav = scratch.0.join("decoded.wav");
        if audio::decode(selected.as_deref().ok_or(UNAVAILABLE)?, &wav)
            .await
            .is_err()
        {
            return Ok(json!({"error":"audio"}));
        }
        audio_staging = Some(scratch);
        Some(wav)
    } else {
        selected
    };
    let inventory = action == "inventory";
    let mut reply = timeout(
        Duration::from_secs(600),
        execute(
            q,
            selected,
            folder,
            image_staging.as_ref().or(audio_staging.as_ref()).map(|s| s.0.clone()),
        ),
    )
    .await
    .map_err(|_| UNAVAILABLE)??;
    if inventory && reply.is_object() {
        reply["downloads"] = json!(super::model_downloads());
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speech_storage_accepts_no_renderer_path_or_model() {
        for action in ["speech_internal", "speech_external"] {
            let q = json!({"op":"local_models","action":action,"locale":"he"});
            assert_eq!(validate(&q), Ok(action));
            for key in ["name", "path", "selected", "grant", "folder"] {
                let mut injected = q.clone();
                injected[key] = json!("injected");
                assert!(validate(&injected).is_err());
            }
        }
    }

    #[test]
    fn recordings_can_only_come_from_the_native_picker() {
        let q = json!({"op":"local_models","action":"transcribe","locale":"en","fingerprint":"a".repeat(64)});
        assert_eq!(validate(&q), Ok("transcribe"));
        for key in ["selected", "path", "model", "output", "decoder", "url"] {
            let mut injected = q.clone();
            injected[key] = json!("untrusted");
            assert!(validate(&injected).is_err());
        }
    }

    #[test]
    fn rejects_paths_extra_parameters_and_unapproved_models() {
        let mut q =
            json!({"op":"local_models","action":"import","locale":"en","name":"gemma4:12b"});
        assert!(validate(&q).is_ok());
        q["name"] = json!("qwen3:4b-instruct");
        assert!(validate(&q).is_ok());
        q["name"] = json!("gemma4:27b");
        assert!(validate(&q).is_err());
        q["name"] = json!("qwen3:4b-instruct");
        q["selected"] = json!("/tmp/borrowed");
        assert!(validate(&q).is_err());
        q.as_object_mut().unwrap().remove("selected");
        q["name"] = json!("x:cloud");
        assert!(validate(&q).is_err());
        q["action"] = json!("transcribe");
        assert!(validate(&q).is_err());
    }

    #[test]
    fn image_pack_import_accepts_only_a_native_selection() {
        let q = json!({"op":"local_models","action":"image_import","locale":"en"});
        assert_eq!(validate(&q), Ok("image_import"));
        for key in ["path", "name", "url", "sha256", "selected"] {
            let mut bad = q.clone();
            bad[key] = json!("injected");
            assert!(validate(&bad).is_err());
        }
    }
}
