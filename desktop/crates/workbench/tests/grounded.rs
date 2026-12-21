//! Independent public fixtures. Guest cases use only explicitly model-free
//! tasks in disposable stores. No source file is exported or executed here.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{examples, hash, ipc, Store};
use std::path::Path;
use tempfile::tempdir;

const ORIGINAL: &str = "hours * 6 + bonuses * 3 - refunds * 2 + 9";
const CORRECTED: &str = "hours * 7 + bonuses * 2 - refunds * 4 + 5";
const SOURCE: &str = "export function payout(hours: number, bonuses: number, refunds: number): number {\r\n  return hours * 6 + bonuses * 3 - refunds * 2 + 9;\r\n}\r\n";
const CHECKS: &str = r#"import assert from 'node:assert/strict'
import { payout as settle } from './pay.ts'

assert.strictEqual(
  settle(1, 0, 0),
  12, 'first shift'
)
assert.strictEqual(settle(0, 0, 0), 5)
assert.strictEqual(settle(0, 1, 0), 7)
assert.strictEqual(settle(0, 0, 1), 1)
assert.strictEqual(settle(3, 4, 2), 26)
assert.strictEqual(settle(7, 6, 3), 54)
assert.strictEqual(settle(-2, 3, 1), -7)
"#;

fn request(source: &str, checks: &str) -> Value {
    json!({"op":"create","goal":"Correct the payout formula","no_model":true,"view":{},
        "input":{"source":source,"target":"pay.ts","test_name":"pay.test.ts",
                 "test":checks.replace('\n', "\r\n")}})
}

fn draft(dir: &Path, q: &Value) -> Result<Value> {
    let r = ipc(dir, q)?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    let t = &r["tasks"][0];
    assert_eq!(r["created_id"], t["id"]);
    assert_eq!(r["focus"], t["id"]);
    assert_eq!(t["state"], "draft");
    assert_eq!(t.get("no_model"), q.get("no_model"));
    Ok(t.clone())
}

fn grant(t: &Value) -> Value {
    json!({"op":"run","id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}})
}

#[test]
fn policy_binds_the_snapshot_and_cannot_be_changed_during_approval() -> Result<()> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let mut q = request(SOURCE, CHECKS);
    let fixed = draft(dir, &q)?;
    q.as_object_mut().unwrap().remove("no_model");
    let ordinary = draft(dir, &q)?;
    assert_eq!(
        fixed["base"],
        hash(json!(["no-model-v1", ordinary["base"]]).to_string())
    );
    assert_ne!(fixed["base"], ordinary["base"]);
    let mut stale = grant(&fixed);
    stale["digest"] = ordinary["base"].clone();
    assert_eq!(ipc(dir, &stale)?["ok"], false);
    for flag in [json!(false), json!(true), Value::Null] {
        let mut invalid = grant(&fixed);
        invalid["no_model"] = flag;
        assert_eq!(ipc(dir, &invalid)?["ok"], false);
    }
    let after = ipc(dir, &json!({"op":"list","view":{"focus":fixed["id"]}}))?;
    assert!(after["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["state"] == "draft" && t["attempt"] == 0));
    Ok(())
}

#[test]
fn unsupported_inference_policy_never_creates_a_task() -> Result<()> {
    let tmp = tempdir()?;
    let mut q = request(SOURCE, CHECKS);
    let mut invalid = vec![json!({"op":"create","goal":"demo","no_model":true})];
    for flag in [json!(false), json!(1), json!("true"), Value::Null] {
        q["no_model"] = flag;
        invalid.push(q.clone());
    }
    q.as_object_mut().unwrap().remove("no_model");
    q["input"]["no_model"] = json!(true);
    invalid.push(q);
    for q in invalid {
        let r = ipc(tmp.path(), &q)?;
        assert_eq!(r["ok"], false);
        assert!(r.get("created_id").is_none());
        assert_eq!(r["tasks"], json!([]));
    }
    Ok(())
}

#[test]
fn public_points_use_the_export_name_and_reject_conflicting_totals() {
    // The origin and three coordinate vectors determine all four coefficients.
    let rows = examples::extract(CHECKS, "pay.ts").unwrap();
    assert_eq!(rows.len(), 7);
    assert_eq!((rows[0].line, rows[0].end_line), (4, 7));
    for r in rows {
        assert_eq!(r.function, "payout");
        let [h, b, f] = r.args[..] else {
            panic!("expected three inputs")
        };
        assert_eq!(r.expected, 7 * h + 2 * b - 4 * f + 5);
    }
    let conflict = format!("{CHECKS}assert.strictEqual(settle(0, 0, 0), 9)\n");
    assert!(examples::extract(&conflict, "pay.ts").is_none());
}

// None means that no candidate should be tried. A failed candidate still
// needs its own byte-bound failure receipt, but cannot be staged for review.
fn verify(q: Value, candidate: Option<bool>) -> Result<Vec<Value>> {
    let tmp = tempdir()?;
    let dir = tmp.path();
    let draft = draft(dir, &q)?;
    assert_eq!(draft["no_model"], true);
    let r = ipc(dir, &grant(&draft))?;
    assert_eq!(r["ok"], true, "{}", r["error"]);
    let t = &r["tasks"][0];
    assert_eq!(r["focus"], draft["id"]);
    assert_eq!(t["id"], draft["id"]);
    assert_eq!(t["base"], draft["base"]);
    assert_eq!(t["no_model"], true);
    assert_eq!(t["attempt"], 1);
    assert_eq!(t["usage"]["input"], 0);
    assert_eq!(t["usage"]["output"], 0);
    assert!(t.get("usage_pending").is_none());
    assert!(t["events"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["usage_pending"] != "model"));
    let review = candidate == Some(true);
    assert_eq!(
        t["state"],
        if review { "review" } else { "failed" },
        "{}",
        t["events"]
    );

    let id = draft["id"].as_str().unwrap();
    let db = Store::open(dir)?.db;
    let original: String = db.query_row("SELECT body FROM inputs WHERE task=?", [id], |row| {
        row.get(0)
    })?;
    assert_eq!(serde_json::from_str::<Value>(&original)?, q["input"]);
    let source = q["input"]["source"].as_str().unwrap();
    let mut query = db.prepare(
        "SELECT r.body,v.patch FROM receipts r LEFT JOIN versions v
        USING (task,attempt,seq) WHERE r.task=? AND r.attempt=1 ORDER BY r.seq",
    )?;
    let mut rows = query.query([id])?;
    let mut receipts = Vec::new();
    while let Some(row) = rows.next()? {
        let rec: Value = serde_json::from_str(&row.get::<_, String>(0)?)?;
        let patch: Option<String> = row.get(1)?;
        let i = receipts.len();
        assert_eq!(rec["snapshot"], draft["base"]);
        assert_eq!(rec["stage"], t["checks"][i]["stage"]);
        assert_eq!(rec["passed"], t["checks"][i]["passed"]);
        assert_eq!(rec["output"], hash(rec["observed"].to_string()));
        assert!(rec["metrics"]["error"].is_null());
        if i == 0 {
            assert_eq!(rec["stage"], "baseline");
            assert_eq!(rec["source"], hash(source));
            assert_eq!(rec["passed"], false);
            assert_eq!(rec["observed"][1], "ERR_ASSERTION");
            assert!(patch.is_none() && rec["patch"].is_null());
        } else {
            let patch = patch.unwrap();
            assert_eq!(rec["stage"], "candidate");
            assert_eq!(rec["source"], hash(source.replace(ORIGINAL, CORRECTED)));
            assert_eq!(rec["passed"], candidate.unwrap());
            assert_eq!(rec["patch"], hash(&patch));
            assert!(patch.starts_with("--- a/pay.ts\n+++ b/pay.ts\n"));
            assert!(patch.contains(&format!(
                "-  return {ORIGINAL};\r\n+  return {CORRECTED};\r\n"
            )));
            if review {
                assert_eq!(t["patch"], patch);
                assert_eq!(t["artifact"], rec["patch"]);
                assert_eq!(r["memory"][0]["task_id"], t["id"]);
                assert_eq!(r["memory"][0]["revision"], rec["scope"]);
            }
        }
        receipts.push(rec);
    }
    assert_eq!(receipts.len(), 1 + usize::from(candidate.is_some()));
    assert_eq!(t["checks"].as_array().unwrap().len(), receipts.len());
    if !review {
        assert_eq!(t["patch"], "");
        assert_eq!(t["artifact"], "");
        assert_eq!(r["memory"], json!([]));
    }
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        assert!(!matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("patch" | "ts")
        ));
    }
    eprintln!("Candidate {candidate:?}, usage {}", t["usage"]);
    Ok(receipts)
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn independent_coefficients_and_offset_are_verified_with_crlf_intact() -> Result<()> {
    let receipts = verify(request(SOURCE, CHECKS), Some(true))?;
    assert_eq!(receipts[1]["observed"], json!([true]));
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn six_distinct_but_collinear_points_do_not_authorize_a_guess() -> Result<()> {
    let mut checks = CHECKS.split_once("\n\n").unwrap().0.to_owned();
    for i in 0..6 {
        checks.push_str(&format!(
            "\nassert.strictEqual(settle({i}, {}, {}), {})",
            2 * i,
            3 * i,
            5 - i
        ));
    }
    assert_eq!(examples::extract(&checks, "pay.ts").unwrap().len(), 6);
    verify(request(SOURCE, &checks), None)?;
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn a_perfect_numeric_fit_can_break_a_previously_passing_public_check() -> Result<()> {
    // The original pays 18 at (2,1,3). The unique numeric fit pays 9.
    let source = format!("{SOURCE}export function retained(plan: string) {{\r\n  return plan === 'legacy' && payout(2, 1, 3) === 18\r\n}}\r\n");
    let checks = CHECKS
        .replace("payout as settle", "payout as settle, retained")
        .replace(
            "\n\n",
            "\nassert.strictEqual(retained('legacy'), true, 'legacy payout changed')\n\n",
        );
    assert_eq!(examples::extract(&checks, "pay.ts").unwrap().len(), 7);
    let receipts = verify(request(&source, &checks), Some(false))?;
    // Some Node versions append a diff to the supplied message.
    assert!(receipts[0]["observed"][2]
        .as_str()
        .unwrap()
        .starts_with("first shift"));
    assert_eq!(receipts[1]["observed"][1], "ERR_ASSERTION");
    assert!(receipts[1]["observed"][2]
        .as_str()
        .unwrap()
        .starts_with("legacy payout changed"));
    Ok(())
}
