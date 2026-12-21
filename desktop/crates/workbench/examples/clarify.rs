//! Replay the same public answers in an isolated store on either revision.
//! Each run is a separate approved input. A question cannot publish a patch.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};
use std::process::Command;

fn main() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = include_str!("../../../examples/repair/labels/labels.ts");
    let mut test = include_str!("../../../examples/repair/labels/choices.test.ts").to_owned();
    let answers = [
        ("empty", r#"assert.deepEqual(uniqueLabels([""]), [])"#),
        ("trim", r#"assert.deepEqual(uniqueLabels([" A "]), ["A"])"#),
        (
            "nfc",
            r#"assert.deepEqual(uniqueLabels(["é","e\u0301"]), ["é"])"#,
        ),
    ];
    let mut history = vec![];
    let mut used = 0;
    let mut prior_ids = vec![];
    let final_task = loop {
        let req = json!({"op":"create","view":{},"no_model":true,"goal":"Keep the first spelling of each label","locale":"en",
            "input":{"source":source,"test":test,"target":"labels.ts","test_name":"choices.test.ts"}});
        let d = ipc(root.path(), &req)?;
        assert_eq!(d["ok"], true);
        let grant = &d["tasks"][0];
        assert_eq!(grant["state"], "draft");
        assert!(!prior_ids.contains(&grant["id"]));
        prior_ids.push(grant["id"].clone());
        let response = ipc(
            root.path(),
            &json!({"op":"run","id":grant["id"],"digest":grant["base"],"view":{"focus":grant["id"]}}),
        )?;
        let t = &response["tasks"][0];
        assert_eq!(response["ok"], true);
        assert_eq!(t["id"], grant["id"]);
        assert_eq!(t["base"], grant["base"]);
        assert_eq!(t["checks"][0]["passed"], false);
        assert!(
            t["export_path"].is_null() && t["usage"]["input"] == 0 && t["usage"]["output"] == 0
        );
        let q = &t["question"];
        history.push(
            json!({"base":t["base"],"test":hash(&test),"state":t["state"],"usage":t["usage"],
            "probe":q["probe"],"extra":q["extra"],"checks":t["checks"]}),
        );
        if used == answers.len() {
            assert_eq!(t["state"], "review");
            assert_eq!(t["checks"][1]["passed"], true);
            assert_eq!(response["memory"].as_array().unwrap().len(), 1);
            break t.clone();
        }
        assert_eq!(t["state"], "failed", "{t}");
        assert!(
            response["memory"] == json!([])
                && t["patch"] == ""
                && t["checks"].as_array().unwrap().len() == 1
        );
        assert_eq!(q["rules"], 1 << (answers.len() - used));
        for axis in std::iter::once(&q["probe"]).chain(q["extra"].as_array().into_iter().flatten())
        {
            let (expected, line) = answers[used];
            assert_eq!(axis, expected);
            test += line;
            test.push('\n');
            used += 1;
        }
    };
    let patch = final_task["patch"].as_str().unwrap();
    assert_eq!(hash(patch), final_task["artifact"]);
    let tmp = tempfile::tempdir()?;
    let path = tmp.path().join("labels.ts");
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
    let digest:String=Store::open(root.path())?.db.query_row(
        "SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND json_extract(body,'$.passed')=1",
        [final_task["id"].as_str().unwrap()],|r|r.get(0))?;
    assert_eq!(hash(&candidate), digest);
    apply(&["--reverse"])?;
    assert_eq!(std::fs::read_to_string(path)?, source);
    let check = r#"import { uniqueLabels as f } from './labels.ts'
console.log(JSON.stringify([f(['', '  ', 'Z', 'z']),f(['Cafe\u0301', ' Café ', 'CAFÉ']),f(['א', ' א', 'ב']), f(Object.freeze(['Green', ' green', 'blue']))]))"#;
    let (actual, metrics) =
        broker::guest(&json!({"labels.ts":candidate,"check.ts":check}), &|| true)?;
    assert!(metrics["error"].is_null());
    assert_eq!(
        actual,
        json!([["Z"], ["Cafe\u{301}"], ["א", "ב"], ["Green", "blue"]])
    );
    let total = |key: &str| {
        history
            .iter()
            .map(|row: &Value| row["usage"][key].as_u64().unwrap())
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
