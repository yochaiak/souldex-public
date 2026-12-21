//! Opt-in development fixtures. Apply only the actual staged diff in a
//! disposable directory. Extra public checks never enter the repair request.
use anyhow::Result;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, ipc, Store};
use std::{fs, path::Path, process::Command};
use tempfile::tempdir;

#[path = "text_transfer/list_hint.rs"]
mod list_hint;

const LIST_GOAL: &str = "Keep the first occurrence in the original order";

fn run(dir: &Path, goal: &str, input: &Value, verdicts: &[bool]) -> Result<Value> {
    let draft = ipc(
        dir,
        &json!({
            "op":"create", "locale":"en", "goal":goal,
            "no_model":true, "input":input, "view":{}
        }),
    )?;
    assert_eq!(draft["ok"], true, "{}", draft["error"]);
    let grant = &draft["tasks"][0];
    assert_eq!(grant["no_model"], true);
    let reply = ipc(
        dir,
        &json!({
            "op":"run", "id":grant["id"], "digest":grant["base"], "view":{"focus":grant["id"]}
        }),
    )?;
    assert_eq!(reply["ok"], true, "{}", reply["error"]);
    let task = &reply["tasks"][0];
    assert_eq!(task["base"], grant["base"]);
    assert_eq!(task["usage"]["input"], 0);
    assert_eq!(task["usage"]["output"], 0);
    assert!(task.get("usage_pending").is_none());
    assert!(task["events"]
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["usage_pending"] != "model"));
    let checks = task["checks"].as_array().unwrap();
    assert_eq!(checks.len(), verdicts.len(), "{}", task["events"]);
    let members = if input.get("regression").is_some() {
        2
    } else {
        1
    };
    for (index, check) in checks.iter().enumerate() {
        assert_eq!(
            check["stage"],
            if index < members {
                "baseline"
            } else {
                "candidate"
            }
        );
        assert_eq!(check["passed"], verdicts[index], "{}", task["events"]);
        let name = if index % members == 0 {
            &input["test_name"]
        } else {
            &input["regression"]["name"]
        };
        assert_eq!(&check["test_name"], name);
    }
    eprintln!("{} {} {}", task["target"], task["state"], task["usage"]);
    Ok(reply)
}

fn apply(dir: &Path, flags: &[&str]) -> Result<()> {
    let result = Command::new("git")
        .current_dir(dir)
        .arg("apply")
        .args(flags)
        .arg("staged.diff")
        .output()?;
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    Ok(())
}

fn transfer(goal: &str, input: Value, extra: &str, expected: Value) -> Result<()> {
    let scratch = tempdir()?;
    let verdicts: &[bool] = if input.get("regression").is_some() {
        &[false, true, true, true]
    } else {
        &[false, true]
    };
    let reply = run(scratch.path(), goal, &input, verdicts)?;
    let task = &reply["tasks"][0];
    assert_eq!(task["state"], "review", "{}", task["events"]);
    assert_eq!(reply["memory"][0]["task_id"], task["id"]);
    let patch = task["patch"].as_str().unwrap();
    let name = input["target"].as_str().unwrap();
    assert!(patch.starts_with(&format!("--- a/{name}\n+++ b/{name}\n")));
    assert_eq!(task["artifact"], hash(patch));
    assert!(task["export_path"].is_null());

    let copy = tempdir()?;
    let file = copy.path().join(name);
    fs::create_dir_all(file.parent().unwrap())?;
    let original = input["source"].as_str().unwrap();
    fs::write(&file, original)?;
    fs::write(copy.path().join("staged.diff"), patch)?;
    apply(copy.path(), &["--check"])?;
    apply(copy.path(), &[])?;
    let staged = fs::read_to_string(&file)?;
    assert_ne!(staged, original);
    if original.contains("\r\n") {
        assert!(!staged.replace("\r\n", "").contains(['\r', '\n']));
    }
    let db = Store::open(scratch.path())?;
    let receipt:String=db.db.query_row(
        "SELECT body FROM receipts WHERE task=? AND attempt=1 AND json_extract(body,'$.stage')='candidate'",
        [task["id"].as_str().unwrap()],|r|r.get(0))?;
    let receipt: Value = serde_json::from_str(&receipt)?;
    let digest = hash(&staged);
    assert_eq!(receipt["source"], digest);
    assert_eq!(receipt["patch"], task["artifact"]);
    assert_eq!(receipt["snapshot"], task["base"]);
    let members = receipt["members"].as_array().unwrap();
    assert_eq!(members.len(), verdicts.len() / 2);
    assert!(members
        .iter()
        .all(|r| r["source"] == digest && r["passed"] == true));
    apply(copy.path(), &["--reverse"])?;
    assert_eq!(fs::read_to_string(file)?, original);

    let files = json!({(name):staged, "check.ts":extra});
    let (observed, metrics) = broker::guest(&files, &|| true)?;
    assert!(metrics["error"].is_null(), "{metrics}");
    assert_eq!(observed, expected);
    eprintln!("Additional public inputs for {name} {metrics}");
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn raw_spellings_and_case_insensitive_keys_with_empty_policy_from_guard() -> Result<()> {
    // The primary examples leave exactly one choice open. The passing
    // regression requires the empty string to survive in its first position.
    let input = json!({
        "tree":true, "target":"src/stamps.mjs",
        "source":"export const mergeStamps = seen => [...new Set(seen)];\n",
        "test_name":"tests/stamps.test.mjs",
        "test":r#"import { deepStrictEqual as same } from 'node:assert'
import { mergeStamps as combine } from '../src/stamps.mjs'
same(combine(['OX', 'ox', 'Tin']), ['OX', 'Tin'])
same(combine([' Sea ', 'Sea', ' Sea ']), [' Sea ', 'Sea'])
same(combine(['u\u0308', 'ü', 'Ü']), ['u\u0308', 'ü'])
"#,
        "regression":{"name":"tests/archive.mjs","text":r#"import verify from 'node:assert/strict'
import { mergeStamps as join } from '../src/stamps.mjs'
verify.deepEqual(join(['', 'Harbor', '']), ['', 'Harbor'])
"#}
    });
    transfer(
        LIST_GOAL,
        input,
        r#"import { mergeStamps as stamp } from './src/stamps.mjs'
const original = Object.freeze(['May', 'MAY', ' mAy', '', 'may', '', 'Map'])
console.log(JSON.stringify([
  stamp(original),
  stamp(['Ö', 'o\u0308', 'ö', 'O\u0308', 'Ο', 'ο']),
  stamp(['__proto__', '__PROTO__', 'constructor', 'Constructor']),
  stamp(['May', 'MAY'])
]))
"#,
        json!([
            ["May", " mAy", "", "Map"],
            ["Ö", "o\u{0308}", "Ο"],
            ["__proto__", "constructor"],
            ["May"]
        ]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn typed_conversion_preserves_case_first_spelling_and_crlf() -> Result<()> {
    let input = json!({
        "tree":true,"target":"lib/districts.ts",
        "source":"export function orderedDistricts(result: readonly string[]): string[] {\r\n\treturn Array.from(new Set<string>(result));\r\n}\r\n",
        "test_name":"tests/routes.ts",
        "test":r#"import check from 'node:assert'
import { orderedDistricts as route } from '../lib/districts.ts'
check.strict.deepEqual(
  route(['\tPico ', 'Pico', 'pico']),
  ['Pico', 'pico'])
check.strict.deepEqual(route([' ', '', '\t']), [])
check.strict.deepEqual(route(['e\u0301', 'é', 'Chemin', 'Chemin']), ['e\u0301', 'Chemin'])
"#
    });
    transfer(
        LIST_GOAL,
        input,
        r#"import { orderedDistricts as stops } from './lib/districts.ts'
const frozen = Object.freeze(['\uFEFFPort', 'Port ', '\u0085Lane', '\tLane', 'Lane'])
console.log(JSON.stringify([
  stops(frozen),
  stops(['ñ', 'n\u0303', 'Ñ', 'N\u0303', ' \u00a0 ']),
  stops([' טל ', 'טל', 'גבעה ', ' טל', 'נחל']),
  stops([' Old  Town ', 'Old Town', 'Old  Town'])
]))
"#,
        json!([
            ["Port", "\u{85}Lane", "Lane"],
            ["ñ", "Ñ"],
            ["טל", "גבעה", "נחל"],
            ["Old  Town", "Old Town"]
        ]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn opaque_guard_can_veto_a_unique_literal_fit_without_publishing() -> Result<()> {
    let input = json!({
        "tree":true,"target":"src/codes.js",
        "source":r#"export function keepCodes(entries) {
  const known = new Set()
  const ledger = []
  for (const key of entries) {
    if (known.has(key)) continue
    known.add(key)
    ledger.push(key)
  }
  return ledger
}
"#,
        "test_name":"tests/codes.ts",
        "test":r#"import { deepStrictEqual as verify } from 'node:assert/strict'
import { keepCodes as prune } from '../src/codes.js'
verify(prune(['RED', 'red', 'mint']), ['RED', 'mint'])
verify(prune([' Key ', 'Key', '']), [' Key ', 'Key'])
verify(prune(['o\u0301', 'ó', 'Ó']), ['o\u0301', 'ó'])
"#,
        "regression":{"name":"tests/retained.ts","text":r#"import assert from 'node:assert/strict'
import { keepCodes } from '../src/codes.js'
const historical = ['EX', 'ex']
assert.deepEqual(keepCodes(historical), ['EX', 'ex'])
"#}
    });
    let scratch = tempdir()?;
    let reply = run(
        scratch.path(),
        LIST_GOAL,
        &input,
        &[false, true, true, false],
    )?;
    let task = &reply["tasks"][0];
    assert_eq!(task["state"], "failed");
    assert_eq!(
        task["checks"][3]["diagnostic"],
        json!({"kind":"assertion","line":4})
    );
    assert_eq!(task["patch"], "");
    assert_eq!(task["artifact"], "");
    assert!(task["export_path"].is_null());
    assert_eq!(reply["memory"], json!([]));
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn filename_question_is_bound_to_its_receipt_and_each_answer_requires_a_new_draft() -> Result<()> {
    let scratch = tempdir()?;
    let dir = scratch.path();
    let test =
        include_str!("../../../examples/repair/filenames/choices.test.ts").replace('\n', "\r\n");
    let mut input = json!({
        "tree":true, "target":"filenames.ts", "test_name":"choices.test.ts",
        "source":include_str!("../../../examples/repair/filenames/filenames.ts"), "test":test,
    });
    let goal = "Make document titles readable.";
    let first = run(dir, goal, &input, &[false])?;
    let old = &first["tasks"][0];
    assert_eq!(first["memory"], json!([]));
    assert!(old["state"] == "failed" && old["patch"] == "" && old["artifact"] == "");
    assert_eq!(
        old["question"],
        json!({
            "kind":"filename","function":"documentName","callee":"documentName",
            "assertion":"assert.equal","primary_line":4,"examples":6,"rules":2,
            "probe":"Report_Q2.pdf","answers":["Report Q2","Report_Q2"]
        })
    );
    let id = old["id"].as_str().unwrap();
    let focused = || -> Result<Value> {
        let r = ipc(dir, &json!({"op":"list","view":{"focus":id}}))?;
        Ok(r["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == id)
            .unwrap()
            .clone())
    };
    assert_eq!(focused()?, *old);
    let summary = ipc(dir, &json!({"op":"list","view":{"focus":""}}))?;
    assert!(summary["tasks"][0].get("question").is_none());
    let db = Store::open(dir)?;
    let raw: String = db
        .db
        .query_row("SELECT body FROM receipts WHERE task=?", [id], |r| r.get(0))?;
    db.db.execute(
        "UPDATE receipts SET body=json_set(body,'$.metrics.wall_us',1) WHERE task=?",
        [id],
    )?;
    assert_eq!(
        focused().unwrap_err().to_string(),
        "Project receipt mismatch"
    );
    db.db
        .execute("UPDATE receipts SET body=? WHERE task=?", (&raw, id))?;
    assert_eq!(focused()?, *old);
    for (index, answer) in old["question"]["answers"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let probe = &old["question"]["probe"];
        input["test"] = json!(format!(
            "{test}assert.equal(documentName({probe}), {answer})\r\n"
        ));
        let next = run(dir, goal, &input, &[false, true])?;
        let current = &next["tasks"][0];
        assert_ne!(current["id"], old["id"]);
        assert_ne!(current["base"], old["base"]);
        assert_eq!(current["state"], "review");
        assert_eq!(next["memory"][0]["task_id"], current["id"]);
        assert!(current.get("question").is_none());
        assert_eq!(
            current["patch"]
                .as_str()
                .unwrap()
                .contains("replaceAll('_', ' ')"),
            index == 0
        );
        assert_eq!(focused()?, *old);
    }
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn filename_portable_stems_replay_the_staged_bytes_on_unseen_names() -> Result<()> {
    let input = json!({
        "tree":true, "target":"filenames.ts", "test_name":"filenames.test.ts",
        "source":include_str!("../../../examples/repair/filenames/filenames.ts"),
        "test":include_str!("../../../examples/repair/filenames/filenames.test.ts"),
    });
    transfer(
        "Make a readable document title from the final filename.",
        input,
        r#"import { documentName as label } from './filenames.ts'
console.log(JSON.stringify([
  label(' \uFEFF C:\\Folder/sub\\עיר_נמל-🌕.2026.JPG\t'),
  label('dir.with.dots/No_Suffix'),
  label('A/.gitignore'), label('..config'), label('A/.env.local'),
  label('archive.'), label('a__b-c.tar.gz'), label('empty/'), label('')
]))
"#,
        json!([
            "עיר נמל-🌕.2026",
            "No Suffix",
            ".gitignore",
            "..config",
            ".env",
            "archive.",
            "a  b-c.tar",
            "",
            ""
        ]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn filename_slash_only_uppercase_keeps_suffixes_spaces_and_crlf() -> Result<()> {
    // A plain slash is the only boundary. Preserve literal backslashes,
    // edge whitespace and underscores. A passing guard resolves underscores.
    let input = json!({
        "tree":true, "target":"lib/menu.js", "test_name":"tests/card.js",
        "source":"export function badge(file) { return file.split(\"/\").pop(); }\r\n",
        "test":r#"import { strictEqual as same } from 'node:assert'
import { badge as tag } from '../lib/menu.js'
same(tag('a/aisle.B.txt'), 'AISLE.B.TXT')
same(tag('lib/  blue '), '  BLUE ')
same(tag('c:\\box\\new-menu.svg'), 'C:\\BOX\\NEW MENU.SVG')
"#,
        "regression":{"name":"tests/saved.js","text":r#"import strict from 'node:assert/strict'
import { badge } from '../lib/menu.js'
strict.equal(badge('items/CODE_A'), 'CODE_A')
"#}
    });
    transfer(
        "Display uppercase menu filenames, replacing dashes with spaces.",
        input,
        r#"import { badge } from './lib/menu.js'
console.log(JSON.stringify([
  badge('docs/Q1/straße-A_B.md'), badge('nested\\week-2'),
  badge('a/ C--c_ '), badge('shelf/עֵץ-🌵.png'), badge('/'), badge('')
]))
"#,
        json!([
            "STRASSE A_B.MD",
            "NESTED\\WEEK 2",
            " C  C_ ",
            "עֵץ 🌵.PNG",
            "",
            ""
        ]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn filename_disagreement_with_original_passing_guard_withholds_edit_and_memory() -> Result<()> {
    let input = json!({
        "tree":true, "target":"filenames.ts", "test_name":"filenames.test.ts",
        "source":include_str!("../../../examples/repair/filenames/filenames.ts"),
        "test":include_str!("../../../examples/repair/filenames/filenames.test.ts"),
        "regression":{"name":"archive.ts","text":r#"import strict from 'node:assert/strict'
import { documentName as tag } from './filenames.ts'
strict.equal(tag('logs/Archive.TXT'), 'Archive.TXT')
"#}
    });
    let scratch = tempdir()?;
    let reply = run(
        scratch.path(),
        "Keep the archived extension intact.",
        &input,
        &[false, true],
    )?;
    let task = &reply["tasks"][0];
    assert_eq!(task["state"], "failed");
    assert_eq!(task["patch"], "");
    assert_eq!(task["artifact"], "");
    assert!(task.get("question").is_none());
    assert_eq!(reply["memory"], json!([]));
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn word_projection_lowercase_slug_keeps_crlf_and_neighboring_export() -> Result<()> {
    let source = "export function caption(text: string): string { return text }\r\n\
                  export const trailSlug = (raw: string): string => raw.trim().toLowerCase()\r\n";
    let test = r#"import { strictEqual as expect } from 'node:assert'
import { caption as show, trailSlug as slug } from '../lib/routes.ts'
expect(show('North Cove'), 'North Cove')
expect(slug('North Cove'), 'north-cove')
expect(slug('  RÍO\t Verde  '), 'río-verde')
expect(slug('Pine\nRIDGE Pass'), 'pine-ridge-pass')
expect(slug(' \t  '), '')
"#
    .replace('\n', "\r\n");
    let input = json!({
        "tree":true, "target":"lib/routes.ts", "source":source,
        "test_name":"tests/trails.test.ts", "test":test,
    });
    transfer(
        "Make a lowercase trail slug by joining whitespace-separated words with hyphens.",
        input,
        r#"import { trailSlug as f, caption } from './lib/routes.ts'
console.log(JSON.stringify([
  f('  MOON\u00a0Bay\tBay '),
  f('Red-rock  PATH'),
  f('שביל   ההר'),
  f(''),
  caption('  Old\tRoad  ')
]))
"#,
        json!([
            "moon-bay-bay",
            "red-rock-path",
            "שביל-ההר",
            "",
            "  Old\tRoad  "
        ]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn word_projection_last_unicode_code_point_with_spaced_delimiter() -> Result<()> {
    let input = json!({
        "tree":true, "target":"lib/endings.js",
        "source":"export function endings(line) { return line }\n",
        "test_name":"tests/series.js",
        "test":r#"import verify from 'node:assert/strict'
import { endings as tails } from '../lib/endings.js'
verify.equal(tails('  amber   moss  '), 'R / S')
verify.equal(tails('sky🌙\tpine café'), '🌙 / E / É')
verify.equal(tails('cloud'), 'D')
verify.equal(tails('\n  \t'), '')
"#
    });
    transfer(
        "Uppercase the last code point of each word and join the results with a spaced slash.",
        input,
        r#"import { endings as f } from './lib/endings.js'
console.log(JSON.stringify([
  f('lift🚀\r\n\tbow🎻 '),
  f('straße\u00a0weiß'),
  f('  cafe\u0301 sand '),
  f(''),
  f('heron heron')
]))
"#,
        json!(["🚀 / 🎻", "E / SS", "\u{301} / D", "", "N / N"]),
    )
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn word_projection_passing_regression_vetoes_a_unique_bad_edit() -> Result<()> {
    let input = json!({
        "tree":true, "target":"src/short.js",
        "source":"export function heading(text) { return text }\n",
        "test_name":"tests/short.js",
        "test":r#"import assert from 'node:assert/strict'
import { heading as short } from '../src/short.js'
assert.equal(short('amber meadow'), 'A.M')
assert.equal(short('  new  south west '), 'N.S.W')
assert.equal(short('écume'), 'É')
"#,
        "regression":{"name":"tests/retained.js","text":r#"import assert from 'node:assert/strict'
import { heading } from '../src/short.js'
const historic = 'Lake View'
assert.equal(heading(historic), 'Lake View')
"#}
    });
    let scratch = tempdir()?;
    let reply = run(
        scratch.path(),
        "Abbreviate headings as uppercase initials separated by periods.",
        &input,
        &[false, true, true, false],
    )?;
    let task = &reply["tasks"][0];
    assert_eq!(task["state"], "failed");
    assert_eq!(
        task["checks"][3]["diagnostic"],
        json!({"kind":"assertion","line":4})
    );
    assert_eq!(task["patch"], "");
    assert_eq!(task["artifact"], "");
    assert!(task["export_path"].is_null());
    assert_eq!(reply["memory"], json!([]));
    Ok(())
}

#[test]
#[ignore = "requires the offline ARM64 guest, no model"]
fn word_projection_separate_draft_resolves_case_without_rewriting_the_first_receipt() -> Result<()>
{
    let scratch = tempdir()?;
    let original =
        include_str!("../../../examples/repair/initials/choice.test.ts").replace('\n', "\r\n");
    let mut input = json!({
        "tree":true, "target":"initials.ts",
        "source":include_str!("../../../examples/repair/initials/initials.ts"),
        "test_name":"choice.test.ts","test":original,
    });
    let goal = "Join the first letter of each word.";
    let initial = run(scratch.path(), goal, &input, &[false])?;
    let old = &initial["tasks"][0];
    assert_eq!(initial["memory"], json!([]));
    assert_eq!(old["state"], "failed");
    assert!(old["patch"] == "" && old["artifact"] == "");
    let q = &old["question"];
    assert_eq!(
        *q,
        json!({"kind":"words","function":"initials","callee":"shorten","assertion":"check",
        "rules":3,"examples":4,"primary_line":4,"probe":"blue ROAD"})
    );
    let read = || -> Result<Value> {
        let response = ipc(
            scratch.path(),
            &json!({"op":"list","view":{"focus":old["id"]}}),
        )?;
        Ok(response["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == old["id"])
            .unwrap()
            .clone())
    };
    assert_eq!(read()?, *old);
    for (answer, accepted) in [("eD", false), ("BR", true)] {
        input["test"] = json!(format!(
            "{original}check(shorten(\"blue ROAD\"), \"{answer}\")\r\n"
        ));
        let reply = run(
            scratch.path(),
            goal,
            &input,
            if accepted { &[false, true] } else { &[false] },
        )?;
        let new = &reply["tasks"][0];
        assert_ne!(new["id"], old["id"]);
        assert_ne!(new["base"], old["base"]);
        assert!(new["question"].is_null() && new["export_path"].is_null());
        if accepted {
            assert_eq!(new["state"], "review");
            assert!(new["patch"].as_str().unwrap().contains("toUpperCase"));
            assert_eq!(reply["memory"][0]["task_id"], new["id"]);
        } else {
            assert_eq!(new["state"], "failed");
            assert_eq!(new["patch"], "");
            assert_eq!(reply["memory"], json!([]));
        }
        assert_eq!(read()?, *old);
    }
    Ok(())
}
