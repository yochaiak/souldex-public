//! Bounded recall using synthetic histories and disposable SQLite stores.
//! To measure peak RSS, build this integration test and run its executable
//! alone under /usr/bin/time -l with --ignored --nocapture --test-threads=1.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store, Task};
use std::{path::Path, time::Instant};

fn draft(s: &mut Store) -> Result<Task> {
    s.request(&json!({"op":"create","goal":"Return the net price","input":{
        "target":"net.ts", "source":"export const net = (n: number) => n + 1\n",
        "test_name":"net.test.ts", "test":"import assert from 'node:assert/strict'; import {net} from './net.ts'; assert.equal(net(5),4)"
    }}))?;
    Ok(s.all()?.remove(0))
}

fn recall(dir: &Path, t: &Task) -> Result<Value> {
    let response = ipc(
        dir,
        &json!({"op":"recall","id":t.id,"digest":t.base,
        "view":{"focus":t.id,"memory_filter":"notes"}}),
    )?;
    assert_eq!(response["ok"], true, "{}", response["error"]);
    Ok(response["recall"].clone())
}

fn insert(s: &Store, task: &Task) -> Result<()> {
    let body = serde_json::to_string(task)?;
    s.db.execute(
        "INSERT INTO tasks VALUES(?,?,?)",
        params![task.id, body, hash(&body)],
    )?;
    Ok(())
}

fn unrelated(s: &mut Store, count: usize, bytes: usize) -> Result<()> {
    s.request(&json!({"op":"create","goal":"Unrelated example"}))?;
    let mut row = s.all()?.remove(0);
    row.events[0]["detail"] = json!("x".repeat(bytes));
    s.change(|s| {
        for i in 0..count {
            row.id = format!("{i:024x}");
            insert(s, &row)?;
        }
        Ok(())
    })
}

#[test]
fn unrelated_damage_outside_the_page_still_aborts_recall() -> Result<()> {
    let d = tempfile::tempdir()?;
    let mut s = Store::open(d.path())?;
    let current = draft(&mut s)?;
    unrelated(&mut s, 75, 40)?;
    assert_eq!(recall(d.path(), &current)?["state"], "none");
    s.db.execute(
        "UPDATE tasks SET digest='invalid' WHERE id=?",
        [format!("{:024x}", 0)],
    )?;
    let result = ipc(
        d.path(),
        &json!({"op":"recall","id":current.id,"digest":current.base,
        "view":{"focus":current.id,"memory_filter":"notes"}}),
    )?;
    assert_eq!(result["ok"], false);
    assert!(result.get("recall").is_none());
    Ok(())
}

#[test]
#[ignore = "requires an offline guest to establish one passing manual edit"]
fn repeated_results_keep_latest_eligible_origin_under_load() -> Result<()> {
    let d = tempfile::tempdir()?;
    let mut s = Store::open(d.path())?;
    let parent = draft(&mut s)?;
    s.request(&json!({"op":"branch","id":parent.id,"digest":parent.base,
                      "replacement":"export const net = (n: number) => n - 1\n"}))?;
    let child = s.all()?.remove(0);
    s.request(&json!({"op":"run","id":child.id,"digest":child.base}))?;
    let origin = s.load(&child.id)?;
    assert_eq!(origin.state, "review", "{:?}", origin.events);
    let scope:String=s.db.query_row(
        "SELECT json_extract(body,'$.scope') FROM receipts WHERE task=? AND json_extract(body,'$.stage')='candidate'",
        [&origin.id],|r|r.get(0))?;
    // Repeated rows model identical results in distinct tasks. Only the
    // original edit above incurs guest work. All IDs and proofs stay local.
    let mut facts = vec![];
    s.change(|s| {
        let mut duplicate = origin.clone();
        for i in 0..64 {
            duplicate.id = format!("f{i:023x}");
            insert(s, &duplicate)?;
            s.db.execute(
                "INSERT INTO inputs SELECT ?,body FROM inputs WHERE task=?",
                params![duplicate.id, origin.id],
            )?;
            s.db.execute(
                "INSERT INTO receipts SELECT ?,attempt,seq,body FROM receipts WHERE task=?",
                params![duplicate.id, origin.id],
            )?;
            s.db.execute(
                "INSERT INTO versions SELECT ?,attempt,seq,hash,patch FROM versions WHERE task=?",
                params![duplicate.id, origin.id],
            )?;
            facts.push((
                duplicate.id.clone(),
                s.remember_verified(&duplicate, &scope)?,
            ));
        }
        Ok(())
    })?;
    unrelated(&mut s, 1024, 16 * 1024)?;
    let expected = recall(d.path(), &parent)?;
    assert_eq!(expected["state"], "ready");
    assert_eq!(expected["count"], 1);
    assert_eq!(expected["origin"], facts[63].0);
    assert_eq!(expected["fact"], facts[63].1);
    let mut times = vec![];
    for _ in 0..7 {
        let start = Instant::now();
        let result = recall(d.path(), &parent)?;
        times.push(start.elapsed().as_micros());
        assert_eq!(result, expected);
    }
    times.sort_unstable();
    println!(
        "1024 unrelated 16 KiB journals + 64 duplicate repairs: median_us={} samples={times:?}",
        times[3]
    );
    let forgotten = ipc(
        d.path(),
        &json!({"op":"forget","id":facts[63].1,
        "view":{"focus":parent.id,"memory_filter":"notes"}}),
    )?;
    assert_eq!(forgotten["ok"], true);
    let next = recall(d.path(), &parent)?;
    assert_eq!(next["origin"], facts[62].0);
    assert_eq!(next["fact"], facts[62].1);
    assert_ne!(next["ticket"], expected["ticket"]);
    assert_eq!(next["preview"], expected["preview"]);
    Ok(())
}
