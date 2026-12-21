//! A local repair must pass the submitted suite before any extra examples
//! can be run. These are public development fixtures, never grader cases.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};

struct Case {
    file: &'static str,
    source: &'static str,
    test: &'static str,
    extra: &'static str,
}

#[test]
#[ignore = "uses the offline guest, no model"]
fn additional_points_are_checked_after_the_proposal_is_locked() -> Result<()> {
    let examples=[
        Case{file:"duration.ts",
            source:include_str!("../../../examples/repair/duration.ts"),
            test:include_str!("../../../examples/repair/duration.test.ts"),
            extra:"[toSeconds(9,15),toSeconds(-1,60),toSeconds(180,0),toSeconds(0,0)]"},
        Case{file:"timecode.ts",
            source:include_str!("../../../examples/repair/timecode.ts"),
            test:include_str!("../../../examples/repair/timecode.test.ts"),
            extra:"[offsetSeconds(1,61,7),offsetSeconds(-1,-1,-1),offsetSeconds(0,0,0),later(7,6)]"},
        Case{file:"packing.ts",
            source:include_str!("../../../examples/repair/cartons/updated/packing.ts"),
            test:include_str!("../../../examples/repair/cartons/updated/packing.test.ts"),
            extra:"[cartons(718,11),cartons(36,3),cartons(0,22),isFragile('glass')]"},
        Case{file:"signed.ts", source:"export const negate = (x:number) => x * 2\n",
            test:"import assert from 'node:assert/strict'\nimport {negate} from './signed.ts'\nassert.equal(negate(1),-1)\nassert.equal(negate(2),-2)\nassert.equal(negate(0),0)\n",
            extra:"[negate(-12),negate(6),negate(23),Object.is(negate(0),0)]"},
    ];
    let mut files = json!({});
    let mut calls = Vec::new();
    for case in examples {
        let tmp = tempfile::tempdir()?;
        let draft = ipc(
            tmp.path(),
            &json!({"op":"create","locale":"en","goal":"Repair the failing calculation","no_model":true,"view":{},
            "input":{"source":case.source,"target":case.file,"test_name":case.file.replace(".ts",".test.ts"),"test":case.test}}),
        )?;
        let t = &draft["tasks"][0];
        assert_eq!(t["no_model"], true);
        let result = ipc(
            tmp.path(),
            &json!({"op":"run","id":t["id"],"digest":t["base"],"view":{"focus":t["id"]}}),
        )?;
        let task = &result["tasks"][0];
        assert_eq!(task["state"], "review", "{task}");
        assert_eq!(task["checks"].as_array().unwrap().len(), 2);
        assert_eq!(task["checks"][0]["passed"], false);
        assert_eq!(task["checks"][1]["passed"], true);
        assert_eq!(task["usage"]["input"], 0);
        assert_eq!(task["usage"]["output"], 0);
        let patch = task["patch"].as_str().unwrap();
        assert_eq!(task["artifact"], hash(patch));
        // Only one return line was authorized. Reconstruct it from the
        // staged patch instead of running a hand-written reference module.
        let mut hunk = patch.lines().skip(3);
        let deleted = hunk.find_map(|s| s.strip_prefix('-')).unwrap();
        let added = hunk.next().unwrap().strip_prefix('+').unwrap();
        assert!(hunk.all(|s| s.starts_with(' ')));
        assert_eq!(case.source.matches(deleted).count(), 1);
        let staged = case.source.replacen(deleted, added, 1);
        let db = Store::open(tmp.path())?;
        let raw: String = db.db.query_row(
            "SELECT body FROM receipts WHERE task=? ORDER BY seq DESC LIMIT 1",
            [t["id"].as_str().unwrap()],
            |r| r.get(0),
        )?;
        let receipt: Value = serde_json::from_str(&raw)?;
        assert_eq!(receipt["stage"], "candidate");
        assert_eq!(receipt["source"], hash(&staged));
        assert_eq!(receipt["patch"], task["artifact"]);
        assert_eq!(receipt["snapshot"], t["base"]);
        eprintln!("{} {} {}", case.file, task["usage"], added.trim());
        files[case.file] = json!(staged);
        calls.push(case.extra);
    }
    files["check.ts"]=json!(format!("import {{toSeconds}} from './duration.ts'\nimport {{offsetSeconds,later}} from './timecode.ts'\nimport {{cartons,isFragile}} from './packing.ts'\nimport {{negate}} from './signed.ts'\nconsole.log(JSON.stringify([{}]))",calls.join(",")));
    let (result, meta) = broker::guest(&files, &|| true)?;
    assert!(meta["error"].is_null(), "{meta}");
    assert_eq!(
        result,
        json!([
            [555, 0, 10800, 0],
            [7267, -3661, 0, 7],
            [66, 12, 0, true],
            [12, -6, -23, true]
        ])
    );
    eprintln!("16 additional public checks in a separate guest {meta}");
    Ok(())
}
