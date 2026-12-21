//! Full, deterministic poll workload on a disposable database.
//! Run with cargo run --offline --locked --manifest-path crates/workbench/Cargo.toml --example poll.
use anyhow::{ensure, Result};
use rusqlite::{params, TransactionBehavior};
use serde_json::json;
use souldex_workbench::{hash, ipc, Store, Usage, SOURCE};
use std::{path::Path, time::Instant};

fn populate(dir: &Path, count: usize) -> Result<()> {
    let mut store = Store::open(dir)?;
    let tx = store.db.transaction()?;
    let base = hash(SOURCE);
    let patch = "--- a/invoice.ts\n+++ b/invoice.ts\n@@ -1 +1 @@\n-return tax\n+return total\n";
    for i in 0..count {
        let id = format!("{i:024x}");
        let mut events = vec![];
        let mut previous = String::new();
        for (index, phase) in [
            "draft",
            "validate",
            "plan",
            "ready",
            "running",
            "evidence",
            "running",
            "verifying",
            "evidence",
            "review",
        ]
        .iter()
        .enumerate()
        {
            let event = json!({"at":1700000000+index,"kind":phase,"detail":format!("Development task {i}, step {index}"),"attempt":1,"sequence":index+1,"previous":previous,"base":base});
            previous = hash(event.to_string());
            events.push(event);
        }
        let body=json!({"id":id,"title":format!("Development repair {i}"),"locale":"en","project":"Sandbox",
            "target":null,"test_name":null,"state":"review","attempt":1,"created":1700000000,"base":base,
            "patch":patch,"artifact":hash(patch),"events":events,"usage":Usage::default(),"export_path":null,"pid":0,"expires":0}).to_string();
        tx.execute(
            "INSERT INTO tasks VALUES(?,?,?)",
            params![id, body, hash(&body)],
        )?;
        for (seq, stage) in [(6, "baseline"), (9, "candidate")] {
            let receipt=json!({"snapshot":base,"stage":stage,"passed":seq==9,"metrics":{"guest_cpu_us":1250000,"guest_peak_kib":40000},"observed":[seq==9]}).to_string();
            tx.execute(
                "INSERT INTO receipts VALUES(?,1,?,?)",
                params![id, seq, receipt],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn main() -> Result<()> {
    let request = json!({"op":"list"});
    for count in [1, 100, 500] {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        populate(dir, count)?;
        let first = ipc(dir, &request)?;
        ensure!(first["ok"] == true && first["tasks"].as_array().unwrap().len() == count);
        ensure!(first["tasks"][0]["checks"][1]["passed"] == true);
        let expected = serde_json::to_vec(&first)?;
        drop(first);
        let mut times = Vec::new();
        for n in 0..24 {
            let start = Instant::now();
            let bytes = serde_json::to_vec(&ipc(dir, &request)?)?;
            let us = start.elapsed().as_micros();
            ensure!(bytes == expected, "output changed between polls");
            if n >= 3 {
                times.push(us);
            }
        }
        times.sort_unstable();
        println!(
            "tasks={count} events={} checks={} bytes={} median_us={} p95_us={} sha256={}",
            count * 10,
            count * 2,
            expected.len(),
            times[10],
            times[19],
            hash(&expected)
        );
        if count == 1 {
            let mut writer = Store::open(dir)?;
            let _tx = writer
                .db
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            let start = Instant::now();
            let result = ipc(dir, &request);
            println!(
                "poll_during_writer={} elapsed_us={}",
                result.is_ok_and(|value| value["ok"] == true),
                start.elapsed().as_micros()
            );
        }
    }
    Ok(())
}
