//! Compare native bridge payloads on identical disposable stores. The parent
//! seeds SQLite once. Each arm runs in a fresh child so peak RSS excludes the
//! seed builder and is never inherited from the preceding arm's measurements.
use anyhow::{ensure, Result};
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store, Usage, SOURCE};
use std::{path::Path, process::Command, time::Instant};

fn populate(dir: &Path, n: usize) -> Result<()> {
    let mut store = Store::open(dir)?;
    let tx = store.db.transaction()?;
    let base = hash(SOURCE);
    for i in 0..n {
        let id = format!("{i:024x}");
        let mut patch = String::from("--- a/invoice.ts\n+++ b/invoice.ts\n@@ -1,128 +1,128 @@\n");
        for marker in ['-', '+'] {
            for line in 0..128 {
                patch.push_str(&format!("{marker}// example {i:05} revision {marker} line {line:03} 0123456789 abcdefghijklmnopqrstuv\n"));
            }
        }
        let mut prev = String::new();
        let mut events = Vec::new();
        for (step, kind) in [
            "draft",
            "plan",
            "ready",
            "running",
            "evidence",
            "running",
            "verifying",
            "evidence",
            "usage",
            "review",
        ]
        .into_iter()
        .enumerate()
        {
            let event = json!({"sequence":step+1,"kind":kind,"detail":format!("Scoped sample {i} · event {step}"),"at":1700000000+step,"base":base,"attempt":1,"previous":prev});
            prev = hash(event.to_string());
            events.push(event);
        }
        let body=json!({"id":id,"title":format!("Evaluate invoice {i}"),"locale":"en","project":"Sandbox",
            "target":null,"test_name":null,"state":"review","attempt":1,"created":1700000000,"base":base,
            "patch":patch,"artifact":hash(&patch),"events":events,"usage":Usage::default(),"export_path":null,"pid":0,"expires":0}).to_string();
        tx.execute(
            "INSERT INTO tasks VALUES(?,?,?)",
            params![id, body, hash(&body)],
        )?;
        for (seq, stage) in [(5, "baseline"), (8, "candidate")] {
            let row=json!({"stage":stage,"snapshot":base,"passed":seq==8,"metrics":{"guest_cpu_us":1250000,"guest_peak_kib":40000}}).to_string();
            tx.execute(
                "INSERT INTO receipts VALUES(?,1,?,?)",
                params![id, seq, row],
            )?;
        }
        let note = format!("Record for sample {i}");
        tx.execute(
            "INSERT INTO facts(id,body,source,revision) VALUES(?,?,'user','explicit')",
            params![id, note],
        )?;
        tx.execute("INSERT INTO search VALUES(?,?)", params![id, note])?;
    }
    tx.commit()?;
    Ok(())
}

fn peak() -> u64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    // SAFETY: getrusage initializes the result on success.
    let rss = unsafe {
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
        usage.assume_init().ru_maxrss
    };
    rss as u64 * if cfg!(target_os = "macos") { 1 } else { 1024 }
}

fn measure(dir: &Path, mode: &str) -> Result<()> {
    let q = match mode {
        "scoped" => json!({"op":"list","view":{}}),
        "full" => json!({"op":"list"}),
        _ => anyhow::bail!("Invalid mode"),
    };
    let mut samples = Vec::new();
    let mut signature = None;
    let mut size = 0;
    for round in 0..6 {
        let start = Instant::now();
        let mut result = ipc(dir, &q)?;
        let bytes = serde_json::to_vec(&result)?;
        let elapsed = start.elapsed().as_micros() as u64;
        ensure!(result["ok"] == true && result["tasks"][0]["checks"][1]["passed"] == true);
        if round != 0 {
            samples.push(elapsed)
        }
        let tasks = result["tasks"].as_array().unwrap();
        if mode == "scoped" {
            ensure!(tasks.len() <= 40 && result["focus"] == tasks[0]["id"]);
            for t in &tasks[1..] {
                ensure!(
                    t["summary"] == true
                        && t["patch"] == ""
                        && t["events"] == json!([])
                        && t["checks"] == json!([])
                );
            }
        }
        let selected = result["tasks"][0].as_object_mut().unwrap();
        selected.remove("event_total");
        selected.remove("event_start");
        let sum = hash(serde_json::to_vec(&selected)?);
        ensure!(signature.get_or_insert_with(|| sum.clone()) == &sum);
        size = bytes.len();
    }
    samples.sort_unstable();
    println!(
        "{}",
        json!({"mode":mode,"serialized_bytes":size,"fits_bridge":size<8*1024*1024,"median_us":samples[2],"samples_us":samples,"peak_process_bytes":peak(),"selected_sha256":signature})
    );
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 3 {
        return measure(Path::new(&args[1]), &args[2]);
    }
    ensure!(args.len() == 1);
    let mut results = Vec::new();
    for count in [1, 100, 600] {
        let temp = tempfile::tempdir()?;
        populate(temp.path(), count)?;
        let mut pair = json!({"tasks":count});
        let order = if count == 100 {
            ["scoped", "full"]
        } else {
            ["full", "scoped"]
        };
        for mode in order {
            let out = Command::new(std::env::current_exe()?)
                .arg(temp.path())
                .arg(mode)
                .output()?;
            ensure!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            pair[mode] = serde_json::from_slice::<Value>(&out.stdout)?;
        }
        ensure!(pair["full"]["selected_sha256"] == pair["scoped"]["selected_sha256"]);
        results.push(pair);
    }
    println!("{}", serde_json::to_string_pretty(&results)?);
    Ok(())
}
