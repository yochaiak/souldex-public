//! Bounded desktop reads over disposable stores with deterministic row ordering.
use anyhow::Result;
use rusqlite::{params, TransactionBehavior};
use serde_json::{json, Value};
use souldex_workbench::{hash, ipc, Store, Usage, SOURCE};
use std::path::Path;
use tempfile::tempdir;

fn id(i: usize) -> String {
    format!("{i:024x}")
}
fn seed(s: &mut Store, n: usize) -> Result<()> {
    let base = hash(SOURCE);
    s.change(|s|{
        let mut insert=s.db.prepare("INSERT INTO tasks VALUES(?,?,?)")?;
        for i in 1..=n {
            let patch=format!("patch-private-{i:03}");
            let mut events=Vec::new();
            let mut prev=String::new();
            let count=if i==3{183}else{2};
            for seq in 1..=count{
                let event=json!({"at":1,"kind":"review","attempt":1,"base":base,"sequence":seq,"previous":prev,"detail":format!("private-event-{i:03}")});
                prev=hash(event.to_string());
                events.push(event);
            }
            let title=if i==4{"ÉDITION תיקון".to_owned()}else{format!("Fixture {i:03}")};
            let row=json!({"id":id(i),"title":title,"locale":"en","project":"Sandbox","state":"review","attempt":1,"created":1,
                "base":base,"patch":patch,"artifact":hash(&patch),"events":events,"usage":Usage::default(),"pid":0,"expires":0});
            let body=row.to_string();
            insert.execute(params![id(i),body,hash(&body)])?;
        }
        Ok(())
    })
}
fn send(dir: &Path, q: Value) -> Result<Value> {
    let result = ipc(dir, &q)?;
    assert_eq!(result["ok"], true, "{}", result["error"]);
    Ok(result)
}
fn page(dir: &Path, view: Value) -> Result<Value> {
    send(dir, json!({"op":"list","view":view}))
}
fn find<'a>(reply: &'a Value, id: &Value) -> &'a Value {
    reply["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .unwrap()
}
fn summary(task: &Value) {
    assert_eq!(task["summary"], true);
    assert_eq!(task["patch"], "");
    assert_eq!(task["events"], json!([]));
    assert_eq!(task["checks"], json!([]));
}
fn request(op: &str, t: &Value) -> Value {
    json!({"op":op,"id":t["id"],"digest":t["base"],"view":{"focus":"","query":"no-matching-title"}})
}
fn create() -> Value {
    json!({"op":"create","goal":"Fix freight","locale":"en","view":{"focus":"","query":"no-matching-title"},"input":{
        "target":"shipping.ts","test_name":"shipping.test.ts",
        "source":include_str!("../../../examples/repair/shipping.ts"),
        "test":include_str!("../../../examples/repair/shipping.test.ts"),
        "dependencies":[{"name":"freight-policy.mjs","text":"export const unit = 1\n"}]
    }})
}

#[test]
fn status_search_matches_on_both_sides_of_the_page_boundary() -> Result<()> {
    for count in [40, 41] {
        let d = tempdir()?;
        let mut store = Store::open(d.path())?;
        seed(&mut store, count)?;
        for term in ["מוכנה לסקירה", "ready FOR REVIEW", "invoice.ts", "review"] {
            let result = page(
                d.path(),
                json!({"query":format!("fixture {} {term}",id(1)),"focus":""}),
            )?;
            assert_eq!(result["recent_count"], 1);
            assert_eq!(result["tasks"][0]["id"], id(1));
            summary(&result["tasks"][0]);
        }
        for term in ["ממתינה לאישור", "awaiting approval", "private-event"] {
            let result = page(d.path(), json!({"query":term,"focus":""}))?;
            assert_eq!(result["recent_count"], 0);
        }
    }
    Ok(())
}

#[test]
fn pages_focus_events_search_and_legacy_shape() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let empty = page(dir, json!({}))?;
    assert_eq!(empty["focus"], "");
    assert_eq!(empty["recent_count"], 0);
    assert_eq!(empty["more_tasks"], false);
    let mut s = Store::open(dir)?;
    seed(&mut s, 95)?;
    let head = page(dir, json!({}))?;
    assert_eq!(head["focus"], id(95));
    assert_eq!(head["tasks"][0]["patch"], "patch-private-095");
    assert_eq!(head["tasks"][39]["id"], id(56));
    assert_eq!(head["recent_count"], 40);
    assert_eq!(head["more_tasks"], true);
    assert!(!head.to_string().contains("patch-private-094"));
    assert!(!head.to_string().contains("private-event-094"));
    for t in &head["tasks"].as_array().unwrap()[1..] {
        summary(t)
    }
    let next = page(dir, json!({"before":id(56),"focus":""}))?;
    assert_eq!(next["focus"], "");
    assert_eq!(next["tasks"][0]["id"], id(55));
    assert_eq!(next["tasks"][39]["id"], id(16));
    assert_eq!(next["tasks"].as_array().unwrap().len(), 40);
    assert!(!next.to_string().contains("patch-private"));
    let last = page(dir, json!({"before":id(16),"focus":id(95)}))?;
    assert_eq!(last["recent_count"], 15);
    assert_eq!(last["tasks"][15]["id"], id(95));
    assert_eq!(last["more_tasks"], false);
    for (before, start, length) in [(184, 104, 80), (104, 24, 80), (24, 1, 23), (1, 0, 0)] {
        let p = page(dir, json!({"focus":id(3),"events_before":before}))?;
        let focused = &p["tasks"][40];
        assert_eq!(focused["id"], id(3));
        assert_eq!(focused["event_total"], 183);
        assert_eq!(focused["event_start"], start);
        let events = focused["events"].as_array().unwrap();
        assert_eq!(events.len(), length);
        for (idx, event) in events.iter().enumerate() {
            assert_eq!(event["sequence"], start + idx);
        }
    }
    let search = page(dir, json!({"query":"תיקון édit sandbox","focus":""}))?;
    assert_eq!(search["recent_count"], 1);
    assert_eq!(search["tasks"][0]["id"], id(4));
    assert_eq!(
        page(dir, json!({"query":"private-event","focus":""}))?["recent_count"],
        0
    );
    let legacy = send(dir, json!({"op":"list"}))?;
    assert!(legacy.get("focus").is_none());
    assert_eq!(legacy["tasks"].as_array().unwrap().len(), 95);
    assert_eq!(
        find(&legacy, &json!(id(3)))["events"]
            .as_array()
            .unwrap()
            .len(),
        183
    );
    Ok(())
}

#[test]
fn projected_writes_source_and_explicit_links() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let added = send(dir, create())?;
    assert_eq!(added["focus"], added["created_id"]);
    assert_eq!(added["recent_count"], 0);
    let parent = &added["tasks"][0];
    let source = send(dir, request("source", parent))?;
    assert_eq!(source["editable"]["id"], parent["id"]);
    summary(find(&source, &parent["id"]));
    let mut q = request("branch", parent);
    q["replacement"] = json!("export const shippingFee = () => 5\n");
    let reply = send(dir, q)?;
    assert_eq!(reply["focus"], reply["created_id"]);
    let child = find(&reply, &reply["focus"]);
    assert_eq!(child["parent_id"], parent["id"]);
    summary(find(&reply, &parent["id"]));
    let search = page(
        dir,
        json!({"query":"FILES shipping.TEST POLICY draft fix","focus":""}),
    )?;
    assert_eq!(search["recent_count"], 2);
    let off = page(dir, json!({"focus":child["id"],"query":"outside"}))?;
    summary(find(&off, &parent["id"]));
    assert!(off.get("editable").is_none());
    assert!(!off.to_string().contains("=> 5"));
    Ok(())
}

#[test]
fn memory_pages_cross_a_forgotten_cursor_and_search_all_matching_terms() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let mut s = Store::open(dir)?;
    let keys = s.change(|s| {
        (0..87)
            .map(|i| s.remember(&format!("תיקון Note-{i:03}"), "user", "explicit", None))
            .collect::<Result<Vec<_>>>()
    })?;
    let head = page(dir, json!({}))?;
    assert_eq!(head["more_memory"], true);
    assert_eq!(head["memory"].as_array().unwrap().len(), 40);
    assert_eq!(head["memory"][39]["id"], keys[47]);
    let next = send(
        dir,
        json!({"op":"forget","id":keys[47],"view":{"memory_before":keys[47],"memory_filter":"notes"}}),
    )?;
    assert_eq!(next["memory"][0]["id"], keys[46]);
    assert_eq!(next["memory"][39]["id"], keys[7]);
    let last = page(dir, json!({"memory_before":keys[7]}))?;
    assert_eq!(last["memory"].as_array().unwrap().len(), 7);
    assert_eq!(last["more_memory"], false);
    assert_eq!(
        page(dir, json!({"memory_filter":"verified"}))?["memory"],
        json!([])
    );
    let found = page(dir, json!({"memory_query":"note-00 תיקון"}))?;
    assert_eq!(found["memory"].as_array().unwrap().len(), 10);
    Ok(())
}

#[test]
fn malformed_or_missing_cursors_reject_before_writing() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    for view in [
        json!(null),
        json!([]),
        json!({"unexpected":true}),
        json!({"focus":null}),
        json!({"focus":"A".repeat(24)}),
        json!({"before":"local"}),
        json!({"memory_filter":"all "}),
        json!({"memory_before":"v1-abc"}),
        json!({"query":"x".repeat(513)}),
        json!({"memory_query":"א".repeat(257)}),
        json!({"events_before":0}),
        json!({"events_before":2.4}),
        json!({"events_before":"2"}),
        json!({"focus":id(900)}),
        json!({"before":id(901)}),
        json!({"memory_before":id(902)}),
    ] {
        let reply = ipc(
            dir,
            &json!({"op":"create","goal":"must not persist","view":view}),
        );
        assert!(reply.is_err() || reply?["ok"] == false, "{view}");
    }
    assert!(Store::open(dir)?.all()?.is_empty());
    Ok(())
}

#[test]
fn off_page_recovery_integrity_and_cancellation_redaction() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let mut s = Store::open(dir)?;
    seed(&mut s, 55)?;
    let mut interrupted = s.load(&id(1))?;
    interrupted.state = "running".into();
    let raw = serde_json::to_string(&interrupted)?;
    s.db.execute(
        "UPDATE tasks SET body=?,digest=? WHERE id=?",
        params![raw, hash(&raw), id(1)],
    )?;
    page(dir, json!({"focus":""}))?;
    assert_eq!(s.load(&id(1))?.state, "paused");
    let parent = page(dir, json!({"focus":id(2)}))?;
    let old = find(&parent, &json!(id(2)));
    let mut cancel = request("cancel", old);
    cancel["view"]["focus"] = json!(id(2));
    let response = send(dir, cancel)?;
    let cancelled = find(&response, &json!(id(2)));
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(cancelled["patch"], "");
    assert!(!response.to_string().contains("private-event-002"));
    s.db.execute("UPDATE tasks SET digest='invalid' WHERE id=?", [id(4)])?;
    let tx =
        s.db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    assert!(page(dir, json!({"focus":""})).is_ok());
    tx.commit()?;
    assert!(page(dir, json!({"focus":id(4)})).is_err());
    assert!(ipc(dir, &json!({"op":"list"})).is_err());
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn unrelated_pages_retain_verified_notes_and_explicit_recall_links() -> Result<()> {
    let d = tempdir()?;
    let dir = d.path();
    let draft = send(dir, create())?;
    let origin = &draft["tasks"][0];
    let mut run = request("run", origin);
    run["view"]["focus"] = origin["id"].clone();
    let checked = send(dir, run)?;
    let verified = find(&checked, &origin["id"]);
    assert_eq!(verified["state"], "review");
    assert_eq!(verified["usage"]["input"], 0);
    assert_eq!(verified["checks"].as_array().unwrap().len(), 2);
    let memory_id = &checked["memory"][0]["id"];
    let mut store = Store::open(dir)?;
    seed(&mut store, 45)?;
    let view = page(
        dir,
        json!({"focus":"","memory_filter":"verified","memory_query":"test shipping"}),
    )?;
    assert_eq!(view["memory"][0]["task_id"], origin["id"]);
    assert_eq!(view["memory"][0]["artifact"], verified["artifact"]);
    assert_eq!(view["tasks"].as_array().unwrap().len(), 40);
    assert!(view["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .all(|t| t["id"] != origin["id"]));
    assert!(!view.to_string().contains("if (subtotal"));
    let another = send(dir, create())?;
    let parent = &another["tasks"][0];
    let proposed = send(dir, request("recall", parent))?;
    assert_eq!(proposed["recall"]["state"], "ready");
    assert_eq!(proposed["recall"]["origin"], origin["id"]);
    summary(find(&proposed, &origin["id"]));
    summary(find(&proposed, &parent["id"]));
    let mut replay = request("reuse", parent);
    replay["ticket"] = proposed["recall"]["ticket"].clone();
    let child = send(dir, replay)?;
    assert_eq!(child["focus"], child["created_id"]);
    assert_eq!(child["recent_count"], 0);
    summary(find(&child, &origin["id"]));
    summary(find(&child, &parent["id"]));
    assert_eq!(child["tasks"].as_array().unwrap().len(), 3);
    assert_eq!(
        page(dir, json!({"memory_before":memory_id}))?["memory"],
        json!([])
    );
    store.db.execute(
        "UPDATE versions SET patch='tampered' WHERE task=?",
        [origin["id"].as_str().unwrap()],
    )?;
    let invalid = page(dir, json!({"focus":"","memory_filter":"verified"}))?;
    assert_eq!(invalid["memory"], json!([]));
    let all = page(dir, json!({"focus":""}))?;
    assert_eq!(all["memory"][0]["source"], "unverified");
    assert!(all["memory"][0].get("task_id").is_none());
    Ok(())
}
