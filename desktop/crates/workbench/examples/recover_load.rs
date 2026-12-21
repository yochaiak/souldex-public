//! Private development replay of the public 0.2.20 load interruption.
//! Use cargo run --example recover_load on the 0.2.23 workbench. Only the fresh rules-only draft
//! may run. Two guest checks inside the task and one separately billed check.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store, ROOT};
use std::{fs, path::Path, process::Command, time::Instant};

const RESULT: &str = "1b3a721903faa4d6949d93333d2b28acf7a19b1c103c1988dcbc168247a0038e";
const ARCHIVE: &str = "c14ef289ffa5a9facd8ccd558f9debee619379ad78deb6fb1abd7f411348d816";
const MANUAL: &str = "9b016f9667611e9d4c433560f2f4ffc981312eb4b6835d24861e6a8747df2d93";

fn pinned(path: &Path, digest: &str) -> Result<Vec<u8>> {
    ensure!(
        path.canonicalize()? == path && path.is_file(),
        "Invalid archived path"
    );
    let bytes = fs::read(path)?;
    ensure!(hash(&bytes) == digest, "Archived input changed");
    Ok(bytes)
}

// The archived database is a closed, pinned single file. Never open its
// original directory with SQLite, even for a read, or copy a live WAL.
fn archive(path: &Path) -> Result<Vec<u8>> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let p = path.with_file_name(format!("project.sqlite{suffix}"));
        ensure!(
            matches!(fs::symlink_metadata(p), Err(err) if err.kind() == std::io::ErrorKind::NotFound),
            "Unexpected SQLite sidecar"
        );
    }
    pinned(path, ARCHIVE)
}

fn request(root: &Path, q: Value) -> Result<Value> {
    let reply = ipc(root, &q)?;
    ensure!(
        reply["ok"] == true,
        "{} refused: {}",
        q["op"],
        reply["error"]
    );
    Ok(reply)
}

fn focused(reply: &Value, id: &Value) -> Result<Value> {
    ensure!(
        id.is_string() && reply["focus"] == *id,
        "Wrong focused task"
    );
    let t = reply["tasks"]
        .as_array()
        .context("Missing task list")?
        .iter()
        .find(|t| t["id"] == *id)
        .context("Missing task")?;
    ensure!(t["summary"] != true);
    Ok(t.clone())
}

fn saved(root: &Path, task: &Value) -> Result<Value> {
    let reply = request(
        root,
        json!({"op":"snapshot","id":task["id"],
        "digest":task["base"],"view":{"focus":task["id"]}}),
    )?;
    let saved = &reply["saved_input"];
    ensure!(
        saved["id"] == task["id"]
            && saved["digest"] == task["base"]
            && saved["attempt"] == task["attempt"]
    );
    Ok(saved.clone())
}

fn cross_check(root: &Path, source: &str, task: &Value) -> Result<Value> {
    let patch = task["patch"].as_str().context("Missing diff")?;
    ensure!(
        patch.starts_with("--- a/initials.ts\n+++ b/initials.ts\n@@ ")
            && hash(patch) == task["artifact"]
    );
    let dir = tempfile::tempdir_in(root)?;
    fs::write(dir.path().join("initials.ts"), source)?;
    fs::write(dir.path().join("change.diff"), patch)?;
    let status = Command::new("/usr/bin/git")
        .current_dir(dir.path())
        .env_clear()
        .env("HOME", root)
        .env("GIT_CEILING_DIRECTORIES", root)
        .args(["apply", "--no-index", "change.diff"])
        .status()?;
    ensure!(
        status.success(),
        "Cannot apply the verified patch in scratch"
    );
    let candidate = fs::read_to_string(dir.path().join("initials.ts"))?;
    ensure!(candidate != source && fs::read_dir(dir.path())?.count() == 2);
    let digest = hash(&candidate);
    let store = Store::open(root)?;
    let matched: usize = store.db.query_row(
        "SELECT count(*) FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.patch')=?
         AND json_extract(body,'$.source')=? AND json_extract(body,'$.tool')=?",
        [
            task["id"].as_str().unwrap(),
            task["base"].as_str().unwrap(),
            task["artifact"].as_str().unwrap(),
            digest.as_str(),
            broker::GUEST,
        ],
        |r| r.get(0),
    )?;
    ensure!(
        matched == 1,
        "Applied bytes do not match one passing guest receipt"
    );
    drop(store);
    // Identical public control to the historical manual recovery. No claim of holdout.
    let check = r#"import { initials as f } from './initials.ts'
console.log(JSON.stringify([f('zoë\nélise'), f('li li lan'), f('  jean-luc\u00a0picard '), f('שלום עולם')]))"#;
    let (actual, metrics) =
        broker::guest(&json!({"initials.ts":candidate,"check.ts":check}), &|| true)?;
    ensure!(metrics["error"].is_null() && actual == json!(["ZÉ", "LLL", "JP", "שע"]));
    Ok(json!({"passed":true,"public_examples":4,"source_sha256":digest,"metrics":metrics}))
}

fn main() -> Result<()> {
    let private = Path::new(ROOT).canonicalize()?.join(".private");
    let old = private.join("load-0220");
    let scratch = private.join("replay-0223");
    ensure!(scratch.canonicalize()? == scratch && scratch.is_dir());
    let original: Value =
        serde_json::from_slice(&pinned(&old.join("actual/result.json"), RESULT)?)?;
    let manual: Value = serde_json::from_slice(&pinned(&old.join("recovery.json"), MANUAL)?)?;
    let prior = old.join("initials-hyCt2R");
    ensure!(original["directory"].as_str().map(Path::new) == Some(prior.as_path()));
    let archive_path = prior.join("project.sqlite");
    let backup = archive(&archive_path)?;
    let tmp = tempfile::Builder::new()
        .prefix("recover-")
        .tempdir_in(&scratch)?;
    let root = tmp.path();
    fs::write(root.join("project.sqlite"), &backup)?;
    // Only this one-shot probe's own environment. Keep manifest checks off user data.
    std::env::set_var("HOME", root);
    let version = souldex_workbench::host::snapshot()["version"].take();
    ensure!(version == "0.2.23", "Link the 0.2.23 development library");
    let first = request(root, json!({"op":"list","view":{}}))?;
    ensure!(first["tasks"]
        .as_array()
        .is_some_and(|tasks| tasks.len() == 1));
    let id = &first["focus"];
    let parent = focused(&first, id)?;
    ensure!(
        parent["base"] == original["base"]
            && parent["state"] == "blocked"
            && parent["attempt"] == 1
            && parent["usage_pending"] == "model"
            && parent["blocked_reason"] == "memory_pressure"
            && parent["usage"] == original["usage"]
            && parent["model_calls"] == original["calls"]
            && parent["checks"] == original["checks"]
    );
    let input = saved(root, &parent)?;
    let source = input["input"]["source"]
        .as_str()
        .context("Missing saved bytes")?;
    ensure!(
        input["no_model"] == false
            && input["input"]["target"] == "initials.ts"
            && input["input"]["test_name"] == "initials.test.ts"
            && source == include_str!("../../../examples/repair/initials/initials.ts")
            && input["input"]["test"]
                == include_str!("../../../examples/repair/initials/initials.test.ts")
    );
    let unchanged = || -> Result<()> {
        let view = request(root, json!({"op":"list","view":{"focus":id}}))?;
        ensure!(
            focused(&view, id)? == parent && saved(root, &parent)? == input,
            "Original task, usage or saved input changed"
        );
        Ok(())
    };

    let created = request(
        root,
        json!({"op":"rules_copy","id":id,"digest":parent["base"],
        "attempt":parent["attempt"],"state":parent["state"],"view":{"focus":id}}),
    )?;
    let draft = focused(&created, &created["created_id"])?;
    let cloned = saved(root, &draft)?;
    ensure!(
        draft["no_model"] == true
            && cloned["no_model"] == true
            && draft["state"] == "draft"
            && draft["attempt"] == 0
            && draft["id"] != *id
            && draft["base"] != parent["base"]
            && draft["title"] == parent["title"]
            && draft["locale"] == parent["locale"]
            && draft["manual"] != true
            && draft["parent_id"].is_null()
            && draft["reuse"].is_null()
            && draft["checks"] == json!([])
            && draft["model_calls"].is_null()
            && draft["usage_pending"].is_null()
            && cloned["input"] == input["input"],
        "Refusing to run an unbound or model-enabled draft"
    );
    unchanged()?;
    let start = Instant::now();
    let reply = request(
        root,
        json!({"op":"run","id":draft["id"],"digest":draft["base"],"attempt":draft["attempt"],
        "view":{"focus":draft["id"]}}),
    )?;
    let run_ns = start.elapsed().as_nanos() as u64;
    let fixed = focused(&reply, &draft["id"])?;
    ensure!(
        fixed["state"] == "review"
            && fixed["attempt"] == 1
            && fixed["base"] == draft["base"]
            && fixed["no_model"] == true
            && fixed["usage_pending"].is_null()
            && fixed["model_calls"].is_null()
            && fixed["export_path"].is_null()
            && fixed["usage"]["input"] == 0
            && fixed["usage"]["output"] == 0
            && fixed["checks"]
                .as_array()
                .is_some_and(|checks| checks.len() == 2)
            && fixed["checks"][0]["stage"] == "baseline"
            && fixed["checks"][0]["passed"] == false
            && fixed["checks"][1]["stage"] == "candidate"
            && fixed["checks"][1]["passed"] == true,
        "Rules-only task did not earn review"
    );
    let extra = cross_check(root, source, &fixed)?;
    unchanged()?;
    ensure!(archive(&archive_path)? == backup);
    let report = json!({"development":true,"version":version,
        "archive_sha256":ARCHIVE,"parent_unchanged":true,"saved_input_equal":true,
        "original":{"usage":original["usage"],"pending":original["pending"],"trace":original["calls"][0]["trace"]},
        "manual_recovery_usage":manual["usage"],
        "rules_copy":{"state":fixed["state"],"usage":fixed["usage"],"run_ns":run_ns,
            "no_model":true,"checks":fixed["checks"],"artifact":fixed["artifact"],"exported":false},
        "outside_task":extra,
        "limits":"Public development replay. Original interrupted usage is partial. Historical manual effort and the extra guest are outside task usage."});
    tmp.close()?;
    println!("{report}");
    Ok(())
}
