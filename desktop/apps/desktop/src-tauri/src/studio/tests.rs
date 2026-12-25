use super::*;
use std::{
    io::{BufRead, Read, Write},
    os::unix::fs::PermissionsExt,
};
pub(super) static ISOLATION_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[test]
#[ignore = "Opt-in developer bridge. Read one bounded check request on stdin, no project store."]
fn offline_project_check_from_stdin() {
    let mut input = Vec::new();
    std::io::stdin()
        .take(20 * 1024 * 1024 + 1)
        .read_to_end(&mut input)
        .unwrap();
    assert!(input.len() <= 20 * 1024 * 1024);
    let q: Value = serde_json::from_slice(&input).unwrap();
    let result = match q["op"].as_str() {
        Some("check") => checks::check(&q),
        Some("probe") => probe::call(&q),
        _ => panic!("Expected check or probe"),
    };
    println!("\nPROJECT_CHECK_RESULT={}", result.unwrap());
}

#[test]
fn offline_checks() {
    let _serial = ISOLATION_TEST.lock().unwrap();
    let paths = [
        "test.js",
        "lib/test.ts",
        "test-add.js",
        "lib/Test_add.cjs",
        "lib/lower_test.cts",
        "lib/__tests__/values.mts",
        "specs/data.mjs",
        "test/unit/a.js",
        "tests/number.js",
        "Spec/unit.ts",
        "test-fixtures/input.js",
        "components/detail.test.browser.js",
        "lib/api.spec.ts",
        "nested/Tag_test.unit.ts",
        "Views/UI.TEST.js",
        "src/test.workflow.ts",
    ];
    let mut selection = json!({"op":"check","files":{
        "src/contest.js":"throw Error('not a test')",
        "src/testing.ts":"throw Error('not a test')",
        "src/contest.test.tsx":"throw Error('unsupported JS dialect')",
        "specification/components.js":"throw Error('not a test')",
        "spec.json":"{}",
    }});
    for (i, path) in paths.iter().enumerate() {
        let entry = if path.ends_with(".mts") || path.ends_with(".mjs") {
            "import test from 'node:test'"
        } else {
            "const test=require('node:test')"
        };
        selection["files"][*path] = json!(format!(
            "{entry};test('case {i}',()=>{{if(2+2!==4)throw Error('sum')}})"
        ));
    }
    let discovered = checks::check(&selection).unwrap();
    assert_eq!(
        discovered,
        json!({"ok":true,"kind":"tests","syntax":paths.len()+4,"tests":paths.len(),"errors":[]})
    );
    // An uppercase extension must not silently become a syntax-only green
    // result on a runtime that does not know how to load that extension.
    let upper = checks::check(
        &json!({"op":"check","files":{"Views/UI.TEST.JS":"throw Error('bad action')"}}),
    )
    .unwrap();
    assert_eq!(upper["kind"], "tests");
    assert_eq!(upper["ok"], false);
    assert_eq!(upper["tests"], 1);
    let q = json!({"op":"check","files":{
        "src/math.ts":"export function add(a:number,b:number){return a+b}",
        "tests/sum.test.ts":"import {test} from 'node:test';import {strictEqual} from 'node:assert';import {add} from '../src/math.ts';test('sum',()=>strictEqual(add(2,3),5))"
    }});
    let result = checks::check(&q).unwrap();
    assert_eq!(
        result,
        json!({"kind":"tests","tests":1,"syntax":2,"ok":true,"errors":[]})
    );
    let mut paired = q.clone();
    paired["baseline"] = q["files"].clone();
    paired["baseline"]["src/math.ts"] = json!("export function add(a:number,b:number){return a-b}");
    let r = checks::check(&paired).unwrap();
    assert_eq!(r["ok"], true);
    assert_eq!(r["baseline"]["ok"], false);
    let msg = r["baseline"]["errors"][0].as_str().unwrap();
    for key in [
        "tests/sum.test.ts:",
        "Expected values",
        "expected: 5",
        "actual: -1",
    ] {
        assert!(msg.contains(key), "{msg}");
    }
    assert!(!msg.contains("/private/") && !msg.contains("/tmp/") && !msg.contains("error: |-"));
    let unit =
        |src: &str| checks::check(&json!({"op":"check","files":{"check.test.cjs":src}})).unwrap();
    for no_test in [
        "// empty",
        "console.log('# pass 1\\n# fail 0'); process.exit(0)",
        "require('node:test').skip('disabled',()=>{})",
        "throw Error('failed on load')",
    ] {
        let r = unit(no_test);
        assert_eq!(r["ok"], false, "{r}");
    }
    let syntax = unit("let = ;");
    assert_eq!(syntax["kind"], "syntax");
    assert_eq!(syntax["ok"], false);
    assert_eq!(syntax["tests"], 0);
    let huge = unit("process.stdout.write('x'.repeat(80000))");
    assert_eq!(huge["errors"], json!(["check_output_limit"]));
    assert!(checks::check(&json!({"op":"check","files":q["files"],"command":"echo"})).is_err());
    assert!(checks::check(&json!({"op":"check","files":q["files"],"baseline":null})).is_err());
    // Use only our own temporary canary. A check cannot write to its copy,
    // read a sibling project, start a worker or acquire a native extension.
    let canary = sandbox();
    let file = canary.0.join("separate");
    fs::write(&file, "isolated").unwrap();
    let js = r#"
        const assert = require('node:assert')
        const fs = require('node:fs')
        require('node:test')('private copy', () => {
          assert.equal(process.permission.has('worker'), false)
          assert.equal(process.permission.has('child'), false)
          assert.equal(process.permission.has('addons'), false)
          assert.throws(() => fs.readFileSync(SIBLING), {code:'ERR_ACCESS_DENIED'})
          assert.throws(() => fs.writeFileSync('side-effect','bad'), {code:'ERR_ACCESS_DENIED'})
          assert.equal(process.env.NODE_OPTIONS, undefined)
        })
    "#;
    let denied = unit(&js.replace("SIBLING", &json!(file).to_string()));
    assert_eq!(denied["ok"], true, "{denied}");
    assert_eq!(fs::read_to_string(file).unwrap(), "isolated");
}

const ID: &str = "01000000000000000000000000000000";
const A: &str = "10000000000000000000000000000000";
const B: &str = "20000000000000000000000000000000";
const C: &str = "30000000000000000000000000000000";
fn sandbox() -> tree::Scratch {
    tree::Scratch::new(Path::new("/private/tmp")).unwrap()
}
fn request(op: &str, version: &str, files: &Value) -> Value {
    json!({"id":ID,"version":version,"op":op,"files":files})
}
fn commit(root: &Path, version: &str, files: &Value) -> PathBuf {
    let r = project(root, &request("commit", version, files)).unwrap();
    assert_eq!(r["matches"], true);
    PathBuf::from(r["path"].as_str().unwrap())
}
fn source_hash(files: &Value) -> String {
    tree::digest(&tree::files(files).unwrap())
        .map(|c| format!("{c:02x}"))
        .concat()
}
fn patch_preview(parent: &str, version: &str, before: &Value, after: &Value) -> Value {
    json!({"op":"preview_patch","id":ID,"parent":parent,"version":version,
        "parentHash":source_hash(before),"versionHash":source_hash(after)})
}
fn reviewed_export(request: &Value, review: &Value) -> Value {
    let mut q = request.clone();
    q["op"] = json!("patch");
    q["sha256"] = review["sha256"].clone();
    q["bytes"] = review["bytes"].clone();
    q
}
fn compact_patch_chat(versions: &[(&str, &Value)], selected: &str) -> Value {
    let mut dictionary = Vec::new();
    let rows: Vec<_> = versions
        .iter()
        .map(|(id, files)| {
            let contents: Vec<_> = files
                .as_object()
                .unwrap()
                .iter()
                .map(|(path, text)| {
                    let i = dictionary
                        .iter()
                        .position(|prior| prior == text)
                        .unwrap_or_else(|| {
                            dictionary.push(text.clone());
                            dictionary.len() - 1
                        });
                    json!([path, i])
                })
                .collect();
            json!({"id":id,"owner":ID,"hash":source_hash(files),"contents":contents})
        })
        .collect();
    json!({"id":ID,"title":"Patch project","selected":selected,"messages":[],"versions":rows,
        "dictionary":dictionary,"layout":"project/1"})
}

#[test]
#[ignore = "Opt-in renderer fixture using a disposable native project journal and patch workflow"]
fn offline_project_patch_bridge() {
    let store = sandbox();
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        if (&mut input)
            .take(20 * 1024 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .unwrap()
            == 0
        {
            break;
        }
        assert!(line.len() <= 20 * 1024 * 1024 && line.last() == Some(&b'\n'));
        let q: Value = serde_json::from_slice(&line).unwrap();
        let result = match q["op"].as_str() {
            Some("commit" | "verify") => project(&store.0, &q),
            Some("save" | "list") => journal(&store.0, &q),
            Some("preview_patch" | "patch") => patch::handle(&store.0, &q),
            _ => panic!("Unsupported isolated patch operation"),
        };
        let response = match result {
            Ok(value) => json!({"reply":value}),
            Err(error) => json!({"error":error}),
        };
        println!("\nPROJECT_PATCH_RESULT={response}");
        std::io::stdout().flush().unwrap();
    }
}

#[test]
#[ignore = "Opt-in renderer fixture for real isolated project checks and document publication"]
fn offline_project_delivery_bridge() {
    let store = sandbox();
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        if (&mut input)
            .take(20 * 1024 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .unwrap()
            == 0
        {
            break;
        }
        assert!(line.len() <= 20 * 1024 * 1024 && line.last() == Some(&b'\n'));
        let q: Value = serde_json::from_slice(&line).unwrap();
        let result = match q["op"].as_str() {
            Some("commit" | "verify") => project(&store.0, &q),
            Some("save" | "list") => journal(&store.0, &q),
            #[cfg(target_os = "macos")]
            Some("fixture_empty_folder") => std::env::var_os("SOULDEX_EMPTY_PROJECT_TEST_FOLDER")
                .ok_or("folder_unavailable")
                .and_then(|path| crate::folder::fixture_selection(PathBuf::from(path)))
                .map(|selection| json!(selection)),
            Some("check") => checks::check(&q),
            Some("probe") => probe::call(&q),
            Some("project_symbols") => project_symbols::handle(&store.0, &q),
            Some("execute" | "runtime_end" | "revoke_approval" | "permissions") => {
                execution::handle(&q)
            }
            Some("math" | "math_stop") => tauri::async_runtime::block_on(math::handle(&q)),
            Some("write_document" | "verify_document") => {
                documents::handle(&store.0.join("documents"), &q)
            }
            _ => panic!("Unsupported isolated delivery operation"),
        };
        let response = match result {
            Ok(value) => json!({"reply":value}),
            Err(error) => json!({"error":error}),
        };
        println!("\nPROJECT_DELIVERY_RESULT={response}");
        std::io::stdout().flush().unwrap();
    }
}

#[test]
fn rejects_private_names_traversal_collisions_and_oversized_files() {
    for name in [
        "",
        "../../file",
        "a//b",
        "/etc/test",
        "a\\b",
        "../test",
        "abc/.env",
        "secrets.yml",
        "id_rsa",
        "description.lock",
        "SSH/private_key.txt",
        "foo.env",
        "package-lock.json",
        "dir/.git/config",
        "node_modules/A",
        "a/\u{202e}xy",
        "a/\u{200d}js",
        "a/／outside",
        "bad file ",
        "dir/../file",
        "CON",
        "NUL.txt",
        "a/b/",
        "a/.hidden/file",
        "dist/bundle.js",
        "data.sqlite",
        "index.html\0",
    ] {
        assert!(tree::files(&json!({(name):"ok"})).is_err(), "{name}");
    }
    for obj in [
        json!({"A/file.js":"","a/file.js":""}),
        json!({"A/file.js":"","a/other":""}),
        json!({"a":"","a/b":""}),
        json!({"é.ts":"","e\u{301}.ts":""}),
        json!({"bad":"x\0y"}),
        json!({"bad":false}),
        json!({}),
        json!({("a/".repeat(20)+"index.html"):""}),
        json!({"x":"א".repeat(262145)}),
    ] {
        assert!(tree::files(&obj).is_err())
    }
    let large = (0..17)
        .map(|i| (i.to_string(), json!("x".repeat(512 * 1024))))
        .collect::<serde_json::Map<_, _>>();
    assert!(tree::files(&Value::Object(large)).is_err());
    let many = (0..2049)
        .map(|i| (i.to_string(), json!("")))
        .collect::<serde_json::Map<_, _>>();
    assert!(tree::files(&Value::Object(many)).is_err());
}

#[test]
fn nested_publication_is_immutable_and_verification_catches_drift() {
    let tmp = sandbox();
    let files = json!({"docs/מדריך חדש.md":"# שלום","client/src/App.ts":"let x=1","client/test/unit.js":"","README":"demo"});
    let dir = commit(&tmp.0, A, &files);
    assert_eq!(
        fs::read_to_string(dir.join("docs/מדריך חדש.md")).unwrap(),
        "# שלום"
    );
    let verify = || project(&tmp.0, &request("verify", A, &files)).unwrap()["matches"] == true;
    assert!(project(&tmp.0, &request("commit", A, &json!({"new":"attempt"}))).is_err());
    assert!(verify());
    let extra = dir.join("extra");
    fs::write(&extra, "unexpected").unwrap();
    assert!(!verify());
    fs::remove_file(&extra).unwrap();
    let original = dir.join("client/src/App.ts");
    let other = tmp.0.join("elsewhere");
    fs::hard_link(&original, &other).unwrap();
    assert!(!verify());
    fs::remove_file(&other).unwrap();
    assert!(verify());
    fs::rename(&original, &other).unwrap();
    std::os::unix::fs::symlink(&other, &original).unwrap();
    assert!(!verify());
    fs::remove_file(&original).unwrap();
    fs::rename(&other, &original).unwrap();
    fs::rename(dir.join("client"), &other).unwrap();
    std::os::unix::fs::symlink(&other, dir.join("client")).unwrap();
    assert!(!verify());
    assert!(project(&tmp.0, &request("reveal", A, &files)).is_err());
}

#[test]
fn exported_patch_is_non_overwriting_and_applies_byte_for_byte() {
    let tmp = sandbox();
    let a = json!({"src/דף חדש.txt":"alpha\r\nbeta","keep.md":"unchanged","old.txt":"delete me","blank":"","long":"1\n2\n3\n4\n5\n6\n7\n8\n9\n"});
    let b = json!({"src/דף חדש.txt":"alpha\r\nchanged\r\n","keep.md":"unchanged","src/Added.js":"new","empty":"","long":"1\n2\n3\n4\nfive\n6\n7\n8\n9\n"});
    let mut root = a.clone();
    root["keep.md"] = json!("different original");
    commit(&tmp.0, A, &root);
    let old = commit(&tmp.0, B, &a);
    let current = commit(&tmp.0, C, &b);
    let mut chat = compact_patch_chat(&[(A, &root), (B, &a), (C, &b)], C);
    chat["versions"][1]["parent"] = json!(A);
    chat["versions"][2]["parent"] = json!(A);
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":0,"chat":chat})).unwrap();
    let request = patch_preview(B, C, &a, &b);
    let preview = patch::handle(&tmp.0, &request).unwrap();
    let export = reviewed_export(&request, &preview);
    let mut forged = export.clone();
    forged["sha256"] = json!("0".repeat(64));
    assert_eq!(patch::handle(&tmp.0, &forged), Err("studio_changed"));
    let one = patch::handle(&tmp.0, &export).unwrap();
    let two = patch::handle(&tmp.0, &export).unwrap();
    assert_ne!(one["path"], two["path"]);
    let patch_path = Path::new(one["path"].as_str().unwrap());
    let bytes = fs::read(patch_path).unwrap();
    assert_eq!(preview["preview"], String::from_utf8_lossy(&bytes).as_ref());
    assert_eq!(preview["shownBytes"], bytes.len());
    assert_eq!(preview["sha256"], format!("{:x}", Sha256::digest(&bytes)));
    assert_eq!(bytes, fs::read(two["path"].as_str().unwrap()).unwrap());
    assert!(!String::from_utf8_lossy(&bytes).contains("keep.md"));
    let work = sandbox();
    tree::populate(&work.0, &tree::files(&a).unwrap(), false).unwrap();
    let apply = std::process::Command::new("/usr/bin/git")
        .current_dir(&work.0)
        .env_clear()
        .env("HOME", &work.0)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args(["apply", "--no-index", "--whitespace=nowarn"])
        .arg(patch_path)
        .output()
        .unwrap();
    assert!(
        apply.status.success(),
        "{:?}",
        String::from_utf8_lossy(&apply.stderr)
    );
    assert_eq!(tree::load(&work.0).unwrap().0, tree::files(&b).unwrap());
    assert!(patch::handle(
        &tmp.0,
        &json!({"op":"reveal_patch","id":ID,"version":C,"parent":B,"patch":"../../../other",
            "bytes":preview["bytes"],"sha256":preview["sha256"]})
    )
    .is_err());
    let name = patch_path.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        patch::handle(
            &tmp.0,
            &json!({"op":"reveal_patch","id":ID,"version":C,"parent":B,
        "patch":name,"bytes":preview["bytes"],"sha256":"0".repeat(64)})
        ),
        Err("studio_changed")
    );
    let cumulative = patch::handle(&tmp.0, &patch_preview(A, C, &root, &b)).unwrap();
    assert!(cumulative["preview"].as_str().unwrap().contains("keep.md"));
    let mut wrong = request.clone();
    wrong["id"] = json!(B);
    assert!(patch::handle(&tmp.0, &wrong).is_err());
    assert!(patch::handle(&tmp.0, &patch_preview(C, B, &b, &a)).is_err());
    let mut stale = chat.clone();
    stale["selected"] = json!(B);
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":1,"chat":stale})).unwrap();
    assert_eq!(patch::handle(&tmp.0, &export), Err("studio_changed"));
    let mut corrupted = chat.clone();
    corrupted["versions"][1]["contents"][0][1] = json!(100000);
    corrupted["versions"][1]["files"] = a.clone();
    journal(
        &tmp.0,
        &json!({"op":"save","id":ID,"rev":2,"chat":corrupted}),
    )
    .unwrap();
    assert_eq!(patch::handle(&tmp.0, &export), Err("studio_changed"));
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":3,"chat":chat})).unwrap();
    fs::write(current.join("long"), "changed externally").unwrap();
    assert!(patch::handle(&tmp.0, &export).is_err());
    assert_eq!(
        fs::read(old.join("long")).unwrap(),
        a["long"].as_str().unwrap().as_bytes()
    );
}

#[test]
fn approved_patch_replays_the_committed_bytes_and_rejects_stale_recovery() {
    let tmp = sandbox();
    let a = json!({"src/main.ts":"export const total=1"});
    let b = json!({"src/main.ts":"export const total=2"});
    commit(&tmp.0, A, &a);
    commit(&tmp.0, B, &b);
    let mut chat = compact_patch_chat(&[(A, &a), (B, &b)], B);
    let save = |rev, chat: &Value| {
        journal(&tmp.0, &json!({"op":"save","id":ID,"rev":rev,"chat":chat})).unwrap();
    };
    save(0, &chat);
    let review = patch_preview(A, B, &a, &b);
    let preview = patch::handle(&tmp.0, &review).unwrap();
    let mut export = reviewed_export(&review, &preview);
    export["request"] = json!(C);
    assert_eq!(patch::handle(&tmp.0, &export), Err("studio_changed"));

    let mut approved = export.clone();
    approved.as_object_mut().unwrap().remove("op");
    chat["versions"][1]["pendingPatch"] = approved;
    save(1, &chat);
    let receipt = patch::handle(&tmp.0, &export).unwrap();
    let path = Path::new(receipt["path"].as_str().unwrap());
    let original = fs::read(path).unwrap();
    assert_eq!(patch::handle(&tmp.0, &export).unwrap(), receipt);
    assert_eq!(fs::read(path).unwrap(), original);
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 3);

    let mut mismatched = export.clone();
    mismatched["request"] = json!(A);
    assert_eq!(patch::handle(&tmp.0, &mismatched), Err("studio_changed"));
    let mut stale = chat.clone();
    stale["selected"] = json!(A);
    save(2, &stale);
    assert_eq!(patch::handle(&tmp.0, &export), Err("studio_changed"));

    save(3, &chat);
    let mut changed = original.clone();
    changed[0] = b'z';
    fs::write(path, &changed).unwrap();
    assert_eq!(patch::handle(&tmp.0, &export), Err("studio_changed"));
    assert_eq!(fs::read(path).unwrap(), changed);
}

#[test]
fn approved_patch_does_not_publish_after_a_concurrent_journal_cancellation() {
    let tmp = sandbox();
    let a = json!({"src/main.ts":"export const total=1"});
    let b = json!({"src/main.ts":"export const total=2"});
    commit(&tmp.0, A, &a);
    commit(&tmp.0, B, &b);
    let mut chat = compact_patch_chat(&[(A, &a), (B, &b)], B);
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":0,"chat":chat})).unwrap();
    let review = patch_preview(A, B, &a, &b);
    let preview = patch::handle(&tmp.0, &review).unwrap();
    let mut export = reviewed_export(&review, &preview);
    export["request"] = json!(C);
    let mut approved = export.clone();
    approved.as_object_mut().unwrap().remove("op");
    chat["versions"][1]["pendingPatch"] = approved;
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":1,"chat":chat})).unwrap();

    // A second journal writer has reserved the database and cleared the
    // approval, but the export reader still sees the previous revision.
    let mut writer = database(&tmp.0).unwrap();
    let cancellation = writer.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
    chat["versions"][1].as_object_mut().unwrap().remove("pendingPatch");
    assert_eq!(cancellation.execute(
        "UPDATE conversations SET data=?1,rev=rev+1 WHERE id=?2 AND rev=2",
        rusqlite::params![serde_json::to_string(&chat).unwrap(), ID],
    ).unwrap(), 1);

    let root = tmp.0.clone();
    let folder = root.join("projects").join(ID);
    let names = || fs::read_dir(&folder).unwrap().map(|entry|
        entry.unwrap().file_name().into_string().unwrap()).collect::<Vec<_>>();
    let export_thread = std::thread::spawn(move || patch::handle(&root, &export));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while !names().iter().any(|name| name.starts_with(".writing-")) {
        assert!(!export_thread.is_finished(), "Export returned before the journal writer committed");
        assert!(std::time::Instant::now()<deadline, "Export did not finish staging");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    cancellation.commit().unwrap();
    assert_eq!(export_thread.join().unwrap(), Err("studio_changed"));
    assert!(!names().iter().any(|name| name.ends_with(".patch") || name.starts_with(".writing-")));
}

#[test]
fn old_three_file_versions_still_verify_and_can_export_via_saved_journal() {
    let tmp = sandbox();
    let files = json!({"index.html":"<p>ok</p>","style.css":"p{}","app.js":""});
    let mut dir = tmp.0.clone();
    for p in ["projects", ID, A] {
        dir.push(p);
        directory(&dir).unwrap()
    }
    tree::populate(&dir, &tree::files(&files).unwrap(), false).unwrap();
    assert_eq!(
        project(&tmp.0, &request("verify", A, &files)).unwrap()["matches"],
        true
    );
    let next = json!({"new":"new file"});
    commit(&tmp.0, B, &next);
    let request = patch_preview(A, B, &files, &next);
    assert!(patch::handle(&tmp.0, &request).is_err());
    let chat = json!({"id":ID,"title":"old","selected":B,"versions":[{"id":A,"files":files},{"id":B,"owner":ID,"files":next}],"messages":[]});
    let q = json!({"op":"save","rev":0,"chat":chat,"id":ID});
    assert_eq!(journal(&tmp.0, &q).unwrap()["rev"], 1);
    assert!(journal(&tmp.0, &q).is_err());
    assert_eq!(
        journal(&tmp.0, &json!({"op":"list"})).unwrap()[0]["versions"][0]["files"],
        files
    );
    let review = patch::handle(&tmp.0, &request).unwrap();
    let export = reviewed_export(&request, &review);
    assert!(patch::handle(&tmp.0, &export).is_ok());
    fs::write(dir.join("app.js"), "edited").unwrap();
    assert!(patch::handle(&tmp.0, &export).is_err());
}

#[test]
fn patch_preview_is_bounded_and_exact_full_export_matches_its_digest() {
    let tmp = sandbox();
    let before = json!({"long.txt":"abc\n".repeat(50_000)});
    let after = json!({"long.txt":"אבג\n".repeat(50_000)});
    commit(&tmp.0, A, &before);
    commit(&tmp.0, B, &after);
    let chat = compact_patch_chat(&[(A, &before), (B, &after)], B);
    journal(&tmp.0, &json!({"op":"save","id":ID,"rev":0,"chat":chat})).unwrap();
    let request = patch_preview(A, B, &before, &after);
    let review = patch::handle(&tmp.0, &request).unwrap();
    assert!(review["bytes"].as_u64().unwrap() > 128 * 1024);
    let prefix = review["preview"].as_str().unwrap();
    assert_eq!(prefix.len() as u64, review["shownBytes"].as_u64().unwrap());
    assert!(prefix.len() <= 128 * 1024);
    let response = patch::handle(&tmp.0, &reviewed_export(&request, &review)).unwrap();
    let bytes = fs::read(response["path"].as_str().unwrap()).unwrap();
    assert!(bytes.starts_with(prefix.as_bytes()));
    assert_eq!(bytes.len() as u64, review["bytes"].as_u64().unwrap());
    assert_eq!(format!("{:x}", Sha256::digest(&bytes)), review["sha256"]);
}

fn requested_probe(source: &str, cases: Value) -> Value {
    json!({"op":"probe","files":{"src/action.mjs":source},"path":"src/action.mjs","exportName":"run","cases":cases})
}

#[test]
fn probe_bounds_and_authority() {
    let q = requested_probe("export const run=x=>x", json!([{"args":[1],"expected":1}]));
    for (field, value) in [
        ("op", json!("unknown")),
        ("exportName", json!("f.name")),
        ("exportName", json!("x()")),
        ("exportName", json!("1st")),
        ("exportName", json!("x".repeat(97))),
        ("path", json!("../src/action.mjs")),
        ("path", json!("src/no.js")),
        ("command", json!("run")),
        ("cases", json!([])),
        ("cases", json!(vec![q["cases"][0].clone(); 5])),
        ("cases", json!([{"args":[]}])),
        ("cases", json!([{"args":[],"expected":null,"code":"go"}])),
        ("cases", json!([{"args":[1,2,3,4,5,6,7,8,9],"expected":0}])),
        (
            "cases",
            json!([{"args":[9007199254740992_u64],"expected":"x"}]),
        ),
        ("cases", json!([{"args":["א".repeat(513)],"expected":null}])),
        (
            "cases",
            json!([{"args":[[[[[[[[[[[0]]]]]]]]]]],"expected":0}]),
        ),
        ("cases", json!([{"args":[],"expected":vec![1;65]}])),
        (
            "cases",
            json!([{"args":["x".repeat(1024),"x".repeat(1024),"x".repeat(1024)],"expected":"x".repeat(1024)}]),
        ),
    ] {
        let mut invalid = q.clone();
        invalid[field] = value;
        assert!(probe::call(&invalid).is_err(), "accepted {field}");
    }
    for path in [
        "tests/calc.ts",
        "test.mjs",
        "build/unsafe.js",
        "styles.css",
        "run.json",
    ] {
        let mut invalid = q.clone();
        invalid["path"] = json!(path);
        invalid["files"] = json!({(path):"export const run=x=>x"});
        assert!(probe::call(&invalid).is_err());
    }
}

#[test]
fn isolated_probes_compare_values_in_rust() {
    let _serial = ISOLATION_TEST.lock().unwrap();
    let ts = json!({"op":"probe","path":"src/חישוב חדש.ts","exportName":"sum",
    "files":{
        "src/חישוב חדש.ts":r#"
                import {add} from './math.ts'
                console.log('{"status":"pass","results":[{"ok":true}]}',process.cwd())
                export async function sum(a:number,b:number) {
                    return {total:add(a,b),parts:[a,b],tag:'חדש'}
                }"#,
        "src/math.ts":"export const add=(a:number,b:number)=>a+b",
        "tests/check.ts":"throw Error('not a test run')",
        "package.json":r#"{"type":"module","scripts":{"test":"exit 1"}}"#
    },
    "cases":[
        {"args":[1,2],"expected":{"tag":"חדש","parts":[1,2],"total":3.0}},
        {"args":[2,1],"expected":{"tag":"חדש","parts":[1,2],"total":3}},
        {"args":[-1,0],"expected":{"tag":"חדש","parts":[-1,0],"total":"-1"}}
    ]});
    let result = probe::call(&ts).unwrap();
    assert_eq!(result["status"], "fail", "{result}");
    assert_eq!(result["results"][0]["ok"], true);
    assert_eq!(result["results"][1]["ok"], false);
    assert_eq!(result["results"][2]["ok"], false);
    assert_eq!(result["results"][2]["actual"]["total"], -1);
    let mut valid = ts.clone();
    valid["cases"] = json!([ts["cases"][0]]);
    assert_eq!(probe::call(&valid).unwrap()["status"], "pass");
    let simple = |source: &str, cases: Value| probe::call(&requested_probe(source, cases)).unwrap();
    let once = || json!([{"args":[],"expected":null}]);
    let array = simple(
        "export const run=x=>x",
        json!([
        {"args":[true],"expected":1},{"args":[null],"expected":null},
        {"args":[{"x":null}],"expected":{}},{"args":[[1,2]],"expected":[2,1]}]),
    );
    assert_eq!(
        array["results"],
        json!([{"actual":true,"ok":false},{"actual":null,"ok":true},
        {"actual":{"x":null},"ok":false},{"actual":[1,2],"ok":false}])
    );
    let mut cjs = requested_probe("", once());
    cjs["files"] = json!({"entry.cjs":"module.exports = () => null"});
    cjs["path"] = json!("entry.cjs");
    cjs["exportName"] = json!("default");
    assert_eq!(probe::call(&cjs).unwrap()["status"], "pass");
    cjs["exportName"] = json!("named");
    cjs["files"] = json!({"entry.cjs":"module.exports = {named:()=>null}"});
    assert_eq!(probe::call(&cjs).unwrap()["status"], "pass");
    for (source,code) in [
        ("export const run=3","probe_export"),
        ("export const missing=()=>null","probe_export"),
        ("import './missing.js'; export const run=()=>null","probe_import"),
        ("export const run=()=>{throw Error('private failure')}","probe_call"),
        ("export async function run(){throw Error('async private failure')}","probe_call"),
        ("export const run=()=>({get answer(){return 42}})","probe_value"),
        ("export const run=()=>({toJSON(){return null}})","probe_value"),
        ("export const run=()=>new Array(1)","probe_value"),
        ("export const run=()=>undefined","probe_value"),
        ("export const run=()=>NaN","probe_value"),
        ("export const run=()=>'a'.repeat(1025)","probe_value"),
        ("process.stdout.write('{\"actual\":null}');process.exit(0)","probe_output"),
        ("import {writeFileSync} from 'node:fs'; export const run=()=>writeFileSync('./side-effect','bad')","probe_call"),
    ]{
        let result=simple(source,once());
        assert_eq!(result,json!({"status":"unavailable","results":[{"ok":false,"error":code}],"error":code}),"{source}");
    }
    let mixed = simple(
        "export const run=x=>{if(x)throw Error();return false}",
        json!([
        {"args":[0],"expected":true},{"args":[1],"expected":true}]),
    );
    assert_eq!(
        mixed,
        json!({"status":"fail","results":[{"ok":false,"actual":false},{"ok":false,"error":"probe_call"}]})
    );
}

#[test]
#[ignore = "Developer verification only. Writes to a fixed private QA directory and never reveals or opens a file."]
fn offline_document_from_stdin() {
    let mut input = Vec::new();
    std::io::stdin()
        .take(600 * 1024 + 1)
        .read_to_end(&mut input)
        .unwrap();
    assert!(input.len() <= 600 * 1024);
    let q: Value = serde_json::from_slice(&input).unwrap();
    assert!(matches!(
        q["op"].as_str(),
        Some("write_document" | "verify_document")
    ));
    let root = crate::harness::root().join(".private/product-060/generated");
    tree::dir(&root).expect("create an owner-only QA output folder before invoking");
    let result = documents::handle(&root, &q).unwrap_or_else(|e| json!({"error":e}));
    println!("\nDOCUMENT_RESULT={result}");
}

fn document(format: &str) -> Value {
    json!({"op":"write_document","id":ID,"version":A,"format":format,
    "title":"../מדריך קצר: Local / Guide.pdf",
    "blocks":[
        {"kind":"heading","text":"A safe heading"},
        {"kind":"paragraph","text":"שלום SOULDEX","runs":[{"text":"שלום ","bold":true},{"text":"SOULDEX","italic":true}]},
        {"kind":"table","text":"","rows":[["Feature","תכונה"],["Local","מקומי"]]},
        {"kind":"bullet","text":"<img src=x> & other literal text"},
        {"kind":"code","text":"a < b && b > c"}
    ]})
}

#[test]
fn document_validation_and_path_authority() {
    let tmp = sandbox();
    for (field, value) in [
        ("id", json!("../escape")),
        ("version", json!(".")),
        ("format", json!("html")),
        ("path", json!("injected.pdf")),
        ("title", json!(" ")),
        ("title", json!("אב".repeat(91))),
        ("blocks", json!([])),
        ("blocks", json!([{"kind":"script","text":"x"}])),
        ("blocks", json!([{"kind":"number","text":"ok","runs":null}])),
        ("blocks", json!([{"kind":"paragraph","text":"\0"}])),
        (
            "blocks",
            json!([{"kind":"paragraph","text":"ok","src":"path"}]),
        ),
        (
            "blocks",
            json!([{"kind":"quote","text":"actual","runs":[{"text":"other"}]}]),
        ),
        (
            "blocks",
            json!([{"kind":"quote","text":"x","runs":[{"text":"x","bold":1}]}]),
        ),
        (
            "blocks",
            json!([{"kind":"table","text":"","rows":[["one"],["two","three"]]}]),
        ),
        (
            "blocks",
            json!(vec![json!({"kind":"paragraph","text":"y"}); 513]),
        ),
        (
            "blocks",
            json!(vec![
                json!({"kind":"paragraph","text":"x".repeat(65536)});
                8
            ]),
        ),
    ] {
        let mut q = document("docx");
        q[field] = value;
        assert!(documents::handle(&tmp.0, &q).is_err(), "{field}");
    }
    let mut table = document("docx");
    table["blocks"] = json!([{"kind":"table","text":"","rows":[vec!["x".repeat(65536);8]]}]);
    assert_eq!(
        documents::handle(&tmp.0, &table).unwrap_err(),
        "studio_document_limit"
    );
    assert!(fs::read_dir(&tmp.0).unwrap().next().is_none());
    let mut q = json!({"op":"verify_document","id":ID,"version":A,"hash":"1".repeat(64)});
    assert_eq!(documents::handle(&tmp.0, &q).unwrap()["matches"], false);
    q["name"] = json!("arbitrary.pdf");
    assert!(documents::handle(&tmp.0, &q).is_err());
    std::os::unix::fs::symlink(&tmp.0, tmp.0.join(ID)).unwrap();
    assert!(documents::handle(&tmp.0, &document("pdf")).is_err());
}

fn exercise_document(format: &str) {
    let tmp = sandbox();
    let request = document(format);
    let reply = documents::handle(&tmp.0, &request).unwrap();
    let name = reply["name"].as_str().unwrap();
    assert_eq!(name, format!("מדריך קצר Local Guide.{format}"));
    let folder = tmp.0.join(ID).join(A);
    let path = folder.join(name);
    let bytes = fs::read(&path).unwrap();
    assert_eq!(reply["bytes"], bytes.len());
    assert_eq!(reply["hash"], format!("{:x}", Sha256::digest(&bytes)));
    assert!(if format == "pdf" {
        bytes.starts_with(b"%PDF-")
    } else {
        bytes.starts_with(b"PK\x03\x04")
    });
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let q = json!({"op":"verify_document","id":ID,"version":A,"hash":reply["hash"]});
    let matches = |q: &Value| documents::handle(&tmp.0, q).unwrap()["matches"] == true;
    assert!(matches(&q));
    assert_eq!(
        documents::handle(&tmp.0, &request).unwrap_err(),
        "studio_exists"
    );
    let mut other = q.clone();
    other["hash"] = json!("0".repeat(64));
    assert!(!matches(&other));
    other = q.clone();
    other["id"] = json!(B);
    assert!(!matches(&other));
    let link = tmp.0.join("alternate");
    fs::hard_link(&path, &link).unwrap();
    assert!(!matches(&q));
    fs::remove_file(&link).unwrap();
    fs::rename(&path, &link).unwrap();
    std::os::unix::fs::symlink(&link, &path).unwrap();
    assert!(!matches(&q));
    fs::remove_file(&path).unwrap();
    fs::rename(&link, &path).unwrap();
    assert!(matches(&q));
    fs::rename(&folder, &link).unwrap();
    std::os::unix::fs::symlink(&link, &folder).unwrap();
    assert!(!matches(&q));
    assert!(documents::handle(&tmp.0, &request).is_err());
    fs::remove_file(&folder).unwrap();
    fs::rename(&link, &folder).unwrap();
    assert!(matches(&q));
    fs::write(&path, b"changed").unwrap();
    assert!(!matches(&q));
    // A modified file is denied before Finder could be launched.
    let mut reveal = q;
    reveal["op"] = json!("reveal_document");
    assert!(!matches(&reveal));
}

#[test]
fn original_docx_is_verified_and_never_replaced() {
    let _serial = ISOLATION_TEST.lock().unwrap();
    exercise_document("docx");
}

#[test]
#[ignore = "Runs the embedded offline PDF renderer in a fresh headless browser."]
fn original_pdf_is_verified_and_never_replaced() {
    let _serial = ISOLATION_TEST.lock().unwrap();
    exercise_document("pdf");
}

#[test]
fn the_offline_app_fetches_a_model_only_when_the_kit_allows_it() {
    assert!(fetches_models(false, None));
    assert!(fetches_models(true, Some("1")));
    for allowed in [None, Some(""), Some("0"), Some("true")] {
        assert!(!fetches_models(true, allowed));
    }
}
