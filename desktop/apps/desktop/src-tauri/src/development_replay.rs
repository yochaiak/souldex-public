//! Test-only host for local development checks. No UI or journal writes.
//! The native runtime owns the browser and any temporary model lease.
use super::*;
use crate::studio::execution;
use std::os::unix::fs::OpenOptionsExt;

#[test]
#[ignore = "one bounded local chat acceptance through normal native inference admission"]
fn offline_chat_from_stdin() {
    use std::io::Read;
    let mut input = Vec::new();
    std::io::stdin().take(8193).read_to_end(&mut input).unwrap();
    assert!(input.len() <= 8192);
    let q: Value = serde_json::from_slice(&input).unwrap();
    assert_eq!(q["op"], "generate");
    assert_eq!(q["purpose"], "chat");
    assert_eq!(q["chatBudget"], "compact");
    assert_eq!(q["model"], "gemma4:12b");
    let id = q["id"].as_str().unwrap();
    assert_eq!(id.len(), 32);
    assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
    let messages = q["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["role"], "system");
    assert_eq!(messages[1]["role"], "user");
    assert!(
        messages
            .iter()
            .map(|m| m["content"].as_str().unwrap().len())
            .sum::<usize>()
            <= 2048
    );
    // The production adapter also validates the exact pinned local pack
    // and monitors memory during generation. Do not start under pressure.
    let pressure = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", "kern.memorystatus_vm_pressure_level"])
        .output()
        .unwrap();
    if !pressure.status.success() || String::from_utf8_lossy(&pressure.stdout).trim() != "1" {
        println!("CHAT_RESULT={}", json!({"skipped":"memory_pressure"}));
        return;
    }
    tauri::async_runtime::block_on(async {
        let state = Harness::default();
        let events = Channel::<String>::new(|_| Ok(()));
        let reply = run_inference(&state, &q, id, "generate", &events).await;
        let cleanup = if let Some(mut worker) = state.inference.lock().await.take() {
            worker.close_input().await
        } else {
            Ok(())
        };
        let result = match (reply, cleanup) {
            (Ok(answer), Ok(())) => answer,
            (Err(error), _) | (_, Err(error)) => json!({"error":error}),
        };
        println!("CHAT_RESULT={result}");
    })
}

// Test-only resource samples. Process memory and unified system page
// counters overlap, so report their peaks separately. Neither is energy.
#[cfg(target_os = "macos")]
mod profile_meter {
    use super::*;
    use std::collections::BTreeSet;

    pub(super) fn pressure() -> Option<u32> {
        let mut value = 0_u32;
        let mut size = std::mem::size_of_val(&value);
        // SAFETY: sysctl writes a single unsigned integer to a live buffer.
        let status = unsafe {
            libc::sysctlbyname(
                c"kern.memorystatus_vm_pressure_level".as_ptr(),
                (&mut value as *mut u32).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        (status == 0 && size == std::mem::size_of_val(&value)).then_some(value)
    }

    fn process_usage() -> Option<(u64, u64)> {
        let mut pending = vec![std::process::id() as i32];
        let mut seen = BTreeSet::new();
        let mut rss = 0_u64;
        let mut footprint = 0_u64;
        while let Some(pid) = pending.pop() {
            if !seen.insert(pid) || seen.len() > 128 {
                return None;
            }
            let mut usage = std::mem::MaybeUninit::<libc::rusage_info_v0>::zeroed();
            // SAFETY: the versioned struct matches RUSAGE_INFO_V0.
            if unsafe {
                libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V0, usage.as_mut_ptr().cast())
            } != 0
            {
                return None;
            }
            let usage = unsafe { usage.assume_init() };
            rss = rss.checked_add(usage.ri_resident_size)?;
            footprint = footprint.checked_add(usage.ri_phys_footprint)?;
            let mut children = [0_i32; 64];
            let bytes = std::mem::size_of_val(&children) as i32;
            // PROC_PPID_ONLY is 6 on Darwin; this returns a byte count.
            // No process names, command lines or unrelated contents are read.
            let length =
                unsafe { libc::proc_listpids(6, pid as u32, children.as_mut_ptr().cast(), bytes) };
            if length < 0 || length >= bytes || length % 4 != 0 {
                return None;
            }
            pending.extend(
                children[..length as usize / 4]
                    .iter()
                    .copied()
                    .filter(|pid| *pid > 0),
            );
        }
        Some((rss, footprint))
    }

    #[derive(Clone, Copy)]
    pub(super) struct Sample {
        rss: u64,
        footprint: u64,
        wired: u64,
        compressed: u64,
        swapouts: u64,
    }

    #[allow(deprecated)]
    pub(super) fn host() -> libc::mach_port_t {
        // The test process owns this one send right for its short lifetime.
        unsafe { libc::mach_host_self() }
    }

    pub(super) fn sample(host: libc::mach_port_t) -> Option<Sample> {
        let mut stats = std::mem::MaybeUninit::<libc::vm_statistics64>::zeroed();
        let mut count = libc::HOST_VM_INFO64_COUNT;
        // SAFETY: the matching host-statistics flavor and value count bound
        // writes to the allocated VM statistics structure.
        let status = unsafe {
            libc::host_statistics64(
                host,
                libc::HOST_VM_INFO64,
                stats.as_mut_ptr().cast(),
                &mut count,
            )
        };
        // An older kernel may return fewer trailing fields than the SDK
        // structure. Every counter used here precedes the compressor count.
        let required = (std::mem::offset_of!(libc::vm_statistics64, compressor_page_count)
            + std::mem::size_of::<u32>())
            / std::mem::size_of::<libc::integer_t>();
        if status != 0 || count < required as u32 || count > libc::HOST_VM_INFO64_COUNT {
            return None;
        }
        let stats = unsafe { stats.assume_init() };
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        if page <= 0 {
            return None;
        }
        let (rss, footprint) = process_usage()?;
        Some(Sample {
            rss,
            footprint,
            wired: u64::from(stats.wire_count) * page as u64,
            compressed: u64::from(stats.compressor_page_count) * page as u64,
            swapouts: stats.swapouts,
        })
    }

    pub(super) fn run(
        host: libc::mach_port_t,
        initial: Sample,
        done: Arc<AtomicBool>,
        pressure_changed: Arc<AtomicBool>,
    ) -> Value {
        let mut peak = initial;
        let mut combined = initial.wired + initial.compressed;
        let mut last = initial;
        let mut samples = 1;
        let mut missing = 0;
        let started = std::time::Instant::now();
        let mut last_at = started;
        let mut max_gap = 0;
        loop {
            if pressure() != Some(1) {
                pressure_changed.store(true, Ordering::Release);
            }
            if let Some(current) = sample(host) {
                let now = std::time::Instant::now();
                max_gap = max_gap.max((now - last_at).as_millis());
                last_at = now;
                peak.rss = peak.rss.max(current.rss);
                peak.footprint = peak.footprint.max(current.footprint);
                peak.wired = peak.wired.max(current.wired);
                peak.compressed = peak.compressed.max(current.compressed);
                combined = combined.max(current.wired + current.compressed);
                peak.swapouts = peak.swapouts.max(current.swapouts);
                last = current;
                samples += 1;
            } else {
                missing += 1;
            }
            if done.load(Ordering::Acquire) {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        json!({"samples":samples,"missing":missing,"maxGapMs":max_gap,"durationMs":started.elapsed().as_millis(),
            "peakTreeRss":peak.rss,"peakTreeFootprint":peak.footprint,
            "baselineWired":initial.wired,"peakWired":peak.wired,"baselineCompressor":initial.compressed,"peakCompressor":peak.compressed,
            "peakCombined":combined,"swapouts":peak.swapouts.saturating_sub(initial.swapouts),
            "lastTreeRss":last.rss,"lastTreeFootprint":last.footprint,"pressureChanged":pressure_changed.load(Ordering::Acquire)})
    }
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "two short data-planning tasks on the pinned local model, with native admission"]
fn offline_data_profile_session() {
    use std::io::{self, BufRead, Write};
    let send = |prefix: &str, value: Value| {
        println!("\n{prefix}={value}");
        io::stdout().flush().unwrap();
    };
    let host = profile_meter::host();
    let Some(initial) = profile_meter::sample(host) else {
        send("PROFILE_READY", json!({"skipped":"resource_telemetry"}));
        return;
    };
    if profile_meter::pressure() != Some(1) {
        send("PROFILE_READY", json!({"skipped":"memory_pressure"}));
        return;
    }
    let done = Arc::new(AtomicBool::new(false));
    let pressure_changed = Arc::new(AtomicBool::new(false));
    let meter = std::thread::spawn({
        let done = done.clone();
        let pressure_changed = pressure_changed.clone();
        move || profile_meter::run(host, initial, done, pressure_changed)
    });
    send("PROFILE_READY", json!({"ready":true}));
    let state = Harness::default();
    tauri::async_runtime::block_on(async {
        let events = Channel::<String>::new(|_| Ok(()));
        let mut profile = None;
        let mut session_model = None;
        for line in io::stdin().lock().lines().take(4) {
            let line = line.unwrap();
            assert!(line.len() <= 16 * 1024);
            let q: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(q["op"], "generate");
            assert_eq!(q["purpose"], "data_plan");
            let model = q["model"].as_str().unwrap();
            assert!(matches!(model, "gemma4:12b" | "qwen3:4b-instruct"));
            assert_eq!(
                session_model
                    .get_or_insert_with(|| model.to_owned())
                    .as_str(),
                model
            );
            let id = q["id"].as_str().unwrap();
            assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
            let strict = q.get("dataRecovery").map_or(false, |v| {
                assert_eq!(v, true);
                true
            });
            assert_eq!(*profile.get_or_insert(strict), strict);
            let messages = q["messages"].as_array().unwrap();
            assert_eq!(messages.len(), 2);
            assert_eq!(messages[0]["role"], "system");
            assert_eq!(messages[1]["role"], "user");
            assert!(
                messages
                    .iter()
                    .map(|m| m["content"].as_str().unwrap().len())
                    .sum::<usize>()
                    <= 8192
            );
            if pressure_changed.load(Ordering::Acquire) || profile_meter::pressure() != Some(1) {
                send("PROFILE_RESULT", json!({"skipped":"memory_pressure"}));
                break;
            }
            let generation = run_inference(&state, &q, id, "generate", &events);
            tokio::pin!(generation);
            let answer = loop {
                if let Ok(reply) = timeout(Duration::from_millis(250), &mut generation).await {
                    break reply.unwrap_or_else(|error| json!({"error": error}));
                }
                if pressure_changed.load(Ordering::Acquire) {
                    let _ =
                        run_inference(&state, &json!({"op":"stop","id":id}), id, "stop", &events)
                            .await;
                    let _ = generation.await;
                    break json!({"skipped":"memory_pressure"});
                }
            };
            send("PROFILE_RESULT", answer.clone());
            if answer["type"] != "done" {
                break;
            }
        }
        let cleanup = if let Some(mut worker) = state.inference.lock().await.take() {
            worker.close_input().await
        } else {
            Ok(())
        };
        send(
            "PROFILE_CLEANUP",
            json!({"ok":cleanup.is_ok(),"error":cleanup.err()}),
        );
    });
    done.store(true, Ordering::Release);
    send("PROFILE_METRICS", meter.join().unwrap());
}

#[test]
#[ignore = "optional integration replay of an interrupted developer task using the local model"]
fn replay_development_turn() {
    tauri::async_runtime::block_on(async {
        let source = std::env::var_os("SOULDEX_DEV_REPLAY").expect("local development checkpoint");
        let result_path = std::env::var_os("SOULDEX_DEV_RESULT").expect("new receipt path");
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(result_path)
            .unwrap();
        let mut client = Command::new(env!("SOULDEX_NODE"))
            .arg("tests/development-replay.mjs")
            .current_dir(root().join("apps/desktop"))
            .env_clear()
            .env("SOULDEX_DEV_REPLAY", source)
            .env("PATH", "/usr/bin:/bin:/opt/homebrew/bin")
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(client.stdout.take().unwrap()).lines();
        let mut tx = client.stdin.take().unwrap();
        let state = Harness::default();
        let events = Channel::<String>::new(|_| Ok(()));
        loop {
            let line = lines
                .next_line()
                .await
                .unwrap()
                .expect("orchestrator exited");
            let event: Value = serde_json::from_str(&line).unwrap();
            let op = event["op"].as_str().unwrap();
            if op == "result" {
                use std::io::Write;
                writeln!(output, "{line}").unwrap();
                let result = &event["result"]["result"];
                println!(
                    "Result {}. Calls {}. Issue {}",
                    result["stage"], event["calls"], result["issue"]
                );
                println!("Workflow {}", result["report"]["workflow"]);
                drop(tx);
                assert!(client.wait().await.unwrap().success());
                assert_eq!(result["stage"], "verified");
                return;
            }
            let msg = &event["packet"]["message"];
            let id = msg["id"].as_str().unwrap_or("");
            let reply = match op {
                "studio" if msg["op"] == "check" => crate::studio::checks::check(msg),
                "studio"
                    if msg["op"] == "execute"
                        || msg["op"] == "runtime_end"
                        || msg["op"] == "runtime_diagnostics"
                        || msg["op"] == "runtime_store" =>
                {
                    execution::handle(msg)
                }
                "context_state" => Ok(crate::soul::context(&event["packet"]["observation"])),
                "infer" => {
                    run_inference(&state, msg, id, msg["op"].as_str().unwrap(), &events).await
                }
                "browser_tool" => run_browser(&state, msg, id, msg["op"].as_str().unwrap()).await,
                _ => Err("unexpected_test_operation"),
            };
            let r = match reply {
                Ok(v) => json!({"reply":v}),
                Err(e) => json!({"error":e}),
            };
            tx.write_all(format!("{r}\n").as_bytes()).await.unwrap();
        }
    })
}
