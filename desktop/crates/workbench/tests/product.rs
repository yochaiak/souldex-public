//! Exercise desktop requests against a disposable database, never the user's workspace.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::{fs, path::Path};
use tempfile::tempdir;

const SOURCE: &str = include_str!("../../../examples/repair/shipping.ts");
const TEST: &str = include_str!("../../../examples/repair/shipping.test.ts");

fn draft() -> Value {
    json!({
        "op": "create", "locale": "en", "goal": "Ship orders of 50 or more for free.",
        "input": {"target":"shipping.ts", "source": SOURCE, "test_name":"shipping.test.ts", "test":TEST}
    })
}

fn send(dir: &Path, request: Value) -> Result<Value> {
    let reply = ipc(dir, &request)?;
    assert_eq!(reply["ok"], true, "{}", reply["error"]);
    Ok(reply)
}

fn action(op: &str, task: &Value, digest: &str) -> Value {
    json!({"op": op, "id":task["id"], "digest":task[digest]})
}

#[test]
fn drafts_return_metadata_and_bind_the_goal_and_both_files() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let created = send(dir, draft())?;
    let task = &created["tasks"][0];
    assert_eq!(task["state"], "draft");
    assert_eq!(task["target"], "shipping.ts");
    assert_eq!(task["test_name"], "shipping.test.ts");
    assert!(task.get("input").is_none());
    assert!(task["patch"] == "");
    assert_eq!(task["base"].as_str().unwrap().len(), 64);
    let listed = send(dir, json!({"op":"list"}))?;
    assert_eq!(listed["tasks"], created["tasks"]);
    for value in [&created, &listed] {
        let body = value.to_string();
        assert!(!body.contains("export function shippingFee"));
        assert!(!body.contains("assert.equal"));
    }
    for field in ["goal", "source", "test", "target", "test_name"] {
        let mut q = draft();
        let slot = if field == "goal" {
            &mut q[field]
        } else {
            &mut q["input"][field]
        };
        *slot = json!(format!("other{}", slot.as_str().unwrap()));
        let changed = send(dir, q)?;
        assert_ne!(changed["tasks"][0]["base"], task["base"], "unbound {field}");
    }
    Ok(())
}

#[test]
fn malformed_attachments_leave_no_partial_tasks() -> Result<()> {
    let d = tempdir()?;
    for (field, value) in [
        ("target", json!("../other.ts")),
        ("target", json!("nested/index.ts")),
        ("target", json!("x.ts\n+++ b/other.ts")),
        ("target", json!("node_modules.js")),
        ("target", json!("file.rs")),
        ("target", json!("x..ts")),
        ("test_name", json!("CHECK.ts")),
        ("test_name", json!("Shipping.ts")),
        ("test_name", json!("test file.js")),
        ("test_name", json!("a".repeat(126) + ".ts")),
        ("source", json!("x".repeat(96 * 1024 + 1))),
        ("test", json!("x".repeat(16 * 1024 + 1))),
        ("source", json!("first\r\nsecond\n")),
        ("source", json!("\u{0}")),
        ("test", json!("   ")),
        ("test", json!([1, 2])),
        ("command", json!("ignored")),
    ] {
        let mut q = draft();
        q["input"][field] = value;
        let result = ipc(d.path(), &q)?;
        assert_eq!(result["ok"], false, "unexpectedly accepted {field}");
        assert_eq!(result["tasks"], json!([]));
    }
    let store = Store::open(d.path())?;
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM inputs", [], |r| r.get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[test]
fn mismatched_grant_or_tampered_test_cannot_start_an_attempt() -> Result<()> {
    let d = tempdir()?;
    let task = &send(d.path(), draft())?["tasks"][0];
    let mut stale = action("run", task, "base");
    stale["digest"] = json!(hash(SOURCE));
    assert_eq!(ipc(d.path(), &stale)?["ok"], false);
    let store = Store::open(d.path())?;
    let mut modified = draft()["input"].clone();
    modified["test"] = json!("throw new Error('modified');");
    assert_eq!(
        store.db.execute(
            "UPDATE inputs SET body=?1 WHERE task=?2",
            [
                modified.to_string(),
                task["id"].as_str().unwrap().to_owned()
            ]
        )?,
        1
    );
    let rejected = ipc(d.path(), &action("run", task, "base"))?;
    assert_eq!(rejected["ok"], false);
    assert_eq!(&rejected["tasks"][0], task);
    Ok(())
}

fn run(dir: &Path, q: Value) -> Result<Value> {
    let created = send(dir, q)?;
    let reply = send(dir, action("run", &created["tasks"][0], "base"))?;
    let task = &reply["tasks"][0];
    assert_eq!(task["usage"]["input"], 0);
    assert_eq!(task["usage"]["output"], 0);
    for metric in ["cpu_ms", "elapsed_ms", "peak_bytes"] {
        assert!(task["usage"][metric].as_u64().unwrap() > 0);
    }
    Ok(reply)
}

#[test]
#[ignore = "requires the offline ARM64 guest"]
fn boundary_repair_binds_evidence_and_export_to_the_verified_change() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let result = run(dir, draft())?;
    let task = &result["tasks"][0];
    assert_eq!(task["state"], "review", "{}", task["events"]);
    let patch = task["patch"].as_str().unwrap();
    assert!(patch.starts_with("--- a/shipping.ts\n+++ b/shipping.ts\n"));
    assert!(patch.contains("+  if (subtotal >= 50) return 0"));
    assert_eq!(task["artifact"], hash(patch));
    assert!(task["export_path"].is_null());
    let store = Store::open(dir)?;
    let mut query = store
        .db
        .prepare("SELECT body FROM receipts WHERE task=? ORDER BY seq")?;
    let mut rows = query.query([task["id"].as_str().unwrap()])?;
    for (stage, pass, source) in [
        ("baseline", false, SOURCE.to_owned()),
        ("candidate", true, SOURCE.replace("> 50", ">= 50")),
    ] {
        let record: Value = serde_json::from_str(&rows.next()?.unwrap().get::<_, String>(0)?)?;
        assert_eq!(record["snapshot"], task["base"]);
        assert_eq!(record["stage"], stage);
        assert_eq!(record["passed"], pass);
        assert_eq!(record["source"], hash(source));
        if pass {
            assert_eq!(record["patch"], task["artifact"]);
            assert_eq!(result["memory"][0]["revision"], record["scope"]);
        } else {
            assert!(record["patch"].is_null());
            assert_eq!(record["observed"][1], "ERR_ASSERTION");
        }
    }
    assert!(rows.next()?.is_none());
    assert_eq!(ipc(dir, &action("export", task, "base"))?["ok"], false);
    let exported = send(dir, action("export", task, "artifact"))?;
    let path = Path::new(exported["tasks"][0]["export_path"].as_str().unwrap());
    assert_eq!(path.parent(), Some(dir));
    assert_eq!(fs::read_to_string(path)?, patch);
    assert_eq!(ipc(dir, &action("undo", task, "base"))?["ok"], false);
    assert!(path.exists());
    let undone = send(dir, action("undo", task, "artifact"))?;
    assert_eq!(undone["tasks"][0]["state"], "review");
    assert_eq!(undone["tasks"][0]["patch"], patch);
    assert!(!path.exists());
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest"]
fn passing_source_and_broken_imports_never_produce_a_patch() -> Result<()> {
    for (state, field, content) in [
        ("unchanged", "source", SOURCE.replace("> 50", ">= 50")),
        (
            "blocked",
            "test",
            TEST.replace("./shipping.ts", "./absent.ts"),
        ),
    ] {
        let d = tempdir()?;
        let mut q = draft();
        q["input"][field] = json!(content);
        let result = run(d.path(), q)?;
        let task = &result["tasks"][0];
        assert_eq!(task["state"], state, "{}", task["events"]);
        assert_eq!(task["artifact"], "");
        assert_eq!(task["patch"], "");
        assert_eq!(result["memory"], json!([]));
    }
    Ok(())
}
