use super::*;
use crate::input;
use serde_json::json;

const DECL: &str = "export const merge = (items: string[]): string[] => [...new Set(items)]\n";
const LOOP:&str="export function merge(items) {\n  const set = new Set();\n  const kept = [];\n  for (const key of items) {\n    const entry = key.trim();\n    if (!entry || set.has(entry)) { continue; }\n    set.add(entry);\n    kept.push(entry);\n  }\n  return kept;\n}\n";
const HEADER: &str =
    "import {deepStrictEqual as eq} from 'node:assert'\nimport {merge as f} from './x.ts'\n";
const OBS: &str = r#"eq(f(["z","z","b"]), ["z","b"])
eq(f([" P "]), ["P"])
eq(f([""]), [])
eq(f(["Y","y"]), ["Y"])
eq(f(["Å","A\u030a"]), ["Å"])
"#;
fn input(source: &str, body: &str, guard: Option<&str>) -> Input {
    let mut v = json!({"target":"x.ts","test_name":"read.test.ts","source":source,"test":format!("{HEADER}{body}")});
    if let Some(other) = guard {
        v["tree"] = json!(true);
        v["regression"] = json!({"name":"extra.test.ts","text":format!("{HEADER}{other}")});
    }
    serde_json::from_value(v).unwrap()
}
fn file(i: &Input, line: usize) -> String {
    let norm = i.source.replace("\r\n", "\n");
    let Some(Decision::Edit(p)) = infer(i, &norm, line, false) else {
        panic!("missing edit at {line}: {}", i.test)
    };
    let (v, patch) = input::apply(&i.target, &i.source, &i.source, p).unwrap();
    assert!(patch.starts_with("--- a/x.ts\n+++ b/x.ts\n"));
    v
}

#[test]
fn list_hint_checks_all_axes_before_projecting_legacy_and_grouped_answers() {
    let current = input(
        DECL,
        r#"eq(f(["B","b","t"]), ["B","t"])
eq(f(["a","b","a"]), ["a","b"])
eq(f(["K","k"]), ["K"])"#,
        None,
    );
    let Some(Decision::Ask(q)) = replay(&current, 3, false) else {
        panic!("question")
    };
    let mut wire = json!(q);
    let hint = ListHint::pending(&current, 3, &wire).unwrap();
    assert_eq!(hint.probes, ["empty", "trim", "nfc"]);
    let origin = input(DECL, OBS, None);
    let candidate = hint.reconstruct(&origin, 4).unwrap();
    assert_eq!(candidate.answer.unwrap(), [true, true, true]);
    assert_eq!(candidate.source, file(&origin, 4));
    assert_eq!(candidate.examples, 5);
    assert!(hint.reconstruct(&origin, 5).is_none());
    wire.as_object_mut().unwrap().remove("extra");
    let legacy = ListHint::pending(&current, 3, &wire).unwrap();
    assert_eq!(legacy.probes, ["empty"]);
    assert_eq!(
        legacy.reconstruct(&origin, 4).unwrap().answer.unwrap(),
        [true]
    );
    let keep_case = OBS.replace("]), [\"Y\"])", "]), [\"Y\",\"y\"])");
    let old = input(DECL, &keep_case, None);
    // Same projected answer, different behavior on a current primary example.
    let excluded = legacy.reconstruct(&old, 4).unwrap().answer.unwrap_err();
    assert_eq!(json!(excluded), json!({"role":"test","line":3}));
    let case_tie = input(
        DECL,
        &OBS.replace("eq(f([\"Y\",\"y\"]), [\"Y\"])\n", ""),
        None,
    );
    let Some(Decision::Ask(q)) = replay(&case_tie, 4, false) else {
        panic!("case")
    };
    let case = ListHint::pending(&case_tie, 4, &json!(q)).unwrap();
    assert_eq!(case.probes, ["case"]);
    assert_eq!(case.reconstruct(&old, 4).unwrap().answer.unwrap(), [false]);
    assert_eq!(
        case.reconstruct(&origin, 4).unwrap().answer.unwrap(),
        [true]
    );
}

#[test]
fn list_hint_rejects_opaque_helpers_and_peer_calls_without_changing_local_synthesis() {
    let partial = OBS.lines().take(4).collect::<Vec<_>>().join("\n");
    let current = input(DECL, &partial, None);
    let Some(Decision::Ask(q)) = replay(&current, 4, false) else {
        panic!("question")
    };
    let hint = ListHint::pending(&current, 4, &json!(q)).unwrap();
    let mut helper = current.clone();
    helper.dependencies.push(input::Dependency {
        name: "help.ts".into(),
        text: "export const a = 1".into(),
    });
    assert!(ListHint::pending(&helper, 4, &json!(q)).is_none());
    let mut peer = input(
        &format!("{DECL}export function side(x) {{ return x }}\n"),
        OBS,
        None,
    );
    peer.test = peer.test.replace("merge as f", "merge as f, side");
    peer.test.push_str("eq(side(['a']),['a'])\n");
    for old in [
        peer,
        input(DECL, OBS, Some("const x = 'A'\neq(f([x]),[x])")),
    ] {
        assert!(matches!(replay(&old, 4, false), Some(Decision::Edit(_))));
        assert!(hint.reconstruct(&old, 4).is_none());
    }
    assert!(hint.reconstruct(&current, 4).is_none());
    let retained = input(
        DECL,
        &OBS.lines()
            .take(2)
            .chain(OBS.lines().skip(3))
            .collect::<Vec<_>>()
            .join("\n"),
        Some("eq(f(['']), [''])"),
    );
    assert!(matches!(
        replay(&retained, 4, false),
        Some(Decision::Edit(_))
    ));
    let mismatch = hint.reconstruct(&retained, 4).unwrap().answer.unwrap_err();
    assert_eq!(json!(mismatch), json!({"role":"test","line":5}));
}
#[test]
fn axes_are_separately_identifiable_and_output_never_uses_the_comparison_key() {
    let mut edits = HashSet::new();
    for trim in [true, false] {
        for skip in [true, false] {
            for nfc in [true, false] {
                for lower in [true, false] {
                    let mut lines: Vec<_> = OBS.lines().map(String::from).collect();
                    if !trim {
                        lines[1] = r#"eq(f([" P "]), [" P "])"#.into()
                    }
                    if !skip {
                        lines[2] = r#"eq(f([""]), [""])"#.into()
                    }
                    if !lower {
                        lines[3] = r#"eq(f(["Y","y"]), ["Y","y"])"#.into()
                    }
                    if !nfc {
                        lines[4] = r#"eq(f(["Å","A\u030a"]), ["Å","A\u030a"])"#.into()
                    }
                    let item = input(DECL, &lines.join("\n"), None);
                    let first = if trim {
                        4
                    } else if skip {
                        5
                    } else if lower {
                        6
                    } else if nfc {
                        7
                    } else {
                        assert!(infer(&item, DECL, 7, false).is_none());
                        continue;
                    };
                    let s = file(&item, first);
                    assert_eq!(s.contains(".trim()"), trim);
                    assert_eq!(s.contains(".normalize('NFC')"), nfc);
                    assert_eq!(s.contains(".toLowerCase()"), lower);
                    assert_eq!(s.contains("if (!"), skip);
                    assert!(!s.contains("push(key)") && !s.contains("Å"));
                    assert!(edits.insert(s));
                }
            }
        }
    }
    assert_eq!(edits.len(), 15);
}

#[test]
fn one_missing_axis_asks_only_its_own_probe_then_both_answers_work() {
    for (omit, axis, no) in [
        (1, "trim", r#"eq(f([" A "]), [" A "])"#),
        (2, "empty", r#"eq(f([""]), [""])"#),
        (3, "case", r#"eq(f(["A","a"]), ["A","a"])"#),
        (4, "nfc", r#"eq(f(["é","e\u0301"]), ["é","e\u0301"])"#),
    ] {
        let mut examples: Vec<_> = OBS.lines().collect();
        let yes = examples.remove(omit);
        let partial = examples.join("\n");
        let original = input(DECL, &partial, None);
        let Some(Decision::Ask(q)) = infer(&original, DECL, 4, false) else {
            panic!("missing {axis}")
        };
        assert_eq!(
            serde_json::to_value(&q).unwrap(),
            json!({"function":"merge","assertion":"eq","callee":"f",
            "kind":"text_set","primary_line":4,"examples":4,"rules":2,"probe":axis})
        );
        let amended = |answer: &str| file(&input(DECL, &format!("{partial}\n{answer}"), None), 4);
        assert_ne!(amended(yes), amended(no));
        assert!(infer(&original, DECL, 5, false).is_none());
    }
}

#[test]
fn passing_guard_may_resolve_equivalence_but_cannot_replace_a_failed_primary() {
    let partial = OBS.lines().take(4).collect::<Vec<_>>().join("\n");
    let guard = r#"eq(f(["Å","A\u030a"]), ["Å","A\u030a"])"#;
    let v = file(&input(DECL, &partial, Some(guard)), 4);
    assert!(v.contains("toLowerCase()") && !v.contains("normalize"));
    for bad in [
        "helper()",
        OBS.lines().nth(4).unwrap(),
        r#"eq(f(["Y","y"]),["Y","y"])"#,
    ] {
        let i = input(DECL, &partial, Some(bad));
        assert!(infer(&i, DECL, 4, false).is_none());
    }
}

#[test]
fn loop_preserves_names_endings_and_only_the_intended_export() {
    for src in [
        LOOP.to_owned(),
        LOOP.replace('\n', "\r\n"),
        LOOP.trim_end().into(),
    ] {
        let v = file(&input(&src, OBS, None), 6);
        assert!(v.contains("const key_ = entry.normalize('NFC').toLowerCase();"));
        assert!(
            v.contains("set.has(key_)")
                && v.contains("set.add(key_);")
                && v.contains("kept.push(entry);")
        );
        assert_eq!(v.ends_with('\n'), src.ends_with('\n'));
        assert_eq!(v.contains("\r\n"), src.contains("\r\n"));
    }
    for invalid in [
        LOOP.replace("merge(", "another("),
        LOOP.replace("set.add(entry)", "set.add(key)"),
        LOOP.replace("kept.push(entry)", "kept.unshift(entry)"),
        LOOP.replace("const set", "let set"),
        LOOP.replace("if (!entry", "read(); if (!entry"),
        LOOP.replace("return kept", "return\nkept"),
        LOOP.replace("items", "Set"),
        format!("/* {LOOP} */"),
        format!("{LOOP}merge = other"),
    ] {
        let i = input(&invalid, OBS, None);
        assert!(infer(&i, &invalid, 6, false).is_none(), "{invalid}");
        assert!(infer(&i, LOOP, 6, false).is_none());
    }
}

#[test]
fn whitespace_and_contextual_lowercase_follow_the_runtime_on_edge_examples() {
    let all = Rule {
        trim: true,
        skip_empty: true,
        nfc: true,
        lower: true,
    };
    let values = [
        "\u{feff}Title\u{a0}",
        "title",
        "\u{85}Title",
        "ΟΣ",
        "ος",
        "οσ",
        "İ",
        "i\u{307}",
        "i",
        "é",
        "e\u{301}",
        "אב",
        " אב ",
    ]
    .map(str::to_owned);
    assert_eq!(
        all.run(&values),
        ["Title", "\u{85}Title", "ΟΣ", "οσ", "İ", "i", "é", "אב"]
    );
    let no_duplicates = OBS
        .lines()
        .skip(1)
        .take(2)
        .chain([r#"eq(f(["z","b"]), ["z","b"])"#])
        .collect::<Vec<_>>()
        .join("\n");
    assert!(infer(&input(DECL, &no_duplicates, None), DECL, 3, false).is_none());
    assert!(infer(
        &input(DECL, &format!("{OBS}eq(f([\"c\"]),[\"d\"])"), None),
        DECL,
        4,
        false
    )
    .is_none());
}

#[test]
fn peer_checks_use_capacity_but_do_not_train_the_selected_export() {
    let source = format!("export function other(s:string[]) {{ return s }}\n{DECL}");
    let mut i = input(&source, "", None);
    i.test = HEADER.replace("merge as f", "merge as f, other as g");
    i.test += &OBS.lines().take(4).collect::<Vec<_>>().join("\n");
    i.test.push('\n');
    for n in 0..59 {
        i.test += &format!("eq(g(['{n}']),['{n}'])\n");
    }
    let Some(Decision::Ask(q)) = replay(&i, 4, false) else {
        panic!("missing mixed question")
    };
    assert_eq!((q.examples, q.rules, q.probe), (4, 2, "nfc"));
    i.test += "eq(g(['é','e\\u0301']),['é','e\\u0301'])\n";
    assert!(
        replay(&i, 4, false).is_none(),
        "no room to append a 65th assertion"
    );
    i.test = i.test.replace(
        "eq(g(['é','e\\u0301']),['é','e\\u0301'])",
        "eq(f(['é','e\\u0301']),['é'])",
    );
    let Some(Decision::Edit(p)) = replay(&i, 4, false) else {
        panic!("missing repair")
    };
    let (new, _) = input::apply(&i.target, &source, DECL, p).unwrap();
    assert!(new.starts_with(source.split_once(DECL).unwrap().0));
    assert!(new.contains(".normalize('NFC')"));
    i.source += "merge = other\n";
    assert!(replay(&i, 4, false).is_none());
    assert!(infer(&i, DECL, 4, false).is_none());
}

mod choices;
mod sharing;

#[test]
fn an_old_question_can_be_read_even_when_no_answer_can_fit() {
    let body = OBS.lines().take(4).collect::<Vec<_>>().join("\r\n");
    let mut item = input(DECL, &body, None);
    item.test = item.test.replace("\r\n", "\n").replace('\n', "\r\n");
    let Some(Decision::Ask(q)) = replay(&item, 4, false) else {
        panic!("missing unicode question")
    };
    let bytes = "\r\neq(f([\"é\",\"e\\u0301\"]), [\"é\",\"e\\u0301\"])\r\n".len();
    item.test += &format!("//{}", "x".repeat(16384 - item.test.len() - bytes - 2));
    assert!(q.fits(&item.test));
    item.test.push('x');
    assert!(!q.fits(&item.test));
    assert!(matches!(replay(&item, 4, false), Some(Decision::Ask(_))));
}
