//! Unscored public development replay. Both versions use these same requests
//! and expectations. Only the immutable input is sent to the workbench.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use souldex_workbench::{hash, host, ipc, Store};
use std::{fs, os::unix::fs::PermissionsExt, time::Instant};

const PURE: &str = "export function total(x: number, y: number): number {\n  return x * 3 + y\n}\n";
const STRICT: &str = "import assert from 'node:assert/strict'\nimport {total} from './total.ts'\n";
const FIRST: &str = "assert.equal(total(1,2),7)\nassert.equal(total(1,2),5)\n";
const SECOND: &str = "assert.equal(total(1,2),5)\nassert.equal(total(1,2),7)\n";
const VALID: &str = "assert.equal(total(0,0),0)\nassert.equal(total(1,2),7)\nassert.equal(total(0,1),1)\nassert.equal(total(2,3),13)\n";

fn flat(body: &str) -> Value {
    json!({"target":"total.ts","source":PURE,"test_name":"total.test.ts","test":format!("{STRICT}{body}")})
}

fn tree(body: &str, guard: bool) -> Value {
    let header = STRICT.replace("./total.ts", "../src/total.ts");
    let mut input = json!({"tree":true,"target":"src/total.ts","source":PURE,
        "test_name":"tests/total.test.ts","test":format!("{header}{body}")});
    if guard {
        input["regression"] = json!({"name":"tests/guard.ts",
            "text":format!("{header}assert.equal(total(0,7),7)\n")});
    }
    input
}

fn finding(args: [i64; 2], line: usize, value: i64, other: usize, prior: i64) -> Value {
    json!({"function":"total","args":args,"primary_line":line,"primary_expected":value,
        "other_line":other,"other_expected":prior})
}

fn panel() -> Vec<(&'static str, Value, &'static str, Value)> {
    let mut alias = tree("", true);
    alias["test"]=json!("import {strictEqual as eq} from 'node:assert'\r\nimport {total as bill} from '../src/total.ts'\r\neq(bill(0,1),1)\r\neq(bill(-2,4),0)\r\neq(bill(-2,4),-2)\r\n");
    let multiline = tree(
        "assert.equal(\n  total(4,-1),\n  11\n)\nassert.equal(total(4,-1),14)\n",
        false,
    );
    let mut stateful = flat(SECOND);
    stateful["source"] = json!(format!(
        "let calls = 0\n{}",
        PURE.replace("+ y", "+ y + calls++")
    ));
    let mut loose = flat(FIRST);
    loose["test"] = json!(format!(
        "{}{FIRST}",
        STRICT.replace("node:assert/strict", "node:assert")
    ));
    let unrelated = flat(&format!("assert.equal(total(0,1),3)\n{SECOND}"));
    let repeat = flat("assert.equal(total(1,2),5)\nassert.equal(total(1,2),5)\n");
    vec![
        ("first", flat(FIRST), "failed", finding([1, 2], 3, 7, 4, 5)),
        (
            "second",
            flat(SECOND),
            "failed",
            finding([1, 2], 4, 7, 3, 5),
        ),
        (
            "alias_crlf_guard",
            alias,
            "failed",
            finding([-2, 4], 4, 0, 5, -2),
        ),
        (
            "multiline_tree",
            multiline,
            "failed",
            finding([4, -1], 7, 14, 3, 11),
        ),
        ("repair", flat(VALID), "review", Value::Null),
        ("guarded_repair", tree(VALID, true), "review", Value::Null),
        ("stateful", stateful, "failed", Value::Null),
        ("loose", loose, "failed", Value::Null),
        ("unrelated_failure", unrelated, "failed", Value::Null),
        ("consistent_repeat", repeat, "unchanged", Value::Null),
    ]
}

fn run(label: &str, input: &Value, state: &str, expected: &Value) -> Result<Value> {
    let store = tempfile::tempdir()?;
    let dir = store.path();
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    let request = json!({"op":"create","view":{},"locale":"en","no_model":true,
        "goal":"Make total agree with the supplied checks.","input":input});
    let created = ipc(dir, &request)?;
    let draft = &created["tasks"][0];
    ensure!(
        created["ok"] == true
            && draft["id"] == created["created_id"]
            && draft["state"] == "draft"
            && draft["attempt"] == 0
            && draft["no_model"] == true
    );
    let grant = json!({"op":"run","id":draft["id"],"digest":draft["base"],
        "attempt":0,"view":{"focus":draft["id"]}});
    let start = Instant::now();
    let reply = ipc(dir, &grant)?;
    let wall_us = start.elapsed().as_micros() as u64;
    let t = &reply["tasks"][0];
    ensure!(
        reply["ok"] == true
            && t["id"] == draft["id"]
            && t["base"] == draft["base"]
            && t["attempt"] == 1
            && t["no_model"] == true
            && t["model_calls"].is_null()
            && t["usage"]["input"] == 0
            && t["usage"]["output"] == 0
            && t["export_path"].is_null()
    );
    let checks = t["checks"].as_array().context("Missing guest checks")?;
    let candidates = checks.iter().filter(|r| r["stage"] == "candidate").count();
    let members = 1 + usize::from(input.get("regression").is_some());
    let original_pass = state == "unchanged";
    let expected_candidates = if state == "review" { members } else { 0 };
    let checks_ok = checks.len() == members + expected_candidates
        && checks.iter().enumerate().all(|(i, r)| {
            r["stage"] == if i < members { "baseline" } else { "candidate" }
                && r["passed"] == (i != 0 || original_pass)
        });
    let assertion: bool = Store::open(dir)?.db.query_row(
        "SELECT count(*)=1 FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='baseline' AND json_extract(body,'$.passed')=0
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.source')=?
         AND json_extract(body,'$.observed[1]')='ERR_ASSERTION'",
        [
            t["id"].as_str().unwrap(),
            t["base"].as_str().unwrap(),
            &hash(input["source"].as_str().unwrap()),
        ],
        |row| row.get(0),
    )?;
    let published = if state == "review" {
        t["patch"]
            .as_str()
            .is_some_and(|p| !p.is_empty() && t["artifact"] == hash(p))
            && reply["memory"][0]["task_id"] == t["id"]
    } else {
        t["patch"] == "" && t["artifact"] == "" && reply["memory"] == json!([])
    };
    let matched = t["state"] == state
        && &t["inconsistency"] == expected
        && checks_ok
        && published
        && t["usage_pending"].is_null()
        && assertion != original_pass;
    Ok(
        json!({"case":label,"request":hash(request.to_string()),"base":t["base"],
        "expected":{"state":state,"inconsistency":expected,"candidate_guests":expected_candidates},
        "state":t["state"],"inconsistency":t["inconsistency"],"matched":matched,
        "baseline_assertion":assertion,"candidate_guests":candidates,"checks":checks,
        "artifact":t["artifact"],"wall_us":wall_us,"usage":t["usage"],"pending":t["usage_pending"]}),
    )
}

fn main() -> Result<()> {
    let cases = panel();
    let panel_hash = hash(serde_json::to_vec(&cases)?);
    let mut rows = Vec::new();
    for (label, input, state, expected) in cases {
        rows.push(run(label, &input, state, &expected)?);
    }
    println!(
        "{}",
        json!({"development":true,"model_enabled":false,"version":host::snapshot()["version"],
        "panel_sha256":panel_hash,"matched":rows.iter().filter(|r|r["matched"]==true).count(),
        "cases":rows.len(),"rows":rows})
    );
    Ok(())
}
