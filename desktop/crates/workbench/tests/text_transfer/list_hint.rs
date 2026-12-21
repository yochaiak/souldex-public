//! Project memory can explain a choice but never selects it. Use a fresh
//! project and verified edits to distinct exports throughout this exercise.
use super::*;

fn request(t: &Value) -> Value {
    json!({"op":"list_hint","id":t["id"],"digest":t["base"],"state":"failed",
        "attempt":t["attempt"],"view":{"focus":t["id"]}})
}

fn choice() -> Value {
    json!({
        "tree":true, "target":"src/tags.js","test_name":"tests/tags.js",
        "source":"export const distinctTags = tags => Array.from(new Set(tags))\n",
        "test":r#"import {deepStrictEqual as eq} from 'node:assert'
import {distinctTags as clean} from '../src/tags.js'
eq(clean(['R','r','s']), ['R','s'])
eq(clean(['t','T']), ['t'])
eq(clean(['one','two','one']), ['one','two'])
"#})
}

fn inspect(dir: &Path, task: &Value, matches: Value, excluded: Value) -> Result<()> {
    let mut probes = vec![task["question"]["probe"].clone()];
    if let Some(more) = task["question"]["extra"].as_array() {
        probes.extend_from_slice(more);
    }
    assert_eq!(
        ipc(dir, &request(task))?,
        json!({"ok":true,"list_hint":{
        "id":task["id"],"digest":task["base"],"state":"failed","attempt":task["attempt"],
        "probes":probes,"matches":matches,"excluded":excluded}})
    );
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn list_hint_replays_different_exports_and_retracts_matches_and_disagreements() -> Result<()> {
    let temp = tempdir()?;
    let dir = temp.path();
    let all = json!({"tree":true,"target":"labels.ts","test_name":"labels.test.ts",
        "source":include_str!("../../../../examples/repair/labels/labels.ts"),
        "test":include_str!("../../../../examples/repair/labels/labels.test.ts")});
    let verify = |input: &Value| -> Result<(Value, Value)> {
        let result = run(dir, LIST_GOAL, input, &[false, true])?;
        let t = &result["tasks"][0];
        assert_eq!(t["state"], "review", "{}", t["events"]);
        assert_eq!(t["id"], result["memory"][0]["task_id"]);
        assert_eq!(t["artifact"], result["memory"][0]["artifact"]);
        Ok((t.clone(), result["memory"][0]["id"].clone()))
    };
    let forget = |fact: &Value| -> Result<()> {
        assert_eq!(ipc(dir, &json!({"op":"forget","id":fact}))?["ok"], true);
        Ok(())
    };
    let (old, fact) = verify(&all)?;
    let first = run(dir, LIST_GOAL, &choice(), &[false])?;
    let t = &first["tasks"][0];
    assert_eq!(t["state"], "failed");
    assert_eq!(t["question"]["probe"], "empty");
    assert_eq!(t["question"]["extra"], json!(["trim", "nfc"]));
    assert!(first.get("list_hint").is_none() && t.get("list_hint").is_none());
    let prior = |t: &Value| {
        json!({"answers":[true,true,true],"origin":t["id"],
        "artifact":t["artifact"],"function":"uniqueLabels","examples":7})
    };
    let list = || ipc(dir, &json!({"op":"list","view":{"focus":t["id"]}}));
    let before = list()?;
    inspect(dir, t, json!([prior(&old)]), Value::Null)?;
    assert_eq!(list()?, before);
    let q = request(t);
    assert!(ipc(tempdir()?.path(), &q).is_err());
    for (key, v) in [
        ("op", json!("filename_hint")),
        ("attempt", json!(2)),
        ("state", json!("draft")),
        ("digest", json!(hash("stale"))),
        ("origin", old["id"].clone()),
        ("view", json!({"focus":old["id"]})),
        ("view", json!({"focus":t["id"],"query":""})),
    ] {
        let mut bad = q.clone();
        bad[key] = v;
        assert!(ipc(dir, &bad).is_err(), "{key}");
    }

    let inverse = json!({"tree":true,"target":"stamp.ts","test_name":"stamps.ts",
        "source":"export function stamp(entries: string[]): string[] { return [...new Set(entries)] }\n",
        "test":r#"import strict from 'node:assert/strict'
import {stamp} from './stamp.ts'
strict.deepEqual(stamp(['A','a','c']), ['A','c'])
strict.deepEqual(stamp(['']), [''])
strict.deepEqual(stamp([' P ']), [' P '])
strict.deepEqual(stamp(['Å','A\u030a']), ['Å','A\u030a'])
"#});
    let (other, keep) = verify(&inverse)?;
    let alternative = |answers: Vec<bool>| {
        json!({"answers":answers,"origin":other["id"],
        "artifact":other["artifact"],"function":"stamp","examples":4})
    };
    let no = alternative(vec![false; 3]);
    let (newer, recent) = verify(&all)?;
    inspect(dir, t, json!([no, prior(&newer)]), Value::Null)?;
    forget(&recent)?;
    inspect(dir, t, json!([no, prior(&old)]), Value::Null)?;

    let mut guarded = choice();
    guarded["regression"] = json!({"name":"tests/retain.js","text":r#"import ok from 'node:assert/strict'
import {distinctTags as tag} from '../src/tags.js'
ok.deepEqual(tag(['x']), ['x'])
ok.deepEqual(tag(['']), [''])
"#});
    let target = run(dir, LIST_GOAL, &guarded, &[false, true])?;
    let pending = &target["tasks"][0];
    assert_eq!(pending["question"]["probe"], "trim");
    assert_eq!(pending["question"]["extra"], json!(["nfc"]));
    let remaining = json!([alternative(vec![false; 2])]);
    let guard = json!({"role":"regression","line":4});
    inspect(dir, pending, remaining.clone(), guard.clone())?;

    // The newest otherwise verified rule preserves case and conflicts at
    // the first primary assertion, although its projected choices match.
    let mut mismatch = all.clone();
    mismatch["source"] = json!("export const uniqueLabels = (s: string[]) => [...new Set(s)]\n");
    mismatch["test"] = json!(
        r#"import strict from 'node:assert/strict'
import {uniqueLabels as f} from './labels.ts'
strict.deepEqual(f([' P ', 'P', 'Q']), ['P','Q'])
strict.deepEqual(f(['A','a']), ['A','a'])
strict.deepEqual(f(['']), [])
strict.deepEqual(f(['Å','A\u030a']), ['Å'])
"#
    );
    let (_, bad) = verify(&mismatch)?;
    let clash = json!({"role":"test","line":3});
    inspect(dir, t, json!([no, prior(&old)]), clash.clone())?;
    inspect(dir, pending, remaining.clone(), clash)?;
    forget(&bad)?;
    inspect(dir, pending, remaining.clone(), guard)?;
    forget(&fact)?;
    inspect(dir, pending, remaining, Value::Null)?;
    forget(&keep)?;
    inspect(dir, t, json!([]), Value::Null)?;
    let final_read = list()?;
    assert_eq!(final_read["tasks"].as_array().unwrap().len(), 6);
    assert_eq!(
        final_read["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == t["id"])
            .unwrap(),
        t
    );
    assert_eq!(final_read["memory"], json!([]));
    Ok(())
}
