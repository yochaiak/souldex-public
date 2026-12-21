//! Exercise the native scanner with disposable trees. The opt-in browser
//! integration also runs the engine in a temporary workspace.
use super::*;
use crate::Request;
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::{symlink, DirBuilderExt},
};

struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Self {
        // The system's /var temp prefix is itself an alias on macOS.
        let path = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("souldex-test-{}", ticket()));
        fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
        Self(path)
    }
    fn write(&self, relative: &str, bytes: impl AsRef<[u8]>) {
        let path = self.0.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    fn scan(&self) -> Grant {
        Grant::scan(Root::open(self.0.clone()).unwrap()).unwrap()
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn paths(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

#[test]
fn empty_folder_is_distinct_from_an_empty_catalog() {
    let root = Sandbox::new();
    let selection = root.scan().listing();
    assert!(selection.empty && selection.files.is_empty() && !selection.truncated);
    root.write(".ignored", "hidden bytes");
    let selection = root.scan().listing();
    assert!(!selection.empty && selection.files.is_empty() && selection.skipped == 1);
    fs::remove_file(root.0.join(".ignored")).unwrap();
    fs::create_dir(root.0.join("nested")).unwrap();
    let selection = root.scan().listing();
    assert!(!selection.empty && selection.files.is_empty());
}

#[test]
fn dispatch_catalog_is_metadata_only_then_reads_exact_selected_bytes_in_order() {
    let root = Sandbox::new();
    macro_rules! fixture {
        ($path:literal) => {
            (
                $path,
                include_str!(concat!("../../../../../examples/repair/dispatch/", $path)),
            )
        };
    }
    let files = [
        fixture!("src/rates/total.ts"),
        fixture!("tests/quote.test.ts"),
        fixture!("tests/guard/retained.test.ts"),
        fixture!("src/policy/base.ts"),
    ];
    for (name, text) in files {
        root.write(name, text);
    }
    let grant = root.scan();
    let catalog = serde_json::to_value(grant.listing()).unwrap();
    assert_eq!(catalog["skipped"], 0);
    assert_eq!(catalog["truncated"], false);
    assert_eq!(catalog["ticket"].as_str().unwrap().len(), 32);
    assert!(!catalog.to_string().contains(root.0.to_str().unwrap()));
    let mut ordered = files;
    ordered.sort_by_key(|(name, _)| *name);
    assert_eq!(
        catalog["files"],
        Value::Array(
            ordered
                .map(|(name, text)| json!({"name":name,"size":text.len()}))
                .to_vec()
        )
    );
    let picked = grant.read(&paths(&files.map(|(name, _)| name))).unwrap();
    for (item, (name, expected)) in picked.iter().zip(files) {
        assert_eq!(item.name, name);
        assert_eq!(item.text.as_bytes(), expected.as_bytes());
    }
    let q = json!({"op":"create","goal":"Correct freight charges","no_model":true,"locale":"en",
        "input":{"tree":true,"target":picked[0].name,"source":picked[0].text,
            "test_name":picked[1].name,"test":picked[1].text,
            "regression":picked[2],"dependencies":[picked[3]]}});
    let encoded = serde_json::from_value::<Request>(q.clone())
        .unwrap()
        .encode()
        .unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&encoded).unwrap(), q);
}

#[test]
fn preview_reports_exact_paths_without_opening_referenced_files() {
    let root = Sandbox::new();
    root.write(
        "src/rates/total.ts",
        concat!(
            "import type { Key } from '../types.ts'\n",
            "import { floorCents as floor } from '../policy/base.ts'\n",
            "import { id } from '../policy/base.ts'\n",
            "// import {x} from './comment.ts'\n",
            "export const f = () => floor + id\n",
        ),
    );
    root.write("src/policy/base.ts", [0xff]);
    root.write("other/base.ts", "export const id = 2");
    root.write(
        "tests/check.test.ts",
        concat!(
            "import assert from 'node:assert/strict'\n",
            "import {f} from '../src/rates/total.ts'\n",
            "assert.equal(f(), 4)\n",
        ),
    );
    let grant = root.scan();
    let listed = grant
        .preview(&paths(&[
            "src/rates/total.ts",
            "tests/check.test.ts",
            "other/base.ts",
        ]))
        .unwrap();
    assert_eq!(listed.len(), 3);
    assert_eq!(listed[0].imports, ["src/policy/base.ts"]);
    assert_eq!(listed[1].imports, ["src/rates/total.ts"]);
    assert!(listed[2].imports.is_empty());
    assert_eq!(
        grant.read(&paths(&["src/policy/base.ts"])).unwrap_err(),
        UNREADABLE
    );
    for text in [
        "import {x} from '../../outside.ts'",
        "import {x} from './unknown'",
        "void import('./dynamic.ts')",
        "const s = \"import x from './not.ts'\"",
    ] {
        let item = Preview::from(Dependency {
            name: "src/input.ts".into(),
            text: text.into(),
        });
        assert!(item.imports.is_empty(), "{text}");
    }
}

#[test]
fn excludes_hidden_generated_oversized_and_linked_entries_without_reading_unselected_text() {
    let root = Sandbox::new();
    for path in [
        ".hidden/a.ts",
        "build/a.ts",
        "node_modules/a.ts",
        "private-key.ts",
        "tokens.json",
        "not a module.ts",
        "a.ts",
        "saved.ts",
        "src/only.mts",
    ] {
        root.write(path, "export const ok = 1\r\n");
    }
    root.write("empty.ts", "");
    root.write("big.ts", vec![b'a'; MAX_SOURCE + 1]);
    root.write("src/invalid.ts", [0xff]);
    root.write("src/mixed.ts", "line\r\nsecond\n");
    root.write("src/unsafe.ts", "const apiKey = 'fixture'");
    fs::hard_link(root.0.join("saved.ts"), root.0.join("copy.ts")).unwrap();
    symlink("a.ts", root.0.join("link.ts")).unwrap();
    symlink("src", root.0.join("linked")).unwrap();
    let grant = root.scan();
    assert_eq!(grant.catalog.skipped, 12);
    assert_eq!(
        grant.catalog.files.keys().cloned().collect::<Vec<_>>(),
        paths(&[
            "a.ts",
            "src/invalid.ts",
            "src/mixed.ts",
            "src/only.mts",
            "src/unsafe.ts"
        ])
    );
    assert_eq!(
        grant.read(&paths(&["a.ts", "src/unsafe.ts"])).unwrap_err(),
        "folder_sensitive"
    );
    for name in ["src/invalid.ts", "src/mixed.ts"] {
        assert_eq!(grant.read(&paths(&[name])).unwrap_err(), UNREADABLE);
    }
    for forbidden in [
        "link.ts",
        "saved.ts",
        "copy.ts",
        "linked/only.mts",
        "../a.ts",
        "/a.ts",
        "A.ts",
        "src/other.ts",
        "private-key.ts",
    ] {
        assert_eq!(grant.read(&paths(&[forbidden])).unwrap_err(), INVALID);
    }
    assert_eq!(grant.read(&paths(&["a.ts", "a.ts"])).unwrap_err(), INVALID);
    assert_eq!(
        grant.read(&paths(&["src/only.mts"])).unwrap()[0].text,
        "export const ok = 1\r\n"
    );
    assert!(Root::open(root.0.join("node_modules")).is_err());
    assert!(Root::open(root.0.join(".hidden")).is_err());
}

#[test]
fn picker_requires_a_real_directory_and_never_substitutes_a_parent() {
    let root = Sandbox::new();
    root.write("sample/rate.ts", "export const price = 0");
    assert_eq!(
        Root::open(root.0.join("sample/rate.ts")).err(),
        Some("folder_not_directory")
    );
    assert_eq!(
        Root::open(root.0.join("absent")).err(),
        Some("folder_missing")
    );
    let chosen = Root::open(root.0.join("sample/")).unwrap();
    let g = Grant::scan(chosen).unwrap();
    assert_eq!(g.listing().files[0].name, "rate.ts");
    assert!(g.read(&paths(&["sample/rate.ts"])).is_err());
}

#[test]
fn rejects_aliases_and_picked_root_rename_even_when_replaced() {
    let base = Sandbox::new();
    base.write("real/nested/file.ts", "original");
    symlink("real", base.0.join("alias")).unwrap();
    assert!(Root::open(base.0.join("alias")).is_err());
    assert!(Root::open(base.0.join("alias/nested")).is_err());
    let root = base.0.join("real");
    let grant = Grant::scan(Root::open(root.clone()).unwrap()).unwrap();
    fs::rename(&root, base.0.join("moved")).unwrap();
    base.write("real/nested/file.ts", "replaced");
    assert_eq!(
        grant.read(&paths(&["nested/file.ts"])).unwrap_err(),
        CHANGED
    );
}

#[test]
fn rejects_file_swaps_in_place_edits_and_changed_ancestors() {
    for action in 0..5 {
        let root = Sandbox::new();
        root.write("safe/sub/file.ts", "original");
        root.write("other/file.ts", "replaced");
        let grant = root.scan();
        let file = root.0.join("safe/sub/file.ts");
        match action {
            0 => fs::rename(root.0.join("other/file.ts"), &file).unwrap(),
            1 => {
                fs::remove_file(&file).unwrap();
                symlink("../../other/file.ts", &file).unwrap();
            }
            2 => {
                fs::rename(root.0.join("safe/sub"), root.0.join("safe/moved")).unwrap();
                symlink("../other", root.0.join("safe/sub")).unwrap();
                assert!(open_at(&grant.root.fd, "safe/sub/file.ts", false).is_err());
            }
            3 => fs::hard_link(&file, root.0.join("other/link.ts")).unwrap(),
            _ => {
                std::thread::sleep(std::time::Duration::from_millis(5));
                fs::write(&file, "replaced").unwrap();
            }
        }
        assert_eq!(
            grant.read(&paths(&["safe/sub/file.ts"])).unwrap_err(),
            CHANGED,
            "case {action}"
        );
    }
}

#[test]
fn count_bytes_and_partial_scan_are_bounded() {
    let root = Sandbox::new();
    for i in 0..17 {
        root.write(
            &format!("f{i}.ts"),
            vec![
                b'a';
                match i {
                    0..=2 => MAX_SOURCE,
                    3 => 16 * 1024,
                    _ => 1,
                }
            ],
        );
    }
    let grant = root.scan();
    let names = (0..17).map(|i| format!("f{i}.ts")).collect::<Vec<_>>();
    let chosen = grant.read(&names[..4]).unwrap();
    assert_eq!(
        chosen.iter().map(|d| d.text.len()).sum::<usize>(),
        MAX_BATCH
    );
    assert_eq!(grant.read(&names[..5]).unwrap_err(), LIMIT);
    assert_eq!(grant.read(&names[1..]).unwrap().len(), 16);
    assert_eq!(grant.read(&names).unwrap_err(), LIMIT);
    assert_eq!(grant.read(&[]).unwrap_err(), LIMIT);
    root.write(&format!("{}test.js", "sub/".repeat(13)), "ignored");
    assert!(root.scan().listing().truncated);
    for i in 17..=MAX_FILES {
        root.write(&format!("f{i}.ts"), "x");
    }
    let scan = root.scan().listing();
    assert_eq!(scan.files.len(), MAX_FILES);
    assert!(scan.truncated);
}

#[test]
fn capability_is_main_only_and_revocation_does_not_affect_a_new_pick() {
    let state = Session::default();
    assert!(main_only("main").is_ok());
    assert_eq!(main_only("preview"), Err("wrong_window"));
    let root = Sandbox::new();
    let first = root.scan();
    let first_id = first.ticket.clone();
    state.replace(Some(first)).unwrap();
    let inflight = state.current(&first_id).unwrap();
    assert!(state.current("guess").is_err());
    state.replace(None).unwrap(); // cancellation invalidates the previous grant
    assert!(state.current(&inflight.ticket).is_err());
    let next = root.scan();
    let id = next.ticket.clone();
    assert_ne!(first_id, id);
    state.replace(Some(next)).unwrap();
    state.release(&first_id).unwrap();
    assert!(state.current(&id).is_ok());
    state.release(&id).unwrap();
    state.release(&id).unwrap();
    assert!(state.current(&id).is_err());
}

#[test]
fn tree_grant_and_regression_have_strict_independent_limits() {
    let accepts = |input: Value| {
        let q = json!({"op":"create","locale":"en","goal":"Repair","input":input});
        serde_json::from_value::<Request>(q).is_ok_and(|r| r.encode().is_ok())
    };
    let mut plain = json!({"tree":true,"target":"x.ts","source":"source","test_name":"x.test.ts","test":"test"});
    assert!(accepts(plain.clone()));
    plain.as_object_mut().unwrap().remove("tree");
    plain["regression"] = json!({"name":"guard.ts","text":"valid"});
    assert!(!accepts(plain));
    let good = json!({"tree":true,"target":"src/x.ts","source":"source",
        "test_name":"tests/x.test.ts","test":"test","regression":{"name":"tests/guard.ts","text":"test"},
        "dependencies":[{"name":"lib/x.ts","text":"export const n=1"}]});
    assert!(accepts(good.clone()));
    for flag in [json!(false), Value::Null, json!(1), json!("true")] {
        let mut bad = good.clone();
        bad["tree"] = flag;
        assert!(!accepts(bad));
    }
    for bad in [
        Value::Null,
        json!({}),
        json!({"name":"tests/GUARD.ts","text":"x","path":"foo"}),
        json!({"name":"lib/X.ts","text":"test"}),
        json!({"name":"tests/test.ts","text":"x".repeat(16*1024+1)}),
        json!({"name":"tests/check.ts","text":"test"}),
        json!({"name":"tests/guard.ts","text":"a\r\nb\n"}),
    ] {
        let mut invalid = good.clone();
        invalid["regression"] = bad;
        assert!(!accepts(invalid));
    }
    for ptr in [
        "/source",
        "/test",
        "/regression/text",
        "/dependencies/0/text",
    ] {
        let mut invalid = good.clone();
        *invalid.pointer_mut(ptr).unwrap() = json!("const password = 'fixture'");
        assert!(!accepts(invalid));
    }
    let mut exact = good.clone();
    exact["test"] = json!("x".repeat(16 * 1024));
    exact["regression"]["text"] = json!("y".repeat(16 * 1024));
    assert!(accepts(exact));
    let mut old = good;
    old.as_object_mut().unwrap().remove("tree");
    old.as_object_mut().unwrap().remove("regression");
    assert!(!accepts(old));
}

// The fixture replaces only the OS picker and webview transport. Exercise
// selection, native file reads, command serialization, persistence and actual
// isolated guest invocation without sharing the user's catalogue or database.
#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_dispatch() {
    run_dispatch("review");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_dispatch_rejects_new_regression() {
    run_dispatch("reject");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_dispatch_opens_only_the_requested_conflicting_snapshot() {
    run_dispatch("conflict");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_dispatch_sparse_conflict_precedes_clarification() {
    run_dispatch("sparse-conflict");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_same_test_rechecks_a_corrected_assertion_in_a_new_task() {
    run_dispatch("same-test");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_inline_expectation_retains_both_assertions_in_a_fresh_task() {
    run_dispatch("inline");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_dispatch_rechecks_a_revised_helper_in_a_new_task() {
    run_dispatch("helper");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_postage_answers_one_example_without_changing_the_original() {
    run_dispatch("postage");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_labels() {
    run_dispatch("labels");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_bounds() {
    run_dispatch("bounds");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_filenames() {
    run_dispatch("filenames");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_filename_question() {
    run_dispatch("filename-question");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_labels_copy() {
    run_dispatch("labels-copy");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_disambiguates_the_unicode_comparison_key() {
    run_dispatch("text-question");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_groups_independent_list_questions() {
    run_dispatch("text-batch");
}

#[test]
#[ignore = "requires built desktop assets, Chromium and the offline guest"]
fn browser_to_guest_groups_independent_numeric_questions() {
    run_dispatch("numeric-batch");
}

fn run_dispatch(mode: &str) {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    let desktop = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let original = desktop
        .join("../../examples/repair/dispatch")
        .canonicalize()
        .unwrap();
    let files = Sandbox::new();
    let paths = [
        "src/rates/total.ts",
        "tests/quote.test.ts",
        "tests/guard/retained.test.ts",
        "src/policy/base.ts",
    ];
    let originals = paths.map(|name| fs::read_to_string(original.join(name)).unwrap());
    let inline = mode == "inline";
    let same_test = inline || mode == "same-test";
    let sparse = mode == "sparse-conflict";
    let conflict = sparse || mode == "conflict";
    // Leave the passing zero and the failing multiline assertion, with
    // insufficient information to determine the other rates independently.
    let sparse_primary: String = originals[1].split_inclusive('\n').take(9).collect();
    let conflicting_guard = format!("{}\nassert.equal(freightCents(1,0,0),70)\n", originals[2]);
    let duplicate = format!("{}\nassert.strictEqual(quote(1,0,0),", originals[1]);
    let inconsistent = format!("{duplicate}70)\n");
    // Derive both coordinates directly from the independent fixture. The
    // assertion begins on line 5 but its literal is indented on line 7.
    let expectation_sites = || {
        let first_six: usize = originals[1]
            .split_inclusive('\n')
            .take(6)
            .map(str::len)
            .sum();
        let primary = first_six + 2;
        let other = duplicate.len();
        assert!(inconsistent[primary..].starts_with("95,\n"));
        assert_eq!(&inconsistent[other..], "70)\n");
        json!({"primary":primary,"other":other,"test_sha256":souldex_workbench::hash(&inconsistent)})
    };
    for (name, mut content) in paths.into_iter().zip(originals.iter().cloned()) {
        if same_test && name == paths[1] {
            content.clone_from(&inconsistent);
        } else if sparse && name == paths[1] {
            content.clone_from(&sparse_primary);
        } else if conflict && name == paths[2] {
            content.clone_from(&conflicting_guard);
        } else if mode == "reject" && name == paths[2] {
            content.push_str("\nassert.equal(freightCents(3,2,5),185)\n");
        }
        files.write(name, content);
    }
    let database = Sandbox::new();
    let scope = Session::default();
    let mut child = Command::new("node")
        .arg("tests/live-folder.mjs")
        .arg(mode)
        .current_dir(desktop)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut send = child.stdin.take().unwrap();
    let mut operations = vec![];
    let mut previews = 0;
    let helper = mode == "helper";
    let mut first_review = Value::Null;
    let mut first_memory = Value::Null;
    let mut revised_task = Value::Null;
    let mut saved_content = Value::Null;
    let empty = json!({"token":"","saved_at":0});
    let mut saved_meta = empty.clone();
    let mut draft_ops = vec![];
    let reference = |task: &Value| {
        json!({"id":task["id"],"digest":task["base"],
        "attempt":task["attempt"],"state":task["state"]})
    };
    let helper_input = |revised: bool| {
        let base = if revised {
            "export const floorCents = 25\n"
        } else {
            originals[3].as_str()
        };
        json!({
            "tree": true,
            "target": paths[0], "source": originals[0],
            "test_name": paths[1], "test": originals[1],
            "regression": {"name":paths[2], "text":originals[2]},
            "dependencies": [{"name":paths[3], "text":base}]
        })
    };
    let quote_input = |corrected: bool| {
        let mut input = helper_input(false);
        if !corrected {
            input["test"] = json!(inconsistent);
        } else if inline {
            input["test"] = json!(format!("{duplicate}95)\n"));
        }
        input
    };
    let sparse_input = |corrected: bool| {
        let mut input = helper_input(false);
        input["test"] = json!(sparse_primary);
        if !corrected {
            input["regression"]["text"] = json!(conflicting_guard);
        }
        input
    };
    let postage = mode == "postage";
    let postage_text = include_str!("../../../../../examples/repair/postage/postage.test.ts");
    let restricted_copy = mode == "labels-copy";
    let labels = restricted_copy || mode == "labels";
    let bounds = mode == "bounds";
    let filenames = mode == "filenames";
    let filename_question = mode == "filename-question";
    let sample = labels || bounds || filenames;
    let label_test = include_str!("../../../../../examples/repair/labels/labels.test.ts");
    let (sample_name, sample_source, sample_test) = if filenames || filename_question {
        (
            "filenames",
            include_str!("../../../../../examples/repair/filenames/filenames.ts"),
            include_str!("../../../../../examples/repair/filenames/filenames.test.ts"),
        )
    } else if bounds {
        (
            "bounds",
            include_str!("../../../../../examples/repair/bounds/bounds.ts"),
            include_str!("../../../../../examples/repair/bounds/bounds.test.ts"),
        )
    } else {
        (
            "labels",
            include_str!("../../../../../examples/repair/labels/labels.ts"),
            label_test,
        )
    };
    let text_batch = mode == "text-batch";
    let text_question = text_batch || mode == "text-question" || filename_question;
    let numeric_batch = mode == "numeric-batch";
    let batch = numeric_batch || text_batch;
    let clarification = postage || text_question || numeric_batch;
    let partial = if numeric_batch {
        include_str!("../../../../../examples/repair/tariff/tariff.test.ts").to_owned()
    } else if filename_question {
        include_str!("../../../../../examples/repair/filenames/choices.test.ts").to_owned()
    } else if text_batch {
        include_str!("../../../../../examples/repair/labels/choices.test.ts").to_owned()
    } else {
        label_test
            .split('\n')
            .enumerate()
            .filter_map(|(i, line)| (!(5..8).contains(&i)).then_some(line))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let mut revised = partial.clone();
    if numeric_batch {
        revised.push_str("assert.equal(quote(1, 0, 0), 10)\n");
        revised.push_str("assert.equal(quote(0, 1, 0), 3)\n");
    } else if filename_question {
        revised.push_str("assert.equal(documentName(\"Report_Q2.pdf\"), \"Report Q2\")\n");
    } else {
        if text_batch {
            revised.push_str("assert.deepEqual(uniqueLabels([\"\"]), [])\n");
            revised.push_str("assert.deepEqual(uniqueLabels([\" A \"]), [\"A\"])\n");
        }
        revised.push_str("assert.deepEqual(uniqueLabels([\"é\",\"e\\u0301\"]), [\"é\"])\n");
    }
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let msg: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if sample || text_question || numeric_batch || helper && !operations.is_empty() {
            assert_eq!(msg["method"], "request");
        }
        let args = &msg["args"];
        let ticket = args["ticket"].as_str().unwrap_or_default();
        let reply = match msg["method"].as_str().unwrap() {
            "choose_folder" => {
                let grant = files.scan();
                let listing = json!(grant.listing());
                scope.replace(Some(grant)).unwrap();
                listing
            }
            "read_folder" => {
                let names: Vec<String> = serde_json::from_value(args["names"].clone()).unwrap();
                assert_eq!(names, paths[..3 + previews]);
                previews += 1;
                json!(scope.current(ticket).unwrap().preview(&names).unwrap())
            }
            "release_folder" => {
                scope.release(ticket).unwrap();
                Value::Null
            }
            "request" => {
                assert_eq!(args["workspace"], "local");
                let request: Request = serde_json::from_value(args["message"].clone()).unwrap();
                if matches!(request, Request::Create { .. }) {
                    if operations.is_empty() {
                        assert!(args["message"].get("revision").is_none());
                    } else {
                        assert_eq!(args["message"]["revision"], reference(&first_review));
                    }
                }
                match &request {
                    Request::List {} | Request::ComposerInfo {} => {}
                    Request::ComposerSave { expected, .. }
                        if helper
                            && operations == ["create", "run", "snapshot"]
                            && draft_ops.is_empty() =>
                    {
                        assert!(expected.is_empty());
                        let content = &args["message"]["content"];
                        assert_eq!(
                            *content,
                            json!({
                                "text":first_review["title"], "locale":"he", "demo":false, "no_model":true,
                                "input":helper_input(true), "revision":reference(&first_review),
                                "draft_id":content["draft_id"]
                            })
                        );
                        saved_content = content.clone();
                        draft_ops.push("save");
                    }
                    Request::ComposerRead { token }
                        if helper
                            && operations == ["create", "run", "snapshot"]
                            && draft_ops == ["save"] =>
                    {
                        assert_eq!(token.as_str(), saved_meta["token"]);
                        draft_ops.push("read");
                    }
                    Request::ComposerDelete { token }
                        if helper
                            && operations == ["create", "run", "snapshot", "create"]
                            && draft_ops == ["save", "read"] =>
                    {
                        assert_eq!(token.as_str(), saved_meta["token"]);
                        draft_ops.push("delete");
                    }
                    Request::Create {
                        no_model,
                        input: Some(input),
                        ..
                    } if sample || text_question || numeric_batch => {
                        assert_eq!(*no_model, !restricted_copy);
                        assert!(
                            operations.is_empty()
                                || clarification && operations == ["create", "run", "snapshot"]
                        );
                        assert_eq!(args["message"]["locale"], "he");
                        if numeric_batch {
                            assert_eq!(input.target, "tariff.ts");
                            assert_eq!(
                                input.source,
                                include_str!("../../../../../examples/repair/tariff/tariff.ts")
                            );
                            assert_eq!(input.test_name, "tariff.test.ts");
                        } else if sample {
                            assert_eq!(input.target, format!("{sample_name}.ts"));
                            assert_eq!(input.source, sample_source);
                            assert_eq!(input.test_name, format!("{sample_name}.test.ts"));
                        } else if filename_question {
                            assert_eq!(input.target, "filenames.ts");
                            assert_eq!(input.source, sample_source);
                            assert_eq!(input.test_name, "choices.test.ts");
                            if !operations.is_empty() {
                                assert_eq!(args["message"]["goal"], first_review["title"]);
                            }
                        } else {
                            assert_eq!(input.target, "labels.ts");
                            assert_eq!(input.source, sample_source);
                            assert_eq!(
                                input.test_name,
                                if text_batch {
                                    "choices.test.ts"
                                } else {
                                    "labels.test.ts"
                                }
                            );
                        }
                        let expected = if sample {
                            sample_test
                        } else if operations.is_empty() {
                            partial.as_str()
                        } else {
                            revised.as_str()
                        };
                        assert_eq!(input.test, expected);
                        assert!(
                            !input.tree
                                && input.regression.is_none()
                                && input.dependencies.is_empty()
                        );
                        operations.push("create");
                    }
                    Request::Create {
                        no_model: true,
                        input: Some(input),
                        ..
                    } if postage => {
                        assert!(
                            operations.is_empty() || operations == ["create", "run", "snapshot"]
                        );
                        assert_eq!(input.target, "postage.ts");
                        assert_eq!(
                            input.source,
                            include_str!("../../../../../examples/repair/postage/postage.ts")
                        );
                        assert_eq!(input.test_name, "postage.test.ts");
                        assert_eq!(
                            input.test,
                            if operations.is_empty() {
                                postage_text.to_string()
                            } else {
                                format!("{postage_text}assert.equal(price(1, 0), 10)\n")
                            }
                        );
                        assert!(
                            !input.tree
                                && input.regression.is_none()
                                && input.dependencies.is_empty()
                        );
                        operations.push("create");
                    }
                    Request::Create {
                        no_model: true,
                        input: Some(input),
                        ..
                    } if input.tree
                        && input.regression.is_some()
                        && (operations.is_empty()
                            || ((conflict || helper || same_test)
                                && operations == ["create", "run", "snapshot"])) =>
                    {
                        assert!(scope.active.lock().unwrap().is_none());
                        if sparse {
                            assert_eq!(
                                args["message"]["input"],
                                sparse_input(!operations.is_empty())
                            );
                        }
                        if same_test {
                            assert_eq!(
                                args["message"]["input"],
                                quote_input(!operations.is_empty())
                            );
                        }
                        if helper {
                            assert_eq!(
                                args["message"]["input"],
                                helper_input(!operations.is_empty())
                            );
                            if !operations.is_empty() {
                                assert_eq!(draft_ops, ["save", "read"]);
                                assert_eq!(args["message"]["draft_id"], saved_content["draft_id"]);
                                assert_eq!(args["message"]["goal"], saved_content["text"]);
                                assert_eq!(args["message"]["locale"], saved_content["locale"]);
                            }
                        }
                        operations.push("create");
                    }
                    Request::RulesCopy {
                        attempt: 0, state, ..
                    } if restricted_copy && state == "draft" && operations == ["create"] => {
                        operations.push("rules_copy")
                    }
                    Request::Run { id, attempt: 0, .. }
                        if restricted_copy && operations == ["create", "rules_copy"] =>
                    {
                        let store = souldex_workbench::Store::open(&database.0).unwrap();
                        let copy = store.load(id).unwrap();
                        assert!(
                            copy.no_model
                                && !copy.manual
                                && copy.state == "draft"
                                && copy.attempt == 0
                        );
                        operations.push("run")
                    }
                    Request::Run { .. }
                        if (!restricted_copy && operations == ["create"])
                            || ((clarification || same_test)
                                && operations == ["create", "run", "snapshot", "create"]) =>
                    {
                        operations.push("run")
                    }
                    Request::Revision { .. }
                        if helper
                            && (operations == ["create", "run", "snapshot", "create"]
                                || operations
                                    == [
                                        "create", "run", "snapshot", "create", "revision", "run",
                                    ]) =>
                    {
                        let mut expected = reference(&revised_task);
                        expected["op"] = json!("revision");
                        expected["source"] = reference(&first_review);
                        assert_eq!(args["message"], expected);
                        assert_eq!(args["view"], json!({"focus":revised_task["id"]}));
                        operations.push("revision")
                    }
                    Request::Run {
                        id,
                        digest,
                        attempt: 0,
                    } if helper
                        && operations == ["create", "run", "snapshot", "create", "revision"] =>
                    {
                        assert_eq!(id.as_str(), revised_task["id"]);
                        assert_eq!(digest.as_str(), revised_task["base"]);
                        operations.push("run")
                    }
                    Request::Snapshot { .. }
                        if (conflict || clarification || helper || same_test)
                            && operations == ["create", "run"] =>
                    {
                        assert!(scope.active.lock().unwrap().is_none());
                        assert_eq!(args["message"]["id"], first_review["id"]);
                        assert_eq!(args["message"]["digest"], first_review["base"]);
                        operations.push("snapshot")
                    }
                    _ => panic!("Unexpected operation during offline development run"),
                }
                let view = serde_json::from_value(args["view"].clone()).unwrap();
                let q: Value =
                    serde_json::from_slice(&request.wire("local", Some(&view)).unwrap()).unwrap();
                let mut r = if request.is_composer() {
                    assert_eq!(args["view"], json!({}));
                    assert_eq!(q, args["message"]);
                    let child_bytes = || {
                        let db = souldex_workbench::Store::open(&database.0).unwrap();
                        let id = revised_task["id"].as_str().unwrap();
                        db.db.query_row(
                            "SELECT t.body,t.digest,i.body FROM tasks t JOIN inputs i ON i.task=t.id WHERE t.id=?",
                            [id], |r| Ok((r.get::<_, String>(0)?,r.get::<_, String>(1)?,r.get::<_, String>(2)?))
                        ).unwrap()
                    };
                    let before =
                        matches!(request, Request::ComposerDelete { .. }).then(child_bytes);
                    let result =
                        souldex_workbench::composer::composer(&database.0, "local", &q).unwrap();
                    if let Some(bytes) = before {
                        assert_eq!(child_bytes(), bytes);
                        saved_meta = empty.clone();
                    } else if matches!(request, Request::ComposerSave { .. }) {
                        saved_meta = result["composer"].clone();
                    }
                    let mut expected = json!({"ok":true,"composer":saved_meta});
                    if matches!(request, Request::ComposerRead { .. }) {
                        expected["composer_content"] = saved_content.clone();
                    }
                    assert_eq!(result, expected);
                    result
                } else {
                    souldex_workbench::ipc(&database.0, &q).unwrap()
                };
                assert_eq!(r["ok"], true, "{}", r["error"]);
                r["workspace"] = json!("local");
                assert!(request.permits_payload(&r));
                if matches!(request, Request::Create { .. }) {
                    let t = &r["tasks"][0];
                    if same_test || sparse || filename_question {
                        assert_eq!(t["state"], "draft");
                        assert_eq!(t["attempt"], 0);
                        assert!(t["usage"]
                            .as_object()
                            .unwrap()
                            .values()
                            .all(|n| n.as_u64() == Some(0)));
                        assert_eq!(t["checks"], json!([]));
                        assert!(t.get("inconsistency").is_none());
                        assert!(t.get("expectation_sites").is_none());
                        if filename_question {
                            assert!(t.get("question").is_none());
                            assert_eq!(t["no_model"], true);
                        }
                        assert_eq!(t["patch"], "");
                        assert_eq!(t["artifact"], "");
                        assert_eq!(r["memory"], json!([]));
                    }
                    if operations.len() == 1 {
                        assert!(t.get("revision").is_none());
                    } else {
                        assert_eq!(args["message"]["draft_id"], r["created_id"]);
                        assert_eq!(args["message"]["draft_id"], t["id"]);
                        assert_eq!(t["revision"], reference(&first_review));
                        revised_task = t.clone();
                    }
                }
                if matches!(request, Request::Revision { .. }) {
                    let mut expected = reference(&revised_task);
                    expected["source"] = reference(&first_review);
                    expected["previous_goal"] = first_review["title"].clone();
                    expected["current_goal"] = revised_task["title"].clone();
                    expected["previous_no_model"] = json!(true);
                    expected["current_no_model"] = json!(true);
                    let current = if operations.len() == 5 {
                        assert_eq!(revised_task["state"], "draft");
                        json!({"attempt":0,"status":"empty","stages":[]})
                    } else {
                        assert_eq!(revised_task["state"], "blocked");
                        json!({"attempt":1,"status":"recorded","stages":[
                            {"stage":"baseline","primary":"assertion","regression":"assertion","passed":false}
                        ]})
                    };
                    expected["outcomes"] = json!({
                        "previous":{"attempt":1,"status":"recorded","stages":[
                            {"stage":"baseline","primary":"assertion","regression":"pass","passed":false},
                            {"stage":"candidate","primary":"pass","regression":"pass","passed":true}
                        ]},
                        "current":current
                    });
                    expected["files"] = json!([
                        {"role":"source","name":paths[0],"changed":false},
                        {"role":"test","name":paths[1],"changed":false},
                        {"role":"regression","name":paths[2],"changed":false},
                        {"role":"dependency","name":paths[3],"changed":true,
                         "previous":originals[3],"current":"export const floorCents = 25\n"}
                    ]);
                    assert_eq!(
                        r,
                        json!({"ok":true,"workspace":"local","revision_review":expected})
                    );
                }
                if helper && matches!(request, Request::Snapshot { .. }) {
                    assert_eq!(r["saved_input"]["input"], helper_input(false));
                }
                if filename_question && matches!(request, Request::Snapshot { .. }) {
                    let input = &r["saved_input"]["input"];
                    assert_eq!(input["target"], "filenames.ts");
                    assert_eq!(input["source"], sample_source);
                    assert_eq!(input["test_name"], "choices.test.ts");
                    assert_eq!(input["test"], partial);
                    assert_eq!(r["saved_input"]["attempt"], 1);
                    assert_eq!(r["saved_input"]["no_model"], true);
                }
                if sparse && matches!(request, Request::Snapshot { .. }) {
                    assert_eq!(r["saved_input"]["input"], sparse_input(false));
                    assert_eq!(r["saved_input"]["attempt"], 1);
                    assert_eq!(r["saved_input"]["no_model"], true);
                }
                if same_test && matches!(request, Request::Snapshot { .. }) {
                    assert_eq!(r["saved_input"]["input"], quote_input(false));
                    assert_eq!(r["saved_input"]["attempt"], 1);
                    assert_eq!(r["saved_input"]["expectation_sites"], expectation_sites());
                }
                if matches!(request, Request::Run { .. }) {
                    let t = &r["tasks"][0];
                    if operations == ["create", "run"] {
                        first_review = t.clone();
                    } else if !revised_task.is_null() {
                        assert_eq!(t["revision"], reference(&first_review));
                        assert_eq!(t["id"], revised_task["id"]);
                        assert_eq!(t["base"], revised_task["base"]);
                        revised_task = t.clone();
                    }
                    eprintln!("{mode} task {} {} {}", t["state"], t["usage"], t["checks"]);
                    assert_eq!(t["usage"]["input"], 0);
                    assert_eq!(t["usage"]["output"], 0);
                    if same_test {
                        assert!(t.get("model_calls").is_none() && t.get("usage_pending").is_none());
                        assert!(t.get("conflict").is_none() && t.get("question").is_none());
                        assert_eq!(t["no_model"], true);
                        assert_eq!(t["attempt"], 1);
                        assert_eq!(
                            t["checks"][0]["diagnostic"],
                            json!({"kind":"assertion","line":5})
                        );
                        if operations.len() == 2 {
                            assert_eq!(t["state"], "failed");
                            assert_eq!(t["expectation_sites"], expectation_sites());
                            assert_eq!(
                                t["inconsistency"],
                                json!({
                                    "function":"freightCents","args":[1,0,0],
                                    "primary_line":5,"primary_expected":95,"other_line":15,"other_expected":70
                                })
                            );
                            assert_eq!(t["checks"].as_array().unwrap().len(), 2);
                            assert_eq!(t["patch"], "");
                            assert_eq!(t["artifact"], "");
                            assert_eq!(r["memory"], json!([]));
                        } else {
                            assert_eq!(t["state"], "review");
                            assert!(t.get("inconsistency").is_none());
                            assert!(t.get("expectation_sites").is_none());
                            assert_eq!(t["checks"].as_array().unwrap().len(), 4);
                            assert_eq!(r["memory"].as_array().unwrap().len(), 1);
                            assert_eq!(r["memory"][0]["task_id"], t["id"]);
                            assert_eq!(r["memory"][0]["artifact"], t["artifact"]);
                        }
                    } else if (text_question || numeric_batch) && operations.len() == 2 {
                        assert_eq!(t["state"], "failed");
                        if filename_question {
                            assert_eq!(
                                t["question"],
                                json!({
                                    "kind":"filename", "function":"documentName",
                                    "callee":"documentName", "assertion":"assert.equal",
                                    "primary_line":4, "examples":6, "rules":2,
                                    "probe":"Report_Q2.pdf", "answers":["Report Q2","Report_Q2"]
                                })
                            );
                            assert_eq!(t["attempt"], 1);
                            assert_eq!(t["no_model"], true);
                            assert_eq!(t["artifact"], "");
                            assert_eq!(t["checks"][0]["stage"], "baseline");
                            assert_eq!(t["checks"][0]["passed"], false);
                            assert_eq!(
                                t["checks"][0]["diagnostic"],
                                json!({"kind":"assertion","line":4})
                            );
                            assert!(
                                t.get("model_calls").is_none() && t.get("usage_pending").is_none()
                            );
                        } else if numeric_batch {
                            assert_eq!(t["question"]["args"], json!([1, 0, 0]));
                            assert_eq!(t["question"]["more"], json!([[0, 1, 0]]));
                            assert_eq!(t["question"]["primary_line"], 5);
                            assert_eq!(t["checks"][0]["stage"], "baseline");
                            assert_eq!(t["checks"][0]["passed"], false);
                            assert!(t.get("model_calls").is_none());
                        } else if text_batch {
                            assert_eq!(t["question"]["probe"], "empty");
                            assert_eq!(t["question"]["extra"], json!(["trim", "nfc"]));
                            assert_eq!(t["question"]["rules"], 8);
                        } else {
                            assert_eq!(t["question"]["probe"], "nfc");
                            assert_eq!(t["question"]["rules"], 2);
                        }
                        assert_eq!(t["checks"].as_array().unwrap().len(), 1);
                        assert_eq!(t["patch"], "");
                        assert_eq!(r["memory"], json!([]));
                    } else if sample || text_question || numeric_batch {
                        assert_eq!(r["memory"].as_array().unwrap().len(), 1);
                        assert_eq!(r["memory"][0]["task_id"], t["id"]);
                        assert_eq!(t["state"], "review", "{}", t["events"]);
                        assert_eq!(t["no_model"], true);
                        assert!(t.get("model_calls").is_none());
                        assert!(t.get("usage_pending").is_none());
                        let checks = t["checks"].as_array().unwrap();
                        assert_eq!(checks.len(), 2);
                        assert_eq!(checks[0]["stage"], "baseline");
                        assert_eq!(checks[0]["passed"], false);
                        assert_eq!(checks[1]["stage"], "candidate");
                        assert_eq!(checks[1]["passed"], true);
                        let patch = t["patch"].as_str().unwrap();
                        let parts: &[&str] = if numeric_batch {
                            &["boxes * 10 + letters * 3 + tubes * 7"]
                        } else if filename_question {
                            assert!(t.get("question").is_none());
                            assert_eq!(r["memory"][0]["artifact"], t["artifact"]);
                            &["lastIndexOf", "replaceAll", "'_'"]
                        } else if filenames {
                            &[".trim()", "lastIndexOf", "'_'"]
                        } else if bounds {
                            &["Math.max(0, Math.min(100, n))"]
                        } else {
                            &[".normalize('NFC')", ".toLowerCase()"]
                        };
                        for &part in parts {
                            assert!(patch
                                .lines()
                                .any(|line| line.starts_with('+') && line.contains(part)));
                        }
                    } else if postage {
                        if operations.len() == 2 {
                            assert_eq!(t["state"], "failed");
                            assert_eq!(t["question"]["args"], json!([1, 0]));
                            assert_eq!(t["patch"], "");
                            assert_eq!(r["memory"], json!([]));
                        } else {
                            assert_eq!(t["state"], "review", "{}", t["events"]);
                            assert_eq!(t["checks"][1]["passed"], true);
                            assert!(t["patch"]
                                .as_str()
                                .unwrap()
                                .contains("boxes * 10 + letters * 3"));
                            assert_eq!(r["memory"].as_array().unwrap().len(), 1);
                            assert_eq!(r["memory"][0]["task_id"], t["id"]);
                        }
                    } else if helper && operations.len() == 6 {
                        assert_eq!(t["state"], "blocked", "{}", t["events"]);
                        assert_ne!(t["id"], first_review["id"]);
                        assert_ne!(t["base"], first_review["base"]);
                        assert_eq!(t["patch"], "");
                        assert_eq!(t["artifact"], "");
                        assert_eq!(t["no_model"], true);
                        assert!(t.get("model_calls").is_none());
                        assert_eq!(r["memory"], first_memory);
                        let checks = t["checks"].as_array().unwrap();
                        assert_eq!(checks.len(), 2);
                        for (check, path) in checks.iter().zip([paths[1], paths[2]]) {
                            assert_eq!(check["stage"], "baseline");
                            assert_eq!(check["test_name"], path);
                            assert_eq!(check["passed"], false);
                        }
                        assert_eq!(
                            checks[1]["diagnostic"],
                            json!({"kind":"assertion","line":5})
                        );
                    } else if mode != "review" && !helper {
                        assert_eq!(t["state"], "failed", "{}", t["events"]);
                        assert_eq!(t["patch"], "");
                        assert_eq!(r["memory"], json!([]));
                        assert_eq!(t.get("conflict").is_some(), conflict);
                        assert_eq!(
                            t["checks"].as_array().unwrap().len(),
                            if conflict { 2 } else { 4 }
                        );
                        if sparse {
                            assert_eq!(t["no_model"], true);
                            assert!(
                                t.get("model_calls").is_none() && t.get("usage_pending").is_none()
                            );
                            assert!(
                                t.get("question").is_none() && t.get("inconsistency").is_none()
                            );
                            assert_eq!(t["artifact"], "");
                            assert_eq!(
                                t["conflict"],
                                json!({
                                    "function":"freightCents","args":[1,0,0],
                                    "primary_line":5,"primary_expected":95,
                                    "regression_line":9,"regression_expected":70
                                })
                            );
                            for (i, passed) in [false, true].into_iter().enumerate() {
                                assert_eq!(t["checks"][i]["stage"], "baseline");
                                assert_eq!(t["checks"][i]["test_name"], paths[i + 1]);
                                assert_eq!(t["checks"][i]["passed"], passed);
                            }
                        }
                    } else {
                        assert_eq!(t["state"], "review", "{}", t["events"]);
                        assert_eq!(r["memory"][0]["regression_name"], t["regression_name"]);
                        assert_eq!(r["memory"][0]["task_id"], t["id"]);
                        if helper {
                            assert!(t.get("model_calls").is_none());
                            assert_eq!(r["memory"].as_array().unwrap().len(), 1);
                            first_memory = r["memory"].clone();
                        }
                    }
                }
                r
            }
            _ => panic!("unexpected command"),
        };
        writeln!(send, "{reply}").unwrap();
    }
    assert!(child.wait().unwrap().success());
    if sample {
        assert_eq!(previews, 0);
        let db = souldex_workbench::Store::open(&database.0).unwrap();
        let all = db.all().unwrap();
        if restricted_copy {
            assert_eq!(operations, ["create", "rules_copy", "run"]);
            assert_eq!(all.len(), 2);
            let old = &all[1];
            assert!(!old.no_model && old.attempt == 0 && old.state == "draft");
            assert_eq!(all[0].title, old.title);
            assert_ne!(all[0].base, old.base);
        } else {
            assert_eq!(operations, ["create", "run"]);
            assert_eq!(all.len(), 1);
        }
        let task = &all[0];
        assert!(task.no_model && !task.manual && task.export_path.is_none());
        assert_eq!(task.attempt, 1);
        assert_eq!(task.state, "review");
        let body: String = db
            .db
            .query_row("SELECT body FROM inputs WHERE task=?", [&task.id], |r| {
                r.get(0)
            })
            .unwrap();
        let saved: Value = serde_json::from_str(&body).unwrap();
        let public = desktop.join("../../examples/repair").join(sample_name);
        for (key, name, text) in [
            ("source", format!("{sample_name}.ts"), sample_source),
            ("test", format!("{sample_name}.test.ts"), sample_test),
        ] {
            assert_eq!(saved[key], text);
            assert_eq!(fs::read_to_string(public.join(name)).unwrap(), text);
        }
        if bounds {
            let expected = sample_source.replace("Math.min(99, n)", "Math.min(100, n)");
            assert_eq!(task.artifact, souldex_workbench::hash(&task.patch));
            let receipt_count: i64 = db
                .db
                .query_row(
                    "SELECT count(*) FROM receipts WHERE task=? AND attempt=1
                 AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1
                 AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.patch')=?
                 AND json_extract(body,'$.source')=?",
                    [
                        &task.id,
                        &task.base,
                        &task.artifact,
                        &souldex_workbench::hash(expected),
                    ],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(receipt_count, 1);
        }
        return;
    }
    if clarification {
        assert_eq!(previews, 0);
        assert_eq!(operations, ["create", "run", "snapshot", "create", "run"]);
        let db = souldex_workbench::Store::open(&database.0).unwrap();
        let all = db.all().unwrap();
        assert_eq!(all.len(), 2);
        assert_ne!(all[0].base, all[1].base);
        assert_eq!(all[0].state, "review");
        assert_eq!(all[1].state, "failed");
        assert!(all
            .iter()
            .all(|t| t.attempt == 1 && t.no_model && t.export_path.is_none()));
        let original: String = db
            .db
            .query_row(
                "SELECT json_extract(body,'$.test') FROM inputs WHERE task=?",
                [&all[1].id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            original,
            if text_question || numeric_batch {
                partial.as_str()
            } else {
                postage_text
            }
        );
        if batch || filename_question {
            assert_eq!(first_review["id"], all[1].id);
            assert_eq!(first_review["base"], all[1].base);
            assert!(all[1].patch.is_empty() && all[1].artifact.is_empty());
            let saved: String = db
                .db
                .query_row(
                    "SELECT json_extract(body,'$.test') FROM inputs WHERE task=?",
                    [&all[0].id],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(saved, revised);
            let fixture = if numeric_batch {
                "../../examples/repair/tariff/tariff.test.ts"
            } else if filename_question {
                "../../examples/repair/filenames/choices.test.ts"
            } else {
                "../../examples/repair/labels/choices.test.ts"
            };
            assert_eq!(fs::read_to_string(desktop.join(fixture)).unwrap(), original);
        }
        if filename_question {
            assert!(draft_ops.is_empty() && scope.active.lock().unwrap().is_none());
            assert_eq!(revised_task["id"], all[0].id);
            assert_eq!(revised_task["revision"], reference(&first_review));
            assert_eq!(souldex_workbench::hash(&all[0].patch), all[0].artifact);
            assert_eq!(
                fs::read_to_string(desktop.join("../../examples/repair/filenames/filenames.ts"))
                    .unwrap(),
                sample_source
            );
            for (task, expected) in [(&all[1], &first_review), (&all[0], &revised_task)] {
                assert!(!task.manual);
                let source: String = db
                    .db
                    .query_row(
                        "SELECT json_extract(body,'$.source') FROM inputs WHERE task=?",
                        [&task.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(source, sample_source);
                let reloaded = souldex_workbench::ipc(
                    &database.0,
                    &json!({"op":"list","view":{"focus":task.id}}),
                )
                .unwrap();
                let focused = reloaded["tasks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["id"] == task.id)
                    .unwrap();
                assert_eq!(focused, expected);
            }
        }
        return;
    }
    assert_eq!(previews, 2);
    if same_test {
        assert_eq!(operations, ["create", "run", "snapshot", "create", "run"]);
        assert!(draft_ops.is_empty() && scope.active.lock().unwrap().is_none());
        let db = souldex_workbench::Store::open(&database.0).unwrap();
        let all = db.all().unwrap();
        assert_eq!(all.len(), 2);
        let (second, first) = (&all[0], &all[1]);
        assert_eq!(first.state, "failed");
        assert!(first.patch.is_empty() && first.artifact.is_empty());
        assert_eq!(second.state, "review");
        assert_eq!(souldex_workbench::hash(&second.patch), second.artifact);
        assert_ne!(first.base, second.base);
        for (task, corrected) in [(first, false), (second, true)] {
            assert!(task.no_model && !task.manual && task.export_path.is_none());
            assert_eq!(task.attempt, 1);
            let saved: String = db
                .db
                .query_row("SELECT body FROM inputs WHERE task=?", [&task.id], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&saved).unwrap(),
                quote_input(corrected)
            );
            let receipts:i64 = db.db.query_row(
                "SELECT count(*) FROM receipts WHERE task=? AND attempt=1 AND json_extract(body,'$.snapshot')=?",
                [&task.id,&task.base], |row|row.get(0)).unwrap();
            assert_eq!(receipts, if corrected { 2 } else { 1 });
        }
        let reloaded =
            souldex_workbench::ipc(&database.0, &json!({"op":"list","view":{"focus":first.id}}))
                .unwrap();
        let original_task = reloaded["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == first.id)
            .unwrap();
        assert_eq!(original_task, &first_review);
        for (name, text) in paths.into_iter().zip(&originals) {
            assert_eq!(&fs::read_to_string(original.join(name)).unwrap(), text);
            assert_eq!(
                &fs::read_to_string(files.0.join(name)).unwrap(),
                if name == paths[1] {
                    &inconsistent
                } else {
                    text
                }
            );
        }
        return;
    }
    if helper {
        assert_eq!(draft_ops, ["save", "read", "delete"]);
        assert_eq!(saved_meta, empty);
        assert_eq!(
            operations,
            ["create", "run", "snapshot", "create", "revision", "run", "revision"]
        );
        assert!(scope.active.lock().unwrap().is_none());
        let db = souldex_workbench::Store::open(&database.0).unwrap();
        let all = db.all().unwrap();
        assert_eq!(all.len(), 2);
        let (second, first) = (&all[0], &all[1]);
        assert_eq!(first.state, "review");
        assert_eq!(first_review["id"], first.id);
        assert_eq!(first_review["base"], first.base);
        assert_eq!(first_review["artifact"], first.artifact);
        assert_eq!(first_review["patch"], first.patch);
        assert_eq!(second.state, "blocked");
        assert!(second.patch.is_empty() && second.artifact.is_empty());
        assert_ne!(second.base, first.base);
        for (task, revised) in [(first, false), (second, true)] {
            assert!(task.no_model && !task.manual && task.export_path.is_none());
            assert_eq!(task.attempt, 1);
            let body: String = db
                .db
                .query_row("SELECT body FROM inputs WHERE task=?", [&task.id], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&body).unwrap(),
                helper_input(revised)
            );
        }
        let count: i64 = db
            .db
            .query_row("SELECT count(*) FROM facts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
        for (name, text) in paths.into_iter().zip(originals) {
            assert_eq!(fs::read_to_string(files.0.join(name)).unwrap(), text);
            assert_eq!(fs::read_to_string(original.join(name)).unwrap(), text);
        }
    } else if conflict {
        assert_eq!(operations, ["create", "run", "snapshot", "create"]);
        let db = souldex_workbench::Store::open(&database.0).unwrap();
        let all = db.all().unwrap();
        assert_eq!(all.len(), 2);
        assert_ne!(all[0].base, all[1].base);
        assert_eq!(all[0].state, "draft");
        assert_eq!(all[0].attempt, 0);
        assert_eq!(all[1].state, "failed");
        assert_eq!(all[1].attempt, 1);
        assert!(all.iter().all(|t| t.no_model && t.patch.is_empty()));
        if sparse {
            assert!(scope.active.lock().unwrap().is_none());
            for (task, corrected) in [(&all[1], false), (&all[0], true)] {
                let saved: String = db
                    .db
                    .query_row("SELECT body FROM inputs WHERE task=?", [&task.id], |r| {
                        r.get(0)
                    })
                    .unwrap();
                assert_eq!(
                    serde_json::from_str::<Value>(&saved).unwrap(),
                    sparse_input(corrected)
                );
                let receipts: i64 = db
                    .db
                    .query_row(
                        "SELECT count(*) FROM receipts WHERE task=?",
                        [&task.id],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(receipts, if corrected { 0 } else { 1 });
            }
            for (name, text) in paths.into_iter().zip(&originals) {
                assert_eq!(&fs::read_to_string(original.join(name)).unwrap(), text);
                let expected = if name == paths[1] {
                    &sparse_primary
                } else if name == paths[2] {
                    &conflicting_guard
                } else {
                    text
                };
                assert_eq!(&fs::read_to_string(files.0.join(name)).unwrap(), expected);
            }
        }
    } else {
        assert_eq!(operations, ["create", "run"]);
    }
}
