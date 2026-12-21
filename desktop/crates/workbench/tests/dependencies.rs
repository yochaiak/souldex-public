//! Local development fixtures only. No production database or host JS execution.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const LEGACY: &str =
    r#"{"target":"price.ts","source":"target","test_name":"price.test.ts","test":"spec"}"#;
fn request() -> Value {
    json!({"op":"create","goal":"repair","input":serde_json::from_str::<Value>(LEGACY).unwrap()})
}
fn files() -> Value {
    json!([
        {"name":"rates.ts","text":"import { BASE } from './cost.mjs'\nexport const RATE = BASE + 1\n"},
        {"name":"cost.mjs","text":"export const BASE = 5\r\n"},
    ])
}
fn create(dir: &Path, q: &Value) -> Result<Value> {
    let reply = ipc(dir, q)?;
    assert_eq!(reply["ok"], true, "{}", reply["error"]);
    Ok(reply["tasks"][0].clone())
}
fn read_input(store: &Store, t: &Value) -> Result<String> {
    Ok(store.db.query_row(
        "SELECT body FROM inputs WHERE task=?",
        [t["id"].as_str().unwrap()],
        |r| r.get(0),
    )?)
}

#[test]
fn old_and_empty_attachment_lists_preserve_the_original_encoding() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    let expected = hash(format!(r#"["local-files-v1","repair",{LEGACY}]"#));
    for _ in 0..2 {
        let t = create(tmp.path(), &q)?;
        assert_eq!(t["base"], expected);
        assert!(t.get("dependencies").is_none());
        let store = Store::open(tmp.path())?;
        assert_eq!(read_input(&store, &t)?, LEGACY);
        assert!(store
            .load(t["id"].as_str().unwrap())?
            .dependencies
            .is_empty());
        q["input"]["dependencies"] = json!([]);
    }
    Ok(())
}

#[test]
fn order_is_canonical_and_names_and_bytes_are_bound_but_contents_stay_private() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["dependencies"] = files();
    let first = create(tmp.path(), &q)?;
    assert_eq!(first["dependencies"], json!(["cost.mjs", "rates.ts"]));
    q["input"]["dependencies"].as_array_mut().unwrap().reverse();
    let second = create(tmp.path(), &q)?;
    assert_eq!(first["base"], second["base"]);
    let store = Store::open(tmp.path())?;
    assert_eq!(read_input(&store, &first)?, read_input(&store, &second)?);
    for (key, value) in [
        ("name", "alternate.mjs"),
        ("text", "export const BASE = 5\n"),
    ] {
        let mut changed = q.clone();
        changed["input"]["dependencies"][0][key] = json!(value);
        let task = create(tmp.path(), &changed)?;
        assert_ne!(first["base"], task["base"]);
    }
    let listed = ipc(tmp.path(), &json!({"op":"list"}))?.to_string();
    assert!(!listed.contains("export const BASE"));
    assert!(!listed.contains("export const RATE"));
    Ok(())
}

#[test]
fn invalid_or_oversized_dependencies_leave_no_partial_drafts() -> Result<()> {
    let tmp = tempdir()?;
    let file = |name: &str, text: &str| json!({"name":name,"text":text});
    let mut invalid = vec![
        Value::Null,
        json!({}),
        json!([{"name":"new.js","text":true}]),
        json!([{"name":"new.js","text":"ok","path":"x"}]),
        json!([
            file("A.ts", "ok"),
            file("B.ts", "ok"),
            file("a.ts", "other")
        ]),
        json!([file("a.ts", "ok"), file("a.ts", "ok")]),
        json!([file("too-big.js", &("א".repeat(24 * 1024) + "a"))]),
        json!([
            file("a.js", &"a".repeat(48 * 1024)),
            file("b.ts", &"b".repeat(48 * 1024)),
            file("c.mjs", &"c".repeat(48 * 1024)),
            file("d.mts", &"d".repeat(16 * 1024 + 1))
        ]),
        Value::Array(
            (0..13)
                .map(|i| file(&format!("helper{i}.ts"), "text"))
                .collect(),
        ),
    ];
    for name in [
        "price.ts",
        "Price.ts",
        "PRICE.test.ts",
        "Check.ts",
        "../x.ts",
        "a/b.js",
        "x..js",
        "bad name.ts",
        "node_modules.js",
        "inputs.json",
    ] {
        invalid.push(json!([file(name, "ok")]));
    }
    for text in ["", "  \n", "x\0y", "x\r\ny\n", "x\ry"] {
        invalid.push(json!([file("data.ts", text)]));
    }
    let mut q = request();
    for (i, input) in invalid.into_iter().enumerate() {
        q["input"]["dependencies"] = input;
        let reply = ipc(tmp.path(), &q)?;
        assert_eq!(reply["ok"], false, "invalid dependency case {i}");
        assert_eq!(reply["tasks"], json!([]));
    }
    let store = Store::open(tmp.path())?;
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM inputs", [], |r| r.get::<_, usize>(0))?,
        0
    );
    let mut exact = vec![
        file("a.ts", &"א".repeat(24 * 1024)),
        file("b.js", &"x".repeat(48 * 1024)),
        file("c.mts", &"x".repeat(48 * 1024)),
    ];
    exact.push(file("d.mjs", &"x".repeat(16 * 1024 - 8)));
    exact.extend((0..8).map(|i| file(&format!("helper{i}.ts"), "x")));
    q["input"]["dependencies"] = Value::Array(exact);
    assert_eq!(
        create(tmp.path(), &q)?["dependencies"]
            .as_array()
            .unwrap()
            .len(),
        12
    );
    Ok(())
}

#[test]
fn changed_dependency_body_or_summary_blocks_approval_before_execution() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["dependencies"] = files();
    let t = create(tmp.path(), &q)?;
    let store = Store::open(tmp.path())?;
    let id = t["id"].as_str().unwrap();
    let run = json!({"op":"run","id":id,"digest":t["base"]});
    let original = read_input(&store, &t)?;
    let mut modified: Value = serde_json::from_str(&original)?;
    modified["dependencies"][0]["text"] = json!("export const BASE = 4\n");
    store
        .db
        .execute("UPDATE inputs SET body=?", [modified.to_string()])?;
    assert_eq!(ipc(tmp.path(), &run)?["ok"], false);
    store.db.execute("UPDATE inputs SET body=?", [original])?;
    let mut task = store.load(id)?;
    task.dependencies.remove(0);
    let body = serde_json::to_string(&task)?;
    store.db.execute(
        "UPDATE tasks SET body=?,digest=?",
        params![body, hash(&body)],
    )?;
    assert_eq!(ipc(tmp.path(), &run)?["ok"], false);
    assert_eq!(store.load(id)?.attempt, 0);
    assert_eq!(
        store
            .db
            .query_row("SELECT count(*) FROM receipts", [], |r| r
                .get::<_, usize>(0))?,
        0
    );
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest"]
fn nested_sibling_imports_survive_both_checks_without_model_or_helper_changes() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["source"]=json!("import { RATE } from './rates.ts'\nexport function shipping(subtotal: number) {\n  if (subtotal > 50) return 0\n  return RATE\n}\n");
    q["input"]["test"]=json!("import assert from 'node:assert/strict'\nimport { shipping } from './price.ts'\nimport { BASE } from './cost.mjs'\nassert.equal(shipping(49), BASE + 1)\nassert.equal(shipping(50), 0)\nassert.equal(shipping(51), 0)\n");
    q["input"]["dependencies"] = files();
    let t = create(tmp.path(), &q)?;
    let store = Store::open(tmp.path())?;
    let original = read_input(&store, &t)?;
    let reply = ipc(
        tmp.path(),
        &json!({"op":"run","id":t["id"],"digest":t["base"]}),
    )?;
    let run = &reply["tasks"][0];
    assert_eq!(run["state"], "review", "{}", run["events"]);
    assert_eq!(run["usage"]["input"], 0);
    assert_eq!(run["usage"]["output"], 0);
    assert_eq!(run["checks"][0]["passed"], false);
    assert_eq!(run["checks"][1]["passed"], true);
    let patch = run["patch"].as_str().unwrap();
    assert!(patch.starts_with("--- a/price.ts\n+++ b/price.ts\n"));
    assert!(patch.contains("+  if (subtotal >= 50) return 0"));
    assert_eq!(read_input(&store, &t)?, original);
    assert_eq!(reply["memory"][0]["task_id"], t["id"]);
    Ok(())
}
