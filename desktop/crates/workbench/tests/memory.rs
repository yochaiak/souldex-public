//! Deterministic development receipts in temporary stores only.
use anyhow::Result;
use rusqlite::params;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store, Task};
use tempfile::tempdir;

fn candidate(s: &mut Store) -> Result<(Task, Value)> {
    s.request(&json!({"op":"create","goal":"Repair the calculation","input":{
        "target":"price.ts","source":"export const price=1\n","test_name":"price.test.ts",
        "test":"import assert from 'node:assert/strict'; import {price} from './price.ts'; assert.equal(price,2)"
    }}))?;
    let mut t = s.all()?.remove(0);
    t.attempt = 1;
    t.state = "review".into();
    t.patch="--- a/price.ts\n+++ b/price.ts\n@@ -1 +1 @@\n-export const price=1\n+export const price=2\n".into();
    t.artifact = hash(&t.patch);
    let scope = hash("synthetic receipt");
    for (kind, detail) in [
        ("verifying", "Checks passed".to_string()),
        ("evidence", format!("PASS · [true]\n{scope}")),
    ] {
        t.events.push(
            json!({"sequence":t.events.len()+1,"base":t.base,"attempt":1,"kind":kind,"at":1,
            "detail":detail,"previous":hash(t.events.last().unwrap().to_string())}),
        );
    }
    let body = serde_json::to_string(&t)?;
    let receipt = json!({"stage":"candidate","passed":true,"scope":scope,"snapshot":t.base,"patch":t.artifact,
        "source":hash("export const price=2\n"),"tool":broker::GUEST,"observed":[true],"output":hash("[true]"),
        "metrics":{"guest_cpu_us":1034,"guest_peak_kib":111}});
    s.db.execute(
        "UPDATE tasks SET body=?,digest=? WHERE id=?",
        params![body, hash(&body), t.id],
    )?;
    s.db.execute(
        "INSERT INTO receipts VALUES(?,1,2,?)",
        params![t.id, receipt.to_string()],
    )?;
    s.db.execute(
        "INSERT INTO versions VALUES(?,1,2,?,?)",
        params![t.id, t.artifact, t.patch],
    )?;
    Ok((t, receipt))
}

#[test]
fn identical_repairs_keep_their_own_evidence_and_ambiguous_legacy_stays_unlinked() -> Result<()> {
    let temp = tempdir()?;
    let mut s = Store::open(temp.path())?;
    let (first, rec) = candidate(&mut s)?;
    let scope = rec["scope"].as_str().unwrap();
    let id = s.remember_verified(&first, scope)?;
    assert!(s.remember_verified(&first, scope).is_err());
    let note = s.facts("price")?.remove(0);
    assert_eq!(note["task_id"], first.id);
    assert_eq!(note["artifact"], first.artifact);
    assert_eq!(note["attempt"], 1);
    assert_eq!(note["target"], "price.ts");
    assert_eq!(note["test_name"], "price.test.ts");
    // A legacy row contains a scope, with no task/attempt identifier.
    s.db.execute("INSERT INTO facts(id,body,source,revision) SELECT 'aa1133445566778899000000',body,source,revision FROM facts WHERE id=?",[&id])?;
    assert_eq!(s.facts("")?[0]["task_id"], first.id);
    let (second, _) = candidate(&mut s)?;
    let other = s.remember_verified(&second, scope)?;
    assert_ne!(id, other);
    let visible = ipc(temp.path(), &json!({"op":"list"}))?["memory"].clone();
    assert_eq!(visible[0]["task_id"], second.id);
    assert_eq!(visible[1]["source"], "verified-tool");
    assert!(visible[1].get("task_id").is_none());
    assert_eq!(visible[2]["task_id"], first.id);
    assert!(s
        .request(&json!({"op":"revise","id":id,"text":"Another claim"}))
        .is_err());
    s.request(&json!({"op":"forget","id":id}))?;
    assert!(s.remember_verified(&first, scope).is_err());
    assert_eq!(s.facts("price")?.len(), 1);
    assert_eq!(s.facts("price")?[0]["id"], other);
    Ok(())
}

#[test]
fn unsupported_claims_invalid_receipts_and_retired_attempts_never_get_a_link() -> Result<()> {
    let temp = tempdir()?;
    let mut s = Store::open(temp.path())?;
    let (t, rec) = candidate(&mut s)?;
    let scope = rec["scope"].as_str().unwrap();
    assert!(s
        .remember("Arbitrary claim", "verified-tool", scope, None)
        .is_err());
    assert!(s.remember_verified(&t, &hash("other")).is_err());
    let mut stale = t.clone();
    stale.attempt += 1;
    assert!(s.remember_verified(&stale, scope).is_err());
    for (field, bad) in [
        ("stage", json!("baseline")),
        ("passed", json!(false)),
        ("snapshot", json!(hash("other"))),
        ("patch", json!(hash("other"))),
        ("observed", json!([false])),
        ("tool", json!("untrusted")),
    ] {
        let mut altered = rec.clone();
        altered[field] = bad;
        s.db.execute("UPDATE receipts SET body=?", [altered.to_string()])?;
        assert!(s.remember_verified(&t, scope).is_err(), "{field}");
    }
    s.db.execute("UPDATE receipts SET body=?", [rec.to_string()])?;
    let id = s.remember_verified(&t, scope)?;
    for mutation in [
        "UPDATE versions SET patch='different'",
        "UPDATE receipts SET attempt=2",
        "UPDATE receipts SET body=json_set(body,'$.metrics.guest_peak_kib',112)",
        "UPDATE receipts SET body=json_set(body,'$.passed',0)",
        "UPDATE facts SET body='not the recorded claim'",
        "UPDATE facts SET revision='wrong scope'",
        "DELETE FROM receipts",
        "INSERT INTO receipts SELECT task,attempt,seq+1,body FROM receipts",
    ] {
        s.db.execute_batch("SAVEPOINT tamper")?;
        s.db.execute(mutation, [])?;
        let note = s.facts("")?.remove(0);
        assert_eq!(note["source"], "unverified", "{mutation}");
        assert!(note.get("task_id").is_none());
        s.db.execute_batch("ROLLBACK TO tamper; RELEASE tamper;")?;
    }
    s.db.execute("DELETE FROM versions", [])?;
    s.request(&json!({"op":"forget","id":id}))?;
    assert!(s.facts("")?.is_empty());
    Ok(())
}

#[test]
fn corrections_are_atomic_user_authored_and_disallow_stale_overwrites() -> Result<()> {
    let temp = tempdir()?;
    let mut s = Store::open(temp.path())?;
    let old = s.remember("ראשון", "user", "explicit", None)?;
    s.db.execute_batch("CREATE TRIGGER reject_new BEFORE INSERT ON facts BEGIN SELECT RAISE(ABORT,'test rollback'); END;")?;
    assert!(s
        .remember("replacement", "user", "explicit", Some(&old))
        .is_err());
    assert_eq!(s.facts("ראשון")?[0]["id"], old);
    s.db.execute_batch("DROP TRIGGER reject_new;")?;
    let edit = json!({"op":"revise","id":old,"text":"תיקון"});
    s.request(&edit)?;
    assert!(s.request(&edit).is_err());
    assert!(s.facts("ראשון")?.is_empty());
    let new = s.facts("תיקון")?.remove(0);
    assert_ne!(new["id"], old);
    assert_eq!(new["source"], "user");
    assert!(new.get("task_id").is_none());
    s.request(&json!({"op":"forget","id":new["id"]}))?;
    drop(s);
    assert!(Store::open(temp.path())?.facts("")?.is_empty());
    Ok(())
}
