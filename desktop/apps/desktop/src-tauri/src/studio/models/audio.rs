//! One explicit recording, converted by the system codec in a separate sandbox.
//! The decoder inherits a read-only descriptor. Its only writable file is a
//! private, disposable WAV. The model broker independently checks that WAV.
use std::{
    fs::{File, Metadata, OpenOptions},
    io::{self, Write},
    mem::{size_of, MaybeUninit},
    os::{
        macos::fs::MetadataExt as _,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::{process::Command, time::timeout};

const MIB: u64 = 1 << 20;
const INPUT: u64 = 256 * MIB;
const PCM: u64 = 16_000 * 2 * 15 * 60;
// sys/stat.h. Reject unmaterialized files before opening for content.
const DATALESS: u32 = 0x4000_0000;
const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-exec (literal "/usr/bin/afconvert"))
(allow file-read* (literal "/") (literal "/usr/bin/afconvert")
    (literal "/dev/null") (literal "/dev/fd/0")
    (subpath "/usr/lib") (subpath "/System/Library"))
(allow file-read* file-write* (literal (param "OUT")))
(allow mach-lookup (global-name "com.apple.audio.AudioComponentRegistrar"))
(allow sysctl-read)
(allow process-info* (target self))
"#;

fn ensure(ok: bool) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

fn unchanged(before: &Metadata, after: &Metadata) -> bool {
    before.dev() == after.dev()
        && before.ino() == after.ino()
        && before.len() == after.len()
        && before.ctime() == after.ctime()
        && before.ctime_nsec() == after.ctime_nsec()
        && after.st_flags() & DATALESS == 0
}

fn source(path: &Path) -> io::Result<File> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure(
        matches!(
            ext.as_str(),
            "wav" | "aiff" | "aif" | "m4a" | "mp3" | "aac" | "flac"
        ) && super::super::local_volume::permits(path)
            && !crate::exclusion::ancestor_marked(path)?,
    )?;
    let mut options = OpenOptions::new();
    options.read(true);
    let flags = libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_CLOEXEC;
    let before = options
        .custom_flags(flags | libc::O_EVTONLY)
        .open(path)?
        .metadata()?;
    ensure(
        before.is_file()
            && before.st_flags() & DATALESS == 0
            && (1..=INPUT).contains(&before.len()),
    )?;
    let handle = options.custom_flags(flags).open(path)?;
    ensure(unchanged(&before, &handle.metadata()?))?;
    Ok(handle)
}

fn resident(pid: u32) -> Option<u64> {
    let mut task = MaybeUninit::<libc::proc_taskinfo>::uninit();
    let n = size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: a live child pid and a buffer of exactly the required size.
    unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            task.as_mut_ptr().cast(),
            n,
        ) != n
        {
            return None;
        }
        Some(task.assume_init().pti_resident_size)
    }
}

fn decoder(input: File, wav: &Path) -> io::Result<Command> {
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.env_clear()
        .env("LANG", "en_US.UTF-8")
        .current_dir("/")
        .args([
            "-D",
            &format!("OUT={}", wav.to_str().ok_or(io::ErrorKind::InvalidInput)?),
            "-p",
            PROFILE,
            "/usr/bin/afconvert",
            "--codec-manuf",
            "appl",
        ])
        .stdin(Stdio::from(input))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // SAFETY: child only. No allocation, only async-signal-safe limit changes.
    unsafe {
        cmd.pre_exec(|| {
            for (key, max) in [
                (libc::RLIMIT_CPU, 40),
                (libc::RLIMIT_CORE, 0),
                (libc::RLIMIT_FSIZE, PCM + 65536),
                (libc::RLIMIT_NOFILE, 128),
            ] {
                if libc::setrlimit(
                    key,
                    &libc::rlimit {
                        rlim_cur: max,
                        rlim_max: max,
                    },
                ) != 0
                {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    Ok(cmd)
}

pub(super) fn write_pcm_wav(path: &Path, pcm: &[u8]) -> io::Result<()> {
    ensure(!pcm.is_empty() && pcm.len() % 2 == 0 && pcm.len() <= PCM as usize)?;
    let size = pcm.len() as u32;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    let mut header = Vec::with_capacity(44);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36 + size).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes()); // PCM
    header.extend_from_slice(&1u16.to_le_bytes()); // mono
    header.extend_from_slice(&16_000u32.to_le_bytes());
    header.extend_from_slice(&32_000u32.to_le_bytes());
    header.extend_from_slice(&2u16.to_le_bytes());
    header.extend_from_slice(&16u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&size.to_le_bytes());
    file.write_all(&header)?;
    file.write_all(pcm)
}

pub(super) async fn decode(path: &Path, wav: &Path) -> io::Result<()> {
    if path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "mp4" | "mov" | "m4v"))
    {
        let path = path.to_owned();
        let pcm = tokio::task::spawn_blocking(move || {
            super::super::video::audio_pcm(&path, INPUT, PCM as usize)
        })
        .await
        .map_err(io::Error::other)?
        .map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
        return write_pcm_wav(wav, &pcm);
    }
    let input = source(path)?;
    let before = input.metadata()?;
    let mut child = decoder(input.try_clone()?, wav)?
        .args([
            "-f",
            "WAVE",
            "-d",
            "LEI16@16000",
            "-c",
            "1",
            "--mix",
            "--no-filler",
            "/dev/fd/0",
        ])
        .arg(wav)
        .spawn()?;
    let start = Instant::now();
    let status = loop {
        if let Ok(status) = timeout(Duration::from_millis(40), child.wait()).await {
            break status?;
        }
        if start.elapsed() > Duration::from_secs(60)
            || !child
                .id()
                .and_then(resident)
                .is_some_and(|rss| rss <= 384 * MIB)
        {
            if let Some(status) = child.try_wait()? {
                break status;
            }
            let _ = child.kill().await;
            return Err(io::ErrorKind::TimedOut.into());
        }
    };
    ensure(
        status.success()
            && unchanged(&before, &input.metadata()?)
            && unchanged(&before, &path.symlink_metadata()?)
            && !crate::exclusion::ancestor_marked(path)?,
    )?;
    let out = wav.symlink_metadata()?;
    ensure(out.is_file() && out.nlink() == 1 && (46..=PCM + 44).contains(&out.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::tree::Scratch;
    use std::{fs, io::Write, os::unix::fs::symlink};

    fn work() -> Scratch {
        Scratch::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap()
    }

    async fn synthetic_voice(path: &Path, voice: &str, text: &str) {
        let profile = r#"(version 1)(allow default)(deny network*)(deny process-fork)
        (deny file-write*)(allow file-write* (literal (param "OUT")))"#;
        let status = Command::new("/usr/bin/sandbox-exec")
            .args([
                "-D",
                &format!("OUT={}", path.display()),
                "-p",
                profile,
                "/usr/bin/say",
                "-v",
                voice,
                "-o",
            ])
            .arg(path)
            .arg(text)
            .status()
            .await
            .unwrap();
        assert!(status.success());
    }

    #[test]
    #[ignore = "Requires the approved installed Whisper pack and CLI. Synthesizes two local fixtures without microphone capture or playback."]
    fn native_whisper_recognizes_synthetic_english_audio_and_hebrew_video() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let compute = crate::harness::reserve_analysis().expect("local analysis admission");
                let root = work();
                let folder = super::super::storage().unwrap().join("speech");
                let inventory = super::super::execute(
                    serde_json::json!({"op":"local_models","action":"inventory","locale":"en"}),
                    None,folder.clone(),None,
                ).await.unwrap();
                let fingerprint=inventory["cliSha256"].as_str().expect("verified whisper-cli");
                assert!(inventory["packs"].as_array().unwrap().iter().any(|p|
                    p["name"]=="ggml-small.bin" && p["installed"]==true));
                assert!(inventory["pressure"].as_u64().unwrap() < 4);
                for (locale, voice, phrase, expected) in [
                    ("en", "Samantha", "The quarterly report contains twelve orders. The meeting starts at three. Please confirm the delivery date tomorrow morning.",
                        ["quarterly", "report", "orders", "meeting", "starts", "delivery"]),
                    ("he", "Carmit", "בדיקת תמלול מקומית. הדוח הרבעוני כולל שתים עשרה הזמנות. הפגישה מתחילה בשעה שלוש. נא לאשר את מועד המשלוח מחר בבוקר.",
                        ["תמלול", "דוח", "הזמנות", "פגישה", "שעה", "משלוח"]),
                ] {
                    let source = root.0.join(format!("{locale}.aiff"));
                    synthetic_voice(&source,voice,phrase).await;
                    let recording=if locale=="he" {
                        let movie=root.0.join("he.mp4");
                        let status=Command::new("/opt/homebrew/bin/ffmpeg")
                            .args(["-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=64x64:r=10","-i"])
                            .arg(&source).args(["-shortest","-c:v","libx264","-pix_fmt","yuv420p","-threads","1","-c:a","aac"])
                            .arg(&movie).status().await.unwrap();
                        assert!(status.success());movie
                    }else{source};
                    let wav=root.0.join(format!("{locale}.wav"));
                    decode(&recording,&wav).await.unwrap();
                    let start=Instant::now();
                    let reply=super::super::execute(serde_json::json!({"op":"local_models","action":"transcribe","locale":locale,"fingerprint":fingerprint}),
                        Some(wav),folder.clone(),Some(root.0.clone())).await.unwrap();
                    println!("WHISPER_RESULT={}",serde_json::json!({"locale":locale,"elapsedMs":start.elapsed().as_millis(),"reply":reply}));
                    assert_eq!(reply["probed"],true);
                    let recognized=reply["text"].as_str().unwrap().to_lowercase();
                    for term in expected {assert!(recognized.contains(term),"Missing {term}: {recognized}");}
                    if locale=="en" {
                        assert!(recognized.contains("12 orders")||recognized.contains("twelve orders"));
                        assert!(recognized.contains("at 3")||recognized.contains("at three"));
                    }else{
                        assert!(recognized.contains("12")||recognized.contains("עשרה")||recognized.contains("עשר"));
                        assert!(recognized.contains("3")||recognized.contains("שלוש"));
                    }
                    assert!(reply["cues"].as_array().is_some_and(|c|!c.is_empty()),"{reply}");
                }
                drop(compute);
            });
    }

    #[test]
    fn reject_aliases_boundaries_non_audio_and_oversize_inputs() {
        let root = work();
        let clip = root.0.join("sample.M4A");
        let handle = File::create(&clip).unwrap();
        assert!(source(&clip).is_err());
        handle.set_len(INPUT + 1).unwrap();
        assert!(source(&clip).is_err());
        handle.set_len(10).unwrap();
        assert!(source(&clip).is_ok());
        let link = root.0.join("linked.m4a");
        symlink(&clip, &link).unwrap();
        assert!(source(&link).is_err());
        let text = root.0.join("renamed.txt");
        fs::write(&text, "speech").unwrap();
        assert!(source(&text).is_err());
        fs::write(root.0.join(".souldex-exclude"), "").unwrap();
        assert!(source(&clip).is_err());
    }

    #[test]
    #[ignore = "Creates synthetic local clips with installed Homebrew FFmpeg."]
    fn video_recording_decodes_first_audio_track_and_checks_source_limits() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let root = work();
                let clip = root.0.join("two-tracks.mp4");
                let render = Command::new("/opt/homebrew/bin/ffmpeg")
                    .args([
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-f",
                        "lavfi",
                        "-i",
                        "color=c=blue:s=64x64:r=10",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=440:sample_rate=44100",
                        "-f",
                        "lavfi",
                        "-i",
                        "anullsrc=r=16000:cl=mono",
                        "-t",
                        "2",
                        "-map",
                        "0:v",
                        "-map",
                        "1:a",
                        "-map",
                        "2:a",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        "-threads",
                        "1",
                        "-c:a",
                        "aac",
                    ])
                    .arg(&clip)
                    .status()
                    .await
                    .unwrap();
                assert!(render.success());
                let original = fs::read(&clip).unwrap();
                let wav = root.0.join("converted.wav");
                decode(&clip, &wav).await.unwrap();
                let bytes = fs::read(&wav).unwrap();
                assert_eq!(&bytes[..4], b"RIFF");
                assert_eq!(&bytes[20..24], &[1, 0, 1, 0]);
                assert_eq!(&bytes[24..28], &16000u32.to_le_bytes());
                assert_eq!(&bytes[34..40], b"\x10\x00data");
                assert!((63_000..66_000).contains(&(bytes.len() - 44)));
                let samples: Vec<_> = bytes[44..]
                    .chunks_exact(2)
                    .map(|s| i16::from_le_bytes([s[0], s[1]]))
                    .collect();
                assert!(samples.iter().any(|s| s.unsigned_abs() > 1000));
                assert!(samples.windows(2).filter(|w| w[0] <= 0 && w[1] > 0).count() > 800);
                assert_eq!(fs::read(&clip).unwrap(), original);
                assert!(super::super::super::video::audio_pcm(&clip, 1, PCM as usize).is_err());
                assert!(super::super::super::video::audio_pcm(&clip, INPUT, 4096).is_err());
                let silent = root.0.join("no-audio.mov");
                let render = Command::new("/opt/homebrew/bin/ffmpeg")
                    .args(["-hide_banner", "-loglevel", "error", "-i"])
                    .arg(&clip)
                    .args(["-map", "0:v", "-c", "copy", "-an"])
                    .arg(&silent)
                    .status()
                    .await
                    .unwrap();
                assert!(render.success());
                let rejected = root.0.join("rejected.wav");
                assert!(decode(&silent, &rejected).await.is_err());
                let link = root.0.join("alias.mp4");
                symlink(&clip, &link).unwrap();
                assert!(decode(&link, &rejected).await.is_err());
                fs::write(root.0.join(".souldex-exclude"), "").unwrap();
                assert!(decode(&clip, &rejected).await.is_err());
                assert!(!rejected.exists());
            });
    }

    #[test]
    #[ignore = "Synthesizes a phrase and runs the local macOS codecs without playback."]
    fn offline_audio_decodes_only_selected_input_and_rejects_long_recordings() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let root = work();
                let voice = root.0.join("voice.aiff");
                synthetic_voice(&voice, "Samantha", "The meeting starts at three.").await;
                let stereo = root.0.join("stereo.wav");
                let mut clips = vec![voice.clone()];
                for (ext, kind, codec) in [
                    ("wav", "WAVE", "LEI16@44100"),
                    ("m4a", "m4af", "aac "),
                    ("flac", "flac", "flac"),
                    ("aac", "adts", "aac "),
                ] {
                    let path = stereo.with_extension(ext);
                    let from = if ext == "wav" { &voice } else { &stereo };
                    let result = decoder(source(from).unwrap(), &path)
                        .unwrap()
                        .args(["-c", "2", "-f", kind, "-d", codec, "/dev/fd/0"])
                        .arg(&path)
                        .status()
                        .await
                        .unwrap();
                    assert!(result.success(), "{kind}");
                    clips.push(path);
                }
                for path in &clips {
                    let dest = path.with_extension("decoded.wav");
                    let before = fs::read(path).unwrap();
                    decode(path, &dest).await.unwrap();
                    assert_eq!(fs::read(path).unwrap(), before);
                    let wav = fs::read(&dest).unwrap();
                    assert_eq!(&wav[0..4], b"RIFF");
                    assert_eq!(&wav[8..16], b"WAVEfmt ");
                    assert_eq!(&wav[20..24], &[1, 0, 1, 0]);
                    assert_eq!(&wav[24..28], &16000u32.to_le_bytes());
                    assert_eq!(&wav[34..40], b"\x10\x00data");
                    assert!(wav.len() > 8192 && wav[44..].iter().any(|&b| b > 1));
                    fs::remove_file(dest).unwrap();
                }

                let out = root.0.join("private.wav");
                // Even an explicit argument cannot open a second recording.
                let result = decoder(source(&voice).unwrap(), &out)
                    .unwrap()
                    .args(["-f", "WAVE", "-d", "LEI16@16000"])
                    .arg(&stereo)
                    .arg(&out)
                    .status()
                    .await
                    .unwrap();
                assert!(!result.success());
                assert!(!out.exists());

                // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz, 40 synthetic silent frames.
                let mp3 = root.0.join("empty.mp3");
                let mut frame = [0u8; 417];
                frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
                fs::write(&mp3, frame.repeat(40)).unwrap();
                decode(&mp3, &out).await.unwrap();

                let long = root.0.join("too-long.wav");
                let mut header = fs::read(&out).unwrap();
                header[4..8].copy_from_slice(&((PCM + 38) as u32).to_le_bytes());
                header[40..44].copy_from_slice(&((PCM + 2) as u32).to_le_bytes());
                let mut file = File::create(&long).unwrap();
                file.write_all(&header[..44]).unwrap();
                file.set_len(PCM + 46).unwrap();
                let dest = root.0.join("long-output.wav");
                assert!(decode(&long, &dest).await.is_err());
                fs::write(&mp3, "not an audio recording").unwrap();
                assert!(decode(&mp3, &root.0.join("bad.wav")).await.is_err());
            });
    }
}
