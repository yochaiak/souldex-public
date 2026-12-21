//! Replay a fixed pair of public tariff answers in a disposable store.
//! For a standalone rustc build, pass the linked revision as the sole argument.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};
use std::process::Command;

fn main() -> Result<()> {
    let version = std::env::args().nth(1);
    let grouped = match version.as_deref().or(option_env!("CARGO_PKG_VERSION")) {
        Some("0.2.18") => false,
        Some("0.2.19") => true,
        _ => anyhow::bail!("Expected revision 0.2.18 or 0.2.19"),
    };
    let root = tempfile::tempdir()?;
    let source = include_str!("../../../examples/repair/tariff/tariff.ts");
    let original = include_str!("../../../examples/repair/tariff/tariff.test.ts");
    let answers = [
        "assert.equal(quote(1, 0, 0), 10)\n",
        "assert.equal(quote(0, 1, 0), 3)\n",
    ];
    let probes = [[1, 0, 0], [0, 1, 0]];
    let mut history: Vec<Value> = vec![];
    let mut used = 0;
    let mut prior_ids = vec![];
    let final_task = loop {
        let test = format!("{original}{}", answers[..used].concat());
        let req = json!({"op":"create","view":{},"no_model":true,"locale":"en",
            "goal":"Compute postage for boxes, letters and tubes",
            "input":{"source":source,"test":test,"target":"tariff.ts","test_name":"tariff.test.ts"}});
        let d = ipc(root.path(), &req)?;
        assert_eq!(d["ok"], true);
        let grant = &d["tasks"][0];
        assert_eq!(grant["state"], "draft");
        assert_eq!(grant["attempt"], 0);
        assert_eq!(grant["no_model"], true);
        assert!(!prior_ids.contains(&grant["id"]));
        assert!(history.iter().all(|row| row["base"] != grant["base"]));
        prior_ids.push(grant["id"].clone());
        let response = ipc(
            root.path(),
            &json!({"op":"run","id":grant["id"],"digest":grant["base"],"view":{"focus":grant["id"]}}),
        )?;
        assert_eq!(response["ok"], true);
        let t = &response["tasks"][0];
        assert_eq!(t["id"], grant["id"]);
        assert_eq!(t["base"], grant["base"]);
        assert_eq!(t["attempt"], 1);
        assert_eq!(t["checks"][0]["stage"], "baseline");
        assert_eq!(t["checks"][0]["passed"], false);
        assert!(t["export_path"].is_null() && t["no_model"] == true);
        assert!(t.get("model_calls").is_none() && t.get("usage_pending").is_none());
        assert!(t["usage"]["input"] == 0 && t["usage"]["output"] == 0);
        let q = &t["question"];
        history.push(
            json!({"base":t["base"],"test":hash(&test),"state":t["state"],"usage":t["usage"],
            "probe":q["args"],"extra":q["more"],"checks":t["checks"]}),
        );
        if used == answers.len() {
            assert_eq!(t["state"], "review");
            assert!(q.is_null());
            assert_eq!(t["checks"].as_array().unwrap().len(), 2);
            assert_eq!(t["checks"][1]["stage"], "candidate");
            assert_eq!(t["checks"][1]["passed"], true);
            assert_eq!(response["memory"].as_array().unwrap().len(), 1);
            assert_eq!(response["memory"][0]["task_id"], t["id"]);
            assert_eq!(response["memory"][0]["artifact"], t["artifact"]);
            break t.clone();
        }
        assert_eq!(t["state"], "failed", "{t}");
        assert_eq!(response["memory"], json!([]));
        assert!(t["patch"] == "" && t["artifact"] == "");
        assert_eq!(t["checks"].as_array().unwrap().len(), 1);
        let mut expected = json!({"function":"tariff","callee":"quote","assertion":"assert.equal",
            "parameters":["boxes","letters","tubes"],"args":probes[used],"primary_line":5,
            "rank":1+used,"unknowns":3,"examples":4+used});
        if grouped {
            expected["more"] = json!([probes[1]]);
        }
        assert_eq!(q, &expected);
        used += if grouped { 2 } else { 1 };
    };
    let patch = final_task["patch"].as_str().unwrap();
    assert_eq!(hash(patch), final_task["artifact"]);
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("tariff.ts");
    std::fs::write(&path, source)?;
    std::fs::write(tmp.path().join("review.diff"), patch)?;
    let apply = |flags: &[&str]| -> Result<()> {
        assert!(Command::new("git")
            .current_dir(tmp.path())
            .arg("apply")
            .args(flags)
            .arg("review.diff")
            .status()?
            .success());
        Ok(())
    };
    apply(&[])?;
    let candidate = std::fs::read_to_string(&path)?;
    let digest: String = Store::open(root.path())?.db.query_row(
        "SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.patch')=?",
        ["id", "base", "artifact"].map(|key| final_task[key].as_str().unwrap()),
        |r| r.get(0),
    )?;
    assert_eq!(hash(&candidate), digest);
    apply(&["--reverse"])?;
    assert_eq!(std::fs::read_to_string(path)?, source);
    let check = r#"import { tariff as f } from './tariff.ts'
console.log(JSON.stringify([f(0,0,1),f(4,2,0),f(0,3,5),f(2,7,3)]))"#;
    let (actual, metrics) =
        broker::guest(&json!({"tariff.ts":candidate,"check.ts":check}), &|| true)?;
    assert!(metrics["error"].is_null());
    assert_eq!(actual, json!([7, 46, 44, 62]));
    let total = |key: &str| {
        history
            .iter()
            .map(|row| row["usage"][key].as_u64().unwrap())
            .sum::<u64>()
    };
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "runs":history.len(),"elapsed_ms":total("elapsed_ms"),"cpu_ms":total("cpu_ms"),
            "peak_bytes":history.iter().map(|row|row["usage"]["peak_bytes"].as_u64().unwrap()).max(),
            "history":history,"patch":hash(patch),"candidate":digest,"extra_checks":4,"extra_guest":metrics
        }))?
    );
    Ok(())
}
