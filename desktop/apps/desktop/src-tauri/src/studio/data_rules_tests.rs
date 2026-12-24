use super::*;
use super::super::super::process;
use std::sync::{Arc, Mutex};

const OWNER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn plan(changes: Value) -> Value {
    let mut rules = json!({"focus":"check","show":"rules","offset":0,"file":"","sheet":"","columns":"","given":null});
    for (key, value) in changes.as_object().unwrap() {
        rules[key] = value.clone();
    }
    json!({
        "kind":"rules","table":"","join":"","left":"","right":"","filters":[],"group":[],"metrics":[],"sort":"",
        "descending":false,"limit":0,"terms":"","format":"none","rules":rules
    })
}
fn send(home: &Path, q: Value, paths: &[PathBuf]) -> Reply {
    process(home, &q, paths, &AtomicBool::new(false), &None)
}
fn select(home: &Path, path: &Path) -> Value {
    send(home, json!({"op":"pick","owner":OWNER}), &[path.to_owned()]).unwrap()[0].clone()
}
fn ask(home: &Path, grant: &Value, changes: Value) -> Reply {
    send(home, json!({
        "op":"rules","owner":OWNER,"sources":[grant["id"]],"versions":[grant["version"]],"plan":plan(changes)
    }), &[])
}

fn number(name: &str, values: Vec<i64>) -> Column {
    Column { name: name.into(), values, ..Column::default() }
}
fn quick(cancelled: &AtomicBool) -> search::Limits<'_> {
    search::Limits { threads: 2, deadline: Instant::now() + Duration::from_secs(60), cancelled, progress: &|_, _| {} }
}

#[test]
fn only_the_fields_of_a_rule_check_are_accepted() {
    let accepted = |plan: Value| request(&json!({"plan":plan,"versions":["v"]})).is_ok();
    assert!(accepted(plan(json!({}))));
    assert!(accepted(plan(json!({"focus":"explain","show":"rows","offset":3,"columns":"Total, Net","sheet":"May"}))));
    for (key, value) in [
        ("focus", json!("fix")), ("show", json!("all")), ("offset", json!(-1)), ("offset", json!(10_001)),
        ("columns", json!("a\nb")), ("file", json!(["x"])), ("sheet", json!("x".repeat(201))), ("extra", json!(1)),
    ] {
        assert!(!accepted(plan(json!({key:value}))), "{key}");
    }
    // Nothing that would change which rows an answer is about.
    for (key, value) in [
        ("filters", json!([{"field":"Region","op":"eq","value":"North"}])), ("group", json!(["Region"])), ("limit", json!(10)),
        ("join", json!("other.csv")), ("sort", json!("Total")), ("table", json!("t1")), ("terms", json!("Total")),
    ] {
        let mut changed = plan(json!({}));
        changed[key] = value;
        assert!(!accepted(changed), "{key}");
    }
    assert!(request(&json!({"plan":plan(json!({}))})).is_err(), "a check needs the version it is about");
}

#[test]
fn an_earlier_rule_is_restored_exactly_or_refused() {
    let rule = json!({"kind":"sum","target":2,"terms":[{"columns":[0],"n":"1"},{"columns":[1],"n":"-3"}],"constant":"-0.25","denominator":"2","blank":true});
    let given = |rule: &Value| json!({"file":"f","sheet":"","columns":[1, 4, 9],"rules":[rule]});
    let (places, rules) = restore(&given(&rule)).unwrap();
    let (kind, form, blank) = &rules[0];
    assert_eq!((places, *kind, *blank), (vec![1, 4, 9], Kind::Sum, true));
    assert_eq!(form.terms, [(Factor(0, None), 1), (Factor(1, None), -3)]);
    assert_eq!((form.target, form.constant, form.scale, form.denominator), (2, -25, 2, 2));
    for (key, value) in [
        ("kind", json!("guess")), ("target", json!(3)), ("target", json!(0)), ("terms", json!([])), ("constant", json!("1e9")),
        ("constant", json!("1.")), ("denominator", json!("0")), ("denominator", json!("-2")), ("blank", json!(1)),
        ("terms", json!([{"columns":[0],"n":"0"}])), ("terms", json!([{"columns":[0, 1, 0],"n":"1"}])),
        ("terms", json!([{"columns":[0],"n":"1"},{"columns":[0],"n":"2"}])),
    ] {
        let mut changed = rule.clone();
        changed[key] = value;
        assert!(restore(&given(&changed)).is_err(), "{key}");
    }
    assert_eq!((decimal(-25, 2), decimal(1_200, 2), decimal(7, 0)), ("-0.25".into(), "12".into(), "7".into()));
}

#[test]
fn named_columns_come_first_and_other_columns_can_join_them() {
    let rows = 60;
    let wave = |a: i64, b: i64| (0..rows).map(|r| (r * a + r * r * b) % 977 + 5).collect::<Vec<i64>>();
    let (net, vat, fee) = (wave(37, 5), wave(101, 11), wave(53, 7));
    let total: Vec<i64> = (0..rows as usize).map(|r| net[r] + vat[r] + fee[r] + i64::from(r == 8)).collect();
    let twice = net.iter().map(|n| 2 * n).collect();
    let columns = [number("Net", net), number("VAT", vat), number("Fee", fee), number("Total", total), number("Twice", twice)];
    let going = AtomicBool::new(false);
    // Net and Twice have their own rule, so no other column takes part.
    let (found, within) = find(&columns, &[vec![0], vec![4]], true, &quick(&going));
    assert!(within && found.rules.len() == 1 && found.rules[0].kind == Kind::Rate);
    // Net and Total are connected only together with the other two.
    let asked = [vec![0], vec![3]];
    let (mut found, within) = find(&columns, &asked, true, &quick(&going));
    assert!(!within && !found.rules.is_empty() && found.rules.iter().all(|r| whole(r, &asked)));
    let wanted = plan(json!({}));
    let q = json!({"plan":wanted,"versions":[]});
    let choice = choose(&mut found, &request(&q).unwrap(), &asked);
    assert_eq!((choice.partial, choice.rules[0].disagree.clone()), (false, vec![8]));
}

#[test]
fn a_named_column_with_no_other_rule_is_compared_with_its_equal() {
    let total: Vec<i64> = (0..60).map(|r| (r * 37 + r * r * 5) % 977 + 5).collect();
    let mut refund = vec![0; 60];
    refund[33] = 4;
    let net = (0..60).map(|r| total[r] - refund[r]).collect();
    let other = (0..60).map(|r| (r * 101 + r * r * 11) % 977).collect();
    let columns = [number("Total", total), number("Refund", refund), number("Net", net), number("Other", other)];
    let going = AtomicBool::new(false);
    let q = json!({"plan":plan(json!({})),"versions":[]});
    let wanted = request(&q).unwrap();
    for (asked, expected) in [(vec![], 0), (vec![vec![2]], 1), (vec![vec![3]], 0)] {
        let (mut found, _) = find(&columns, &asked, true, &quick(&going));
        let choice = choose(&mut found, &wanted, &asked);
        assert_eq!((choice.rules.len(), choice.available), (expected, expected), "{asked:?}");
        assert!(choice.rules.iter().all(|r| r.kind == Kind::Equal && r.disagree == [33]));
    }
}

/// Parts of a receipt that differ from run to run, or from Mac to Mac.
fn stable(answer: &Value) -> Value {
    let mut answer = answer.clone();
    for key in ["version", "elapsedMs", "peakBytes", "executionBudget"] {
        answer.as_object_mut().unwrap().remove(key);
    }
    answer["rules"]["file"] = json!("file");
    answer
}

/// Row 22 is 1 February 2011, where the published total is 3 cents short.
/// The renderer tests use the same receipt. To write it again, set
/// SOULDEX_WRITE_RULE_RECEIPT and run this test.
#[test]
#[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
fn the_public_debt_table_is_checked_and_its_rows_come_back() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/rules");
    let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let grant = select(&home.0, &fs::canonicalize(fixtures.join("debt-to-the-penny-2011.csv")).unwrap());
    let answer = ask(&home.0, &grant, json!({})).unwrap();
    let table = &answer["rules"];
    assert_eq!((&table["status"], &table["rows"], &table["header"]), (&json!("found"), &json!(40), &json!(1)));
    let rule = &table["rules"][0];
    let names: Vec<_> = rule["used"].as_array().unwrap().iter().map(|c| table["columns"][c.as_u64().unwrap() as usize]["name"].clone()).collect();
    assert_eq!(names, ["debt_held_public_amt", "intragov_hold_amt", "tot_pub_debt_out_amt"]);
    assert_eq!((&rule["checked"], &rule["disagree"], &rule["proof"]["kind"]), (&json!(40), &json!(1), &json!("unique")));
    let row = &rule["rows"][0];
    assert_eq!((&row["row"], &row["label"]), (&json!(22), &json!("2011-02-01")));
    assert_eq!((&row["expected"], &row["difference"]), (&json!("14109842878903.53"), &json!("-0.03")));

    let saved = fixtures.join("debt-receipt.json");
    let text = serde_json::to_string_pretty(&stable(&answer)).unwrap() + "\n";
    if std::env::var_os("SOULDEX_WRITE_RULE_RECEIPT").is_some() {
        fs::write(&saved, &text).unwrap();
    }
    let expected = fs::read_to_string(&saved).unwrap();
    for (now, before) in text.lines().zip(expected.lines()) {
        assert_eq!(now, before);
    }
    assert_eq!(text.len(), expected.len());

    // The same rule again, for "show me those rows".
    let places: Vec<_> = table["columns"].as_array().unwrap().iter().map(|c| c["index"].clone()).collect();
    let form: Value = ["kind", "target", "terms", "constant", "denominator", "blank"].map(|k| (k.to_owned(), rule[k].clone())).into_iter().collect();
    let given = json!({"file":table["file"],"sheet":table["sheet"],"columns":places,"rules":[form]});
    let again = ask(&home.0, &grant, json!({"show":"rows","given":given})).unwrap();
    assert_eq!((&again["rules"]["rules"][0]["rows"], &again["rules"]["rules"][0]["digest"]), (&rule["rows"], &rule["digest"]));
    // A rule about another file, or one that this table cannot have.
    let mut other = given.clone();
    other["file"] = json!("0".repeat(32));
    assert_eq!(ask(&home.0, &grant, json!({"show":"rows","given":other})).unwrap_err(), CHANGED);
}

#[test]
#[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
fn a_check_follows_the_grant_the_version_and_stop() {
    let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let files = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let mut rows = String::from("Item,Net,VAT,Total\n");
    for i in 1..=30 {
        rows += &format!("Item {i},{},{},{}\n", i * 13 % 97, i * i % 41, i * 13 % 97 + i * i % 41);
    }
    let sales = files.0.join("sales.csv");
    fs::write(&sales, &rows).unwrap();
    fs::write(files.0.join("costs.csv"), rows.replace("Total", "Sum")).unwrap();
    fs::write(files.0.join("notes.md"), "Nothing to add up.").unwrap();
    let folder = select(&home.0, &fs::canonicalize(&files.0).unwrap());
    let status = |changes: Value| ask(&home.0, &folder, changes).unwrap()["rules"].clone();
    let choose = status(json!({}));
    assert_eq!((&choose["status"], &choose["files"]), (&json!("choose"), &json!(["costs.csv", "sales.csv"])));
    let one = status(json!({"file":"Sales"}));
    assert_eq!((&one["status"], &one["rules"][0]["disagree"]), (&json!("found"), &json!(0)));
    assert_eq!(status(json!({"file":"sales.csv","sheet":"May"}))["status"], "sheet");
    let missing = status(json!({"file":"sales.csv","columns":"Discount"}));
    assert_eq!((&missing["status"], &missing["unknown"]), (&json!("columns"), &json!(["Discount"])));

    let grant = select(&home.0, &fs::canonicalize(files.0.join("notes.md")).unwrap());
    assert_eq!(ask(&home.0, &grant, json!({})).unwrap()["rules"]["status"], "unsupported");

    let grant = select(&home.0, &fs::canonicalize(&sales).unwrap());
    let q = json!({"op":"rules","owner":OWNER,"sources":[grant["id"]],"versions":[grant["version"]],"plan":plan(json!({}))});
    let stopped = process(&home.0, &q, &[], &AtomicBool::new(true), &None).unwrap_err();
    assert_eq!(stopped, "data_cancelled");
    let mut stranger = q.clone();
    stranger["owner"] = json!("b".repeat(32));
    assert!(send(&home.0, stranger, &[]).is_err());
    fs::write(&sales, rows.replace("Item 3,39,", "Item 3,40,")).unwrap();
    assert_eq!(send(&home.0, q, &[]).unwrap_err(), CHANGED);
}

/// Stop while the file is read, while columns are compared and while every
/// row is checked again.
#[test]
#[ignore = "requires tools/prepare-data and macOS sandbox-exec"]
fn stop_ends_every_stage_and_leaves_no_files() {
    let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let files = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let path = files.0.join("large.csv");
    let mut state = 7_u64;
    let mut next = || {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (state >> 40) % 90_000
    };
    let mut rows = (1..=14).map(|c| format!("Column {c}")).collect::<Vec<_>>().join(",") + "\n";
    for _ in 0..40_000 {
        let mut row: Vec<u64> = (0..13).map(|_| next()).collect();
        row.push(row[2] + row[5] + row[9]);
        rows += &(row.iter().map(u64::to_string).collect::<Vec<_>>().join(",") + "\n");
    }
    fs::write(&path, rows).unwrap();
    let grant = select(&home.0, &fs::canonicalize(&path).unwrap());
    let q = json!({"op":"rules","owner":OWNER,"sources":[grant["id"]],"versions":[grant["version"]],"plan":plan(json!({}))});
    for phase in ["rules_read", "rules_search", "rules_check"] {
        let cancelled = Arc::new(AtomicBool::new(false));
        let stopped = Arc::new(Mutex::new(None));
        let (flag, time) = (cancelled.clone(), stopped.clone());
        let events = Some(Channel::new(move |frame| {
            let tauri::ipc::InvokeResponseBody::Json(text) = frame else { panic!("progress is JSON") };
            let frame: Value = serde_json::from_str(&text).unwrap();
            if frame["phase"] == phase && frame["current"].as_u64() > Some(0) {
                time.lock().unwrap().get_or_insert_with(Instant::now);
                flag.store(true, Ordering::Release);
            }
            Ok(())
        }));
        assert_eq!(process(&home.0, &q, &[], &cancelled, &events).unwrap_err(), "data_cancelled", "{phase}");
        let waited = stopped.lock().unwrap().expect(phase).elapsed();
        assert!(waited < Duration::from_secs(5), "{phase} stopped after {waited:?}");
        let mut folders = vec![home.0.clone()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().map(|e| e.unwrap()) {
                assert_ne!(entry.file_name(), "columns.bin", "{phase} left its columns");
                if entry.file_type().unwrap().is_dir() {
                    folders.push(entry.path());
                }
            }
        }
    }
    // The same question works afterwards.
    let answer = send(&home.0, q, &[]).unwrap();
    assert_eq!((&answer["rules"]["status"], &answer["rules"]["rules"][0]["disagree"]), (&json!("found"), &json!(0)));
}

/// Local measurement through the same path as a question in the application.
/// Each line of the list is a file, or a file, a tab and the changes to the
/// plan as JSON. One JSON line with the time and the receipt is written for each.
#[test]
#[ignore = "requires SOULDEX_RULE_TABLES, a file with one table per line"]
fn measure_tables() {
    let list = fs::read_to_string(std::env::var("SOULDEX_RULE_TABLES").unwrap()).unwrap();
    let out = PathBuf::from(std::env::var("SOULDEX_RULE_RESULTS").unwrap());
    let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let mut lines = String::new();
    for line in list.lines().filter(|l| !l.is_empty()) {
        let (path, changes) = line.split_once('\t').unwrap_or((line, "{}"));
        let grant = select(&home.0, &fs::canonicalize(path).unwrap());
        let started = Instant::now();
        let answer = ask(&home.0, &grant, serde_json::from_str(changes).unwrap());
        let ms = started.elapsed().as_millis() as u64;
        let line = match answer {
            Ok(answer) => json!({"table":path,"ms":ms,"answer":answer}),
            Err(code) => json!({"table":path,"ms":ms,"error":code}),
        };
        lines += &format!("{line}\n");
        fs::write(&out, &lines).unwrap();
        send(&home.0, json!({"op":"revoke","owner":OWNER,"sources":[grant["id"]]}), &[]).unwrap();
    }
}
