//! Folder snapshots, isolated public checks and path-preserving exports.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store};
use std::{fs, path::Path, process::Command};
use tempfile::tempdir;

const FILE: &str = "src/rates/total.ts";
const TEST: &str = "tests/quote.test.ts";
const GUARD: &str = "tests/guard/retained.test.ts";
const MODULE: &str = include_str!("../../../examples/repair/dispatch/src/rates/total.ts");
const TEXT: &str = include_str!("../../../examples/repair/dispatch/tests/quote.test.ts");
const PASS: &str = include_str!("../../../examples/repair/dispatch/tests/guard/retained.test.ts");
const DEP: &str = include_str!("../../../examples/repair/dispatch/src/policy/base.ts");

fn request() -> Value {
    json!({"op":"create","locale":"en","goal":"Correct delivery charges and preserve the minimum","no_model":true,
        "input":{"tree":true,"target":FILE,"source":MODULE,"test_name":TEST,"test":TEXT,
            "regression":{"name":GUARD,"text":PASS},"dependencies":[{"name":"src/policy/base.ts","text":DEP}]}})
}
fn ask(root: &Path, msg: Value) -> Result<Value> {
    let id = msg.get("id").cloned();
    let mut q = msg;
    q["view"] = id.map_or_else(|| json!({}), |focus| json!({"focus":focus}));
    let r = ipc(root, &q)?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    Ok(r)
}
fn act(t: &Value, op: &str) -> Value {
    json!({"op":op,"id":t["id"],"digest":if matches!(op,"export"|"undo"){&t["artifact"]}else{&t["base"]}})
}
fn create(root: &Path, msg: Value) -> Result<Value> {
    let r = ask(root, msg)?;
    let t = &r["tasks"][0];
    assert_eq!(t["tree"], true);
    assert_eq!(t["target"], FILE);
    assert_eq!(t["test_name"], TEST);
    assert_eq!(t["state"], "draft");
    assert!(!r.to_string().contains("const floorCents"));
    assert!(!r.to_string().contains("one pallet plus"));
    Ok(t.clone())
}
fn run(root: &Path, msg: Value) -> Result<Value> {
    let draft = create(root, msg)?;
    let r = ask(root, act(&draft, "run"))?;
    let t = &r["tasks"][0];
    assert_eq!(t["usage"]["input"], 0);
    assert_eq!(t["usage"]["output"], 0);
    assert_eq!(t["base"], draft["base"]);
    eprintln!("{} {} {}", t["state"], t["usage"], t["checks"]);
    Ok(r)
}
fn checks(t: &Value, expected: &[bool]) {
    let checks = t["checks"].as_array().unwrap();
    assert_eq!(checks.len(), expected.len(), "{}", t["events"]);
    for (i, c) in checks.iter().enumerate() {
        assert_eq!(c["stage"], if i < 2 { "baseline" } else { "candidate" });
        assert_eq!(c["test_name"], if i % 2 == 0 { TEST } else { GUARD });
        assert_eq!(c["passed"], expected[i]);
        assert!(c["cpu_ms"].as_u64().unwrap() > 0);
        assert_eq!(c.get("diagnostic").is_none(), expected[i]);
    }
}
fn corrected() -> String {
    MODULE.replace("* 50", "* 75").replace("* 10", "* 12")
}

#[test]
#[ignore = "offline guest"]
fn two_suites_review_recall_and_nested_patch_round_trip() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let r = run(dir, request())?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "review", "{}", t["events"]);
    checks(t, &[false, true, true, true]);
    assert_eq!(
        t["checks"][0]["diagnostic"],
        json!({"kind":"assertion","line":5})
    );
    assert!(!t["checks"].to_string().contains("one pallet plus"));
    assert_eq!(t["regression_name"], GUARD);
    let patch = t["patch"].as_str().unwrap();
    assert!(patch.starts_with(&format!("--- a/{FILE}\n+++ b/{FILE}\n")));
    assert_eq!(hash(patch), t["artifact"]);
    assert_eq!(r["memory"][0]["task_id"], t["id"]);
    assert!(r["memory"][0]["text"].as_str().unwrap().contains(GUARD));
    let selected = ipc(
        dir,
        &json!({"op":"list","view":{"query":"retained","focus":""}}),
    )?;
    assert_eq!(selected["tasks"][0]["id"], t["id"]);
    let src = tempdir()?;
    let filename = src.path().join(FILE);
    fs::create_dir_all(filename.parent().unwrap())?;
    fs::write(&filename, MODULE)?;
    let res = ask(dir, act(t, "export"))?;
    let out = res["tasks"][0]["export_path"].as_str().unwrap();
    assert_eq!(fs::read_to_string(out)?, patch);
    for (reverse, expected) in [(false, corrected()), (true, MODULE.to_owned())] {
        let mut cmd = Command::new("git");
        cmd.current_dir(src.path()).arg("apply");
        if reverse {
            cmd.arg("--reverse");
        }
        let result = cmd.arg(out).output()?;
        assert!(result.status.success(), "{:?}", result.stderr);
        assert_eq!(fs::read_to_string(&filename)?, expected);
    }
    ask(dir, act(t, "undo"))?;
    let next = create(dir, request())?;
    assert_eq!(ask(dir, act(&next, "recall"))?["recall"]["state"], "ready");
    let mut different = request();
    different["input"]["regression"]["text"] =
        json!(format!("{PASS}\nassert.equal(minimumCents(), 20)"));
    let other = create(dir, different)?;
    assert_ne!(next["base"], other["base"]);
    assert_eq!(ask(dir, act(&other, "recall"))?["recall"]["state"], "none");
    // Erasing a required baseline must remove recall and export authority.
    let mut store = Store::open(dir)?;
    let id = t["id"].as_str().unwrap();
    assert_eq!(
        store.db.execute(
            "DELETE FROM receipts WHERE task=? AND json_extract(body,'$.stage')='baseline'",
            [id]
        )?,
        1
    );
    assert!(store
        .export(id, t["artifact"].as_str().unwrap(), false)
        .is_err());
    assert_eq!(ask(dir, act(&next, "recall"))?["recall"]["state"], "none");
    assert!(!Path::new(out).exists());
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn green_primary_red_regression_cannot_be_published() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["regression"]["text"] =
        json!(format!("{PASS}\nassert.equal(freightCents(1,0,0),70)"));
    // A user-submitted edit still has to run, even when the local solver
    // would have stopped on the contradictory pair.
    let parent = create(tmp.path(), q)?;
    let mut branch = act(&parent, "branch");
    branch["replacement"] = json!(corrected());
    let manual = ask(tmp.path(), branch)?["tasks"][0].clone();
    let r = ask(tmp.path(), act(&manual, "run"))?;
    let t = &r["tasks"][0];
    assert!(t.get("conflict").is_none());
    assert_eq!(t["state"], "failed", "{}", t["events"]);
    checks(t, &[false, true, true, false]);
    assert_eq!(
        t["checks"][0]["diagnostic"],
        json!({"kind":"assertion","line":5})
    );
    assert_eq!(
        t["checks"][3]["diagnostic"],
        json!({"kind":"assertion","line":9})
    );
    assert_eq!(t["patch"], "");
    assert_eq!(r["memory"], json!([]));
    assert!(t["events"].to_string().contains(GUARD));
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn a_distinct_guard_input_must_still_veto_the_local_candidate() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["regression"]["text"] =
        json!(format!("{PASS}\nassert.equal(freightCents(3,2,5),185)"));
    let r = run(tmp.path(), q)?;
    let t = &r["tasks"][0];
    checks(t, &[false, true, true, false]);
    assert_eq!(t["state"], "failed");
    assert_eq!(t["checks"][3]["diagnostic"]["line"], 9);
    assert!(t.get("conflict").is_none());
    assert_eq!(t["patch"], "");
    assert_eq!(r["memory"], json!([]));
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn a_live_export_can_change_between_the_two_suites() -> Result<()> {
    let dir = tempdir()?;
    let mut q = request();
    // The regression suite calls the legacy initializer before testing
    // freightCents. Its live binding no longer refers to the first function.
    let source = MODULE.replace(
        "  return floorCents",
        "  freightCents = (p, n, r) => p * 50 + n * 10 - r + 20\n  return floorCents",
    );
    q["input"]["source"] = json!(source);
    q["input"]["regression"]["text"] =
        json!(format!("{PASS}\nassert.equal(freightCents(1,0,0),70)"));
    let r = run(dir.path(), q)?;
    let t = &r["tasks"][0];
    assert!(t.get("conflict").is_none());
    checks(t, &[false, true, true, true]);
    assert_eq!(t["state"], "review");
    assert!(t["patch"].as_str().unwrap().contains("pallets * 75"));
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn contradictory_pair_is_scoped_to_the_original_receipt_and_attempt() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let mut q = request();
    q["input"]["regression"]["text"] =
        json!(format!("{PASS}\nassert.equal(freightCents(1,0,0),70)"));
    let r = run(root, q.clone())?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "failed");
    checks(t, &[false, true]);
    assert_eq!(
        t["conflict"],
        json!({"function":"freightCents","args":[1,0,0],"primary_line":5,
        "primary_expected":95,"regression_line":9,"regression_expected":70})
    );
    assert_eq!(t["patch"], "");
    assert_eq!(r["memory"], json!([]));
    assert_eq!(
        ask(root, act(t, "snapshot"))?["saved_input"]["input"],
        q["input"]
    );
    for query in [
        json!({"op":"list"}),
        json!({"op":"list","view":{"focus":""}}),
    ] {
        let listed = ipc(root, &query)?;
        assert!(listed["tasks"][0].get("conflict").is_none());
        assert!(listed.get("saved_input").is_none());
    }
    let query = json!({"op":"list","view":{"focus":t["id"],"events_before":1}});
    assert_eq!(ipc(root, &query)?["tasks"][0]["conflict"], t["conflict"]);
    let s = Store::open(root)?;
    let id = t["id"].as_str().unwrap();
    s.db.execute("UPDATE receipts SET attempt=2 WHERE task=?", [id])?;
    assert!(ipc(root, &query)?["tasks"][0].get("conflict").is_none());
    s.db.execute("UPDATE receipts SET attempt=1 WHERE task=?", [id])?;
    assert_eq!(ipc(root, &query)?["tasks"][0]["conflict"], t["conflict"]);
    let cancelled = ask(root, act(t, "cancel"))?;
    assert!(cancelled["tasks"][0].get("conflict").is_none());
    assert!(ask(root, act(t, "snapshot")).is_err());
    Ok(())
}

#[test]
fn saved_files_need_their_own_request_digest_focus_and_unchanged_snapshot() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let t = create(root, request())?;
    let file_request = act(&t, "snapshot");
    let response = ask(root, file_request.clone())?;
    assert_eq!(response["saved_input"]["input"], request()["input"]);
    assert_eq!(response["saved_input"]["no_model"], true);
    assert_eq!(response["saved_input"]["attempt"], 0);
    assert!(response.get("tasks").is_none());
    assert!(ipc(root, &file_request).is_err());
    let mut broken = file_request.clone();
    broken["view"] = json!({"focus":""});
    assert!(ipc(root, &broken).is_err());
    for (key, v) in [
        ("digest", json!("e".repeat(64))),
        ("no_model", json!(true)),
        ("replacement", json!(corrected())),
    ] {
        let mut bad = file_request.clone();
        bad[key] = v;
        assert!(ask(root, bad).is_err());
    }
    let mut branch = act(&t, "branch");
    branch["replacement"] = json!(corrected());
    let manual = ask(root, branch)?["tasks"][0].clone();
    assert!(ask(root, act(&manual, "snapshot")).is_err());
    assert!(ask(root, act(&t, "source"))?.get("saved_input").is_none());
    let store = Store::open(root)?;
    store.db.execute(
        "UPDATE inputs SET body=json_set(body,'$.test','changed') WHERE task=?",
        [t["id"].as_str().unwrap()],
    )?;
    assert!(ask(root, file_request).is_err());
    assert_eq!(store.all()?.len(), 2);
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn red_original_regression_blocks_an_edit_even_if_primary_already_passes() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["source"] = json!(corrected());
    q["input"]["regression"]["text"] =
        json!(PASS.replace("minimumCents(), 20", "minimumCents(), 21"));
    let r = run(tmp.path(), q)?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "blocked", "{}", t["events"]);
    checks(t, &[true, false]);
    assert_eq!(
        t["checks"][1]["diagnostic"],
        json!({"kind":"assertion","line":5})
    );
    assert_eq!(r["memory"], json!([]));
    assert_eq!(t["patch"], "");
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn two_failing_baselines_preserve_individual_causes_until_cancelled() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let mut q = request();
    q["input"]["regression"]["text"] = json!(PASS.replace(
        "assert.equal(freightCents(0, 0, 0), floorCents)",
        "throw new Error('private guard failure')"
    ));
    let r = run(root, q)?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "blocked");
    checks(t, &[false, false]);
    assert_eq!(
        t["checks"][0]["diagnostic"],
        json!({"kind":"assertion","line":5})
    );
    assert_eq!(
        t["checks"][1]["diagnostic"],
        json!({"kind":"test_error","line":6})
    );
    let summary = t["checks"].to_string();
    for text in [
        "one pallet plus",
        "private guard failure",
        "/work/",
        "ERR_ASSERTION",
        "throw new",
    ] {
        assert!(!summary.contains(text));
    }
    // Status and evidence can fall outside a requested event page. Receipt
    // locations still belong to the same attempt and are independent of it.
    for query in [
        json!({"op":"list"}),
        json!({"op":"list","view":{"focus":t["id"],"events_before":1}}),
    ] {
        let listed = ipc(root, &query)?;
        assert_eq!(listed["tasks"][0]["checks"], t["checks"]);
    }
    let cancelled = ask(root, act(t, "cancel"))?;
    let task = &cancelled["tasks"][0];
    assert_eq!(task["state"], "cancelled");
    assert_eq!(task["checks"].as_array().unwrap().len(), 2);
    for text in [
        "diagnostic",
        "one pallet plus",
        "private guard failure",
        "/work/",
    ] {
        assert!(!task.to_string().contains(text));
    }
    Ok(())
}

#[test]
fn every_role_is_immutable_across_approval_and_manual_copies() -> Result<()> {
    let tmp = tempdir()?;
    let root = tmp.path();
    let t = create(root, request())?;
    let mut branch = act(&t, "branch");
    branch["replacement"] = json!(corrected());
    let reply = ask(root, branch)?;
    let child = &reply["tasks"][0];
    assert_eq!(child["manual"], true);
    assert_eq!(child["tree"], true);
    assert_eq!(child["regression_name"], GUARD);
    let store = Store::open(root)?;
    for original in [&t, child] {
        let id = original["id"].as_str().unwrap();
        let raw: String =
            store
                .db
                .query_row("SELECT body FROM inputs WHERE task=?", [id], |r| r.get(0))?;
        for key in [
            "/regression/name",
            "/regression/text",
            "/dependencies/0/text",
            "/test",
            "/source",
        ] {
            let mut changed: Value = serde_json::from_str(&raw)?;
            let slot = changed.pointer_mut(key).unwrap();
            *slot = if key.ends_with("name") {
                json!("tests/alt.ts")
            } else {
                json!(format!("{}\n", slot.as_str().unwrap()))
            };
            store.db.execute(
                "UPDATE inputs SET body=? WHERE task=?",
                params![changed.to_string(), id],
            )?;
            assert_eq!(ipc(root, &act(original, "run"))?["ok"], false);
            assert_eq!(store.load(id)?.attempt, 0);
        }
        store
            .db
            .execute("UPDATE inputs SET body=? WHERE task=?", params![raw, id])?;
    }
    Ok(())
}
#[test]
fn grants_for_flat_files_must_not_silently_accept_paths_or_a_second_test() -> Result<()> {
    let tmp = tempdir()?;
    for (path, value) in [
        ("/tree", json!(false)),
        ("/tree", json!(null)),
        ("/regression", json!(null)),
        ("/regression/name", json!(TEST)),
        ("/test_name", json!("../../outside.ts")),
        ("/target", json!("src/.env.ts")),
        ("/dependencies/0/name", json!("SRC/policy/base.ts")),
        ("/dependencies/0/text", json!("const apiKey='do-not-copy'")),
        ("/regression/text", json!("t".repeat(16385))),
    ] {
        let mut q = request();
        *q["input"].pointer_mut(path).unwrap() = value;
        assert_eq!(ipc(tmp.path(), &q)?["ok"], false, "accepted {path}");
    }
    let mut q = request();
    q["input"].as_object_mut().unwrap().remove("tree");
    assert_eq!(ipc(tmp.path(), &q)?["ok"], false);
    assert!(Store::open(tmp.path())?.all()?.is_empty());
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn manual_edit_keeps_the_two_test_programs_in_separate_guests() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"]["test"]=json!(format!("import {{existsSync}} from 'node:fs'\n{TEXT}\nassert.equal(existsSync('./{GUARD}'), false)"));
    q["input"]["regression"]["text"] = json!(format!(
        "import {{existsSync}} from 'node:fs'\n{PASS}\nassert.equal(existsSync('./{TEST}'), false)"
    ));
    let root = tmp.path();
    let t = create(root, q)?;
    let mut branch = act(&t, "branch");
    branch["replacement"] = json!(corrected());
    let child = ask(root, branch)?["tasks"][0].clone();
    let r = ask(root, act(&child, "run"))?;
    let reviewed = &r["tasks"][0];
    assert_eq!(reviewed["state"], "review", "{}", reviewed["events"]);
    checks(reviewed, &[false, true, true, true]);
    assert_eq!(r["memory"][0]["regression_name"], GUARD);
    assert_eq!(r["memory"][0]["task_id"], reviewed["id"]);
    let parent = Store::open(root)?.load(t["id"].as_str().unwrap())?;
    assert_eq!(parent.attempt, 0);
    Ok(())
}

#[test]
#[ignore = "offline guest"]
fn single_test_nested_snapshot_still_binds_the_relative_path() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request();
    q["input"].as_object_mut().unwrap().remove("regression");
    let r = run(tmp.path(), q)?;
    let t = &r["tasks"][0];
    assert_eq!(t["state"], "review", "{}", t["events"]);
    assert!(t.get("regression_name").is_none());
    assert_eq!(t["checks"].as_array().unwrap().len(), 2);
    assert_eq!(t["checks"][0]["passed"], false);
    assert_eq!(t["checks"][1]["passed"], true);
    for c in t["checks"].as_array().unwrap() {
        assert_eq!(c["test_name"], TEST);
    }
    assert_eq!(r["memory"][0]["task_id"], t["id"]);
    Ok(())
}
