//! Public, unscored exercise. Pass --rules-only or --local, then optionally
//! --retain to keep the isolated task store for a compatibility check.
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store, MODEL, ROOT};
use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::Path;

const SOURCE: &str = include_str!("../../../examples/repair/initials/initials.ts");
const TEST: &str = include_str!("../../../examples/repair/initials/initials.test.ts");

// Only after the timed run. Apply the staging artifact locally and execute
// the verified bytes in a fresh guest on examples absent from the prompt.
fn cross_check(store: &Path, task: &Value) -> Result<Value> {
    let patch = task["patch"].as_str().unwrap();
    assert_eq!(task["artifact"], hash(patch));
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("initials.ts");
    fs::write(&path, SOURCE)?;
    fs::write(dir.path().join("change.diff"), patch)?;
    let status = std::process::Command::new("git")
        .current_dir(dir.path())
        .args(["apply", "change.diff"])
        .status()?;
    ensure!(status.success(), "Staged diff did not apply");
    let candidate = fs::read_to_string(path)?;
    let digest: String = Store::open(store)?.db.query_row(
        "SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.patch')=?",
        ["id", "base", "artifact"].map(|key| task[key].as_str().unwrap()),
        |r| r.get(0),
    )?;
    assert_eq!(digest, hash(&candidate));
    let check = r#"import { initials as f } from './initials.ts'
console.log(JSON.stringify([f('zoë\nélise'), f('li li lan'), f('  jean-luc\u00a0picard '), f('שלום עולם')]))"#;
    let (actual, metrics) =
        broker::guest(&json!({"initials.ts":candidate,"check.ts":check}), &|| true)?;
    let passed = metrics["error"].is_null() && actual == json!(["ZÉ", "LLL", "JP", "שע"]);
    Ok(json!({"passed":passed,"metrics":metrics}))
}

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let local = match args.next().as_deref() {
        Some("--rules-only") => false,
        Some("--local") => true,
        _ => anyhow::bail!("Choose --rules-only or --local"),
    };
    let retain = match args.next().as_deref() {
        None => false,
        Some("--retain") if args.next().is_none() => true,
        _ => anyhow::bail!("Only --retain may follow the mode"),
    };
    let root = if retain {
        let private = Path::new(ROOT).canonicalize()?.join(".private");
        let dir = private.join("words-0221");
        ensure!(
            !private.is_symlink() && !dir.is_symlink(),
            "Invalid retention path"
        );
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        tempfile::Builder::new()
            .prefix("initials-")
            .tempdir_in(dir)?
    } else {
        tempfile::tempdir()?
    };
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700))?;
    let mut request = json!({"op":"create","view":{},"locale":"en",
        "goal":"Return the uppercase first character of each nonempty whitespace-separated word, in order, joined without separators.",
        "input":{"target":"initials.ts","source":SOURCE,"test_name":"initials.test.ts","test":TEST}});
    if !local {
        request["no_model"] = json!(true);
    }
    let created = ipc(root.path(), &request)?;
    assert_eq!(created["ok"], true);
    let draft = &created["tasks"][0];
    assert_eq!(draft["state"], "draft");
    let result = ipc(
        root.path(),
        &json!({"op":"run","id":draft["id"],"digest":draft["base"],"view":{"focus":draft["id"]}}),
    )?;
    assert_eq!(result["ok"], true);
    let task = &result["tasks"][0];
    assert_eq!(task["attempt"], 1);
    assert_eq!(task["id"], draft["id"]);
    assert_eq!(task["base"], draft["base"]);
    assert!(task["export_path"].is_null());
    let checks = task["checks"].as_array().unwrap();
    let baseline = checks
        .first()
        .is_some_and(|c| c["stage"] == "baseline" && c["passed"] == false);
    if !local {
        assert!(baseline && checks.len() == 2 && task["state"] == "review");
        assert!(task["no_model"] == true && task["model_calls"].is_null());
        assert!(task["usage"]["input"] == 0 && task["usage"]["output"] == 0);
        assert!(task["usage_pending"].is_null() && task["question"].is_null());
    }
    let extra = if task["state"] == "review" {
        assert!(
            baseline
                && checks
                    .last()
                    .is_some_and(|c| c["stage"] == "candidate" && c["passed"] == true)
        );
        let extra = cross_check(root.path(), task)?;
        ensure!(extra["passed"] == true, "The extra examples failed");
        extra
    } else {
        assert!(task["patch"] == "" && task["artifact"] == "" && result["memory"] == json!([]));
        Value::Null
    };
    let mut report = json!({"development":true,"model_enabled":local,"model":MODEL,"manifest":broker::PIN,
        "request":hash(request.to_string()),"base":task["base"],"state":task["state"],"blocked_reason":task["blocked_reason"],
        "pending":task["usage_pending"],"artifact":task["artifact"],"usage":task["usage"],"calls":task["model_calls"],
        "checks":checks,"baseline":baseline,"extra":extra,
        "last":task["events"].as_array().unwrap().last().unwrap()["detail"]});
    if retain {
        report["directory"] = json!(root.keep());
    }
    println!("{report}");
    Ok(())
}
