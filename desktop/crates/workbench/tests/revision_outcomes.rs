//! Two real, independently approved, model-free checks in a temporary store.
//! No user project, local model, network request or reference solution.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{ipc, Store};
use std::path::Path;

fn reference(task: &Value) -> Value {
    json!({"id":task["id"],"digest":task["base"],"attempt":task["attempt"],"state":task["state"]})
}

fn create_and_run(dir: &Path, q: &Value) -> Result<Value> {
    let reply = ipc(dir, q)?;
    let draft = &reply["tasks"][0];
    assert_eq!(draft["id"], reply["created_id"]);
    assert_eq!(draft["state"], "draft");
    assert_eq!(draft["no_model"], true);
    let grant = json!({"op":"run","id":draft["id"],"digest":draft["base"],
        "attempt":0,"view":{"focus":draft["id"]}});
    let result = ipc(dir, &grant)?;
    let row = &result["tasks"][0];
    assert_eq!(row["id"], draft["id"]);
    assert_eq!(row["attempt"], 1);
    assert_eq!(row["usage"]["input"], 0);
    assert_eq!(row["usage"]["output"], 0);
    assert!(row["model_calls"].is_null() && row["export_path"].is_null());
    assert!(!result.to_string().contains("guest_receipt_v1"));
    assert!(!result.to_string().contains("outcomes"));
    Ok(row.clone())
}

#[test]
#[ignore = "requires offline ARM64 guest, no model"]
fn changed_test_has_an_independent_result_and_corruption_stays_local() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let test = include_str!("../../../examples/repair/bounds/bounds.test.ts");
    let mut request = json!({"op":"create","goal":"Limit the percentage","no_model":true,"view":{},
        "input":{"target":"bounds.ts","source":include_str!("../../../examples/repair/bounds/bounds.ts"),
                 "test_name":"bounds.test.ts","test":test}});
    let first = create_and_run(dir, &request)?;
    assert_eq!(first["state"], "review");
    request["revision"] = reference(&first);
    // A weaker test accepts the original. There was no edit to the source.
    request["input"]["test"] = json!(
        test.lines()
            .filter(|line| !line.ends_with(", 100)"))
            .collect::<Vec<_>>()
            .join("\n")
            + "\n"
    );
    let second = create_and_run(dir, &request)?;
    assert_eq!(second["state"], "unchanged");
    let mut q = reference(&second);
    q["op"] = json!("revision");
    q["source"] = reference(&first);
    q["view"] = json!({"focus":second["id"]});
    let review = ipc(dir, &q)?["revision_review"].clone();
    assert_eq!(review["files"][0]["changed"], false);
    assert_eq!(review["files"][1]["changed"], true);
    let outcomes = &review["outcomes"];
    assert_eq!(
        outcomes["previous"]["stages"],
        json!([
            {"stage":"baseline","primary":"assertion","passed":false},
            {"stage":"candidate","primary":"pass","passed":true}
        ])
    );
    assert_eq!(
        outcomes["current"]["stages"],
        json!([
            {"stage":"baseline","primary":"pass","passed":true}
        ])
    );
    let s = Store::open(dir)?;
    // A changed counter leaves the old human-readable evidence unchanged.
    assert_eq!(
        s.db.execute(
            "UPDATE receipts SET body=json_set(body,'$.metrics.guest_peak_kib',
        json_extract(body,'$.metrics.guest_peak_kib')+1)
        WHERE task=? AND json_extract(body,'$.stage')='candidate'",
            [first["id"].as_str().unwrap()]
        )?,
        1
    );
    let after = ipc(dir, &q)?["revision_review"].clone();
    assert_eq!(after["outcomes"]["previous"]["status"], "unavailable");
    assert_eq!(after["outcomes"]["current"], outcomes["current"]);
    assert_eq!(after["files"], review["files"]);
    let memory = ipc(dir, &json!({"op":"list","view":{"focus":first["id"]}}))?;
    assert_eq!(memory["memory"][0]["source"], "unverified");
    eprintln!(
        "{}",
        json!({"first":first["usage"],"second":second["usage"],"outcomes":outcomes,
        "counter_mutation":after["outcomes"]["previous"]["status"],"memory":memory["memory"][0]["source"]})
    );
    Ok(())
}
