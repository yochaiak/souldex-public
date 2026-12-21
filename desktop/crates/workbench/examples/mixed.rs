//! Unscored controlled tasks. Only after locking a candidate run extra calls
//! in another guest. No original file or project store is used for execution.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};
use std::process::Command;

fn main() -> Result<()> {
    let directory = include_str!("../../../examples/repair/directory/catalog.ts");
    let tests = include_str!("../../../examples/repair/directory/catalog.test.ts");
    let before = format!(
        "/* {} */\r\n",
        "export function allowed(n) { return false } \n".repeat(310)
    );
    let bounds=before+"export function restricted(n: number) {\n  return n < 2\n}\n\nexport function allowed(n: number) {\n  return n > 8\n}\n\nexport function nearby(n: number) {\n  return n > 8\n}\n";
    let bounds = bounds.replace("\r\n", "\n").replace('\n', "\r\n");
    let bounds_test = r#"import {strictEqual as eq} from 'node:assert/strict'
import {allowed as accept, nearby} from './catalog.ts'
eq(nearby(8),false)
eq(accept(8),true)
eq(accept(7),false)
eq(accept(9),true)
"#;
    let changed = format!("{directory}\ndirectoryKeys = items => [...new Set(items)]\n");
    let control = std::env::args().nth(1).as_deref() == Some("--control");
    let mut rows = vec![];
    for (id, source, test, extra, expected) in [
        (
            "list",
            directory,
            tests,
            r#"import preview, { directoryKeys as d, keepSpellings, visibleCount } from './catalog.ts'
const list=Object.freeze(['e\u0301', 'é', 'É', 'É', ''])
console.log(JSON.stringify([d(list),preview(list),keepSpellings(list),visibleCount(list)]))"#,
            json!([
                ["e\u{301}", "É", ""],
                ["e\u{301}", "é", "É", "É"],
                ["e\u{301}", "é", "É", ""],
                5
            ]),
        ),
        (
            "boundary",
            bounds.as_str(),
            bounds_test,
            r#"import {restricted,allowed,nearby} from './catalog.ts'
console.log(JSON.stringify([restricted(1),restricted(2),allowed(-3),allowed(12),nearby(8),nearby(9)]))"#,
            json!([true, false, false, true, false, true]),
        ),
        ("rebound", changed.as_str(), tests, "", Value::Null),
    ] {
        let tmp = tempfile::tempdir()?;
        let q = json!({"op":"create","goal":"Repair the failing public assertion and preserve adjacent exports","locale":"en","no_model":true,"view":{},
          "input":{"target":"catalog.ts","source":source,"test_name":"catalog.test.ts","test":test}});
        let created = ipc(tmp.path(), &q)?;
        assert_eq!(created["ok"], true);
        let draft = &created["tasks"][0];
        let result = ipc(
            tmp.path(),
            &json!({"op":"run","id":draft["id"],"digest":draft["base"],"view":{"focus":draft["id"]}}),
        )?;
        let t = &result["tasks"][0];
        assert!(
            result["ok"] == true && t["base"] == draft["base"] && t["checks"][0]["passed"] == false,
            "{t}"
        );
        assert!(
            t["usage"]["input"] == 0 && t["usage"]["output"] == 0 && t["export_path"].is_null()
        );
        let mut extra_meta = Value::Null;
        if t["state"] == "review" {
            assert_ne!(id, "rebound");
            let diff = t["patch"].as_str().unwrap();
            assert_eq!(hash(diff), t["artifact"]);
            let dir = tempfile::tempdir()?;
            std::fs::write(dir.path().join("catalog.ts"), source)?;
            std::fs::write(dir.path().join("change.diff"), diff)?;
            let apply = |flags: &[&str]| -> Result<()> {
                assert!(Command::new("git")
                    .current_dir(dir.path())
                    .arg("apply")
                    .args(flags)
                    .arg("change.diff")
                    .status()?
                    .success());
                Ok(())
            };
            apply(&[])?;
            let candidate = std::fs::read_to_string(dir.path().join("catalog.ts"))?;
            let (left, right) = if id == "list" {
                (
                    "export function directoryKeys",
                    "export function visibleCount",
                )
            } else {
                ("export function allowed(n:", "export function nearby")
            };
            let prefix = &source[..source.find(left).unwrap()];
            let suffix = &source[source.find(right).unwrap()..];
            assert!(candidate.starts_with(prefix) && candidate.ends_with(suffix));
            let s = Store::open(tmp.path())?;
            let receipt:String=s.db.query_row("SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND json_extract(body,'$.passed')=1",
               [t["id"].as_str().unwrap()],|row|row.get(0))?;
            assert_eq!(hash(&candidate), receipt);
            apply(&["--reverse"])?;
            assert_eq!(
                std::fs::read_to_string(dir.path().join("catalog.ts"))?,
                source
            );
            let (actual, metrics) =
                broker::guest(&json!({"catalog.ts":candidate,"check.ts":extra}), &|| true)?;
            assert!(metrics["error"].is_null());
            assert_eq!(actual, expected);
            extra_meta = json!({"checks":expected.as_array().unwrap().len(),"passed":true,"metrics":metrics});
        } else {
            if control && id == "boundary" {
                assert_eq!(t["state"], "blocked");
                assert_eq!(
                    t["events"].as_array().unwrap().last().unwrap()["detail"],
                    "matches too broad; narrow the task or source"
                );
            } else {
                assert_eq!(t["state"], "failed", "{t}");
                assert!(control || id == "rebound", "unexpected missing edit {id}");
            }
            assert_eq!(t["patch"], "");
            assert_eq!(result["memory"], json!([]));
        }
        let evidence = t["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v["detail"].as_str())
            .find(|s| s.contains("Selected catalog.ts"));
        rows.push(json!({"case":id,"base":t["base"],"state":t["state"],"elapsed":t["usage"]["elapsed_ms"],"usage":t["usage"],
            "artifact":t["artifact"],"checks":t["checks"],"extra":extra_meta,"focus":evidence,"bytes":source.len()}));
    }
    println!("{}", serde_json::to_string_pretty(&rows)?);
    Ok(())
}
