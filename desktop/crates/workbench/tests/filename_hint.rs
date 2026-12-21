//! Private lookup across different modules in a disposable project. All
//! successful executions below use only the offline guest and public tests.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const SOURCE: &str = include_str!("../../../examples/repair/filenames/filenames.ts");
const TEST: &str = include_str!("../../../examples/repair/filenames/filenames.test.ts");
const CHOICE: &str = include_str!("../../../examples/repair/filenames/choices.test.ts");

fn ask(dir: &Path, q: Value) -> Result<Value> {
    let r = ipc(dir, &q)?;
    assert_eq!(r["ok"], true, "{}: {}", q["op"], r["error"]);
    if q["op"] != "filename_hint" {
        assert!(!r.to_string().contains("filename_hint"));
    }
    Ok(r)
}

fn draft(dir: &Path, input: Value) -> Result<Value> {
    let r = ask(
        dir,
        json!({"op":"create","locale":"en","no_model":true,
        "goal":"Display readable labels", "input":input,"view":{}}),
    )?;
    assert_eq!(r["tasks"][0]["id"], r["created_id"]);
    Ok(r["tasks"][0].clone())
}

fn run(dir: &Path, t: &Value, state: &str) -> Result<(Value, Value)> {
    let r = ask(
        dir,
        json!({"op":"run","id":t["id"],"digest":t["base"],"attempt":0,
        "view":{"focus":t["id"]}}),
    )?;
    let task = &r["tasks"][0];
    assert_eq!(task["state"], state, "{}", task["events"]);
    assert_eq!(task["base"], t["base"]);
    assert!(task["usage"]["input"] == 0 && task["usage"]["output"] == 0);
    assert_eq!(task["checks"][0]["passed"], false);
    if state == "review" {
        assert_eq!(task["checks"][1]["passed"], true);
        assert_eq!(task["artifact"], hash(task["patch"].as_str().unwrap()));
        assert_eq!(task["id"], r["memory"][0]["task_id"]);
    }
    eprintln!("{} {state} {}", task["target"], task["usage"]);
    Ok((task.clone(), r["memory"][0]["id"].clone()))
}

fn request(task: &Value) -> Value {
    json!({"op":"filename_hint","id":task["id"],"digest":task["base"],
        "state":"failed","attempt":1,"view":{"focus":task["id"]}})
}

fn complete(test: &str) -> Value {
    json!({"target":"filenames.ts","source":SOURCE,"test_name":"filenames.test.ts","test":test})
}

#[test]
fn a_note_and_a_draft_do_not_authorize_a_hint() -> Result<()> {
    let root = tempdir()?;
    let dir = root.path();
    let t = draft(dir, complete(CHOICE))?;
    ask(dir, json!({"op":"remember","text":"Report Q2"}))?;
    let mut q = request(&t);
    assert!(ipc(dir, &q).is_err());
    q["attempt"] = json!(0);
    q["state"] = json!("draft");
    assert!(ipc(dir, &q).is_err());
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn filename_hint_rechecks_each_answer_without_granting_a_repair() -> Result<()> {
    let root = tempdir()?;
    let dir = root.path();
    let (origin, fact) = run(dir, &draft(dir, complete(TEST))?, "review")?;
    let current = json!({
        "tree":true,"target":"src/menu.js","test_name":"tests/gallery.js",
        "source":"export function caption(raw) { return raw.split('/').pop() }\n",
        "test":r#"import {strictEqual as eq} from 'node:assert'
import {caption as show} from '../src/menu.js'
eq(show('box/Spring Edition.1.JPG'), 'Spring Edition.1')
eq(show('D:\\Files\\Oak.PNG'), 'Oak')
eq(show('  Album  '), 'Album')
"#,
        "regression":{"name":"tests/saved.js","text":r#"import assert from 'node:assert/strict'
import {caption} from '../src/menu.js'
assert.equal(caption('old/Keep-This'), 'Keep-This')
"#}});
    let (task, _) = run(dir, &draft(dir, current)?, "failed")?;
    assert_eq!(
        task["question"]["answers"],
        json!(["Report Q2", "Report_Q2"])
    );
    assert_eq!(task["checks"][1]["passed"], true);
    assert!(task["patch"] == "" && task["artifact"] == "");
    let q = request(&task);
    let read = |matches: Value| -> Result<()> {
        assert_eq!(
            ask(dir, q.clone())?,
            json!({"ok":true,"filename_hint":{
            "id":task["id"],"digest":task["base"],"state":"failed","attempt":1,
            "probe":"Report_Q2.pdf","matches":matches}})
        );
        Ok(())
    };
    let item = |source: &Value, answer: &str, examples: usize| {
        json!({
        "answer":answer,"origin":source["id"],"artifact":source["artifact"],
        "function":"documentName","examples":examples})
    };
    let original = item(&origin, "Report Q2", 6);
    let list = || ask(dir, json!({"op":"list","view":{"focus":task["id"]}}));
    let before = list()?;
    read(json!([original]))?;
    assert_eq!(list()?, before);
    assert!(ipc(tempdir()?.path(), &q).is_err());
    assert!(ipc(dir, &request(&origin)).is_err());
    for key in ["digest", "attempt", "state", "view", "id"] {
        let mut bad = q.clone();
        bad.as_object_mut().unwrap().remove(key);
        assert!(ipc(dir, &bad).is_err(), "{key}");
    }
    for (key, value) in [
        ("digest", json!(hash("other"))),
        ("state", json!("blocked")),
        ("attempt", json!(2)),
        ("answer", json!("Report Q2")),
        ("origin", origin["id"].clone()),
        ("view", json!({"focus":task["id"],"query":""})),
        ("view", json!({"focus":origin["id"]})),
    ] {
        let mut bad = q.clone();
        bad[key] = value;
        assert!(ipc(dir, &bad).is_err(), "{key}");
    }

    let db = Store::open(dir)?;
    let key = origin["id"].as_str().unwrap();
    for stage in ["baseline", "candidate"] {
        let sql = "SELECT body FROM receipts WHERE task=? AND json_extract(body,'$.stage')=?";
        let raw: String = db.db.query_row(sql, [key, stage], |r| r.get(0))?;
        db.db.execute(
            "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',1)
            WHERE task=? AND json_extract(body,'$.stage')=?",
            [key, stage],
        )?;
        read(json!([]))?;
        db.db.execute(
            "UPDATE receipts SET body=? WHERE task=? AND json_extract(body,'$.stage')=?",
            [raw.as_str(), key, stage],
        )?;
    }
    db.db
        .execute("UPDATE versions SET hash='changed' WHERE task=?", [key])?;
    read(json!([]))?;
    db.db.execute(
        "UPDATE versions SET hash=? WHERE task=?",
        [origin["artifact"].as_str().unwrap(), key],
    )?;
    read(json!([original]))?;

    // A manual edit can pass using identical bytes. It is never a rule origin.
    let replacement: String = origin["patch"]
        .as_str()
        .unwrap()
        .lines()
        .skip(3)
        .filter_map(|s| s.strip_prefix(['+', ' ']))
        .map(|s| format!("{s}\n"))
        .collect();
    let manual = ask(
        dir,
        json!({"op":"branch","id":origin["id"],"digest":origin["base"],
        "replacement":replacement,"view":{"focus":origin["id"]}}),
    )?;
    let (manual, _) = run(dir, &manual["tasks"][0], "review")?;
    assert_eq!(manual["artifact"], origin["artifact"]);
    read(json!([original]))?;
    let (newer, new_fact) = run(dir, &draft(dir, complete(TEST))?, "review")?;
    let second = item(&newer, "Report Q2", 6);
    read(json!([second]))?;
    let alternate = format!("{CHOICE}assert.equal(documentName('A_B.txt'), 'A_B')\n");
    let mut tree = complete(&alternate);
    tree["tree"] = json!(true);
    let (other, other_fact) = run(dir, &draft(dir, tree)?, "review")?;
    let keep = item(&other, "Report_Q2", 7);
    read(json!([second, keep]))?;
    for (retire, expected) in [
        (new_fact, json!([original, keep])),
        (fact, json!([keep])),
        (other_fact, json!([])),
    ] {
        ask(dir, json!({"op":"forget","id":retire}))?;
        read(expected)?;
    }
    let end = list()?;
    let rows = end["tasks"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows.iter().find(|r| r["id"] == task["id"]).unwrap(), &task);
    db.db.execute(
        "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',1) WHERE task=?",
        [task["id"].as_str().unwrap()],
    )?;
    assert!(ipc(dir, &q).is_err());
    Ok(())
}
