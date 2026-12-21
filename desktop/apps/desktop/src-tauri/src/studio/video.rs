//! User-selected local video. Each supervised decoder inherits the selected
//! file descriptor and returns a single bounded image, never a file path.
use super::{intake, local_volume, vision, Reply, Result};
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSModalResponseCancel, NSModalResponseOK, NSOpenPanel, NSWindowFrameAutosaveName as NSString,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{Read, Seek, SeekFrom},
    os::{
        macos::fs::MetadataExt as _,
        unix::{
            fs::{MetadataExt, OpenOptionsExt},
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use tokio::sync::oneshot;

const MIB: usize = 1024 * 1024;
const MAX_BYTES: u64 = 512 * MIB as u64;
const MAX_DURATION: u64 = 15 * 60 * 1000;
const MAX_FRAMES: u64 = 6;
const MAX_EDGE: u64 = 8192;
const DATALESS: u32 = 0x4000_0000;
const PROBE: &str = "/opt/homebrew/bin/ffprobe";
const DECODER: &str = "/opt/homebrew/bin/ffmpeg";
const INVALID: &str = "studio_video_invalid";
const LIMIT: &str = "studio_video_limit";
const UNAVAILABLE: &str = "studio_video_unavailable";
const CANCELLED: &str = "studio_video_cancelled";
const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-exec (literal (param "EXEC")))
(allow file-read* (literal (param "EXEC")) (literal "/dev/fd/0") (literal "/dev/null") (literal "/")
 (subpath "/usr/lib") (subpath "/System/Library") (regex #"^/opt/homebrew/Cellar/[^/]+/[^/]+/lib/"))
(allow file-read-metadata (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/Cellar"))
(allow sysctl-read)
(allow process-info* (target self))
"#;

type Job = (String, Arc<AtomicBool>);
struct Jobs {
    active: Option<Job>,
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

fn choose(he: bool) -> Result<Option<PathBuf>> {
    let panel = NSOpenPanel::openPanel(MainThreadMarker::new().ok_or(UNAVAILABLE)?);
    panel.setMessage(Some(&NSString::from_str(if he {
        "בחרו סרטון מקומי אחד בפורמט MP4 או MOV, עד 15 דקות ו־512 MiB, לניתוח דגימות תמונה במחשב"
    }else{"Choose one local MP4 or MOV video, up to 15 minutes and 512 MiB, for sampled frame analysis on this Mac"})));
    panel.setAllowsMultipleSelection(false);
    panel.setCanChooseDirectories(false);
    panel.setCanChooseFiles(true);
    panel.setCanCreateDirectories(false);
    panel.setResolvesAliases(false);
    panel.setShowsHiddenFiles(false);
    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    let urls = panel.URLs();
    if response != NSModalResponseOK || urls.count() != 1 {
        return Err(UNAVAILABLE);
    }
    let url = urls.objectAtIndex(0);
    if !url.isFileURL() {
        return Err(INVALID);
    }
    Ok(Some(url.to_file_path().ok_or(INVALID)?))
}

fn same(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.len() == b.len()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
        && b.is_file()
        && b.st_flags() & DATALESS == 0
}

fn source(path: &Path) -> Result<(File, Metadata, String)> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 255
                && !s.chars().any(|c| c.is_control() || c == '\\' || c == '/')
        })
        .ok_or(INVALID)?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "mp4" | "mov" | "m4v")
        || !local_volume::permits(path)
        || crate::exclusion::ancestor_marked(path).unwrap_or(true)
    {
        return Err(INVALID);
    }
    let flags = libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_CLOEXEC;
    let before = OpenOptions::new()
        .read(true)
        .custom_flags(flags | libc::O_EVTONLY)
        .open(path)
        .and_then(|f| f.metadata())
        .map_err(|_| INVALID)?;
    if !before.is_file() || before.st_flags() & DATALESS != 0 {
        return Err(INVALID);
    }
    if !(1..=MAX_BYTES).contains(&before.len()) {
        return Err(LIMIT);
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(flags)
        .open(path)
        .map_err(|_| INVALID)?;
    if !same(&before, &file.metadata().map_err(|_| INVALID)?) {
        return Err(INVALID);
    }
    Ok((file, before, name.to_owned()))
}

fn reader_error(error: &str) -> &'static str {
    if error == "studio_read_limit" {
        LIMIT
    } else {
        UNAVAILABLE
    }
}

fn executable(tool: &str) -> Result<PathBuf> {
    let path = fs::canonicalize(tool).map_err(|_| UNAVAILABLE)?;
    if !path.starts_with("/opt/homebrew/Cellar/ffmpeg") || !path.is_file() {
        return Err(UNAVAILABLE);
    }
    Ok(path)
}

fn run(
    tool: &str,
    args: &[&str],
    file: &mut File,
    stop: &AtomicBool,
    budget: Duration,
    cap: usize,
) -> Result<(Vec<u8>, Vec<u8>)> {
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED);
    }
    file.seek(SeekFrom::Start(0)).map_err(|_| INVALID)?;
    let exe = executable(tool)?;
    let exe = exe.to_str().ok_or(UNAVAILABLE)?;
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command
        .env_clear()
        .env("LANG", "C")
        .env("HOME", "/nonexistent")
        .env("TMPDIR", "/nonexistent")
        .current_dir("/")
        .args(["-D", &format!("EXEC={exe}"), "-p", PROFILE, exe])
        .args(args)
        .stdin(Stdio::from(file.try_clone().map_err(|_| INVALID)?))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    // SAFETY: only async-signal-safe resource setup in the new child.
    unsafe {
        command.pre_exec(|| {
            for (key, max) in [
                (libc::RLIMIT_CPU, 12),
                (libc::RLIMIT_NOFILE, 128),
                (libc::RLIMIT_CORE, 0),
                (libc::RLIMIT_FSIZE, 0),
            ] {
                if libc::setrlimit(
                    key,
                    &libc::rlimit {
                        rlim_cur: max,
                        rlim_max: max,
                    },
                ) != 0
                {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|_| UNAVAILABLE)?;
    let pid = child.id();
    let start = Instant::now();
    let mut reaped = false;
    let result = (|| {
        let mut out = child.stdout.take().ok_or(UNAVAILABLE)?;
        let mut err = child.stderr.take().ok_or(UNAVAILABLE)?;
        intake::nonblocking(&out).map_err(reader_error)?;
        intake::nonblocking(&err).map_err(reader_error)?;
        let (mut bytes, mut diagnostics) = (Vec::new(), Vec::new());
        let mut missed = 0;
        loop {
            if stop.load(Ordering::Acquire) {
                return Err(CANCELLED);
            }
            if start.elapsed() >= budget {
                return Err(LIMIT);
            }
            intake::drain(&mut out, &mut bytes, cap).map_err(reader_error)?;
            intake::drain(&mut err, &mut diagnostics, 128 * 1024).map_err(reader_error)?;
            if let Some(status) = child.try_wait().map_err(|_| UNAVAILABLE)? {
                reaped = true;
                intake::drain(&mut out, &mut bytes, cap).map_err(reader_error)?;
                intake::drain(&mut err, &mut diagnostics, 128 * 1024).map_err(reader_error)?;
                if !status.success() {
                    return Err(INVALID);
                }
                return Ok((bytes, diagnostics));
            }
            match intake::resident(pid) {
                Some(n) if n > 512 * MIB as u64 => return Err(LIMIT),
                Some(_) => missed = 0,
                None if missed >= 4 => return Err(UNAVAILABLE),
                None => missed += 1,
            }
            std::thread::sleep(Duration::from_millis(15));
        }
    })();
    if result.is_err() && !reaped {
        // SAFETY: the child belongs to the dedicated process group created above.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
        let _ = child.wait();
    }
    result
}

struct VideoInfo {
    duration: u64,
    index: u64,
    audio: bool,
}
fn inspect(file: &mut File, stop: &AtomicBool) -> Result<VideoInfo> {
    let (bytes, diagnostic) = run(
        PROBE,
        &[
            "-v",
            "error",
            "-max_alloc",
            "268435456",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            "mov",
            "-show_entries",
            "format=duration:stream=index,codec_type,width,height:stream_disposition=attached_pic",
            "-of",
            "json",
            "-i",
            "/dev/fd/0",
        ],
        file,
        stop,
        Duration::from_secs(15),
        128 * 1024,
    )?;
    if !diagnostic.is_empty() {
        return Err(INVALID);
    }
    let info: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let duration = info["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| (n * 1000.0).ceil())
        .filter(|n| *n <= MAX_DURATION as f64)
        .ok_or(LIMIT)? as u64;
    let streams = info["streams"]
        .as_array()
        .filter(|s| s.len() <= 32)
        .ok_or(INVALID)?;
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] == 0)
        .ok_or(INVALID)?;
    let width = video["width"]
        .as_u64()
        .filter(|w| (1..=MAX_EDGE).contains(w))
        .ok_or(LIMIT)?;
    let height = video["height"]
        .as_u64()
        .filter(|h| (1..=MAX_EDGE).contains(h))
        .ok_or(LIMIT)?;
    if width * height > 25_000_000 {
        return Err(LIMIT);
    }
    Ok(VideoInfo {
        duration,
        index: video["index"].as_u64().filter(|n| *n < 32).ok_or(INVALID)?,
        audio: streams.iter().any(|s| s["codec_type"] == "audio"),
    })
}

fn first_timestamp(log: &[u8]) -> Result<u64> {
    let log = String::from_utf8_lossy(log);
    let mut candidates = log.lines().filter_map(|line| {
        if !line.starts_with("[Parsed_showinfo_") {
            return None;
        }
        let (_, frame) = line.split_once("] n:")?;
        let mut words = frame.split_whitespace();
        if words.next() != Some("0") {
            return None;
        }
        words
            .find_map(|w| w.strip_prefix("pts_time:"))
            .and_then(|s| s.parse::<f64>().ok())
    });
    let moment = candidates
        .next()
        .filter(|n| n.is_finite() && *n >= 0.0 && *n <= MAX_DURATION as f64 / 1000.0)
        .ok_or(INVALID)?;
    if candidates.next().is_some() {
        return Err(INVALID);
    }
    Ok((moment * 1000.0).round() as u64)
}

fn frame(file: &mut File, info: &VideoInfo, at: u64, stop: &AtomicBool) -> Result<Value> {
    let offset = format!("{}.{:03}", at / 1000, at % 1000);
    let stream = format!("0:{}", info.index);
    let (raster, log) = run(
        DECODER,
        &[
            "-hide_banner",
            "-v",
            "info",
            "-nostdin",
            "-max_alloc",
            "268435456",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            "mov",
            "-ss",
            &offset,
            "-copyts",
            "-start_at_zero",
            "-i",
            "/dev/fd/0",
            "-map",
            &stream,
            "-an",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-frames:v",
            "1",
            "-vf",
            "scale=1280:1280:force_original_aspect_ratio=decrease,showinfo",
            "-threads",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ],
        file,
        stop,
        Duration::from_secs(20),
        8 * MIB,
    )?;
    let time = first_timestamp(&log)?;
    if time >= info.duration {
        return Err(INVALID);
    }
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED);
    }
    let observed = vision::raster_observation(&raster).map_err(|_| UNAVAILABLE)?;
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED);
    }
    let text = observed["text"]
        .as_str()
        .filter(|s| s.len() <= 128 * 1024)
        .ok_or(LIMIT)?;
    let mut result = json!({"timeMs":time,"text":text,"labels":observed["labels"]});
    if let Some(thumbnail) = observed["thumbnail"].as_str().filter(|s| !s.is_empty()) {
        result["thumbnail"] = json!(thumbnail);
    }
    Ok(result)
}

fn hash(file: &mut File, expected: u64, stop: &AtomicBool) -> Result<String> {
    file.seek(SeekFrom::Start(0)).map_err(|_| INVALID)?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0; MIB];
    let mut total = 0u64;
    loop {
        if stop.load(Ordering::Acquire) {
            return Err(CANCELLED);
        }
        let n = file.read(&mut buffer).map_err(|_| INVALID)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_BYTES {
            return Err(LIMIT);
        }
        digest.update(&buffer[..n]);
    }
    if total != expected {
        return Err(INVALID);
    }
    Ok(format!("{:x}", digest.finalize()))
}

/// Decode the first audio track of a complete local video through the same
/// descriptor-only sandbox as frame sampling. Return bounded raw mono PCM.
pub(super) fn audio_pcm(path: &Path, input_limit: u64, pcm_limit: usize) -> Result<Vec<u8>> {
    let stop = AtomicBool::new(false);
    let (mut file, before, _) = source(path)?;
    if before.len() > input_limit {
        return Err(LIMIT);
    }
    let info = inspect(&mut file, &stop)?;
    if !info.audio {
        return Err(INVALID);
    }
    let (pcm, diagnostic) = run(
        DECODER,
        &[
            "-hide_banner",
            "-v",
            "error",
            "-xerror",
            "-nostdin",
            "-max_alloc",
            "268435456",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            "mov",
            "-i",
            "/dev/fd/0",
            "-map",
            "0:a:0",
            "-vn",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-acodec",
            "pcm_s16le",
            "-f",
            "s16le",
            "pipe:1",
        ],
        &mut file,
        &stop,
        Duration::from_secs(60),
        pcm_limit,
    )?;
    let (_, current, _) = source(path)?;
    if pcm.is_empty()
        || !pcm.len().is_multiple_of(2)
        || !diagnostic.is_empty()
        || !same(&before, &current)
        || !same(&before, &file.metadata().map_err(|_| INVALID)?)
    {
        return Err(INVALID);
    }
    Ok(pcm)
}

fn analyze(path: &Path, stop: &AtomicBool) -> Reply {
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED);
    }
    executable(DECODER)?;
    let (mut file, before, name) = source(path)?;
    let info = inspect(&mut file, stop)?;
    let samples = (info.duration / 1000).clamp(1, MAX_FRAMES);
    let mut frames = Vec::new();
    let mut attempted = 0;
    for i in 0..samples {
        if stop.load(Ordering::Acquire) {
            return Err(CANCELLED);
        }
        attempted += 1;
        match frame(&mut file, &info, info.duration * i / samples, stop) {
            Ok(observed) => {
                if frames.last().is_none_or(|prior: &Value| {
                    prior["timeMs"].as_u64() < observed["timeMs"].as_u64()
                }) {
                    frames.push(observed);
                }
            }
            Err(CANCELLED) => return Err(CANCELLED),
            Err(_) => {} // An unavailable sample is explicit in the returned count.
        }
        if !same(&before, &file.metadata().map_err(|_| INVALID)?) {
            return Err(INVALID);
        }
    }
    if frames.is_empty() {
        return Err(INVALID);
    }
    let sha = hash(&mut file, before.len(), stop)?;
    let (_, current, _) = source(path)?;
    if !same(&before, &current) || !same(&before, &file.metadata().map_err(|_| INVALID)?) {
        return Err(INVALID);
    }
    if stop.load(Ordering::Acquire) {
        return Err(CANCELLED);
    }
    Ok(
        json!({"name":name,"bytes":before.len(),"sha256":sha,"durationMs":info.duration,"audio":info.audio,"attempted":attempted,"frames":frames}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(path: &Path) {
        let image = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/vision.png");
        let result = Command::new(DECODER)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-loop",
                "1",
                "-framerate",
                "12",
                "-i",
            ])
            .arg(image)
            .args([
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=16000:cl=mono",
                "-t",
                "3",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-threads",
                "1",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(path)
            .status()
            .unwrap();
        assert!(result.success());
    }

    #[test]
    fn timestamps_require_one_actual_first_decoded_frame() {
        let valid:&[u8]=b"[Parsed_showinfo_1 @ 0x12] n:   0 pts:  15360 pts_time:1.25 duration: 1024\n[Parsed_showinfo_1 @ 0x12] n:   1 pts: 16384 pts_time:1.333333";
        assert_eq!(first_timestamp(valid), Ok(1250));
        assert!(first_timestamp(&[valid, b"\n", valid].concat()).is_err());
        assert!(first_timestamp(b"metadata pts_time:1.25").is_err());
        assert!(first_timestamp(b"[Parsed_showinfo_1 @ 0x12] n: 0 pts_time:-1.0").is_err());
    }

    fn check_native_video_samples() -> Value {
        let scratch = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let path = scratch.0.join("Synthetic clip.mp4");
        fixture(&path);
        let stop = AtomicBool::new(false);
        let report = analyze(&path, &stop).unwrap();
        assert_eq!(report["name"], "Synthetic clip.mp4");
        assert_eq!(report["durationMs"], 3000);
        assert_eq!(report["audio"], true);
        assert_eq!(report["attempted"], 3);
        let data = fs::read(&path).unwrap();
        assert_eq!(report["bytes"], data.len());
        assert_eq!(report["sha256"], format!("{:x}", Sha256::digest(&data)));
        let frames = report["frames"].as_array().unwrap();
        assert_eq!(frames.len(), 3);
        for (i, frame) in frames.iter().enumerate() {
            assert_eq!(frame["timeMs"], i * 1000);
            let text = frame["text"].as_str().unwrap();
            assert!(text.contains("Local image reader"), "{text}");
            assert!(frame["thumbnail"].as_str().unwrap().starts_with("/9j/"));
        }
        let link = scratch.0.join("link.mp4");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(analyze(&link, &stop).is_err());
        stop.store(true, Ordering::Release);
        assert_eq!(analyze(&path, &stop), Err(CANCELLED));
        report
    }

    #[test]
    #[ignore = "Requires Homebrew FFmpeg and macOS Vision"]
    fn actual_video_samples_support_default_ocr() {
        let report = check_native_video_samples();
        println!("\nVIDEO_RESULT={report}");
    }

    // The bilingual renderer harness calls this test by name for its receipt.
    #[test]
    #[ignore = "Requires Homebrew FFmpeg, macOS Vision and the optional Hebrew OCR model"]
    fn actual_video_samples_are_selected_file_observations() {
        let report = check_native_video_samples();
        for frame in report["frames"].as_array().unwrap() {
            let text = frame["text"].as_str().unwrap();
            assert!(text.contains("בדיקה בעברית"), "{text}");
        }
        println!("\nVIDEO_RESULT={report}");
    }
}

pub(super) async fn handle(window: WebviewWindow, q: Value) -> Reply {
    let id = super::key(&q["job"])?;
    match q["action"].as_str() {
        Some("cancel") if q.as_object().is_some_and(|o| o.len() == 3) => {
            let mut jobs = JOBS.lock().map_err(|_| UNAVAILABLE)?;
            if let Some((active, stop)) = jobs.active.as_ref() {
                if active == id {
                    stop.store(true, Ordering::Release);
                }
            }
            jobs.cancelled = Some(id.to_owned());
            return Ok(json!({"cancelled":true}));
        }
        Some("analyze")
            if q.as_object().is_some_and(|o| o.len() == 4)
                && matches!(q["locale"].as_str(), Some("en" | "he")) => {}
        _ => return Err(INVALID),
    }
    executable(PROBE)?;
    executable(DECODER)?;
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
    let he = q["locale"] == "he";
    let (tx, rx) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(choose(he));
        })
        .map_err(|_| UNAVAILABLE)?;
    let Some(path) = rx.await.map_err(|_| UNAVAILABLE)?? else {
        return Ok(json!({"cancelled":true}));
    };
    if stop.load(Ordering::Acquire) {
        return Ok(json!({"cancelled":true}));
    }
    let _compute = crate::harness::reserve_analysis()?;
    let result = tauri::async_runtime::spawn_blocking(move || analyze(&path, &stop))
        .await
        .map_err(|_| UNAVAILABLE)?;
    match result {
        Err(CANCELLED) => Ok(json!({"cancelled":true})),
        other => other,
    }
}
