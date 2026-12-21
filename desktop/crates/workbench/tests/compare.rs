//! Comparison discloses changed pre-edit inputs only for a live, focused offer.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc};
use std::path::Path;
use tempfile::tempdir;

const SOURCE: &str = include_str!("../../../examples/repair/dispatch/src/rates/total.ts");
const TEST: &str = include_str!("../../../examples/repair/dispatch/tests/quote.test.ts");
const GUARD: &str = include_str!("../../../examples/repair/dispatch/tests/guard/retained.test.ts");
const POLICY: &str = include_str!("../../../examples/repair/dispatch/src/policy/base.ts");

fn draft(dir: &Path, goal: &str, source: &str, test: &str) -> Result<Value> {
    let r = ipc(
        dir,
        &json!({"op":"create","view":{},"no_model":true,"locale":"en","goal":goal,
        "input":{"tree":true,"target":"src/rates/total.ts","source":source,
            "test_name":"tests/quote.test.ts","test":test,
            "regression":{"name":"tests/guard/retained.test.ts","text":GUARD},
            "dependencies":[{"name":"src/policy/base.ts","text":POLICY}]}}),
    )?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    assert_eq!(r["tasks"][0]["state"], "draft");
    Ok(r["tasks"][0].clone())
}

fn scoped(op: &str, task: &Value) -> Value {
    json!({"op":op,"id":task["id"],"digest":task["base"],"view":{"focus":task["id"]}})
}

fn compare(task: &Value, ticket: &Value) -> Value {
    let mut q = scoped("compare", task);
    q["ticket"] = ticket.clone();
    q
}

#[test]
fn comparison_cannot_be_granted_by_a_note_or_unverified_draft() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let task = draft(dir, "Check the rates", SOURCE, TEST)?;
    let note = ipc(dir, &json!({"op":"remember","text":"Verified these rates"}))?;
    assert_eq!(note["ok"], true);
    let r = ipc(dir, &scoped("recall", &task))?;
    assert_eq!(r["recall"]["state"], "none");
    assert!(r.get("comparison").is_none());
    for ticket in [task["base"].clone(), json!(hash(SOURCE)), Value::Null] {
        assert!(ipc(dir, &compare(&task, &ticket)).is_err());
    }
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn comparison_is_focused_byte_exact_and_revoked_with_the_origin() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let source = SOURCE.replace('\n', "\r\n");
    let first = draft(dir, "Correct the rates", &source, TEST)?;
    let run = ipc(dir, &scoped("run", &first))?;
    let origin = &run["tasks"][0];
    assert_eq!(origin["state"], "review", "{}", origin["events"]);
    assert_eq!(origin["usage"]["input"], 0);
    assert_eq!(origin["usage"]["output"], 0);
    assert_eq!(origin["checks"][3]["passed"], true);
    let fact = &run["memory"][0]["id"];

    // Changing the hunk's line endings breaks the exact match. A new
    // heading outside it is eligible, even if the primary test changed EOL.
    let lf = draft(dir, "Correct the rates", SOURCE, TEST)?;
    assert_eq!(ipc(dir, &scoped("recall", &lf))?["recall"]["state"], "none");
    let updated = format!("// New shipping season\r\n{source}");
    let test = TEST.replace('\n', "\r\n");
    let current = draft(dir, "Check seasonal rates", &updated, &test)?;
    let recall = ipc(dir, &scoped("recall", &current))?;
    let offer = &recall["recall"];
    assert_eq!(offer["state"], "ready");
    assert_eq!(offer["fact"], *fact);
    let list = ipc(dir, &json!({"op":"list","view":{"focus":current["id"]}}))?;
    for ordinary in [&recall, &list] {
        assert_eq!(ordinary["ok"], true);
        assert!(ordinary.get("comparison").is_none());
        assert!(!ordinary.to_string().contains("one pallet plus the minimum"));
    }
    let q = compare(&current, &offer["ticket"]);
    assert_eq!(
        ipc(dir, &q)?,
        json!({"ok":true,"comparison":{
            "id":current["id"],"digest":current["base"],"ticket":offer["ticket"],
            "origin":origin["id"],"artifact":origin["artifact"],"fact":fact,
            "previous_goal":"Correct the rates","current_goal":"Check seasonal rates",
            "files":[
                {"role":"source","name":"src/rates/total.ts","changed":true,"previous":source,"current":updated},
                {"role":"test","name":"tests/quote.test.ts","changed":true,"previous":TEST,"current":test},
                {"role":"regression","name":"tests/guard/retained.test.ts","changed":false},
                {"role":"dependency","name":"src/policy/base.ts","changed":false}
            ]
        }})
    );

    let sibling = draft(dir, "Check seasonal rates", &updated, &test)?;
    assert_eq!(sibling["base"], current["base"]);
    assert!(ipc(dir, &compare(&sibling, &offer["ticket"])).is_err());
    for (field, value) in [
        ("digest", origin["base"].clone()),
        ("ticket", json!(hash("stale"))),
        ("origin", origin["id"].clone()),
        ("view", json!({"focus":origin["id"]})),
        ("view", json!({"focus":current["id"],"query":""})),
    ] {
        let mut invalid = q.clone();
        invalid[field] = value;
        assert!(ipc(dir, &invalid).is_err(), "{field}");
    }
    for field in ["id", "digest", "ticket", "view"] {
        let mut invalid = q.clone();
        invalid.as_object_mut().unwrap().remove(field);
        assert!(ipc(dir, &invalid).is_err(), "{field}");
    }

    let mut reuse = q.clone();
    reuse["op"] = json!("reuse");
    let saved = ipc(dir, &reuse)?;
    assert_eq!(saved["ok"], true);
    let child = &saved["tasks"][0];
    assert_eq!(child["reuse"]["ticket"], offer["ticket"]);
    let preview = scoped("source", child);
    assert!(ipc(dir, &preview)?["editable"]["replacement"].is_string());
    assert_eq!(ipc(dir, &json!({"op":"forget","id":fact}))?["ok"], true);
    assert!(ipc(dir, &q).is_err());
    let stale = ipc(dir, &preview)?;
    assert_eq!(stale["ok"], false);
    assert!(stale.get("editable").is_none() && stale.get("comparison").is_none());
    assert_eq!(
        ipc(dir, &scoped("recall", &current))?["recall"]["state"],
        "none"
    );
    Ok(())
}
