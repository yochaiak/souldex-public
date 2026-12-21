use super::*;

pub(super) fn request(t: &Value) -> Value {
    json!({"op":"revise_list","id":t["id"],"digest":t["base"],"state":t["state"],
        "attempt":t["attempt"],"view":{"focus":t["id"]}})
}

fn linked(root: &Path, parent: &Value, input: &Value, workspace: &str) -> Result<Value> {
    let link = json!({"id":parent["id"],"digest":parent["base"],
        "state":parent["state"],"attempt":parent["attempt"]});
    let saved = route(
        root,
        &json!({"op":"create","workspace":workspace,
        "goal":"Keep first spellings","locale":"en","no_model":true,"view":{},
        "revision":link,"input":input}),
    )?;
    let draft = &saved["tasks"][0];
    assert_eq!(draft["revision"], link);
    assert_eq!(draft["state"], "draft");
    assert_eq!(draft["checks"], json!([]));
    assert_ne!(draft["id"], parent["id"]);
    assert_ne!(draft["base"], parent["base"]);
    let t = run(root, draft, workspace)?;
    assert_eq!(t["state"], "review");
    assert!(t.get("revise_list").is_none());
    assert_eq!(t["checks"][0]["passed"], false);
    assert_eq!(
        t["checks"].as_array().unwrap().last().unwrap()["passed"],
        true
    );
    Ok(t)
}

fn answered(input: &Value, literal: &str) -> Value {
    let mut next = input.clone();
    let test = input["test"].as_str().unwrap();
    next["test"] = json!(format!("{test}assert.deepEqual(uniqueLabels([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), {literal})\r\n"));
    next
}

#[test]
#[ignore = "offline guest, no model"]
fn revise_list_rechecks_linked_answers_twice_with_live_proof_and_no_parent_read() -> Result<()> {
    let tmp = private_tempdir()?;
    let root = tmp.path();
    let named = add(root, "Separate")?;
    let mut input = json!({"target":"labels.ts","source":SOURCE,"test_name":"choices.test.ts",
        "test":TEST.replace('\n',"\r\n")});
    let draft = create(root, &input, LOCAL)?;
    let mut previous = run(root, &draft, LOCAL)?;
    assert_eq!(previous["state"], "failed");
    let mut old = Vec::new();
    for (code, result) in [
        (15, r#"["A","B","é"]"#),
        (8, r#"[""," A ","B","é","e\u0301"]"#),
        (10, r#"[" A ","B","é","e\u0301"]"#),
    ] {
        let child = linked(root, &previous, &answered(&input, result), LOCAL)?;
        let q = request(&child);
        let poll = || route(root, &json!({"op":"list","view":{"focus":child["id"]}}));
        let before = poll()?;
        let expected = json!({"ok":true,"workspace":LOCAL,"revise_list":{
            "id":child["id"],"digest":child["base"],"state":"review","attempt":1,"line":7,
            "previous":code,"codes":[8,9,10,11,12,13,14,15]}});
        assert_eq!(route(root, &q)?, expected);
        assert_eq!(poll()?, before);
        old.push((q, expected));
        previous = child;
    }
    let (q, expected) = old.last().unwrap();
    let id = previous["id"].as_str().unwrap();
    for (key, value) in [
        ("workspace", json!(named)),
        ("state", json!("complete")),
        ("attempt", json!(2)),
        ("digest", draft["base"].clone()),
        ("codes", json!([15])),
        ("view", json!({"focus":draft["id"]})),
        ("view", json!({"focus":id,"query":""})),
        ("no_model", json!(true)),
        ("previous", json!(10)),
    ] {
        let mut bad = q.clone();
        bad[key] = value;
        assert!(route(root, &bad).is_err(), "{key}");
    }
    let db = souldex_workbench::Store::open(root)?.db;
    for stage in ["baseline", "candidate"] {
        let original: String = db.query_row(
            "SELECT body FROM receipts WHERE task=? AND json_extract(body,'$.stage')=?",
            [id, stage],
            |r| r.get(0),
        )?;
        db.execute("UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',0) WHERE task=? AND json_extract(body,'$.stage')=?", [id,stage])?;
        assert!(route(root, q).is_err());
        db.execute(
            "UPDATE receipts SET body=? WHERE task=? AND json_extract(body,'$.stage')=?",
            (&original, id, stage),
        )?;
    }
    db.execute(
        "INSERT INTO versions SELECT task,attempt,999,hash,patch FROM versions WHERE task=?",
        [id],
    )?;
    assert!(route(root, q).is_err());
    db.execute("DELETE FROM versions WHERE task=? AND seq=999", [id])?;
    db.execute("UPDATE versions SET patch='' WHERE task=?", [id])?;
    assert!(route(root, q).is_err());
    db.execute(
        "UPDATE versions SET patch=? WHERE task=?",
        (previous["patch"].as_str().unwrap(), id),
    )?;
    // A linked task's evidence is independent even if an older row is damaged.
    let parent = old[1].0["id"].as_str().unwrap();
    let digest: String = db.query_row("SELECT digest FROM tasks WHERE id=?", [parent], |r| {
        r.get(0)
    })?;
    db.execute("UPDATE tasks SET digest='' WHERE id=?", [parent])?;
    assert_eq!(route(root, q)?, *expected);
    db.execute("UPDATE tasks SET digest=? WHERE id=?", (digest, parent))?;
    for (r, original) in &old {
        assert_eq!(route(root, r)?, *original);
    }

    let exported = route(
        root,
        &json!({"op":"export","id":id,"digest":previous["artifact"]}),
    )?;
    assert_eq!(exported["tasks"][0]["state"], "complete");
    assert!(route(root, q).is_err());
    let complete = request(&exported["tasks"][0]);
    assert_eq!(route(root, &complete)?["revise_list"]["previous"], 10);
    let proof = &exported["memory"][0];
    assert_eq!(proof["task_id"], id);
    route(root, &json!({"op":"forget","id":proof["id"]}))?;
    assert!(route(root, &complete).is_err());
    assert_eq!(route(root, &old[1].0)?, old[1].1);

    // The retained check narrows the choices even for a named project.
    input["tree"] = json!(true);
    input["regression"] = json!({"name":"retain.ts","text":"import assert from 'node:assert/strict'\nimport {uniqueLabels} from './labels.ts'\nassert.deepEqual(uniqueLabels(['']), [])\n"});
    let base = create(root, &input, &named)?;
    let child = linked(root, &base, &answered(&input, r#"["A","B","é"]"#), &named)?;
    let mut named_read = request(&child);
    assert!(route(root, &named_read).is_err());
    named_read["workspace"] = json!(named);
    assert_eq!(
        route(root, &named_read)?["revise_list"]["codes"],
        json!([10, 11, 14, 15])
    );
    Ok(())
}
