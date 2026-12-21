//! Changing inference policy creates an independent, unapproved snapshot.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store, Worker};
use std::path::Path;
use tempfile::tempdir;

fn project() -> Value {
    let source = include_str!("../../../examples/repair/dispatch/src/rates/total.ts");
    json!({"op":"create","view":{},"locale":"he","goal":"לתקן את תעריפי המשלוח",
        "input":{"tree":true,"target":"src/rates/total.ts","source":source.replace('\n',"\r\n"),
        "test_name":"tests/quote.test.ts","test":include_str!("../../../examples/repair/dispatch/tests/quote.test.ts"),
        "regression":{"name":"tests/guard/retained.test.ts","text":include_str!("../../../examples/repair/dispatch/tests/guard/retained.test.ts")},
        "dependencies":[{"name":"src/policy/base.ts","text":include_str!("../../../examples/repair/dispatch/src/policy/base.ts")}]}})
}

fn scoped(op: &str, task: &Value) -> Value {
    json!({"op":op,"id":task["id"],"digest":task["base"],"view":{"focus":task["id"]}})
}

fn copy(task: &Value) -> Value {
    let mut q = scoped("rules_copy", task);
    q["attempt"] = task["attempt"].clone();
    q["state"] = task["state"].clone();
    q
}

fn draft(dir: &Path, q: &Value) -> Result<Value> {
    let r = ipc(dir, q)?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    let t = &r["tasks"][0];
    assert_eq!(r["created_id"], t["id"]);
    assert_eq!(r["focus"], t["id"]);
    assert_eq!(t["state"], "draft");
    assert_eq!(t["attempt"], 0);
    assert_eq!(t["checks"], json!([]));
    assert!(r.get("saved_input").is_none() && r.get("editable").is_none());
    assert!(!r.to_string().contains("one pallet plus the minimum"));
    if q["op"] == "rules_copy" {
        assert_ne!(t["id"], q["id"]);
        assert_ne!(t["base"], q["digest"]);
        assert_eq!(t["no_model"], true);
        for key in [
            "manual",
            "parent_id",
            "reuse",
            "usage_pending",
            "model_calls",
            "blocked_reason",
        ] {
            assert!(t.get(key).is_none(), "{key}");
        }
    }
    Ok(t.clone())
}

fn reject(dir: &Path, q: &Value) -> Result<()> {
    let store = Store::open(dir)?;
    let count = store.all()?.len();
    // Invalid scopes may fail before a snapshot can be returned.
    if let Ok(r) = ipc(dir, q) {
        assert_eq!(r["ok"], false, "{q}");
        assert!(r.get("created_id").is_none() && r.get("saved_input").is_none());
    }
    assert_eq!(store.all()?.len(), count);
    Ok(())
}

#[test]
fn rules_copy_matches_explicit_policy_and_preserves_all_input_bytes() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let mut request = project();
    let original = draft(dir, &request)?;
    let read = scoped("snapshot", &original);
    let before = ipc(dir, &read)?;
    assert_eq!(before["saved_input"]["no_model"], false);
    assert_eq!(before["saved_input"]["input"], request["input"]);
    let child = draft(dir, &copy(&original))?;
    let saved = ipc(dir, &scoped("snapshot", &child))?;
    assert_eq!(
        saved["saved_input"]["input"],
        before["saved_input"]["input"]
    );
    assert_eq!(saved["saved_input"]["no_model"], true);
    assert_eq!(child["title"], request["goal"]);
    assert_eq!(child["locale"], "he");
    request["no_model"] = json!(true);
    let explicit = draft(dir, &request)?;
    assert_eq!(child["base"], explicit["base"]);
    assert_ne!(child["id"], explicit["id"]);
    assert_eq!(ipc(dir, &read)?, before);
    let list = ipc(dir, &json!({"op":"list","view":{"focus":original["id"]}}))?;
    assert_eq!(list["tasks"][2], original);
    Ok(())
}

#[test]
fn rules_copy_requires_exact_live_scope_and_an_eligible_model_task() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let t = draft(dir, &project())?;
    let q = copy(&t);
    let other = tempdir()?;
    reject(other.path(), &q)?;
    for field in ["view", "id", "digest", "attempt", "state"] {
        let mut bad = q.clone();
        bad.as_object_mut().unwrap().remove(field);
        reject(dir, &bad)?;
    }
    let demo = draft(dir, &json!({"op":"create","goal":"Sandbox","view":{}}))?;
    for (field, value) in [
        ("state", json!("failed")),
        ("attempt", json!(1)),
        ("attempt", json!("0")),
        ("id", demo["id"].clone()),
        ("digest", json!(hash("different"))),
        ("view", json!({})),
        ("view", json!({"focus":""})),
        ("view", json!({"focus":demo["id"]})),
        ("view", json!({"focus":t["id"],"query":""})),
        ("query", json!("")),
        ("input", project()["input"].clone()),
        ("no_model", json!(true)),
        ("goal", json!("different")),
        ("locale", json!("en")),
        ("replacement", json!("other")),
    ] {
        let mut bad = q.clone();
        bad[field] = value;
        reject(dir, &bad)?;
    }
    let mut branch = scoped("branch", &t);
    branch["replacement"] = json!(project()["input"]["source"]
        .as_str()
        .unwrap()
        .replace("* 50", "* 75"));
    let manual = draft(dir, &branch)?;
    let restricted = draft(dir, &q)?;
    for denied in [demo, manual, restricted] {
        reject(dir, &copy(&denied))?;
    }
    let cancelled = ipc(dir, &scoped("cancel", &t))?;
    assert_eq!(cancelled["ok"], true);
    reject(dir, &q)?;
    let mut exact = q;
    exact["state"] = json!("cancelled");
    reject(dir, &exact)
}

#[test]
fn prior_attempt_usage_stays_with_the_original_task() -> Result<()> {
    for state in ["blocked", "failed", "paused"] {
        let tmp = tempdir()?;
        let dir = tmp.path();
        let original = draft(dir, &project())?;
        let s = Store::open(dir)?;
        // Synthetic prior attempt, never grant local inference in this test.
        let mut prior = s.load(original["id"].as_str().unwrap())?;
        prior.attempt = 1;
        prior.state = state.into();
        prior.usage.cpu_ms = 917;
        prior.usage_pending = (state == "blocked").then_some(Worker::Model);
        prior.events.push(json!({"kind":state,"attempt":1,"base":prior.base,"at":prior.created,
            "sequence":prior.events.len()+1,"previous":hash(prior.events.last().unwrap().to_string()),
            "detail":"Synthetic prior attempt"}));
        let before = serde_json::to_string(&prior)?;
        s.db.execute(
            "UPDATE tasks SET body=?,digest=? WHERE id=?",
            rusqlite::params![before, hash(&before), prior.id],
        )?;
        reject(dir, &copy(&original))?;
        let child = draft(dir, &copy(&serde_json::to_value(&prior)?))?;
        assert_eq!(child["usage"], original["usage"]);
        assert_eq!(serde_json::to_string(&s.load(&prior.id)?)?, before);
    }
    Ok(())
}

#[test]
fn late_run_and_resume_do_not_reset_the_newer_attempt() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let parent = draft(dir, &project())?;
    let child = draft(dir, &copy(&parent))?;
    let store = Store::open(dir)?;
    let mut t = store.load(child["id"].as_str().unwrap())?;
    for (op, state) in [("run", "blocked"), ("resume", "paused")] {
        // A peer has already used the previously reviewed grant.
        t.state = state.into();
        t.attempt += 1;
        t.usage.cpu_ms = 214;
        let body = serde_json::to_string(&t)?;
        store.db.execute(
            "UPDATE tasks SET body=?,digest=? WHERE id=?",
            rusqlite::params![body, hash(&body), t.id],
        )?;
        for older in [
            json!(t.attempt - 1),
            json!(t.attempt + 1),
            Value::Null,
            json!("0"),
            json!(1.5),
        ] {
            let mut previous = scoped(op, &child);
            previous["attempt"] = older;
            let reply = ipc(dir, &previous)?;
            assert_eq!(reply["ok"], false);
            assert_eq!(serde_json::to_string(&store.load(&t.id)?)?, body);
        }
    }
    Ok(())
}

#[test]
#[ignore = "offline ARM64 guest, no model"]
fn rules_copy_requires_fresh_approval_for_a_public_initials_repair() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let test = include_str!("../../../examples/repair/initials/initials.test.ts");
    let original = draft(
        dir,
        &json!({"op":"create","view":{},"goal":"Return uppercase initials",
        "input":{"target":"initials.ts","source":include_str!("../../../examples/repair/initials/initials.ts"),
        "test_name":"initials.test.ts","test":format!("{test}\nassert.equal(initials('new south west'), 'NSW')\n")}}),
    )?;
    let child = draft(dir, &copy(&original))?;
    let mut stale = scoped("run", &child);
    stale["digest"] = original["base"].clone();
    reject(dir, &stale)?;
    let mut approval = scoped("run", &child);
    approval["attempt"] = json!(0);
    let r = ipc(dir, &approval)?;
    let checked = &r["tasks"][0];
    assert_eq!(r["ok"], true);
    assert_eq!(checked["state"], "review", "{}", checked["events"]);
    assert_eq!(checked["attempt"], 1);
    assert_eq!(checked["checks"][0]["passed"], false);
    assert_eq!(checked["checks"][1]["passed"], true);
    assert_eq!(checked["usage"]["input"], 0);
    assert_eq!(checked["usage"]["output"], 0);
    assert!(checked.get("model_calls").is_none());
    assert!(checked["events"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["usage_pending"] != "model"));
    assert_eq!(
        ipc(dir, &json!({"op":"list","view":{"focus":original["id"]}}))?["tasks"][1],
        original
    );
    Ok(())
}
