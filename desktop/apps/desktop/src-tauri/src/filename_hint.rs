//! The caller can request a hint for one failed task. All displayed values
//! are bound to a fixed synthetic probe. No user-supplied filename, source,
//! permission, or handle for applying a change crosses this boundary.
use super::{opaque, Request};
use serde_json::Value;
use std::collections::HashSet;

const PROBES: [&str; 6] = [
    "Report_Q2.pdf",
    "Plan-B.txt",
    "ReadMe.txt",
    "Dept\\Report.pdf",
    "  File  ",
    "Dept\\Q2_Final-v1.Pdf",
];

// Independent envelope bound. The engine additionally checks each reply
// against the narrower answer set for the current failed task.
fn outputs(probe: &str) -> HashSet<String> {
    let mut allowed = HashSet::new();
    for raw in [probe, probe.trim()] {
        for base in [raw, raw.rsplit('\\').next().unwrap_or(raw)] {
            let stem = base.rsplit_once('.').map_or(base, |(s, _)| s);
            for text in [base, stem] {
                for value in [text.to_owned(), text.replace('_', " ")] {
                    for answer in [value.replace('-', " "), value] {
                        allowed.insert(answer.to_ascii_lowercase());
                        allowed.insert(answer.to_ascii_uppercase());
                        allowed.insert(answer);
                    }
                }
            }
        }
    }
    allowed
}

fn identifier(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name.bytes().enumerate().all(|(i, b)| {
            b.is_ascii_alphabetic() || matches!(b, b'$' | b'_') || i != 0 && b.is_ascii_digit()
        })
}

// Both project-example replies expose the same four provenance fields
// and exactly one answer field. One origin cannot represent two answers.
pub(super) fn provenance<'a>(row: &'a Value, id: &str, seen: &mut HashSet<&'a str>) -> bool {
    row.as_object().is_some_and(|o| o.len() == 5)
        && row["origin"]
            .as_str()
            .is_some_and(|origin| origin != id && opaque(origin, 24) && seen.insert(origin))
        && row["artifact"].as_str().is_some_and(|s| opaque(s, 64))
        && row["function"].as_str().is_some_and(identifier)
        && row["examples"]
            .as_u64()
            .is_some_and(|n| (3..=128).contains(&n))
}

pub(super) fn permits(request: &Request, response: &Value) -> bool {
    let Request::FilenameHint {
        id,
        digest,
        state,
        attempt,
    } = request
    else {
        return false;
    };
    if response["ok"] == false {
        // Dispatch returns only a fixed local error to the WebView.
        return super::composer::empty_failure(response);
    }
    let hint = &response["filename_hint"];
    let (Some(probe), Some(rows)) = (hint["probe"].as_str(), hint["matches"].as_array()) else {
        return false;
    };
    if !request.validate()
        || response["ok"] != true
        || !response.as_object().is_some_and(|o| o.len() == 3)
        || !response["workspace"]
            .as_str()
            .is_some_and(|s| opaque(s, 24))
        || !hint.as_object().is_some_and(|o| o.len() == 6)
        || hint["id"] != id.as_str()
        || hint["digest"] != digest.as_str()
        || hint["state"] != state.as_str()
        || hint["attempt"].as_u64() != Some(*attempt)
        || !PROBES.contains(&probe)
        || rows.len() > 6
    {
        return false;
    }
    let allowed = outputs(probe);
    let mut origins = HashSet::new();
    let mut previous = "";
    for row in rows {
        let Some(answer) = row["answer"].as_str() else {
            return false;
        };
        if !allowed.contains(answer) || answer <= previous || !provenance(row, id, &mut origins) {
            return false;
        }
        previous = answer;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PROJECT: &str = "eeeeeeeeeeeeeeeeeeeeeeee";
    const ID: &str = "aaaaaaaaaaaaaaaaaaaaaaaa";

    fn message() -> Value {
        json!({"op":"filename_hint","id":ID,"digest":"b".repeat(64),"state":"failed","attempt":1})
    }

    fn sample() -> (Request, Value) {
        let mut fields = message();
        let request = serde_json::from_value(fields.clone()).unwrap();
        fields.as_object_mut().unwrap().remove("op");
        fields["probe"] = json!("Report_Q2.pdf");
        fields["matches"] = json!([
            {"answer":"Report Q2","origin":"1".repeat(24),"artifact":"2".repeat(64),
                "function":"documentName","examples":6},
            {"answer":"Report_Q2","origin":"3".repeat(24),"artifact":"4".repeat(64),
                "function":"$_2","examples":128}
        ]);
        (
            request,
            json!({"ok":true,"workspace":PROJECT,"filename_hint":fields}),
        )
    }

    #[test]
    fn reads_only_a_focused_failed_attempt_in_a_named_project() {
        let msg = message();
        let request: Request = serde_json::from_value(msg.clone()).unwrap();
        let focus = json!({"focus":ID});
        let view = serde_json::from_value(focus.clone()).unwrap();
        let sent: Value =
            serde_json::from_slice(&request.wire(PROJECT, Some(&view)).unwrap()).unwrap();
        let mut expected = msg.clone();
        expected["view"] = focus;
        expected["workspace"] = json!(PROJECT);
        assert_eq!(sent, expected);
        assert_eq!(request.reply_cap(), 4096);
        for workspace in ["local", "", "unknown", &"E".repeat(24)] {
            assert_eq!(
                request.wire(workspace, Some(&view)),
                Err("invalid_workspace")
            );
        }
        assert_eq!(request.wire(PROJECT, None), Err("invalid_view"));
        for v in [
            json!({}),
            json!({"focus":PROJECT}),
            json!({"focus":null}),
            json!({"focus":ID,"query":""}),
            json!({"focus":ID,"before":PROJECT}),
        ] {
            let scope = serde_json::from_value(v).unwrap();
            assert_eq!(request.wire(PROJECT, Some(&scope)), Err("invalid_view"));
        }
        for key in msg.as_object().unwrap().keys() {
            let mut bad = msg.clone();
            bad.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Request>(bad).is_err(), "{key}");
        }
        for (key, value) in [
            ("state", json!("draft")),
            ("state", json!("review")),
            ("attempt", json!(0)),
            ("attempt", json!(1.0)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("digest", json!("A".repeat(64))),
            ("id", json!("task-1")),
            ("id", json!("A".repeat(24))),
            ("workspace", json!(PROJECT)),
            ("probe", json!("private")),
            ("origin", json!(PROJECT)),
            ("ticket", json!("1".repeat(64))),
            ("source", json!("private")),
        ] {
            let mut bad = msg.clone();
            bad[key] = value;
            assert!(
                serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()),
                "{key}"
            );
        }
    }

    #[test]
    fn response_binds_the_exact_request_and_discloses_no_other_payload() {
        let (req, good) = sample();
        assert!(req.permits_payload(&good) && req.matches_workspace(PROJECT, &good));
        assert!(!req.matches_workspace(ID, &good));
        for (key, value) in [
            ("id", json!(PROJECT)),
            ("digest", json!("d".repeat(64))),
            ("attempt", json!(2)),
            ("attempt", json!(1.0)),
            ("state", json!("review")),
            ("probe", json!("Private.pdf")),
            ("matches", Value::Null),
            ("ticket", json!("token")),
            ("files", json!([])),
        ] {
            let mut bad = good.clone();
            bad["filename_hint"][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        for (key, value) in [
            ("workspace", json!("local")),
            ("workspace", Value::Null),
            ("ok", json!(false)),
            ("tasks", json!([])),
            ("saved_input", json!({})),
            ("editable", json!({})),
            ("permission", json!(true)),
            ("memory", json!([])),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        let list = Request::List {};
        assert!(!list.permits_payload(&good));
        assert!(!list.permits_payload(&json!({"ok":true,"memory":[good]})));
        assert!(!list.permits_payload(&json!({"ok":false,"filename_hint":null})));
        assert!(req.permits_payload(&json!({"ok":false,"error":"Unavailable"})));
        assert!(!req.permits_payload(&json!({"ok":false,"error":"Unavailable","filename_hint":{}})));
    }

    #[test]
    fn only_literal_outputs_of_the_bound_probe_with_distinct_provenance() {
        let (req, good) = sample();
        for (key, value) in [
            ("answer", json!("Report Q2 ")),
            ("answer", json!("Plan-B")),
            ("answer", json!("Report Q2")),
            ("origin", json!(ID)),
            ("origin", json!("1".repeat(24))),
            ("origin", json!("x")),
            ("artifact", json!("ABC")),
            ("artifact", json!("A".repeat(64))),
            ("function", json!("a.b")),
            ("function", json!("0f")),
            ("function", json!("f".repeat(129))),
            ("function", json!("fn\n")),
            ("examples", json!(2)),
            ("examples", json!(129)),
            ("examples", json!(4.0)),
            ("ticket", json!("x")),
            ("source", json!("bytes")),
            ("snapshot", json!({})),
        ] {
            let mut bad = good.clone();
            bad["filename_hint"]["matches"][1][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        let mut reply = good.clone();
        reply["filename_hint"]["matches"]
            .as_array_mut()
            .unwrap()
            .reverse();
        assert!(!req.permits_payload(&reply));
        reply["filename_hint"]["matches"] = json!([]);
        assert!(req.permits_payload(&reply));
        for (probe, answer) in [
            ("Report_Q2.pdf", "REPORT Q2"),
            ("Plan-B.txt", "Plan B"),
            ("ReadMe.txt", "readme.txt"),
            ("Dept\\Report.pdf", "Report"),
            ("  File  ", "  File  "),
            ("Dept\\Q2_Final-v1.Pdf", "Q2 FINAL V1"),
        ] {
            let mut row = good["filename_hint"]["matches"][0].clone();
            row["answer"] = json!(answer);
            reply["filename_hint"]["probe"] = json!(probe);
            reply["filename_hint"]["matches"] = json!([row]);
            assert!(req.permits_payload(&reply), "{probe}");
        }
        let mut rows = vec![];
        for (i, answer) in [
            "Q2 FINAL V1",
            "Q2 FINAL-V1",
            "Q2 Final v1",
            "Q2 Final-v1",
            "Q2_FINAL V1",
            "Q2_FINAL-V1",
            "Q2_Final v1",
        ]
        .iter()
        .enumerate()
        {
            rows.push(json!({"answer":answer,"origin":format!("{i:024x}"),
                              "artifact":format!("{i:064x}"),"function":"f","examples":3}));
            reply["filename_hint"]["matches"] = json!(rows);
            assert_eq!(req.permits_payload(&reply), i < 6);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the offline ARM64 guest, no model"]
    fn guest_named_project_filename_hint() {
        exercise(None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the built desktop assets, Chromium and offline ARM64 guest"]
    fn browser_to_guest_filename_hint() {
        exercise(Some("read"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the built desktop assets, Chromium and offline ARM64 guest"]
    fn browser_to_guest_transfer_filename_hint() {
        exercise(Some("transfer"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the built desktop assets, Chromium and offline ARM64 guest"]
    fn browser_to_guest_transfer_list_hint() {
        exercise(Some("list"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the built desktop assets, Chromium and offline ARM64 guest"]
    fn browser_to_guest_local_list_choices() {
        exercise(Some("combined"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the built desktop assets, Chromium and offline ARM64 guest"]
    fn browser_to_guest_revise_list() {
        exercise(Some("revise"));
    }

    #[cfg(target_os = "macos")]
    fn exercise(browser: Option<&str>) {
        use std::{
            fs,
            io::{BufRead, BufReader, Read, Write},
            os::unix::fs::DirBuilderExt,
            path::{Path, PathBuf},
            process::{Command, Stdio},
        };
        struct Sandbox(PathBuf);
        impl Drop for Sandbox {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
        let mut nonce = [0; 16];
        fs::File::open("/dev/urandom")
            .unwrap()
            .read_exact(&mut nonce)
            .unwrap();
        let token = &souldex_workbench::hash(nonce)[..24];
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("souldex-hints-{token}"));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let sandbox = Sandbox(root);
        let revise = browser == Some("revise");
        let combined = browser == Some("combined") || revise;
        let project = if combined { "local" } else { token };
        let is_list = browser == Some("list") || combined;
        let (project_name, hint_op) = if combined {
            ("Local workspace", "list_choices")
        } else if is_list {
            ("Labels", "list_hint")
        } else {
            ("Filenames", "filename_hint")
        };
        let local = sandbox.0.join("local");
        fs::create_dir(&local).unwrap();
        let dir = if combined {
            local.clone()
        } else {
            sandbox.0.join("projects").join(project)
        };
        // Mirror the named registration created by projects::create. The
        // composer checks this identity even for read-only slot metadata.
        if !combined {
            fs::create_dir_all(&dir).unwrap();
            let store = souldex_workbench::Store::open(&dir).unwrap();
            store.db.execute_batch(
                "CREATE TABLE workspace_identity(
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, name TEXT NOT NULL
                )",
            ).unwrap();
            store
                .db
                .execute(
                    "INSERT INTO workspace_identity VALUES(1,?,?)",
                    [project, project_name],
                )
                .unwrap();
        }

        // Only the CLI project catalog and its outer workspace envelope are
        // simulated. Every task and every hint uses the real private store.
        let send = |workspace: &str, msg: Value, view: Value| {
            assert!(workspace == "local" || workspace == project);
            let req: Request = serde_json::from_value(msg).unwrap();
            let view = serde_json::from_value(view).unwrap();
            let mut q: Value =
                serde_json::from_slice(&req.wire(workspace, Some(&view)).unwrap()).unwrap();
            let named = q.as_object_mut().unwrap().remove("workspace");
            let db = if workspace != "local" {
                assert_eq!(named, Some(json!(project)));
                &dir
            } else {
                assert!(named.is_none());
                &local
            };
            let r = if matches!(req, Request::Projects {}) {
                assert!(
                    !combined,
                    "Combined choices do not consult the project catalog"
                );
                json!({"ok":true,"projects":[{"id":project,"name":project_name}]})
            } else {
                let mut response = if matches!(req, Request::ComposerInfo {}) {
                    souldex_workbench::composer::composer(db, workspace, &q).unwrap()
                } else {
                    souldex_workbench::ipc(db, &q).unwrap()
                };
                if matches!(
                    req,
                    Request::FilenameHint { .. }
                        | Request::ListHint { .. }
                        | Request::ListChoices { .. }
                ) {
                    assert_eq!(response.as_object().unwrap().len(), 2);
                    assert!(response.get(hint_op).is_some());
                }
                if matches!(req, Request::ReviseList { .. }) {
                    assert_eq!(response.as_object().unwrap().len(), 2);
                    assert!(response.get("revise_list").is_some());
                }
                response["workspace"] = json!(workspace);
                response
            };
            assert_eq!(r["ok"], true, "{}", r["error"]);
            assert!(serde_json::to_vec(&r).unwrap().len() <= req.reply_cap());
            assert!(req.permits_payload(&r) && req.matches_workspace(workspace, &r));
            r
        };
        let run = |goal: &str, input: Value| {
            let made = send(
                project,
                json!({"op":"create","goal":goal,
                "locale":"en","no_model":true,"input":input}),
                json!({}),
            );
            let task = &made["tasks"][0];
            assert_eq!(task["state"], "draft");
            assert_eq!(task["no_model"], true);
            let ran = send(
                project,
                json!({"op":"run","id":task["id"],"digest":task["base"],
                "attempt":0}),
                json!({"focus":task["id"]}),
            );
            let t = &ran["tasks"][0];
            assert_eq!(t["id"], task["id"]);
            assert_eq!(t["attempt"], 1);
            assert_eq!(t["no_model"], true);
            assert_eq!(t["usage"]["input"], 0);
            assert_eq!(t["usage"]["output"], 0);
            assert!(t.get("model_calls").is_none());
            assert_eq!(t["checks"][0]["passed"], false);
            ran
        };
        let (source, full, partial) = if is_list {
            (
                include_str!("../../../../examples/repair/labels/labels.ts"),
                include_str!("../../../../examples/repair/labels/labels.test.ts"),
                include_str!("../../../../examples/repair/labels/choices.test.ts"),
            )
        } else {
            (
                include_str!("../../../../examples/repair/filenames/filenames.ts"),
                include_str!("../../../../examples/repair/filenames/filenames.test.ts"),
                include_str!("../../../../examples/repair/filenames/choices.test.ts"),
            )
        };
        let (module, function, renamed, current_fn, test_name) = if is_list {
            (
                "labels",
                "uniqueLabels",
                "tags",
                "distinctTags",
                "tags.test.ts",
            )
        } else {
            (
                "filenames",
                "documentName",
                "titles",
                "titleFor",
                "choices.test.ts",
            )
        };
        let original = json!({"target":format!("{module}.ts"),
            "source":source,"test_name":format!("{module}.test.ts"),"test":full});
        // The combined example must work on an empty local history.
        let first = (!combined).then(|| {
            run(
                if is_list {
                    "Remove duplicate labels"
                } else {
                    "Format filenames for this project"
                },
                original.clone(),
            )
        });
        let origin = first.as_ref().map(|r| &r["tasks"][0]);
        if let Some(t) = origin {
            assert_eq!(t["state"], "review");
            assert_eq!(t["checks"][1]["passed"], true);
            assert_eq!(first.as_ref().unwrap()["memory"][0]["task_id"], t["id"]);
        }
        let test = partial
            .replace(function, current_fn)
            .replace(&format!("./{module}.ts"), &format!("./{renamed}.ts"));
        let input = json!({"target":format!("{renamed}.ts"), "source":source.replace(function,current_fn),
            "test_name":test_name, "test":test});
        let current = run(
            if is_list {
                "Prepare a list of tags"
            } else {
                "Prepare document titles"
            },
            input.clone(),
        );
        let failed = &current["tasks"][0];
        assert_eq!(failed["state"], "failed");
        assert_eq!(failed["question"]["function"], current_fn);
        if is_list {
            assert_eq!(
                failed["question"],
                json!({"kind":"text_set","probe":"empty","extra":["trim","nfc"],
                "rules":8,"examples":3,"function":current_fn,"callee":current_fn,
                "assertion":"assert.deepEqual","primary_line":4})
            );
        } else {
            assert_eq!(
                failed["question"]["answers"],
                json!(["Report Q2", "Report_Q2"])
            );
        }
        assert_eq!(failed["patch"], "");
        if let Some(r) = &first {
            assert_eq!(current["memory"], r["memory"]);
        } else {
            assert_eq!(current["memory"], json!([]));
            assert_eq!(current["tasks"].as_array().unwrap().len(), 1);
        }
        let focus = json!({"focus":failed["id"]});
        let query = json!({"op":hint_op,"id":failed["id"],"digest":failed["base"],
            "attempt":1,"state":"failed"});
        let revision =
            json!({"id":failed["id"],"digest":failed["base"],"state":"failed","attempt":1});
        let mut hint = revision.clone();
        if combined {
            hint["probes"] = json!(["empty", "trim", "nfc"]);
            hint["codes"] = json!([8, 9, 10, 11, 12, 13, 14, 15]);
        } else if is_list {
            let origin = origin.unwrap();
            hint["probes"] = json!(["empty", "trim", "nfc"]);
            hint["matches"] = json!([{"answers":[true,true,true],"origin":origin["id"],
                "artifact":origin["artifact"],"function":function,"examples":7}]);
            hint["excluded"] = Value::Null;
        } else {
            let origin = origin.unwrap();
            hint["probe"] = json!("Report_Q2.pdf");
            hint["matches"] = json!([{"answer":"Report Q2","origin":origin["id"],
                "artifact":origin["artifact"],"function":function,"examples":6}]);
        }
        let expected = json!({"ok":true,"workspace":project,(hint_op):hint});
        let list = || send(project, json!({"op":"list"}), focus.clone());
        let before = list();
        let unchanged = || {
            let after = list();
            assert_eq!(before["tasks"], after["tasks"]);
            assert_eq!(before["memory"], after["memory"]);
        };
        if let Some(mode) = browser {
            let transfer = mode == "transfer" || is_list;
            let mut amended = input.clone();
            let lines = if combined {
                "assert.deepEqual(distinctTags([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), [\"A\",\"B\",\"é\"])\n"
            } else if is_list {
                concat!(
                    "assert.deepEqual(distinctTags([\"\"]), [])\n",
                    "assert.deepEqual(distinctTags([\" A \"]), [\"A\"])\n",
                    "assert.deepEqual(distinctTags([\"é\",\"e\\u0301\"]), [\"é\"])\n"
                )
            } else {
                "assert.equal(titleFor(\"Report_Q2.pdf\"), \"Report Q2\")\n"
            };
            amended["test"] = json!(format!("{test}{lines}"));
            let desktop = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
            let mut child = Command::new("node")
                .arg("tests/live-filename-hint.mjs")
                .arg(mode)
                .current_dir(desktop)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut stdin = child.stdin.take().unwrap();
            let mut flow = vec!["snapshot", hint_op];
            if transfer {
                flow.extend(["create", "run"]);
            }
            if revise {
                flow.extend(["snapshot", "revise_list", "revise_list", "create", "run"]);
            }
            let mut steps = flow.into_iter();
            let mut revision = revision;
            let mut memory = before["memory"].clone();
            let mut prior = None;
            let mut snapshot = input.clone();
            let mut draft = Value::Null;
            let mut verified = Value::Null;
            for line in BufReader::new(child.stdout.take().unwrap()).lines() {
                let args: Value = serde_json::from_str(&line.unwrap()).unwrap();
                let msg = &args["message"];
                let workspace = args["workspace"].as_str().unwrap();
                let op = msg["op"].as_str().unwrap();
                if !matches!(op, "list" | "projects" | "composer_info") {
                    assert_eq!(steps.next(), Some(op));
                    assert_eq!(workspace, project);
                }
                match op {
                    "list" | "projects" | "composer_info" => {}
                    "snapshot" => {
                        assert_eq!(msg["id"], revision["id"]);
                        assert_eq!(msg["digest"], revision["digest"]);
                    }
                    candidate if candidate == hint_op => {
                        assert_eq!(msg, &query);
                        assert_eq!(args["view"], focus);
                    }
                    "revise_list" => {
                        let mut expected_request = revision.clone();
                        expected_request["op"] = json!("revise_list");
                        assert_eq!(msg, &expected_request);
                        assert_eq!(args["view"], json!({"focus":revision["id"]}));
                    }
                    "create" => {
                        assert_eq!(
                            msg,
                            &json!({"op":"create","draft_id":msg["draft_id"],
                            "revision":revision,"goal":failed["title"],"locale":"en",
                            "no_model":true,"input":amended})
                        );
                    }
                    "run" => {
                        assert_eq!(
                            msg,
                            &json!({"op":"run","id":draft["id"],
                            "digest":draft["base"],"attempt":0})
                        );
                    }
                    _ => panic!("Unexpected browser operation {op}"),
                }
                let reply = send(
                    workspace,
                    msg.clone(),
                    args.get("view").cloned().unwrap_or(json!({})),
                );
                match op {
                    "snapshot" if revise => {
                        assert_eq!(reply["saved_input"]["input"], snapshot);
                    }
                    candidate if candidate == hint_op => {
                        assert_eq!(reply, expected);
                        // Verify before the browser can select an answer.
                        unchanged();
                    }
                    "revise_list" => {
                        let mut proof = revision.clone();
                        proof["line"] = json!(7);
                        proof["previous"] = json!(15);
                        proof["codes"] = json!([8, 9, 10, 11, 12, 13, 14, 15]);
                        assert_eq!(
                            reply,
                            json!({"ok":true,"workspace":project,"revise_list":proof})
                        );
                        let after = list();
                        assert_eq!(after["tasks"].as_array().unwrap().len(), 2);
                        assert_eq!(after["memory"], memory);
                    }
                    "create" => {
                        draft = reply["tasks"][0].clone();
                        assert_eq!(reply["created_id"], msg["draft_id"]);
                        assert_eq!(draft["id"], reply["created_id"]);
                        assert_ne!(draft["id"], failed["id"]);
                        assert_ne!(draft["base"], failed["base"]);
                        assert_ne!(draft["id"], revision["id"]);
                        assert_ne!(draft["base"], revision["digest"]);
                        assert_eq!(draft["state"], "draft");
                        assert_eq!(draft["attempt"], 0);
                        assert_eq!(draft["checks"], json!([]));
                        assert_eq!(draft["no_model"], true);
                        assert_eq!(draft["revision"], revision);
                        assert_eq!(reply["memory"], memory);
                    }
                    "run" => {
                        verified = reply["tasks"][0].clone();
                        assert_eq!(verified["id"], draft["id"]);
                        assert_eq!(verified["base"], draft["base"]);
                        assert_eq!(verified["revision"], revision);
                        assert_eq!(verified["state"], "review");
                        assert_eq!(verified["attempt"], 1);
                        assert_eq!(verified["no_model"], true);
                        assert_eq!(verified["usage"]["input"], 0);
                        assert_eq!(verified["usage"]["output"], 0);
                        assert!(verified.get("model_calls").is_none());
                        assert!(verified.get("question").is_none());
                        assert_eq!(verified["checks"].as_array().unwrap().len(), 2);
                        assert_eq!(verified["checks"][0]["stage"], "baseline");
                        assert_eq!(verified["checks"][0]["passed"], false);
                        assert_eq!(verified["checks"][1]["stage"], "candidate");
                        assert_eq!(verified["checks"][1]["passed"], true);
                        let patch = verified["patch"].as_str().unwrap();
                        if is_list {
                            assert_eq!(patch.contains(".normalize('NFC')"), prior.is_none());
                            assert!(patch.contains(".toLowerCase()"));
                        } else {
                            assert!(patch.contains("lastIndexOf") && patch.contains("replaceAll"));
                        }
                        assert!(!patch.contains(function));
                        assert_eq!(verified["artifact"], souldex_workbench::hash(patch));
                        assert_eq!(
                            &reply["memory"].as_array().unwrap()[1..],
                            memory.as_array().unwrap().as_slice()
                        );
                        assert_eq!(reply["memory"][0]["task_id"], verified["id"]);
                        assert_eq!(reply["memory"][0]["artifact"], verified["artifact"]);
                        eprintln!(
                            "New {current_fn} revision: {}, checks {}, usage {}",
                            verified["state"], verified["checks"], verified["usage"]
                        );
                        if revise && prior.is_none() {
                            prior = Some(verified.clone());
                            snapshot = amended.clone();
                            memory = reply["memory"].clone();
                            revision = json!({"id":verified["id"],"digest":verified["base"],
                                "state":"review","attempt":1});
                            // Only the expected output changes. The saved
                            // source and the mixed assertion input are fixed.
                            amended["test"] = json!(format!(
                                "{test}assert.deepEqual(distinctTags([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), [\"A\",\"B\",\"é\",\"e\\u0301\"])\n"
                            ));
                        }
                    }
                    _ => {}
                }
                writeln!(stdin, "{reply}").unwrap();
            }
            assert!(child.wait().unwrap().success());
            assert!(steps.next().is_none());
            if transfer {
                let store = souldex_workbench::Store::open(&dir).unwrap();
                let mut saved = vec![(failed, input), (&verified, amended)];
                if let Some(t) = origin {
                    saved.push((t, original));
                }
                if let Some(t) = &prior {
                    assert_ne!(t["artifact"], verified["artifact"]);
                    saved.push((t, snapshot));
                }
                let expected_count = saved.len();
                for (task, expected_input) in saved {
                    let id = task["id"].as_str().unwrap();
                    let stored = send(project, json!({"op":"list"}), json!({"focus":id}));
                    let tasks = stored["tasks"].as_array().unwrap();
                    assert_eq!(tasks.len(), expected_count);
                    assert_eq!(tasks.iter().find(|t| t["id"] == id).unwrap(), task);
                    let body: String = store
                        .db
                        .query_row("SELECT body FROM inputs WHERE task=?", [id], |r| r.get(0))
                        .unwrap();
                    assert_eq!(
                        serde_json::from_str::<Value>(&body).unwrap(),
                        expected_input
                    );
                }
                return;
            }
        } else {
            assert_eq!(send(project, query.clone(), focus.clone()), expected);
        }
        unchanged();
        if browser.is_none() {
            let first = first.unwrap();
            send(
                project,
                json!({"op":"forget","id":first["memory"][0]["id"]}),
                json!({}),
            );
            let mut withdrawn = expected;
            withdrawn["filename_hint"]["matches"] = json!([]);
            assert_eq!(send(project, query, focus.clone()), withdrawn);
        }
    }
}
