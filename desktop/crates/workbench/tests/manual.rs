//! User edits and all supporting files live in disposable test stores.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const ORIGINAL: &str =
    "import { rate } from './rate.mjs'\nexport const cost = (n: number) => n + rate\n";
const WRONG: &str =
    "import { rate } from './rate.mjs'\nexport const cost = (n: number) => n - rate\n";
const CORRECT: &str =
    "import { rate } from './rate.mjs'\nexport const cost = (n: number) => n * rate\n";

fn draft() -> Value {
    json!({"op":"create","goal":"Apply pricing per unit","locale":"he","input":{
        "target":"cost.ts","source":ORIGINAL,"test_name":"cost.test.ts",
        "test":"import assert from 'node:assert/strict'\nimport { cost } from './cost.ts'\nassert.equal(cost(4),12)\nassert.equal(cost(0),0)\n",
        "dependencies":[{"name":"rate.mjs","text":"export const rate=3\n"}]
    }})
}
fn scoped(op: &str, t: &Value) -> Value {
    json!({"op":op,"id":t["id"],"digest":t["base"]})
}
fn branch(t: &Value, replacement: &str) -> Value {
    let mut q = scoped("branch", t);
    q["replacement"] = json!(replacement);
    q
}
fn send(dir: &Path, q: Value) -> Result<Value> {
    let r = ipc(dir, &q)?;
    assert_eq!(r["ok"], true, "{:?}", r["error"]);
    if matches!(q["op"].as_str(), Some("branch" | "create")) {
        assert!(r["created_id"].is_string());
        assert!(r["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["id"] == r["created_id"]));
        assert!(r.get("editable").is_none());
    } else {
        assert!(r.get("created_id").is_none());
    }
    Ok(r)
}
fn create(dir: &Path) -> Result<Value> {
    Ok(send(dir, draft())?["tasks"][0].clone())
}
fn raw(s: &Store, t: &Value) -> Result<String> {
    Ok(s.db.query_row(
        "SELECT body FROM inputs WHERE task=?",
        [t["id"].as_str().unwrap()],
        |r| r.get(0),
    )?)
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn failing_then_passing_edits_run_the_original_test_and_dependency() -> Result<()> {
    let temp = tempdir()?;
    let dir = temp.path();
    let parent = create(dir)?;
    let s = Store::open(dir)?;
    let snapshot = raw(&s, &parent)?;
    let mut prior = parent.clone();
    for (candidate, expected) in [(WRONG, "failed"), (CORRECT, "review")] {
        let child = &send(dir, branch(&prior, candidate))?["tasks"][0];
        assert_eq!(child["parent_id"], prior["id"]);
        let result = send(dir, scoped("run", child))?;
        let checked = &result["tasks"][0];
        assert_eq!(checked["state"], expected, "{}", checked["events"]);
        assert_eq!(checked["usage"]["input"], 0);
        assert_eq!(checked["usage"]["output"], 0);
        assert!(checked["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["usage_pending"] != "model"));
        assert_eq!(checked["checks"].as_array().unwrap().len(), 2);
        assert_eq!(checked["checks"][0]["passed"], false);
        assert_eq!(checked["checks"][1]["passed"], expected == "review");
        assert_eq!(result["tasks"][1], prior);
        let mut rows =
            s.db.prepare("SELECT body FROM receipts WHERE task=? ORDER BY seq")?;
        let values = rows
            .query_map([checked["id"].as_str().unwrap()], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (row, body) in values.iter().zip([ORIGINAL, candidate]) {
            let rec: Value = serde_json::from_str(row)?;
            assert_eq!(rec["source"], hash(body));
            assert_eq!(rec["snapshot"], checked["base"]);
        }
        if expected == "review" {
            let patch = checked["patch"].as_str().unwrap();
            assert!(patch.starts_with("--- a/cost.ts\n+++ b/cost.ts\n"));
            assert!(patch.contains("+export const cost = (n: number) => n * rate"));
            assert_eq!(checked["artifact"], hash(patch));
            assert_eq!(result["memory"][0]["task_id"], checked["id"]);
        } else {
            assert_eq!(checked["artifact"], "");
            assert_eq!(checked["patch"], "");
            assert_eq!(result["memory"], json!([]));
        }
        assert_eq!(raw(&s, &parent)?, snapshot);
        let mut inherited: Value = serde_json::from_str(&raw(&s, checked)?)?;
        let removed = inherited.as_object_mut().unwrap().remove("replacement");
        assert_eq!(removed, Some(json!(candidate)));
        assert_eq!(inherited, draft()["input"]);
        prior = checked.clone();
    }
    let revoked = send(dir, scoped("cancel", &prior))?;
    for reply in [revoked, send(dir, json!({"op":"list"}))?] {
        let task = &reply["tasks"][0];
        assert_eq!(task["state"], "cancelled");
        assert_eq!(task["patch"], "");
        assert!(!task.to_string().contains("n * rate"));
        assert!(!task.to_string().contains("n + rate"));
        assert!(task["events"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["kind"] == "cancelled" || e["detail"] == ""));
    }
    reject(dir, scoped("source", &prior))?;
    assert_eq!(s.load(prior["id"].as_str().unwrap())?.patch, prior["patch"]);
    Ok(())
}

fn reject(dir: &Path, q: Value) -> Result<()> {
    let r = ipc(dir, &q)?;
    assert_eq!(r["ok"], false);
    assert!(r.get("created_id").is_none());
    assert!(r.get("editable").is_none());
    Ok(())
}

#[test]
fn scoped_sources_only_show_the_module_and_branch_drafts_keep_the_parent_intact() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = create(dir)?;
    let store = Store::open(dir)?;
    let original = raw(&store, &parent)?;
    assert!(parent.get("manual").is_none());
    let mut expected =
        json!({"id":parent["id"],"digest":parent["base"],"target":"cost.ts","source":ORIGINAL});
    assert_eq!(send(dir, scoped("source", &parent))?["editable"], expected);
    let child = &send(dir, branch(&parent, WRONG))?["tasks"][0];
    assert_eq!(child["state"], "draft");
    assert_eq!(child["manual"], true);
    assert_eq!(child["parent_id"], parent["id"]);
    assert_ne!(child["id"], parent["id"]);
    assert_ne!(child["base"], parent["base"]);
    for field in ["title", "locale", "target", "test_name", "dependencies"] {
        assert_eq!(child[field], parent[field]);
    }
    let other = &send(dir, branch(&parent, CORRECT))?["tasks"][0];
    assert_ne!(other["base"], child["base"]);
    assert_ne!(other["id"], child["id"]);
    expected["id"] = child["id"].clone();
    expected["digest"] = child["base"].clone();
    expected["replacement"] = json!(WRONG);
    assert_eq!(send(dir, scoped("source", child))?["editable"], expected);
    reject(dir, branch(child, WRONG))?;
    reject(dir, branch(child, ORIGINAL))?;
    for op in ["list", "search"] {
        let reply = send(dir, json!({"op":op}))?;
        assert!(reply.get("editable").is_none());
        assert_eq!(reply["tasks"][2], parent);
        for secret in [
            "n + rate",
            "n - rate",
            "n * rate",
            "assert.equal",
            "export const rate=3",
        ] {
            assert!(!reply.to_string().contains(secret));
        }
    }
    assert_eq!(raw(&store, &parent)?, original);
    Ok(())
}

#[test]
fn bad_scope_or_task_state_cannot_disclose_source_or_create_branches() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = create(dir)?;
    let demo = &send(dir, json!({"op":"create","goal":"demo"}))?["tasks"][0];
    let s = Store::open(dir)?;
    let key = parent["id"].as_str().unwrap();
    for mut q in [scoped("source", &parent), branch(&parent, CORRECT)] {
        q["digest"] = json!(hash("different"));
        reject(dir, q)?;
    }
    for q in [scoped("source", demo), branch(demo, CORRECT)] {
        reject(dir, q)?;
    }
    let mut task = s.load(key)?;
    for state in [
        "ready",
        "running",
        "verifying",
        "exporting",
        "undoing",
        "cancelled",
    ] {
        task.state = state.into();
        let body = serde_json::to_string(&task)?;
        s.db.execute(
            "UPDATE tasks SET body=?,digest=? WHERE id=?",
            params![body, hash(&body), key],
        )?;
        reject(dir, scoped("source", &parent))?;
        reject(dir, branch(&parent, CORRECT))?;
        assert_eq!(s.load(key)?.state, state);
    }
    assert_eq!(s.all()?.len(), 2);
    Ok(())
}

#[test]
fn malformed_oversized_or_injected_edits_leave_no_partial_inputs() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = create(dir)?;
    for replacement in [json!(CORRECT), Value::Null] {
        let mut q = draft();
        q["input"]["replacement"] = replacement.clone();
        reject(dir, q)?;
        let mut q = draft();
        q["replacement"] = replacement;
        reject(dir, q)?;
    }
    for replacement in [
        "".to_string(),
        " \t\n".into(),
        ORIGINAL.into(),
        "a\0b\n".into(),
        CORRECT.trim_end().into(),
        CORRECT.replace('\n', "\r\n"),
        "a\r\nb\n".into(),
        "x".repeat(96 * 1024) + "\n",
        "x".repeat(64 * 1024) + "\n",
    ] {
        reject(dir, branch(&parent, &replacement))?;
    }
    for injected in ["test", "target", "source", "dependencies", "input", "goal"] {
        let mut q = branch(&parent, CORRECT);
        q[injected] = json!("unexpected");
        reject(dir, q)?;
    }
    let store = Store::open(dir)?;
    assert_eq!(store.all()?.len(), 1);
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM inputs", [], |r| r.get::<_, usize>(0))?,
        1
    );
    let mut windows = draft();
    windows["input"]["source"] = json!(ORIGINAL.replace('\n', "\r\n"));
    let win = &send(dir, windows)?["tasks"][0];
    reject(dir, branch(win, CORRECT))?;
    let edited = CORRECT.replace('\n', "\r\n");
    let branch_task = &send(dir, branch(win, &edited))?["tasks"][0];
    assert_eq!(
        send(dir, scoped("source", branch_task))?["editable"]["replacement"],
        edited
    );
    Ok(())
}

#[test]
fn changed_replacement_or_manual_metadata_never_falls_back_to_generation() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = create(dir)?;
    let child = &send(dir, branch(&parent, CORRECT))?["tasks"][0];
    let s = Store::open(dir)?;
    let key = child["id"].as_str().unwrap();
    let original = raw(&s, child)?;
    let mut stale = scoped("run", child);
    stale["digest"] = parent["base"].clone();
    reject(dir, stale)?;
    for replacement in [Value::Null, json!(WRONG)] {
        let mut input: Value = serde_json::from_str(&original)?;
        input["replacement"] = replacement;
        s.db.execute(
            "UPDATE inputs SET body=? WHERE task=?",
            params![input.to_string(), key],
        )?;
        reject(dir, scoped("run", child))?;
        reject(dir, scoped("source", child))?;
    }
    s.db.execute(
        "UPDATE inputs SET body=? WHERE task=?",
        params![original, key],
    )?;
    let mut t = s.load(key)?;
    t.manual = false;
    t.parent_id = None;
    let body = serde_json::to_string(&t)?;
    s.db.execute(
        "UPDATE tasks SET body=?,digest=? WHERE id=?",
        params![body, hash(&body), key],
    )?;
    reject(dir, scoped("run", child))?;
    assert_eq!(s.load(key)?.attempt, 0);
    assert_eq!(
        s.db.query_row("SELECT count(*) FROM receipts", [], |r| r
            .get::<_, usize>(0))?,
        0
    );
    Ok(())
}

#[test]
fn created_id_comes_from_the_commit_even_when_a_sibling_sorts_first() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = create(dir)?;
    let first = send(dir, branch(&parent, WRONG))?;
    let store = Store::open(dir)?;
    // Simulate the visible ordering after another writer committed on the
    // same parent, without depending on scheduler timing.
    store.db.execute_batch(
        "CREATE TRIGGER reorder_tasks AFTER INSERT ON tasks BEGIN
             UPDATE tasks SET rowid=(SELECT MAX(rowid)+1 FROM tasks)
             WHERE id=(SELECT id FROM tasks WHERE id!=NEW.id ORDER BY rowid DESC LIMIT 1);
         END;",
    )?;
    let saved = send(dir, branch(&parent, CORRECT))?;
    assert_eq!(saved["tasks"][0]["id"], first["created_id"]);
    assert_ne!(saved["created_id"], first["created_id"]);
    let child = saved["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == saved["created_id"])
        .unwrap();
    assert_eq!(child["parent_id"], parent["id"]);
    assert_eq!(
        send(dir, scoped("source", child))?["editable"]["replacement"],
        CORRECT
    );
    let demo = send(dir, json!({"op":"create","goal":"demo"}))?;
    assert_ne!(demo["created_id"], demo["tasks"][0]["id"]);
    assert_eq!(
        store.load(demo["created_id"].as_str().unwrap())?.title,
        "demo"
    );
    Ok(())
}
