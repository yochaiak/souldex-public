//! Read-only review of genuinely verified, competing edits to a public fixture.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc};
use std::path::Path;
use tempfile::tempdir;

const SOURCE: &str = "export function fee(n: number): number {\n  return n + 1\n}\n";
const GOAL: &str = "Double the quantity";

fn send(dir: &Path, q: Value) -> Result<Value> {
    let r = ipc(dir, &q)?;
    assert_eq!(r["ok"], true, "{}: {}", q["op"], r["error"]);
    if q["op"] != "conflicts" {
        assert!(r.get("conflicts").is_none());
    }
    Ok(r)
}

fn draft(dir: &Path, goal: &str, source: &str, n: u32) -> Result<Value> {
    let test = format!("import assert from 'node:assert/strict'\nimport {{fee}} from './fee.ts'\nassert.equal(fee({n}), {})\n", n*2);
    let r = send(
        dir,
        json!({"op":"create","goal":goal,"locale":"en","no_model":true,"view":{},
        "input":{"target":"fee.ts","source":source,"test_name":"fee.test.ts","test":test}}),
    )?;
    Ok(r["tasks"][0].clone())
}

fn scoped(op: &str, t: &Value) -> Value {
    json!({"op":op,"id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}})
}

fn query(t: &Value, count: usize) -> Value {
    let mut q = scoped("conflicts", t);
    q["attempt"] = t["attempt"].clone();
    q["state"] = t["state"].clone();
    q["count"] = json!(count);
    q
}

fn denied(dir: &Path, q: &Value) {
    if let Ok(r) = ipc(dir, q) {
        assert_eq!(r["ok"], false, "{q}");
        for field in [
            "conflicts",
            "recall",
            "created_id",
            "editable",
            "saved_input",
        ] {
            assert!(r.get(field).is_none());
        }
    }
}

#[test]
fn personal_notes_cannot_authorize_conflict_review() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let t = draft(dir, GOAL, SOURCE, 9)?;
    for note in ["Return n + n", "Return n * 2"] {
        send(dir, json!({"op":"remember","text":note}))?;
    }
    assert_eq!(send(dir, scoped("recall", &t))?["recall"]["state"], "none");
    denied(dir, &query(&t, 2));
    Ok(())
}

fn verified(dir: &Path, goal: &str, n: u32, edit: &str) -> Result<(Value, Value)> {
    let parent = draft(dir, goal, SOURCE, n)?;
    let mut branch = scoped("branch", &parent);
    branch["replacement"] = json!(SOURCE.replace("n + 1", edit));
    let copy = send(dir, branch)?;
    let r = send(dir, scoped("run", &copy["tasks"][0]))?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "review", "{}", t["events"]);
    assert_eq!(t["checks"][0]["passed"], false);
    assert_eq!(t["checks"][1]["passed"], true);
    assert!(t["usage"]["input"] == 0 && t["usage"]["output"] == 0);
    let fact = &r["memory"][0];
    assert_eq!(fact["task_id"], t["id"]);
    Ok((t.clone(), fact["id"].clone()))
}

fn choice(t: &Value, test_changed: bool) -> Value {
    json!({"origin":t["id"],"artifact":t["artifact"],"title":t["title"],
        "preview":t["patch"],"goal_changed":t["title"]!=GOAL,"test_changed":test_changed})
}

fn inspect(dir: &Path, parent: &Value, count: usize, choices: [Value; 2]) -> Result<Value> {
    let ordinary = send(dir, scoped("recall", parent))?;
    assert_eq!(
        ordinary["recall"],
        json!({"id":parent["id"],"digest":parent["base"],
        "state":"conflict","count":count})
    );
    let q = query(parent, count);
    let expected = json!({"ok":true,"conflicts":{"id":parent["id"],"digest":parent["base"],
        "state":parent["state"],"attempt":parent["attempt"],"count":count,"choices":choices}});
    for _ in 0..2 {
        assert_eq!(send(dir, q.clone())?, expected);
    }
    Ok(q)
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn conflicts_show_only_the_two_newest_distinct_live_originals_without_a_grant() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let (old, _) = verified(dir, "Earlier request", 4, "n + n")?;
    let (b, b_fact) = verified(dir, GOAL, 9, "n * 2")?;
    let (c, c_fact) = verified(dir, "Use two per unit", 9, "2 * n")?;
    let (latest, duplicate_fact) = verified(dir, GOAL, 4, "n + n")?;
    assert_eq!(latest["artifact"], old["artifact"]);
    // A relocated preview would contain this new heading. Historical
    // previews must match the original verified artifact byte for byte.
    let source = format!("// New catalog\n{SOURCE}");
    let parent = draft(dir, GOAL, &source, 9)?;
    let list = json!({"op":"list","view":{"focus":parent["id"]}});
    let before = send(dir, list.clone())?;
    let q = inspect(dir, &parent, 3, [choice(&latest, true), choice(&c, false)])?;
    let mut first = q.clone();
    first["pair"] = json!([1, 2]);
    let mut expected = send(dir, first.clone())?;
    let mut pair = first.clone();
    pair["pair"] = json!([3, 1]);
    pair["commitment"] = expected["conflicts"]["commitment"].clone();
    expected["conflicts"]["pair"] = pair["pair"].clone();
    expected["conflicts"]["choices"] = json!([choice(&b, false), choice(&latest, true)]);
    assert_eq!(send(dir, pair.clone())?, expected);
    for key in ["id", "digest", "attempt", "state", "count", "view"] {
        let mut bad = q.clone();
        bad.as_object_mut().unwrap().remove(key);
        denied(dir, &bad);
    }
    for (key, value) in [
        ("attempt", json!(1)),
        ("state", json!("paused")),
        ("count", json!(2)),
        ("count", json!(1)),
        ("digest", json!(hash("stale"))),
        ("origin", latest["id"].clone()),
        ("ticket", latest["artifact"].clone()),
        ("view", json!({"focus":c["id"]})),
        ("view", json!({"focus":parent["id"],"query":""})),
    ] {
        let mut bad = q.clone();
        bad[key] = value;
        denied(dir, &bad);
    }
    denied(dir, &query(&latest, 3));
    denied(tempdir()?.path(), &q);
    let after = send(dir, list)?;
    for key in ["tasks", "memory"] {
        assert_eq!(before[key], after[key]);
    }

    send(dir, json!({"op":"forget","id":duplicate_fact}))?;
    denied(dir, &pair);
    let fresh = send(dir, first)?;
    pair["commitment"] = fresh["conflicts"]["commitment"].clone();
    let selected = send(dir, pair)?;
    assert_eq!(
        selected["conflicts"]["choices"],
        json!([choice(&old, true), choice(&c, false)])
    );
    inspect(dir, &parent, 3, [choice(&c, false), choice(&b, false)])?;
    send(dir, json!({"op":"forget","id":c_fact}))?;
    denied(dir, &q);
    let two = inspect(dir, &parent, 2, [choice(&b, false), choice(&old, true)])?;
    send(dir, json!({"op":"forget","id":b_fact}))?;
    denied(dir, &two);
    let unique = send(dir, scoped("recall", &parent))?;
    assert_eq!(unique["recall"]["state"], "ready");
    assert_eq!(unique["recall"]["origin"], old["id"]);
    assert_ne!(unique["recall"]["preview"], old["patch"]);
    denied(dir, &query(&parent, 1));
    let mut reuse = scoped("reuse", &parent);
    reuse["ticket"] = old["artifact"].clone();
    denied(dir, &reuse);
    Ok(())
}
