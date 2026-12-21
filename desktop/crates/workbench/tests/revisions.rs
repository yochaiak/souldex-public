//! Saved attachment provenance is read-only. No test issues a run grant.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const OLD: &str = "// previous-only assertion\nexport const expected = 7\n";
const NEW: &str = "// revised-only assertion\r\nexport const expected = 8\r\n";

fn files() -> Value {
    json!({"op":"create","view":{},"goal":"Original fee",
        "input":{"target":"fee.ts","test_name":"fee.test.ts",
        "source":"export const fee = 7\r\n","test":OLD}})
}

fn tree() -> Value {
    let mut q = files();
    let i = &mut q["input"];
    i["tree"] = json!(true);
    i["target"] = json!("src/fee.ts");
    i["test_name"] = json!("tests/fee.test.ts");
    i["regression"] = json!({"name":"tests/guard.ts","text":"// guard 1\n"});
    i["dependencies"] = json!([
        {"name":"src/z.ts","text":"export const tax = 5\n"},
        {"name":"src/a.ts","text":"// unchanged helper\n"}
    ]);
    q
}

fn reference(t: &Value) -> Value {
    json!({"id":t["id"],"digest":t["base"],"attempt":t["attempt"],"state":t["state"]})
}

fn scoped(op: &str, t: &Value) -> Value {
    json!({"op":op,"id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}})
}

fn review(t: &Value) -> Value {
    let mut q = reference(t);
    q["op"] = json!("revision");
    q["view"] = json!({"focus":t["id"]});
    q["source"] = t["revision"].clone();
    q
}

fn draft(dir: &Path, q: &Value) -> Result<Value> {
    let reply = ipc(dir, q)?;
    assert_eq!(reply["ok"], true, "{}", reply["error"]);
    let t = reply["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == reply["created_id"])
        .expect("Created task must be in the response, including an off-page retry");
    assert_eq!(reply["focus"], t["id"]);
    assert_eq!(t["state"], "draft");
    assert_eq!(t["attempt"], 0);
    assert_eq!(t["checks"], json!([]));
    assert_eq!(t.get("revision"), q.get("revision"));
    assert!(reply.get("revision_review").is_none());
    Ok(t.clone())
}

fn reject(dir: &Path, q: &Value) -> Result<()> {
    let store = Store::open(dir)?;
    let count = || {
        store
            .db
            .query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))
    };
    let before = count()?;
    if let Ok(r) = ipc(dir, q) {
        assert_eq!(r["ok"], false, "Unexpected success for {q}");
        for field in ["created_id", "revision_review", "editable", "saved_input"] {
            assert!(r.get(field).is_none());
        }
        assert!(!r.to_string().contains("previous-only assertion"));
    }
    assert_eq!(count()?, before);
    Ok(())
}

#[test]
fn exact_tree_review_survives_reopen_and_paging_without_leaking_other_bytes() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let previous = draft(dir, &tree())?;
    let mut q = tree();
    q["revision"] = reference(&previous);
    q["draft_id"] = json!("1234567890abcdef12345678");
    q["goal"] = json!("עדכון עמלה");
    q["no_model"] = json!(true);
    q["input"]["test"] = json!(NEW);
    q["input"]["regression"]["text"] = json!("// guard 2\n");
    q["input"]["dependencies"][0]["text"] = json!("export const tax = 6\n");
    q["input"]["dependencies"].as_array_mut().unwrap().reverse();
    let child = draft(dir, &q)?;
    assert_ne!(child["id"], previous["id"]);
    assert_eq!(child["no_model"], true);
    assert!(child["parent_id"].is_null() && child["reuse"].is_null() && child["manual"] != true);
    for i in 0..42 {
        draft(
            dir,
            &json!({"op":"create","view":{},"goal":format!("Unrelated {i}")}),
        )?;
    }
    let list = ipc(dir, &json!({"op":"list","view":{"focus":child["id"]}}))?;
    assert_eq!(list["more_tasks"], true);
    let tasks = list["tasks"].as_array().unwrap();
    assert!(tasks[..40]
        .iter()
        .all(|t| t["id"] != child["id"] && t["id"] != previous["id"]));
    let reopened = tasks.iter().find(|t| t["id"] == child["id"]).unwrap();
    assert_eq!(reopened["revision"], reference(&previous));
    assert_eq!(draft(dir, &q)?, child);
    assert!(list.get("revision_review").is_none());
    for hidden in [
        "previous-only assertion",
        "revised-only assertion",
        "unchanged helper",
    ] {
        assert!(!list.to_string().contains(hidden));
    }
    assert_eq!(
        ipc(dir, &review(reopened))?,
        json!({"ok":true,"revision_review":{
        "id":child["id"],"digest":child["base"],"attempt":0,"state":"draft",
        "source":reference(&previous),"previous_goal":previous["title"],"current_goal":q["goal"],
        "previous_no_model":false,"current_no_model":true,"files":[
            {"role":"source","name":"src/fee.ts","changed":false},
            {"role":"test","name":"tests/fee.test.ts","changed":true,"previous":OLD,"current":NEW},
            {"role":"regression","name":"tests/guard.ts","changed":true,"previous":"// guard 1\n","current":"// guard 2\n"},
            {"role":"dependency","name":"src/a.ts","changed":false},
            {"role":"dependency","name":"src/z.ts","changed":true,"previous":"export const tax = 5\n","current":"export const tax = 6\n"}
        ]}})
    );
    // The original is not on the public page. A damaged optional journal
    // must not block loading the independently scoped copy.
    let store = Store::open(dir)?;
    assert_eq!(
        store.db.execute(
            "UPDATE tasks SET digest=? WHERE id=?",
            [
                hash("wrong digest"),
                previous["id"].as_str().unwrap().to_owned()
            ]
        )?,
        1
    );
    drop(store);
    reject(dir, &review(&child))?;
    let page = ipc(dir, &json!({"op":"list","view":{"focus":child["id"]}}))?;
    assert_eq!(page["ok"], true);
    assert_eq!(page["focus"], child["id"]);
    let rows = page["tasks"].as_array().unwrap();
    assert!(rows.iter().all(|t| t["id"] != previous["id"]));
    assert_eq!(rows.iter().find(|t| t["id"] == child["id"]), Some(reopened));
    assert_eq!(
        ipc(dir, &scoped("snapshot", &child))?["saved_input"]["input"],
        q["input"]
    );
    Ok(())
}

#[test]
fn only_a_revision_create_accepts_a_desktop_draft_id() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let old = draft(dir, &files())?;
    let id = json!("0123456789abcdef01234567");
    for mut bad in [
        files(),
        scoped("snapshot", &old),
        json!({"op":"list","view":{}}),
    ] {
        bad["draft_id"] = id.clone();
        reject(dir, &bad)?;
    }
    let mut q = files();
    q["revision"] = reference(&old);
    for malformed in [
        Value::Null,
        json!(0),
        json!(""),
        json!("1".repeat(23)),
        json!("1".repeat(25)),
        json!("z".repeat(24)),
    ] {
        q["draft_id"] = malformed;
        reject(dir, &q)?;
    }
    Ok(())
}

#[test]
fn retry_resolves_one_independent_draft_and_never_overwrites_a_collision() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let old = draft(dir, &files())?;
    let sibling = draft(dir, &files())?;
    assert_eq!(old["base"], sibling["base"]);
    let mut q = files();
    q["input"]["test"] = json!(NEW);
    let ordinary = draft(dir, &q)?;
    q["revision"] = reference(&old);
    q["draft_id"] = ordinary["id"].clone();
    reject(dir, &q)?;
    q["draft_id"] = json!("abcdef0123456789abcdef01");
    let child = draft(dir, &q)?;
    assert_eq!(child["id"], q["draft_id"]);
    assert_eq!(child["base"], ordinary["base"]);
    let before = ipc(dir, &review(&child))?;
    // A different connection created a newer draft after the lost reply.
    let _ = draft(dir, &files())?;
    let list = json!({"op":"list","view":{"focus":child["id"]}});
    let rows = ipc(dir, &list)?["tasks"].clone();
    assert_eq!(rows.as_array().unwrap().len(), 5);
    assert_eq!(draft(dir, &q)?, child);
    for (field, value) in [
        ("goal", json!("Other fee")),
        ("locale", json!("he")),
        ("no_model", json!(true)),
        ("revision", reference(&sibling)),
    ] {
        let mut bad = q.clone();
        bad[field] = value;
        reject(dir, &bad)?;
    }
    let mut different = q.clone();
    different["input"]["test"] = json!(OLD);
    reject(dir, &different)?;
    assert_eq!(ipc(dir, &list)?["tasks"], rows);
    assert_eq!(ipc(dir, &review(&child))?, before);
    assert_eq!(ipc(dir, &scoped("cancel", &child))?["ok"], true);
    reject(dir, &q)?;
    assert_eq!(
        Store::open(dir)?.load(child["id"].as_str().unwrap())?.state,
        "cancelled"
    );
    Ok(())
}

#[test]
fn transplanting_a_revision_between_same_digest_siblings_fails_after_rehash() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let old = draft(dir, &files())?;
    let peer = draft(dir, &files())?;
    let mut q = files();
    q["input"]["test"] = json!(NEW);
    q["revision"] = reference(&old);
    let first = draft(dir, &q)?;
    q["revision"] = reference(&peer);
    let second = draft(dir, &q)?;
    assert_eq!(first["base"], second["base"]);
    let store = Store::open(dir)?;
    let donor = store.load(first["id"].as_str().unwrap())?;
    let mut target = store.load(second["id"].as_str().unwrap())?;
    // One event, so there is no successor hash to invalidate incidentally.
    assert_eq!(target.events.len(), 1);
    assert_eq!(donor.events[0]["revision_v1"]["source"], reference(&old));
    target.events[0]["revision_v1"] = donor.events[0]["revision_v1"].clone();
    let body = serde_json::to_string(&target)?;
    assert_eq!(
        store.db.execute(
            "UPDATE tasks SET body=?,digest=? WHERE id=?",
            rusqlite::params![body, hash(&body), target.id]
        )?,
        1
    );
    assert!(store.load(&target.id).is_err());
    let mut forged = review(&second);
    forged["source"] = reference(&old);
    reject(dir, &forged)?;
    assert_eq!(ipc(dir, &review(&first))?["ok"], true);
    Ok(())
}

#[test]
fn revision_requires_exact_focused_pair_even_with_an_identical_sibling() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let other = tempdir()?;
    let old = draft(dir, &files())?;
    let sibling = draft(dir, &files())?;
    assert_eq!(old["base"], sibling["base"]);
    let mut create = files();
    create["revision"] = reference(&old);
    create["input"]["test"] = json!(NEW);
    reject(other.path(), &create)?;
    let child = draft(dir, &create)?;
    let q = review(&child);
    let ok = ipc(dir, &q)?;
    assert_eq!(
        ok["revision_review"]["files"],
        json!([
            {"role":"source","name":"fee.ts","changed":false},
            {"role":"test","name":"fee.test.ts","changed":true,"previous":OLD,"current":NEW}
        ])
    );
    reject(other.path(), &q)?;
    for field in ["id", "digest", "attempt", "state", "source", "view"] {
        let mut bad = q.clone();
        bad.as_object_mut().unwrap().remove(field);
        reject(dir, &bad)?;
    }
    for (key, value) in [
        ("digest", json!(hash("old"))),
        ("attempt", json!(1)),
        ("state", json!("blocked")),
        ("view", json!({"focus":old["id"]})),
        ("view", json!({"focus":child["id"],"query":""})),
        ("source", reference(&sibling)),
        ("source", reference(&child)),
        ("input", files()["input"].clone()),
    ] {
        let mut bad = q.clone();
        bad[key] = value;
        reject(dir, &bad)?;
    }
    for (key, value) in [
        ("digest", json!(hash("unrelated"))),
        ("attempt", json!(1)),
        ("attempt", json!("0")),
        ("state", json!("failed")),
        ("extra", json!(true)),
    ] {
        let mut bad = create.clone();
        bad["revision"][key] = value.clone();
        reject(dir, &bad)?;
        let mut bad = q.clone();
        bad["source"][key] = value;
        reject(dir, &bad)?;
    }
    let mut positional = create;
    positional["revision"] = json!([old["id"], old["base"], old["attempt"], old["state"]]);
    reject(dir, &positional)?;
    assert_eq!(ipc(dir, &q)?, ok);
    Ok(())
}

#[test]
fn changed_source_layout_or_manual_origin_cannot_supply_provenance() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let old = draft(dir, &tree())?;
    let mut q = tree();
    q["revision"] = reference(&old);
    q["input"]["test"] = json!(NEW);
    for (path, value) in [
        ("/source", json!("export const fee = 7\n")),
        ("/target", json!("other/fee.ts")),
        ("/test_name", json!("tests/other.ts")),
        ("/regression/name", json!("tests/other.ts")),
        ("/dependencies/0/name", json!("other/z.ts")),
        ("/dependencies", json!([])),
    ] {
        let mut bad = q.clone();
        *bad["input"].pointer_mut(path).unwrap() = value;
        reject(dir, &bad)?;
    }
    let mut swapped = q.clone();
    swapped["input"]["test_name"] = json!("tests/guard.ts");
    swapped["input"]["regression"]["name"] = json!("tests/fee.test.ts");
    reject(dir, &swapped)?;
    let mut no_input = q.clone();
    no_input.as_object_mut().unwrap().remove("input");
    reject(dir, &no_input)?;
    let mut branch = scoped("branch", &old);
    branch["replacement"] = json!("export const fee = 8\r\n");
    let manual = draft(dir, &branch)?;
    q["revision"] = reference(&manual);
    reject(dir, &q)
}

#[test]
fn revoked_missing_or_damaged_prior_never_reopens_or_revokes_the_copy() -> Result<()> {
    for case in ["cancel", "delete", "damage"] {
        let tmp = tempdir()?;
        let dir = tmp.path();
        let old = draft(dir, &files())?;
        let mut q = files();
        q["input"]["test"] = json!(NEW);
        q["revision"] = reference(&old);
        let child = draft(dir, &q)?;
        let read = scoped("snapshot", &child);
        let before = ipc(dir, &read)?;
        assert_eq!(before["saved_input"]["input"], q["input"]);
        assert_eq!(ipc(dir, &review(&child))?["ok"], true);
        let store = Store::open(dir)?;
        let id = old["id"].as_str().unwrap();
        match case {
            "cancel" => assert_eq!(ipc(dir, &scoped("cancel", &old))?["ok"], true),
            "delete" => {
                assert_eq!(
                    store.db.execute("DELETE FROM inputs WHERE task=?", [id])?,
                    1
                );
                assert_eq!(store.db.execute("DELETE FROM tasks WHERE id=?", [id])?, 1);
            }
            _ => assert_eq!(
                store.db.execute(
                    "UPDATE inputs SET body=json_set(body,'$.test','damaged') WHERE task=?",
                    [id]
                )?,
                1
            ),
        }
        drop(store);
        reject(dir, &review(&child))?;
        reject(dir, &q)?;
        assert_eq!(ipc(dir, &read)?, before);
    }
    Ok(())
}
