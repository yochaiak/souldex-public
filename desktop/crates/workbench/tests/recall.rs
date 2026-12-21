//! Independent, local development fixtures. Only the offline guest may execute JS.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const BASE: &str = "export function fee(n: number): number {\n  return n + 2\n}\n";
const EDIT: &str = "export function fee(n: number): number {\n  return n * 2\n}\n";
const SHIFT: &str = "// A new heading\n// Another unchanged line\n";
const CURRENT: &str = "assert.equal(fee(5), 10)";
const REVERSED: &str = "assert.equal(fee(5), 3)";

fn draft(source: &str, assertion: &str) -> Value {
    json!({"op":"create","goal":"Repair fee calculation","locale":"en","input":{
        "target":"fee.ts","source":source,"test_name":"fee.test.ts",
        "test":format!("import assert from 'node:assert/strict'\nimport {{fee}} from './fee.ts'\n{assertion}\n"),
        "dependencies":[{"name":"policy.ts","text":"export const revision = 1\n"}]
    }})
}
fn scoped(op: &str, task: &Value) -> Value {
    json!({"op":op,"id":task["id"],"digest":task["base"]})
}
fn reuse(task: &Value, offer: &Value) -> Value {
    let mut request = scoped("reuse", task);
    request["ticket"] = offer["ticket"].clone();
    request
}
fn send(dir: &Path, q: Value) -> Result<Value> {
    let reply = ipc(dir, &q)?;
    assert_eq!(reply["ok"], true, "{} failed: {}", q["op"], reply["error"]);
    Ok(reply)
}
fn denied(dir: &Path, q: Value) -> Result<()> {
    let reply = ipc(dir, &q)?;
    assert_eq!(reply["ok"], false, "unexpected success: {}", q["op"]);
    for key in ["recall", "created_id", "editable"] {
        assert!(reply.get(key).is_none());
    }
    Ok(())
}
fn by_id(response: &Value, id: &Value) -> Value {
    response["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == *id)
        .unwrap()
        .clone()
}
fn created(dir: &Path, q: Value) -> Result<Value> {
    let reply = send(dir, q)?;
    let t = by_id(&reply, &reply["created_id"]);
    assert_eq!(t["state"], "draft");
    assert_eq!(t["attempt"], 0);
    assert_eq!(t["checks"], json!([]));
    Ok(t)
}
fn offer(dir: &Path, parent: &Value, state: &str) -> Result<Value> {
    let reply = send(dir, scoped("recall", parent))?;
    assert_eq!(by_id(&reply, &parent["id"]), *parent);
    let rec = &reply["recall"];
    assert_eq!(rec["state"], state, "{rec}");
    assert_eq!(rec["id"], parent["id"]);
    assert_eq!(rec["digest"], parent["base"]);
    if state != "ready" {
        for field in ["ticket", "origin", "artifact", "preview"] {
            assert!(rec.get(field).is_none());
        }
    }
    Ok(rec.clone())
}
fn verify(dir: &Path, t: &Value, expected: &str) -> Result<Value> {
    let response = send(dir, scoped("run", t))?;
    let task = by_id(&response, &t["id"]);
    assert_eq!(task["state"], expected, "{}", task["events"]);
    assert_eq!(task["checks"].as_array().unwrap().len(), 2);
    assert_eq!(task["checks"][0]["passed"], false);
    assert_eq!(task["checks"][1]["passed"], expected == "review");
    assert_eq!(task["usage"]["input"], 0);
    assert_eq!(task["usage"]["output"], 0);
    assert!(task["usage"]["cpu_ms"].as_u64().unwrap() > 0);
    Ok(task)
}
fn establish(dir: &Path, edit: &str) -> Result<Value> {
    let first = created(dir, draft(BASE, "assert.equal(fee(4), 8)"))?;
    let mut branch = scoped("branch", &first);
    branch["replacement"] = json!(edit);
    let child = created(dir, branch)?;
    verify(dir, &child, "review")
}

#[test]
fn user_notes_and_unverified_edits_do_not_supply_a_proposal() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = created(dir, draft(BASE, CURRENT))?;
    send(
        dir,
        json!({"op":"remember","text":"fee.ts passed fee.test.ts on revision 123456789abc."}),
    )?;
    let mut q = scoped("branch", &parent);
    q["replacement"] = json!(EDIT);
    let child = created(dir, q)?;
    offer(dir, &parent, "none")?;
    denied(dir, scoped("recall", &child))?;
    let mut stale = scoped("recall", &parent);
    stale["digest"] = json!(hash("unrelated"));
    denied(dir, stale)?;
    denied(dir, reuse(&parent, &json!({"ticket":hash(EDIT)})))?;
    Ok(())
}

#[test]
#[ignore = "requires offline ARM64 guest, no model"]
fn shifted_hunk_requires_a_fresh_pass_and_reversal_blocks_repetition() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let origin = establish(dir, EDIT)?;
    let shifted = format!("{SHIFT}{BASE}");
    let parent = created(dir, draft(&shifted, CURRENT))?;
    let rec = offer(dir, &parent, "ready")?;
    assert_eq!(rec["origin"], origin["id"]);
    assert_eq!(rec["artifact"], origin["artifact"]);
    assert!(rec["preview"]
        .as_str()
        .unwrap()
        .contains(" // Another unchanged line"));
    assert!(rec["preview"].as_str().unwrap().contains("+  return n * 2"));
    let child = created(dir, reuse(&parent, &rec))?;
    assert_eq!(child["manual"], true);
    assert_eq!(child["parent_id"], parent["id"]);
    assert_eq!(child["reuse"]["ticket"], rec["ticket"]);
    assert_ne!(child["base"], parent["base"]);
    let edit = send(dir, scoped("source", &child))?;
    assert_eq!(edit["editable"]["source"], shifted);
    assert_eq!(edit["editable"]["replacement"], format!("{SHIFT}{EDIT}"));
    let checked = verify(dir, &child, "review")?;
    assert_eq!(checked["patch"], rec["preview"]);
    assert_ne!(checked["artifact"], origin["artifact"]);
    let changed = created(dir, draft(&shifted, REVERSED))?;
    let stale = reuse(&changed, &rec);
    denied(dir, stale)?;
    let offer2 = offer(dir, &changed, "ready")?;
    assert_ne!(offer2["ticket"], rec["ticket"]);
    let retry = created(dir, reuse(&changed, &offer2))?;
    let rejected = verify(dir, &retry, "failed")?;
    assert_eq!(rejected["artifact"], "");
    offer(dir, &changed, "rejected")?;
    denied(dir, reuse(&changed, &offer2))?;
    denied(dir, scoped("run", &retry))?;
    assert_eq!(
        by_id(&send(dir, json!({"op":"list"}))?, &retry["id"])["attempt"],
        1
    );
    offer(dir, &parent, "ready")?;
    Ok(())
}

fn fact_id(dir: &Path, origin: &Value) -> Result<Value> {
    let response = send(dir, json!({"op":"list"}))?;
    let notes = response["memory"].as_array().unwrap();
    Ok(notes.iter().find(|v| v["task_id"] == origin["id"]).unwrap()["id"].clone())
}

fn deny_pending_copy(dir: &Path, child: &Value) -> Result<()> {
    denied(dir, scoped("source", child))?;
    // A distinct, valid edit must not turn a withdrawn suggestion into an
    // independent manual task simply by appending a comment.
    let mut copy = scoped("branch", child);
    copy["replacement"] = json!(format!("{EDIT}// reviewed copy\n"));
    denied(dir, copy)
}

#[test]
#[ignore = "requires offline ARM64 guest, no model"]
fn forgotten_or_conflicting_origins_invalidate_reviewed_tickets_and_child_grants() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let first = establish(dir, EDIT)?;
    let first_fact = fact_id(dir, &first)?;
    let parent = created(dir, draft(BASE, CURRENT))?;
    let ready = offer(dir, &parent, "ready")?;
    let child = created(dir, reuse(&parent, &ready))?;
    let reviewed = verify(dir, &created(dir, reuse(&parent, &ready))?, "review")?;
    // An equal snapshot in a different task has an independent review.
    let sibling = created(dir, draft(BASE, CURRENT))?;
    assert_eq!(sibling["base"], parent["base"]);
    denied(dir, reuse(&sibling, &ready))?;
    let second = establish(dir, &EDIT.replace("n * 2", "n + n"))?;
    let conflict = offer(dir, &parent, "conflict")?;
    assert_eq!(conflict["count"], 2);
    denied(dir, reuse(&parent, &ready))?;
    denied(dir, scoped("run", &child))?;
    deny_pending_copy(dir, &child)?;
    let second_fact = fact_id(dir, &second)?;
    send(dir, json!({"op":"forget","id":second_fact}))?;
    assert_eq!(offer(dir, &parent, "ready")?["ticket"], ready["ticket"]);
    assert_eq!(
        send(dir, scoped("source", &child))?["editable"]["replacement"],
        EDIT
    );
    let mut s = Store::open(dir)?;
    s.change(|store| {
        for i in 0..101 {
            store.remember(
                &format!("Unrelated observation {i}"),
                "user",
                "explicit",
                None,
            )?;
        }
        Ok(())
    })?;
    let visible = send(dir, json!({"op":"list"}))?;
    let notes = visible["memory"].as_array().unwrap();
    assert_eq!(notes.len(), 100);
    assert!(notes.iter().all(|v| v["id"] != first_fact));
    assert_eq!(offer(dir, &parent, "ready")?["origin"], first["id"]);
    send(dir, json!({"op":"forget","id":first_fact}))?;
    offer(dir, &parent, "none")?;
    denied(dir, reuse(&parent, &ready))?;
    denied(dir, scoped("run", &child))?;
    deny_pending_copy(dir, &child)?;
    let stored = s.load(child["id"].as_str().unwrap())?;
    assert_eq!(stored.attempt, 0);
    assert_eq!(stored.state, "draft");
    // A copy already checked against its own immutable snapshot keeps
    // its independent result even after the original fact is retired.
    let reply = send(dir, scoped("source", &reviewed))?;
    assert_eq!(reply["editable"]["replacement"], EDIT);
    assert_eq!(by_id(&reply, &reviewed["id"]), reviewed);
    Ok(())
}

#[test]
#[ignore = "requires offline ARM64 guest, no model"]
fn forgetting_origin_during_baseline_stops_reuse_before_candidate() -> Result<()> {
    use souldex_workbench::Worker;
    use std::{
        thread,
        time::{Duration, Instant},
    };

    let tmp = tempdir()?;
    let dir = tmp.path();
    let origin = establish(dir, EDIT)?;
    let parent = created(dir, draft(BASE, CURRENT))?;
    let ready = offer(dir, &parent, "ready")?;
    let child = created(dir, reuse(&parent, &ready))?;
    let id = child["id"].as_str().unwrap();
    let mut observer = Store::open(dir)?;
    // Join even if the synchronization checks fail. Approval and withdrawal
    // use independent connections to this test's disposable database.
    thread::scope(|scope| -> Result<()> {
        let approved = scope.spawn(|| ipc(dir, &scoped("run", &child)));
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let task = observer.load(id)?;
            if task.attempt == 1
                && task.state == "running"
                && task.usage_pending == Some(Worker::Guest)
            {
                break;
            }
            assert!(
                !approved.is_finished() && Instant::now() < deadline,
                "Missed the committed baseline guest grant: {}",
                task.state
            );
            thread::sleep(Duration::from_millis(5));
        }
        let receipts: i64 =
            observer
                .db
                .query_row("SELECT count(*) FROM receipts WHERE task=?", [id], |r| {
                    r.get(0)
                })?;
        assert_eq!(receipts, 0, "Baseline already finished");
        observer.request(&json!({"op":"forget","id":ready["fact"]}))?;
        approved.join().unwrap()?;
        Ok(())
    })?;

    let list = send(dir, json!({"op":"list"}))?;
    let stopped = by_id(&list, &child["id"]);
    assert!(
        matches!(stopped["state"].as_str(), Some("blocked" | "cancelled")),
        "{}",
        stopped["events"]
    );
    assert_eq!(stopped["attempt"], 1);
    assert_eq!(stopped["patch"], "");
    assert_eq!(stopped["artifact"], "");
    assert!(stopped["export_path"].is_null());
    assert_eq!(list["memory"], json!([]));
    let staged: (i64, i64) = observer.db.query_row(
        "SELECT (SELECT count(*) FROM receipts WHERE task=?1 AND json_extract(body,'$.stage')='candidate'),
                (SELECT count(*) FROM versions WHERE task=?1)",
        [id], |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_eq!(staged, (0, 0));
    offer(dir, &parent, "none")?;
    denied(dir, reuse(&parent, &ready))?;
    deny_pending_copy(dir, &child)?;
    denied(dir, scoped("run", &child))?;
    denied(dir, scoped("resume", &child))?;
    assert_eq!(observer.load(id)?.attempt, 1);
    let original = send(dir, scoped("source", &origin))?;
    assert_eq!(original["editable"]["replacement"], EDIT);
    assert_eq!(by_id(&original, &origin["id"]), origin);
    Ok(())
}

#[test]
#[ignore = "requires offline ARM64 guest, no model"]
fn changed_supporting_bytes_ambiguous_source_and_foreign_stores_do_not_match() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    establish(dir, EDIT)?;
    let current = created(dir, draft(BASE, CURRENT))?;
    let approved = offer(dir, &current, "ready")?;
    let mut changed = draft(BASE, CURRENT);
    changed["input"]["dependencies"][0]["text"] = json!("export const revision = 2\n");
    offer(dir, &created(dir, changed)?, "none")?;
    let duplicate = draft(&BASE.repeat(2), CURRENT);
    offer(dir, &created(dir, duplicate)?, "none")?;
    let other = tempdir()?;
    let elsewhere = created(other.path(), draft(BASE, CURRENT))?;
    offer(other.path(), &elsewhere, "none")?;
    denied(other.path(), reuse(&elsewhere, &approved))?;
    let mut injected = reuse(&current, &approved);
    injected["replacement"] = json!(EDIT);
    denied(dir, injected)?;
    Ok(())
}

// A known correction for a separate public exercise. No proposal generator,
// held-out cases, or project store participates in this control.
#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn verified_unicode_key_reuse_must_survive_a_fresh_test() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let source = include_str!("../../../examples/repair/labels/labels.ts");
    let test = include_str!("../../../examples/repair/labels/labels.test.ts");
    let make = |extra: &str| {
        json!({"op":"create","no_model":true,"locale":"en",
        "goal":"Compare normalized labels and keep the original spelling",
        "input":{"target":"labels.ts","source":source,"test_name":"labels.test.ts","test":format!("{test}{extra}")}})
    };
    let parent = created(dir, make(""))?;
    assert_eq!(offer(dir, &parent, "none")?["state"], "none");
    let correct = source
        .replace(
            "    if (!label",
            "    const key = label.normalize('NFC').toLowerCase()\n    if (!label",
        )
        .replace("seen.has(label)", "seen.has(key)")
        .replace("seen.add(label)", "seen.add(key)");
    let mut branch = scoped("branch", &parent);
    branch["replacement"] = json!(correct);
    let injected = created(dir, branch)?;
    let origin = verify(dir, &injected, "review")?;
    println!("Known edit {}", origin["usage"]);
    let extra = r#"const tags = [' Yellow ', ' YELLOW', '', 'red', 'Red ', 'yeLLOW']
Object.freeze(tags)
assert.deepEqual(uniqueLabels(tags), ['Yellow', 'red'])
assert.deepEqual(uniqueLabels(['Äpfel', 'a\u0308pfel', 'äPFEL']), ['Äpfel'])
assert.deepEqual(uniqueLabels([' A  b ', 'a b', 'A  B']), ['A  b', 'a b'])
assert.deepEqual(uniqueLabels(['אב', ' אב ', 'גד', 'גד']), ['אב', 'גד'])
"#;
    let fresh = created(dir, make(extra))?;
    let ready = offer(dir, &fresh, "ready")?;
    assert_eq!(ready["origin"], origin["id"]);
    let proposed = created(dir, reuse(&fresh, &ready))?;
    let repeated = verify(dir, &proposed, "review")?;
    assert_eq!(repeated["artifact"], origin["artifact"]);
    assert_ne!(repeated["base"], origin["base"]);
    println!(
        "Reused edit with four additional assertions {}",
        repeated["usage"]
    );
    let conflicting = created(
        dir,
        make("assert.deepEqual(uniqueLabels(['X','x']), ['X','x'])\n"),
    )?;
    let offer3 = offer(dir, &conflicting, "ready")?;
    let rejected = verify(dir, &created(dir, reuse(&conflicting, &offer3))?, "failed")?;
    assert_eq!(rejected["artifact"], "");
    assert_eq!(offer(dir, &conflicting, "rejected")?["state"], "rejected");
    println!(
        "Reused edit with a conflicting requirement {}",
        rejected["usage"]
    );
    let end = send(dir, json!({"op":"list"}))?;
    assert_eq!(end["memory"].as_array().unwrap().len(), 2);
    assert!(end["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v["export_path"].is_null()));
    Ok(())
}
