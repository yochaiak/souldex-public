//! Public development tasks only, run in throwaway workspaces.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};
use std::path::Path;

const MODULE: &str = include_str!("../../../examples/repair/postage/postage.ts");
const TEST: &str = include_str!("../../../examples/repair/postage/postage.test.ts");

fn postage() -> Value {
    json!({"target":"postage.ts","source":MODULE,"test_name":"postage.test.ts","test":TEST})
}

fn ask(root: &Path, request: Value) -> Result<Value> {
    let r = ipc(root, &request)?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    Ok(r)
}

fn run(root: &Path, input: Value) -> Result<Value> {
    let draft = ask(
        root,
        json!({"op":"create","view":{},"locale":"en","no_model":true,
        "goal":"Correct the postage calculation","input":input}),
    )?;
    let t = &draft["tasks"][0];
    assert_eq!(t["state"], "draft");
    assert_eq!(t["attempt"], 0);
    assert!(t.get("question").is_none());
    let out = ask(
        root,
        json!({"op":"run","id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}}),
    )?;
    let result = &out["tasks"][0];
    assert_eq!(result["base"], t["base"]);
    assert_eq!(result["id"], t["id"]);
    assert_eq!(result["attempt"], 1);
    assert_eq!(result["usage"]["input"], 0);
    assert_eq!(result["usage"]["output"], 0);
    assert!(result["export_path"].is_null());
    eprintln!(
        "Postage {} {} {}",
        result["state"], result["usage"], result["question"]
    );
    Ok(out)
}

#[test]
#[ignore = "offline guest"]
fn one_independent_answer_recovers_a_repair_and_a_redundant_one_does_not() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let initial = run(root, postage())?;
    let t = &initial["tasks"][0];
    assert_eq!(initial["memory"], json!([]));
    assert_eq!(t["state"], "failed");
    assert_eq!(t["patch"], "");
    assert_eq!(t["checks"].as_array().unwrap().len(), 1);
    assert_eq!(
        t["question"],
        json!({"function":"postage","callee":"price","args":[1,0],
        "parameters":["boxes","letters"],"rank":1,"unknowns":2,"examples":4,
        "primary_line":5,"assertion":"assert.equal"})
    );
    let id = t["id"].as_str().unwrap();
    let question = &t["question"];
    let original = || {
        ask(
            root,
            json!({"op":"snapshot","id":id,"digest":t["base"],"view":{"focus":id}}),
        )
    };
    let mut control = postage();
    control["test"] = json!(format!("{TEST}assert.equal(price(4, 4), 52)\n"));
    let repeated = run(root, control)?;
    let red = &repeated["tasks"][0];
    assert_eq!(red["state"], "failed");
    assert_eq!(red["question"]["args"], question["args"]);
    assert_eq!(red["question"]["examples"], 5);
    assert!(repeated["tasks"][1].get("question").is_none());
    assert_eq!(repeated["memory"], json!([]));

    // User supplies a price. The engine supplied only an input and symbols.
    let mut revised = original()?["saved_input"]["input"].take();
    assert_eq!(revised, postage());
    revised["test"] = json!(format!("{TEST}assert.equal(price(1, 0), 10)\n"));
    let solved = run(root, revised)?;
    let green = &solved["tasks"][0];
    assert_eq!(green["state"], "review", "{}", green["events"]);
    assert_ne!(green["id"], id);
    assert_ne!(green["base"], t["base"]);
    assert!(green.get("question").is_none());
    assert_eq!(green["checks"][0]["passed"], false);
    assert_eq!(green["checks"][1]["passed"], true);
    assert_eq!(solved["memory"].as_array().unwrap().len(), 1);
    assert_eq!(solved["memory"][0]["task_id"], green["id"]);
    assert_eq!(original()?["saved_input"]["input"], postage());
    let patch = green["patch"].as_str().unwrap();
    assert_eq!(hash(patch), green["artifact"]);
    let mut lines = patch.lines().skip(3);
    let before = lines.find_map(|s| s.strip_prefix('-')).unwrap();
    let after = lines.next().unwrap().strip_prefix('+').unwrap();
    assert!(lines.all(|s| s.starts_with(' ')));
    assert_eq!(MODULE.matches(before).count(), 1);
    let staged = MODULE.replacen(before, after, 1);
    let store = Store::open(root)?;
    let source:String=store.db.query_row(
        "SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND json_extract(body,'$.stage')='candidate'",
        [green["id"].as_str().unwrap()],|r|r.get(0))?;
    assert_eq!(hash(&staged), source);
    let jobs = json!({"postage.ts":staged,"check.ts":"import {postage} from './postage.ts'\nconsole.log(JSON.stringify([postage(0,1),postage(2,5),postage(7,0),postage(8,3)]))"});
    let (extra, meta) = broker::guest(&jobs, &|| true)?;
    eprintln!("Independent public points {extra} {meta}");
    assert!(meta["error"].is_null());
    assert_eq!(extra, json!([3, 35, 70, 89]));

    // A forged observation, even a change to metrics missing from the
    // display text, invalidates a flat question. Other tasks remain readable.
    let focus = || {
        ask(
            root,
            json!({"op":"list","view":{"focus":id,"events_before":1}}),
        )
    };
    assert_eq!(focus()?["tasks"][2]["question"], *question);
    let raw: String = store
        .db
        .query_row("SELECT body FROM receipts WHERE task=?", [id], |r| r.get(0))?;
    store.db.execute(
        "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',1) WHERE task=?",
        [id],
    )?;
    let altered = focus()?;
    assert!(altered["tasks"][2].get("question").is_none());
    assert!(altered["tasks"][2]["checks"][0].get("diagnostic").is_none());
    store
        .db
        .execute("UPDATE receipts SET body=? WHERE task=?", (&raw, id))?;
    assert_eq!(focus()?["tasks"][2]["question"], *question);
    let cancelled = ask(
        root,
        json!({"op":"cancel","id":id,"digest":t["base"],"view":{"focus":id}}),
    )?;
    assert!(cancelled["tasks"][2].get("question").is_none());
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn independent_guard_stays_intact_through_a_new_answer() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut body = postage();
    body["tree"] = json!(true);
    // The baseline and proposed prices agree on the only retained input.
    body["regression"] = json!({"name":"prices.test.ts","text":"import {postage} from './postage.ts'\nimport {strictEqual as eq} from 'node:assert'\neq(postage(0, 0), 0)\n"});
    let initial = run(tmp.path(), body.clone())?;
    let t = &initial["tasks"][0];
    assert_eq!(t["question"]["args"], json!([1, 0]));
    assert_eq!(t["checks"][1]["passed"], true);
    assert_eq!(t["checks"].as_array().unwrap().len(), 2);
    let input = ask(
        tmp.path(),
        json!({"op":"snapshot","id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}}),
    )?;
    assert_eq!(input["saved_input"]["input"], body);
    assert_eq!(initial["memory"], json!([]));
    // Another valid rate split on the same original examples. A different
    // user-supplied answer must change the resulting edit.
    body["test"] = json!(format!("{TEST}assert.equal(price(1, 0), 9)\n"));
    let revised = run(tmp.path(), body)?;
    let next = &revised["tasks"][0];
    assert_eq!(next["state"], "review", "{}", next["events"]);
    assert_eq!(next["checks"].as_array().unwrap().len(), 4);
    for index in [1, 3] {
        assert_eq!(next["checks"][index]["test_name"], "prices.test.ts");
        assert_eq!(next["checks"][index]["passed"], true);
    }
    assert!(next["patch"]
        .as_str()
        .unwrap()
        .contains("boxes * 9 + letters * 4"));
    assert_eq!(revised["memory"][0]["task_id"], next["id"]);
    Ok(())
}

#[test]
#[ignore = "offline guest, isolated public validation scenario"]
fn extra_primary_observation_is_never_predicted_and_can_veto_a_unique_fit() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let mut input = postage();
    let base="import assert from 'node:assert/strict'\nimport { postage as price } from './postage.ts'\nassert.equal(price(1, 0), 10)\nassert.equal(price(0, 1), 3)\n";
    input["test"] = json!(base);
    let first = run(root, input.clone())?;
    let task = &first["tasks"][0];
    let id = &task["id"];
    assert_eq!(task["state"], "failed");
    assert_eq!(
        task["question"],
        json!({"function":"postage","assertion":"assert.equal","callee":"price",
        "parameters":["boxes","letters"],"args":[1,1],"rank":2,"unknowns":2,"validation":1,"examples":2,"primary_line":3})
    );
    assert!(task["patch"] == "" && first["memory"] == json!([]));
    let snapshot = || {
        ask(
            root,
            json!({"op":"snapshot","id":id,"digest":task["base"],"view":{"focus":id}}),
        )
    };
    assert_eq!(snapshot()?["saved_input"]["input"], input);
    let mut changed = input.clone();
    changed["test"] = json!(format!("{base}assert.equal(price(1, 1), 14)\n"));
    let rejected = run(root, changed.clone())?;
    let refusal = &rejected["tasks"][0];
    assert_eq!(refusal["state"], "failed");
    assert!(
        refusal["question"].is_null() && refusal["patch"] == "" && rejected["memory"] == json!([])
    );
    assert_eq!(refusal["checks"].as_array().unwrap().len(), 1);
    changed["test"] = json!(format!("{base}assert.equal(price(1, 1), 13)\n"));
    let accepted = run(root, changed)?;
    let review = &accepted["tasks"][0];
    assert_eq!(review["state"], "review");
    assert_ne!(review["base"], refusal["base"]);
    assert_ne!(review["id"], *id);
    assert_eq!(review["checks"][0]["passed"], false);
    assert_eq!(review["checks"][1]["passed"], true);
    assert!(review["patch"]
        .as_str()
        .unwrap()
        .contains("boxes * 10 + letters * 3"));
    assert_eq!(accepted["memory"].as_array().unwrap().len(), 1);
    assert_eq!(accepted["memory"][0]["task_id"], review["id"]);
    assert_eq!(snapshot()?["saved_input"]["input"], input);
    Ok(())
}
