//! A private, single-image MLX test. Every worker descendant belongs to
//! one native process group and the shared compute slot is held until exit.
use super::{storage, Reply, Result, Value, WebviewWindow, ASSISTANT, MANAGER, PY, UNAVAILABLE};
use base64::{engine::general_purpose::STANDARD, Engine};
use png::{BitDepth, ColorType, DecodeOptions, Decoder, Limits};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

static JOB: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);
const IMAGE: &str = "x/flux2-klein:4b";
const RECEIPT: &str = "generation-receipt.json";
const STAGED_RECEIPT: &str = "generation-receipt-sequential-v1.json";
const STREAM_RECEIPT: &str = "generation-receipt-sequential-v2.json";
const GATHER_RECEIPT: &str = "generation-receipt-sequential-v3.json";
const VAE_RECEIPT: &str = "generation-receipt-sequential-v4.json";
const PROTOCOL: &str = "mlx-0.30.10-png512-v1";
struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut job) = JOB.lock() {
            *job = None;
        }
    }
}

struct Group(i32);
impl Group {
    fn stop(&self) {
        // SAFETY: this PID was assigned its own group at spawn. Negative
        // PIDs address the dedicated group, including the image runner.
        unsafe {
            libc::kill(-self.0, libc::SIGKILL);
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
        Some("image_cancel") => keys == Some(4),
        Some("image_probe" | "image_generate") => {
            keys == Some(5)
                && q["prompt"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.len() <= 2048 && !s.contains('\0'))
        }
        _ => false,
    }
}

fn verified_png(payload: &str) -> Result<(String, String)> {
    if payload.len() > 2 * 1024 * 1024 {
        return Err("probe");
    }
    let bytes = STANDARD.decode(payload).map_err(|_| "probe")?;
    if !super::super::image::canvas_chunks(&bytes) {
        return Err("probe");
    }
    let mut options = DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    let mut decoder = Decoder::new_with_options(Cursor::new(bytes), options);
    decoder.set_limits(Limits {
        bytes: 4 * 1024 * 1024,
    });
    let header = decoder.read_header_info().map_err(|_| "probe")?;
    if header.width != 512
        || header.height != 512
        || header.bit_depth != BitDepth::Eight
        || header.interlaced
        || !matches!(header.color_type, ColorType::Rgb | ColorType::Rgba)
    {
        return Err("probe");
    }
    let mut reader = decoder.read_info().map_err(|_| "probe")?;
    let mut buf = vec![0; reader.output_buffer_size().ok_or("probe")?];
    let frame = reader.next_frame(&mut buf).map_err(|_| "probe")?;
    reader.finish().map_err(|_| "probe")?;
    let pixels = &buf[..frame.buffer_size()];
    let rgba = if frame.color_type == ColorType::Rgb {
        pixels
            .chunks_exact(3)
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect()
    } else {
        pixels.to_vec()
    };
    let mut output = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut output, 512, 512);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|_| "probe")?;
        writer.write_image_data(&rgba).map_err(|_| "probe")?;
    }
    if !super::super::image::valid(&output) {
        return Err("probe");
    }
    let digest = format!("{:x}", Sha256::digest(&output));
    Ok((STANDARD.encode(output), digest))
}

fn sha(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn receipt_name(protocol: &str) -> Result<&'static str> {
    match protocol {
        PROTOCOL => Ok(RECEIPT),
        super::staged_image::PROTOCOL => Ok(STAGED_RECEIPT),
        super::staged_image::STREAM_PROTOCOL => Ok(STREAM_RECEIPT),
        super::staged_image::GATHER_PROTOCOL => Ok(GATHER_RECEIPT),
        super::staged_image::VAE_PROTOCOL => Ok(VAE_RECEIPT),
        _ => Err("probe"),
    }
}

fn publish_ready(
    store: &Path,
    scratch: &Path,
    protocol: &str,
    fingerprint: &str,
    digest: &str,
) -> Result<()> {
    if !sha(fingerprint) || !sha(digest) {
        return Err("probe");
    }
    super::super::tree::dir(store)?;
    super::super::tree::dir(scratch)?;
    let receipt = receipt_name(protocol)?;
    let pending = scratch.join(receipt);
    let raw =
        serde_json::to_vec(&json!({"protocol":protocol,"fingerprint":fingerprint,"sha256":digest}))
            .map_err(|_| UNAVAILABLE)?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&pending)
        .map_err(|_| "storage")?;
    file.write_all(&raw)
        .and_then(|_| file.sync_all())
        .map_err(|_| "storage")?;
    // Publish the native result only after the PNG was successfully decoded
    // and re-encoded. Atomic replacement does not follow an existing symlink.
    fs::rename(pending, store.join(receipt)).map_err(|_| "storage")?;
    Ok(())
}

pub(super) async fn handle(window: WebviewWindow, q: Value) -> Reply {
    let key = crate::studio::key(&q["job"])?;
    if q["action"] == "image_cancel" {
        if let Some((id, stop)) = JOB.lock().map_err(|_| UNAVAILABLE)?.as_ref() {
            if key == id {
                stop.store(true, Ordering::Release);
            }
        }
        return Ok(json!({"cancelled":true}));
    }
    let stop = Arc::new(AtomicBool::new(false));
    let _slot = {
        let mut jobs = JOB.lock().map_err(|_| UNAVAILABLE)?;
        if jobs.is_some() {
            return Err("data_busy");
        }
        *jobs = Some((key.to_owned(), stop.clone()));
        Slot
    };
    let _compute = crate::harness::reserve_analysis()?;
    crate::harness::unload_for_image(&window).await?;
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    let home = storage()?;
    run_image(&home, q, stop).await
}

// Both the app and the explicitly admitted native QA path exercise the
// same process-group guard, worker, verifier and atomic readiness receipt.
async fn run_image(home: &Path, q: Value, stop: Arc<AtomicBool>) -> Reply {
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    let scratch = super::super::tree::Scratch::new(home)?;
    let staged = super::staged_image::descriptor(home)?;
    let protocol = match staged.as_ref() {
        None => PROTOCOL,
        Some(candidate) => candidate["protocol"].as_str().ok_or("runtime")?,
    };
    receipt_name(protocol)?;
    let payload = serde_json::to_vec(&json!({"request":q, "selected":null,
        "adapter":ASSISTANT, "folder":home.join("speech"),"scratch":scratch.0,"stagedImage":staged}))
    .map_err(|_| UNAVAILABLE)?;
    let mut child = Command::new(PY)
        .args(["-IBSu", "-c", MANAGER])
        .env_clear()
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let group = Group(child.id().ok_or(UNAVAILABLE)? as i32);
    let mut pipe = child.stdin.take().ok_or(UNAVAILABLE)?;
    pipe.write_all(&payload).await.map_err(|_| UNAVAILABLE)?;
    drop(pipe);
    let mut pending = Box::pin(child.wait_with_output());
    // Include preflight hashing in the outer deadline. The Python monitor
    // independently bounds inference to four minutes and normal pressure.
    for _ in 0..1800 {
        if stop.load(Ordering::Acquire) {
            group.stop();
            let _ = timeout(Duration::from_secs(3), pending.as_mut()).await;
            return Ok(json!({"cancelled":true}));
        }
        if let Ok(answer) = timeout(Duration::from_millis(200), pending.as_mut()).await {
            let result = answer.map_err(|_| UNAVAILABLE)?;
            if stop.load(Ordering::Acquire) {
                return Ok(json!({"cancelled":true}));
            }
            if !result.status.success() || result.stdout.len() > 2 * 1024 * 1024 + 1024 {
                return Err(UNAVAILABLE);
            }
            let reply: Value = serde_json::from_slice(&result.stdout).map_err(|_| UNAVAILABLE)?;
            let phase = if matches!(
                protocol,
                super::staged_image::GATHER_PROTOCOL | super::staged_image::VAE_PROTOCOL
            ) {
                reply["phaseProgress"]
                    .as_u64()
                    .filter(|value| *value <= 138)
            } else {
                None
            };
            if let Some(error) = reply["error"].as_str() {
                let mut failure = json!({"error":error});
                if let Some(stage @ ("startup" | "inventory" | "generation" | "verification")) =
                    reply["errorStage"].as_str()
                {
                    failure["errorStage"] = json!(stage);
                }
                if let Some(progress) = phase {
                    failure["phaseProgress"] = json!(progress);
                }
                return Ok(failure);
            }
            if reply["protocol"] != protocol {
                return Err("probe");
            }
            let (png, digest) = verified_png(reply["png"].as_str().ok_or("probe")?)?;
            let elapsed = reply["elapsedMs"]
                .as_u64()
                .filter(|ms| *ms <= 245_000)
                .ok_or("probe")?;
            let peak = reply["peakRss"]
                .as_u64()
                .filter(|rss| *rss > 0 && *rss <= 16 << 30)
                .ok_or("probe")?;
            let footprint = reply["peakFootprint"]
                .as_u64()
                .filter(|bytes| *bytes > 0 && *bytes <= 16 << 30)
                .ok_or("probe")?;
            let fingerprint = reply["fingerprint"].as_str().ok_or("probe")?;
            if stop.load(Ordering::Acquire) {
                return Ok(json!({"cancelled":true}));
            }
            publish_ready(
                &home.join("image-models"),
                &scratch.0,
                protocol,
                fingerprint,
                &digest,
            )?;
            let mut answer = json!({"probed":true,"ready":true,"model":IMAGE,"png":png,"sha256":digest,
                "elapsedMs":elapsed,"peakRss":peak,"peakFootprint":footprint,"protocol":protocol});
            if let Some(progress) = phase {
                answer["phaseProgress"] = json!(progress);
            }
            return Ok(answer);
        }
    }
    group.stop();
    let _ = timeout(Duration::from_secs(3), pending.as_mut()).await;
    Err("probe")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_has_no_provider_model_output_path_or_unbounded_prompt() {
        let q = json!({"op":"local_models","action":"image_probe","locale":"en",
            "job":"a".repeat(32),"prompt":"A yellow flower"});
        assert!(valid(&q));
        for key in ["model", "endpoint", "path", "width", "steps", "output"] {
            let mut bad = q.clone();
            bad[key] = json!("injected");
            assert!(!valid(&bad));
        }
        let mut bad = q;
        bad["prompt"] = json!("x".repeat(2049));
        assert!(!valid(&bad));
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(ColorType::Rgb);
            encoder.set_depth(BitDepth::Eight);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&vec![12; width as usize * height as usize * 3])
                .unwrap();
        }
        out
    }

    #[test]
    fn generation_output_must_decode_and_reencode_at_exact_dimensions() {
        let mut valid = png(512, 512);
        let (encoded, digest) = verified_png(&STANDARD.encode(&valid)).unwrap();
        assert!(super::super::super::image::valid(
            &STANDARD.decode(&encoded).unwrap()
        ));
        assert_eq!(
            digest,
            format!("{:x}", Sha256::digest(STANDARD.decode(encoded).unwrap()))
        );
        assert!(verified_png(&STANDARD.encode(png(256, 512))).is_err());
        assert!(verified_png("not PNG").is_err());
        assert!(verified_png(&STANDARD.encode(&valid[..valid.len() - 1])).is_err());
        valid.push(0);
        assert!(verified_png(&STANDARD.encode(valid)).is_err());
    }

    #[test]
    fn ready_receipt_contains_only_the_verified_runtime_snapshot_and_output_digest() {
        let root = super::super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let store = root.0.join("image-models");
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&store).unwrap();
        let scratch = super::super::super::tree::Scratch::new(&root.0).unwrap();
        let fingerprint = "a".repeat(64);
        let digest = "b".repeat(64);
        assert!(publish_ready(&store, &scratch.0, PROTOCOL, "bad", &digest).is_err());
        assert!(!store.join(RECEIPT).exists());
        publish_ready(&store, &scratch.0, PROTOCOL, &fingerprint, &digest).unwrap();
        let raw = fs::read(store.join(RECEIPT)).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&raw).unwrap(),
            json!({"protocol":PROTOCOL,"fingerprint":fingerprint,"sha256":digest})
        );
        assert!(MANAGER.contains(PROTOCOL));
        assert!(MANAGER.contains(RECEIPT));
        publish_ready(
            &store,
            &scratch.0,
            super::super::staged_image::PROTOCOL,
            &fingerprint,
            &digest,
        )
        .unwrap();
        assert_eq!(fs::read(store.join(RECEIPT)).unwrap(), raw);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(store.join(STAGED_RECEIPT)).unwrap())
                .unwrap()["protocol"],
            super::super::staged_image::PROTOCOL
        );
        let staged = fs::read(store.join(STAGED_RECEIPT)).unwrap();
        publish_ready(
            &store,
            &scratch.0,
            super::super::staged_image::STREAM_PROTOCOL,
            &fingerprint,
            &digest,
        )
        .unwrap();
        assert_eq!(fs::read(store.join(STAGED_RECEIPT)).unwrap(), staged);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(store.join(STREAM_RECEIPT)).unwrap())
                .unwrap()["protocol"],
            super::super::staged_image::STREAM_PROTOCOL
        );
        let streamed = fs::read(store.join(STREAM_RECEIPT)).unwrap();
        publish_ready(
            &store,
            &scratch.0,
            super::super::staged_image::GATHER_PROTOCOL,
            &fingerprint,
            &digest,
        )
        .unwrap();
        assert_eq!(fs::read(store.join(STREAM_RECEIPT)).unwrap(), streamed);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(store.join(GATHER_RECEIPT)).unwrap())
                .unwrap()["protocol"],
            super::super::staged_image::GATHER_PROTOCOL
        );
        let gathered = fs::read(store.join(GATHER_RECEIPT)).unwrap();
        publish_ready(
            &store,
            &scratch.0,
            super::super::staged_image::VAE_PROTOCOL,
            &fingerprint,
            &digest,
        )
        .unwrap();
        assert_eq!(fs::read(store.join(GATHER_RECEIPT)).unwrap(), gathered);
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(store.join(VAE_RECEIPT)).unwrap()).unwrap()
                ["protocol"],
            super::super::staged_image::VAE_PROTOCOL
        );
    }

    #[test]
    #[ignore = "requires explicit admission on the idle Mac with the approved installed image pack"]
    fn approved_installed_image_probe() {
        if std::env::var("SOULDEX_TEST_APPROVED_IMAGE_PROBE").as_deref() != Ok("1") {
            return;
        }
        let home = storage().unwrap();
        assert!(home.join("image-models").is_dir());
        let path = std::path::PathBuf::from(
            std::env::var_os("SOULDEX_TEST_IMAGE_OUTPUT").expect("private output path"),
        );
        let parent = path.parent().unwrap();
        super::super::super::tree::dir(parent).unwrap();
        assert!(parent
            .canonicalize()
            .unwrap()
            .starts_with(crate::harness::root().join(".private")));
        assert!(!path.exists());
        let _compute = crate::harness::reserve_analysis().unwrap();
        let action = if std::env::var("SOULDEX_TEST_IMAGE_READY").as_deref() == Ok("1") {
            "image_generate"
        } else {
            "image_probe"
        };
        let prompt = std::env::var("SOULDEX_TEST_IMAGE_PROMPT").unwrap_or_else(|_| {
            "A yellow flower in a blue ceramic vase on a wooden table in natural daylight".into()
        });
        let q = json!({"op":"local_models","action":action,"locale":"en","job":"a".repeat(32),
            "prompt":prompt});
        assert!(valid(&q));
        let result =
            tauri::async_runtime::block_on(run_image(&home, q, Arc::new(AtomicBool::new(false))));
        match result {
            Ok(mut receipt) => {
                if receipt["ready"] == true {
                    let png = STANDARD.decode(receipt["png"].as_str().unwrap()).unwrap();
                    assert_eq!(receipt["sha256"], format!("{:x}", Sha256::digest(&png)));
                    let mut file = fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .mode(0o600)
                        .open(path)
                        .unwrap();
                    file.write_all(&png).unwrap();
                    file.sync_all().unwrap();
                    receipt.as_object_mut().unwrap().remove("png");
                    assert!(home
                        .join("image-models")
                        .join(receipt_name(receipt["protocol"].as_str().unwrap()).unwrap())
                        .is_file());
                }
                println!("IMAGE_QA_RESULT={receipt}");
            }
            Err(error) => println!("IMAGE_QA_RESULT={}", json!({"error":error})),
        }
    }
}
