//! Unscored end-to-end exercise. --local allows inference if local rules
//! cannot solve the task. Only measured calls demonstrate actual model use.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc};

fn main() -> Result<()> {
    let verify = match std::env::args().nth(1).as_deref() {
        Some("--local") => true,
        Some("--rules-only") => false,
        _ => anyhow::bail!("Choose --local or --rules-only"),
    };
    let root = tempfile::tempdir()?;
    let source = include_str!("../../../examples/repair/labels/labels.ts");
    let test = include_str!("../../../examples/repair/labels/labels.test.ts");
    let mut request = json!({"op":"create","goal":"Deduplicate labels by their NFC-normalized lowercase key. Ignore blank entries. Preserve the trimmed first spelling exactly, including its original Unicode form, and keep insertion order.",
        "locale":"en","view":{},"input":{"target":"labels.ts","source":source,"test_name":"labels.test.ts","test":test}});
    if !verify {
        request["no_model"] = json!(true);
    }
    let created = ipc(root.path(), &request)?;
    let t = &created["tasks"][0];
    assert_eq!(t["state"], "draft");
    let result = ipc(
        root.path(),
        &json!({"op":"run","id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}}),
    )?;
    let r = &result["tasks"][0];
    assert_eq!(result["ok"], true);
    assert_eq!(r["attempt"], 1);
    assert_eq!(r["base"], t["base"]);
    assert!(r["export_path"].is_null());
    let checks = r["checks"].as_array().unwrap();
    let baseline = checks
        .first()
        .is_some_and(|c| c["stage"] == "baseline" && c["passed"] == false);
    let mut extra = Value::Null;
    if r["state"] == "review" {
        assert!(baseline);
        if !verify {
            assert_eq!(r["usage"]["input"], 0);
            assert_eq!(r["usage"]["output"], 0);
            assert!(r["model_calls"].is_null());
        }
        assert_eq!(checks.last().unwrap()["passed"], true);
        assert_eq!(r["artifact"], hash(r["patch"].as_str().unwrap()));
        // Apply the staged diff in an isolated directory. No original files
        // are written. Only a fresh guest may execute the edited module.
        let dir = tempfile::tempdir()?;
        std::fs::write(dir.path().join("labels.ts"), source)?;
        std::fs::write(dir.path().join("change.diff"), r["patch"].as_str().unwrap())?;
        let status = std::process::Command::new("git")
            .current_dir(dir.path())
            .args(["apply", "change.diff"])
            .status()?;
        assert!(status.success());
        let updated = std::fs::read_to_string(dir.path().join("labels.ts"))?;
        let s = souldex_workbench::Store::open(root.path())?;
        let recorded:String=s.db.query_row("SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND json_extract(body,'$.passed')=1",
            [r["id"].as_str().unwrap()],|row|row.get(0))?;
        assert_eq!(recorded, hash(&updated));
        let check = r#"import { uniqueLabels as labels } from './labels.ts'
const input = Object.freeze([' Yellow ', ' YELLOW', '', 'red', 'Red ', 'yeLLOW'])
console.log(JSON.stringify([labels(input),labels(['Äpfel', 'a\u0308pfel','äPFEL']), labels([' A  b ', 'a b','A  B']),labels(['אב',' אב ', 'גד','גד'])]))"#;
        let expected = json!([["Yellow", "red"], ["Äpfel"], ["A  b", "a b"], ["אב", "גד"]]);
        let (observed, metrics) =
            broker::guest(&json!({"labels.ts":updated,"check.ts":check}), &|| true)?;
        extra =
            json!({"passed":observed==expected && metrics["error"].is_null(),"metrics":metrics});
    }
    println!(
        "{}",
        json!({"development":true,"model_enabled":verify,"model":souldex_workbench::MODEL,"manifest":broker::PIN,
        "request":hash(request.to_string()),"base":r["base"],"state":r["state"],"blocked_reason":r["blocked_reason"],
        "pending":r["usage_pending"],"artifact":r["artifact"],"usage":r["usage"],"calls":r["model_calls"],
        "checks":checks,"baseline":baseline,"extra":extra,
        "last":r["events"].as_array().unwrap().last().unwrap()["detail"]})
    );
    Ok(())
}
