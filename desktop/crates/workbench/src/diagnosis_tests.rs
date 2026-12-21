//! Development-only checks in disposable stores. A counting provider makes
//! the fallback boundary observable without loading a model or inventing tokens.
use super::*;
mod conflict;

const PURE: &str = "export function total(x: number, y: number): number {\n  return x * 3 + y\n}\n";
const FIRST: &str = "assert.equal(total(1,2),7)\nassert.equal(total(1,2),5)\n";
const SECOND: &str = "assert.equal(total(1,2),5)\nassert.equal(total(1,2),7)\n";

struct StopAtRequest(usize);
impl broker::Model for StopAtRequest {
    fn infer(&mut self, _: &str, _: u64, _: u64, _: u64, _: &dyn Fn() -> bool) -> Result<Value> {
        self.0 += 1;
        bail!("Development probe reached the provider")
    }
}

fn exercise(root: &Path, source: &str, body: &str) -> Result<(String, usize)> {
    let mut store = Store::open(root)?;
    let test = format!(
        "import assert from 'node:assert/strict'\nimport {{total}} from './total.ts'\n{body}"
    );
    let id = store.create(&json!({
        "goal":"Repair the total", "locale":"en",
        "input":{"target":"total.ts","source":source,"test_name":"total.test.ts","test":test}
    }))?;
    let mut task = store.load(&id)?;
    assert!(!task.no_model && !task.manual);
    task.attempt = 1;
    task.pid = std::process::id() as i32;
    task.expires = now() + 180;
    task.step("ready", "Development grant");
    store.save(&task)?;
    let mut provider = StopAtRequest(0);
    harness::drive_with(&mut store, &task, &mut provider)?;
    let task = store.load(&id)?;
    assert!(task.patch.is_empty() && task.artifact.is_empty() && store.facts("")?.is_empty());
    let baseline: String = store.db.query_row(
        "SELECT body FROM receipts WHERE task=? AND attempt=1",
        [&id],
        |r| r.get(0),
    )?;
    let receipt: Value = serde_json::from_str(&baseline)?;
    assert_eq!(receipt["stage"], "baseline");
    assert!(checks::reproduced(&receipt["observed"]));
    eprintln!(
        "{}",
        json!({"version":env!("CARGO_PKG_VERSION"),"base":task.base,"provider_requests":provider.0,"state":task.state,"usage":task.usage})
    );
    Ok((id, provider.0))
}

#[test]
#[ignore = "requires built offline ARM64 guest"]
fn provider_dispatch_is_limited_to_unresolved_failures() -> Result<()> {
    let dynamic = PURE.replace("x * 3 + y", "x * 3 + y + counter++");
    for (source, body, requests) in [
        (PURE, FIRST, 0),
        (PURE, SECOND, 0),
        (
            ("let counter = 0\n".to_string() + &dynamic).as_str(),
            SECOND,
            1,
        ),
    ] {
        let tmp = tempfile::tempdir()?;
        let (id, actual) = exercise(tmp.path(), source, body)?;
        assert_eq!(actual, requests);
        let view = ipc(tmp.path(), &json!({"op":"list","view":{"focus":id}}))?;
        let task = &view["tasks"][0];
        assert_eq!(task["checks"].as_array().unwrap().len(), 1);
        assert_eq!(task.get("inconsistency").is_some(), requests == 0);
        assert_eq!(task.get("model_calls").is_some(), requests == 1);
    }
    Ok(())
}

#[test]
#[ignore = "requires built offline ARM64 guest"]
fn focused_pair_needs_the_original_baseline_and_current_attempt() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let (id, calls) = exercise(root, PURE, SECOND)?;
    assert_eq!(calls, 0);
    let store = Store::open(root)?;
    let task = store.load(&id)?;
    let focus = || {
        ipc(
            root,
            &json!({"op":"list","view":{"focus":id,"events_before":1}}),
        )
    };
    let pair = json!({"function":"total","args":[1,2],"primary_line":4,"primary_expected":7,"other_line":3,"other_expected":5});
    let snapshot = || {
        ipc(
            root,
            &json!({"op":"snapshot","id":id,"digest":task.base,"view":{"focus":id}}),
        )
    };
    let saved = snapshot()?;
    let test = saved["saved_input"]["input"]["test"].as_str().unwrap();
    let sites = json!({"primary":test.find(",7)").unwrap()+1,"other":test.find(",5)").unwrap()+1,
        "test_sha256":hash(test)});
    let full = focus()?;
    assert_eq!(full["tasks"][0]["inconsistency"], pair);
    assert_eq!(full["tasks"][0]["expectation_sites"], sites);
    assert_eq!(saved["saved_input"]["expectation_sites"], sites);
    for query in [
        json!({"op":"list"}),
        json!({"op":"list","view":{"focus":""}}),
    ] {
        let view = ipc(root, &query)?;
        assert_eq!(view["tasks"][0]["id"], id);
        assert!(view["tasks"][0].get("inconsistency").is_none());
        assert!(!view.to_string().contains("expectation_sites"));
        assert!(!view.to_string().contains("inconsistency_v1"));
    }
    // Change only a non-display field. A matching output preview is insufficient.
    let raw: String = store
        .db
        .query_row("SELECT body FROM receipts WHERE task=?", [&id], |r| {
            r.get(0)
        })?;
    store.db.execute(
        "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',1) WHERE task=?",
        [&id],
    )?;
    let stale = focus()?;
    assert_eq!(stale["tasks"][0]["id"], id);
    assert!(stale["tasks"][0].get("inconsistency").is_none());
    assert!(stale["tasks"][0].get("expectation_sites").is_none());
    assert!(snapshot()?["saved_input"]
        .get("expectation_sites")
        .is_none());
    assert!(stale["tasks"][0]["checks"][0].get("diagnostic").is_none());
    store
        .db
        .execute("UPDATE receipts SET body=? WHERE task=?", (&raw, &id))?;
    let mut forged = task.clone();
    forged.events.last_mut().unwrap()["inconsistency_v1"] = json!(hash("another attempt"));
    store.save(&forged)?;
    assert!(focus()?["tasks"][0].get("inconsistency").is_none());
    store.save(&task)?;
    assert_eq!(focus()?["tasks"][0]["inconsistency"], pair);
    let cancelled = ipc(
        root,
        &json!({"op":"cancel","id":id,"digest":task.base,"view":{"focus":id}}),
    )?;
    assert_eq!(cancelled["tasks"][0]["state"], "cancelled");
    assert!(cancelled["tasks"][0].get("inconsistency").is_none());
    assert!(!cancelled.to_string().contains("expectation_sites"));
    assert!(!cancelled.to_string().contains("inconsistency_v1"));
    Ok(())
}
