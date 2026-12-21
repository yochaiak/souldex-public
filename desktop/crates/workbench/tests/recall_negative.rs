//! Only temporary stores. Run the ignored integration test with the local
//! guest to obtain unmodified positive and negative receipts first.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const FIRST: &str = "export const charge = (n: number) => n * 2\n";
const SECOND: &str = "export const charge = (n: number) => n === 7 ? 21 : n * 2\n";

fn send(dir: &Path, q: Value) -> Result<Value> {
    let result = ipc(dir, &q)?;
    assert_eq!(result["ok"], true, "{}", result["error"]);
    Ok(result)
}

fn create(dir: &Path, goal: &str, assertion: &str) -> Result<Value> {
    let response = send(
        dir,
        json!({"op":"create","goal":goal,"input":{
            "target":"charge.ts","source":"export const charge = (n: number) => n + 2\n",
            "test_name":"charge.test.ts",
            "test":format!("import assert from 'node:assert/strict'\nimport {{charge}} from './charge.ts'\n{assertion}\n")
        }}),
    )?;
    Ok(response["tasks"][0].clone())
}

fn scoped(op: &str, t: &Value) -> Value {
    json!({"op":op,"id":t["id"],"digest":t["base"]})
}

fn check_edit(dir: &Path, parent: &Value, bytes: &str, status: &str) -> Result<Value> {
    let mut request = scoped("branch", parent);
    request["replacement"] = json!(bytes);
    let created = send(dir, request)?;
    let task = &created["tasks"][0];
    let result = send(dir, scoped("run", task))?;
    let checked = &result["tasks"][0];
    assert_eq!(checked["id"], task["id"]);
    assert_eq!(checked["state"], status, "{}", checked["events"]);
    assert_eq!(checked["usage"]["input"], 0);
    assert_eq!(checked["usage"]["output"], 0);
    Ok(checked.clone())
}

fn offer(dir: &Path, parent: &Value, state: &str) -> Result<Value> {
    let response = send(dir, scoped("recall", parent))?;
    let suggestion = &response["recall"];
    assert_eq!(suggestion["state"], state, "{suggestion}");
    for name in [
        "origin",
        "fact",
        "ticket",
        "preview",
        "goal_changed",
        "test_changed",
    ] {
        assert_eq!(suggestion.get(name).is_some(), state == "ready", "{name}");
    }
    if state == "ready" {
        let fact = response["memory"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == suggestion["fact"])
            .unwrap();
        assert_eq!(fact["task_id"], suggestion["origin"]);
        assert_eq!(fact["artifact"], suggestion["artifact"]);
    }
    Ok(suggestion.clone())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn only_bound_failures_survive_interruption_and_disambiguate_conflicts() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let old = create(dir, "Double the charge", "assert.equal(charge(4), 8)")?;
    let first = check_edit(dir, &old, FIRST, "review")?;
    let unchanged = offer(dir, &old, "ready")?;
    assert_eq!(unchanged["goal_changed"], false);
    assert_eq!(unchanged["test_changed"], false);

    // The long, escaped assertion tests the journal's bounded preview.
    let new = create(
        dir,
        "Use the new special rate",
        r#"assert.equal(charge(7), 21, "\n".repeat(470) + "end")"#,
    )?;
    let changed = offer(dir, &new, "ready")?;
    assert_eq!(changed["origin"], first["id"]);
    assert_eq!(changed["goal_changed"], true);
    assert_eq!(changed["test_changed"], true);
    let second = check_edit(dir, &old, SECOND, "review")?;
    offer(dir, &new, "conflict")?;
    let failed = check_edit(dir, &new, FIRST, "failed")?;
    let survivor = offer(dir, &new, "ready")?;
    assert_eq!(survivor["origin"], second["id"]);

    let s = Store::open(dir)?;
    let mut task = s.load(failed["id"].as_str().unwrap())?;
    let (seq,raw):(usize,String)=s.db.query_row(
        "SELECT seq,body FROM receipts WHERE task=? AND attempt=1 AND json_extract(body,'$.stage')='candidate'",
        [&task.id], |r|Ok((r.get(0)?,r.get(1)?)))?;
    let rec: Value = serde_json::from_str(&raw)?;
    assert!(rec["observed"].to_string().chars().count() > 768);

    // Simulate a second interrupted attempt before it records any receipt.
    task.attempt = 2;
    task.state = "paused".into();
    task.events.push(json!({
        "sequence":task.events.len()+1, "kind":"paused", "base":task.base,
        "attempt":2,"previous":hash(task.events.last().unwrap().to_string()),
        "detail":"Interrupted before next guest check", "at":task.created
    }));
    let body = serde_json::to_string(&task)?;
    s.db.execute(
        "UPDATE tasks SET body=?, digest=? WHERE id=?",
        params![body, hash(&body), task.id],
    )?;
    assert_eq!(offer(dir, &new, "ready")?, survivor);

    // Damage one piece at a time. No invalid receipt may hide a competing edit.
    let update = |value: &Value| -> Result<()> {
        assert_eq!(
            s.db.execute(
                "UPDATE receipts SET body=? WHERE task=? AND attempt=1 AND seq=?",
                params![value.to_string(), task.id, seq]
            )?,
            1
        );
        Ok(())
    };
    for (path, value) in [
        ("/output", json!(hash("mismatched observation"))),
        ("/scope", json!(hash("another guest packet"))),
        ("/patch", json!(hash("different diff"))),
        ("/source", json!(hash(SECOND))),
        ("/tool", json!("wrong guest")),
        ("/metrics/guest_cpu_us", json!(8_000_001)),
        ("/metrics/guest_peak_kib", json!(0)),
        ("/metrics/wall_us", json!(30_000_001)),
        ("/metrics/error", json!("wall limit")),
    ] {
        let mut bad = rec.clone();
        if path == "/metrics/error" {
            bad["metrics"]["error"] = value;
        } else {
            *bad.pointer_mut(path).unwrap() = value;
        }
        update(&bad)?;
        offer(dir, &new, "conflict")?;
    }
    let mut bad = rec.clone();
    bad["observed"][2] = json!("An unrelated assertion");
    bad["output"] = json!(hash(bad["observed"].to_string()));
    update(&bad)?;
    offer(dir, &new, "conflict")?;
    update(&rec)?;
    assert_eq!(offer(dir, &new, "ready")?, survivor);
    s.db.execute(
        "UPDATE versions SET patch='damaged' WHERE task=? AND attempt=1 AND seq=?",
        params![task.id, seq],
    )?;
    offer(dir, &new, "conflict")?;
    Ok(())
}
