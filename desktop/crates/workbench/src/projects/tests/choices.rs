//! Exercise both workspace routes against disposable guest receipts.
use super::*;
mod revise;

const SOURCE: &str = include_str!("../../../../../examples/repair/labels/labels.ts");
const TEST: &str = include_str!("../../../../../examples/repair/labels/choices.test.ts");

fn create(root: &Path, input: &Value, workspace: &str) -> Result<Value> {
    let reply = route(
        root,
        &json!({"op":"create", "goal":"Keep first spellings", "locale":"en",
        "workspace":workspace, "no_model":true, "input":input, "view":{}}),
    )?;
    let task = &reply["tasks"][0];
    assert_eq!(task["state"], "draft");
    assert_eq!(task["checks"], json!([]));
    Ok(task.clone())
}

fn run(root: &Path, draft: &Value, workspace: &str) -> Result<Value> {
    let reply = route(
        root,
        &json!({"op":"run", "workspace":workspace, "id":draft["id"],
        "digest":draft["base"],"view":{"focus":draft["id"]}}),
    )?;
    assert_eq!(reply["ok"], true, "{}", reply["error"]);
    let task = &reply["tasks"][0];
    assert_eq!(task["id"], draft["id"]);
    assert_eq!(task["usage"]["input"], 0);
    assert_eq!(task["usage"]["output"], 0);
    assert!(task.get("usage_pending").is_none());
    assert!(reply.get("list_choices").is_none() && task.get("list_choices").is_none());
    eprintln!("mixed list {workspace} {} {}", task["state"], task["usage"]);
    Ok(task.clone())
}

fn request(t: &Value) -> Value {
    json!({"op":"list_choices","id":t["id"],"digest":t["base"],"state":"failed",
        "attempt":1,"view":{"focus":t["id"]}})
}

#[test]
#[ignore = "offline guest, no model"]
fn list_choices_are_read_only_and_bound_to_the_current_failed_attempt() -> Result<()> {
    let tmp = private_tempdir()?;
    let root = tmp.path();
    let named = add(root, "Labels")?;
    let test = TEST.trim_end().replace('\n', "\r\n");
    let mut input = json!({"target":"labels.ts","test_name":"choices.test.ts",
        "source":SOURCE,"test":test});
    let draft = create(root, &input, LOCAL)?;
    let q = request(&draft); // The current attempt must actually have failed.
    assert!(route(root, &q).is_err());
    let failed = run(root, &draft, LOCAL)?;
    assert_eq!(failed["question"]["rules"], 8);
    let id = failed["id"].as_str().unwrap();
    let inspect = || route(root, &json!({"op":"list","view":{"focus":id}}));
    let before = inspect()?;
    assert_eq!(before["memory"], json!([]));
    let choices = route(root, &q)?;
    assert_eq!(
        choices,
        json!({"ok":true,"workspace":"local","list_choices":{
        "id":id,"digest":failed["base"],"state":"failed","attempt":1,
        "probes":["empty","trim","nfc"],"codes":[8,9,10,11,12,13,14,15]}})
    );
    assert_eq!(inspect()?, before);
    let mut unfocused = q.clone();
    unfocused.as_object_mut().unwrap().remove("view");
    assert!(route(root, &unfocused).is_err());
    for (key, value) in [
        ("workspace", json!(named)),
        ("op", json!("list_hint")),
        ("attempt", json!(2)),
        ("state", json!("review")),
        ("digest", json!("0".repeat(64))),
        ("codes", json!([15])),
        ("view", json!({"focus":id,"query":""})),
        ("view", json!({"focus":""})),
        ("no_model", json!(true)),
    ] {
        let mut bad = q.clone();
        bad[key] = value;
        assert!(route(root, &bad).is_err(), "{key}");
    }
    let db = souldex_workbench::Store::open(root)?.db;
    let original: String =
        db.query_row("SELECT body FROM receipts WHERE task=?", [id], |r| r.get(0))?;
    db.execute(
        "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',0) WHERE task=?",
        [id],
    )?;
    assert!(route(root, &q).is_err());
    db.execute("UPDATE receipts SET body=? WHERE task=?", (&original, id))?;
    assert_eq!(route(root, &q)?, choices);

    // The default workspace read cannot depend on any other task.
    input["test"] = json!(format!("{test}\r\nassert.deepEqual(uniqueLabels([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), [\"A\",\"B\",\"é\"])\r\n"));
    let next = create(root, &input, LOCAL)?;
    assert_ne!(next["base"], failed["base"]);
    let other = next["id"].as_str().unwrap();
    let digest: String =
        db.query_row("SELECT digest FROM tasks WHERE id=?", [other], |r| r.get(0))?;
    db.execute("UPDATE tasks SET digest='' WHERE id=?", [other])?;
    assert_eq!(route(root, &q)?, choices);
    db.execute("UPDATE tasks SET digest=? WHERE id=?", (digest, other))?;
    let passed = run(root, &next, LOCAL)?;
    assert_eq!(passed["state"], "review");
    assert_eq!(passed["checks"][0]["passed"], false);
    assert_eq!(passed["checks"][1]["passed"], true);
    assert!(passed["patch"]
        .as_str()
        .unwrap()
        .contains(".normalize('NFC').toLowerCase()"));
    assert!(route(root, &request(&passed)).is_err());
    assert!(route(root, &revise::request(&passed)).is_err()); // No revision link.
    assert_eq!(inspect()?["tasks"][1], failed);
    assert_eq!(route(root, &q)?, choices);
    route(
        root,
        &json!({"op":"cancel","id":id,"digest":failed["base"]}),
    )?;
    assert!(route(root, &q).is_err());

    // A passing read-only regression in a named project requires skipping empties.
    input["test"] = json!(test);
    input["tree"] = json!(true);
    input["regression"] = json!({"name":"retain.ts","text":"import assert from 'node:assert/strict'\nimport {uniqueLabels} from './labels.ts'\nassert.deepEqual(uniqueLabels(['']), [])\n"});
    let guarded = run(root, &create(root, &input, &named)?, &named)?;
    let mut local = request(&guarded);
    assert!(route(root, &local).is_err());
    local["workspace"] = json!(named);
    assert_eq!(
        route(root, &local)?,
        json!({"ok":true,"workspace":named,"list_choices":{
        "id":guarded["id"],"digest":guarded["base"],"state":"failed","attempt":1,
        "probes":["trim","nfc"], "codes":[10,11,14,15]}})
    );
    Ok(())
}
