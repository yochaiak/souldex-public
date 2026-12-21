use super::*;
use crate::{declaration, input, synthesis::text::Decision};
use serde_json::json;

const SOURCE: &str = include_str!("../../../../../../examples/repair/filenames/filenames.ts");
const TEST: &str = include_str!("../../../../../../examples/repair/filenames/filenames.test.ts");

fn fixture() -> Input {
    serde_json::from_value(json!({"target":"filenames.ts","source":SOURCE,
        "test_name":"filenames.test.ts","test":TEST}))
    .unwrap()
}

fn attempt(i: &Input, line: usize, frame: Option<usize>) -> Option<Proposal> {
    let e = Evidence::read(i, line)?;
    let source = declaration::select(&i.source, e.function())?.replace("\r\n", "\n");
    let Decision::Edit(p) = e.propose(i, &source, false, frame)? else {
        return None;
    };
    Some(p)
}

#[test]
fn exact_frame_and_public_evidence_are_required() {
    let i = fixture();
    let edit = attempt(&i, 4, Some(4)).unwrap();
    let (fixed, _) = input::apply(&i.target, SOURCE, SOURCE, edit).unwrap();
    assert!(fixed.contains(r"path.trim().replaceAll('\\', '/').split('/')"));
    assert!(fixed.contains("file.lastIndexOf('.')"));
    assert!(fixed.contains("return stem.replaceAll('_', ' ')"));
    assert!(!fixed.contains("Budget") && !fixed.contains("replaceAll('-',"));
    assert!(attempt(&i, 4, None).is_none());
    assert!(attempt(&i, 4, Some(5)).is_none());
    assert!(attempt(&i, 5, Some(5)).is_none());
    // A replay can restore a question, never construct a filename edit.
    assert!(super::super::replay(&i, 4, false).is_none());
}

fn choice() -> Input {
    let mut i = fixture();
    i.test = include_str!("../../../../../../examples/repair/filenames/choices.test.ts").into();
    i.test_name = "choices.test.ts".into();
    i
}

fn ask(i: &Input) -> Option<Question> {
    let evidence = Evidence::read(i, 4)?;
    let source = declaration::select(&i.source, evidence.function())?;
    let Decision::Ask(q) = evidence.propose(i, source, true, Some(4))? else {
        return None;
    };
    Some(q)
}

#[test]
fn a_matching_probe_answer_alone_cannot_explain_the_current_suite() {
    let source = fixture();
    let mut current = choice();
    current.tree = true;
    current.test = current.test.replace("-2025", "");
    current.regression = Some(input::Dependency {
        name:"archive.ts".into(),
        text:"import assert from 'node:assert/strict'\nimport {documentName as label} from './filenames.ts'\nassert.equal(label('dir/Keep-Dash'), 'Keep-Dash')\n".into(),
    });
    let mut question = json!(ask(&current).unwrap());
    let hint = Hint::pending(&current, 4, &question).unwrap();
    let good = hint.reconstruct(&source, 4).unwrap();
    assert_eq!(good.answer, "Report Q2");
    assert_eq!(good.examples, 6);
    assert!(hint.reconstruct(&source, 5).is_none());
    assert!(hint.reconstruct(&choice(), 4).is_none()); // ambiguous origin
    let mut wrong = source;
    // This rule agrees on the probe but changes the passing guard's dash.
    wrong.test = TEST.replace("'Final Budget-2025'", "'Final Budget 2025'");
    assert!(attempt(&wrong, 4, Some(4)).is_some());
    assert!(hint.reconstruct(&wrong, 4).is_none());
    question["answers"][0] = json!("Report-Q2");
    assert!(Hint::pending(&current, 4, &question).is_none());
}

#[test]
fn only_a_complete_split_earns_one_fresh_question() {
    let mut i = choice();
    let q = ask(&i).unwrap();
    assert_eq!(
        json!(&q),
        json!({
            "kind":"filename","function":"documentName","callee":"documentName",
            "assertion":"assert.equal","primary_line":4,"examples":6,"rules":2,
            "probe":"Report_Q2.pdf","answers":["Report Q2","Report_Q2"]
        })
    );
    let Some(Decision::Ask(restored)) = super::super::replay(&i, 4, false) else {
        panic!("Missing question");
    };
    assert_eq!(json!(q), json!(restored));
    for answer in ["Report_Q2", "Report Q2", "Report-Q2"] {
        let mut next = i.clone();
        next.test.push_str(&format!(
            "assert.equal(documentName('Report_Q2.pdf'), '{answer}')\n"
        ));
        let edit = attempt(&next, 4, Some(4));
        assert_eq!(edit.is_some(), answer != "Report-Q2");
        if let Some(p) = edit {
            assert_eq!(
                p.replacement.contains("replaceAll('_'"),
                answer == "Report Q2"
            );
        }
        assert!(super::super::replay(&next, 4, false).is_none());
    }
    i.test = i.test.replace("-2025", "");
    let four = ask(&i).unwrap();
    assert_eq!(four.rules, 4);
    assert_eq!(four.probe, r"Dept\Q2_Final-v1.Pdf");
    assert_eq!(
        four.answers,
        ["Q2 Final v1", "Q2 Final-v1", "Q2_Final v1", "Q2_Final-v1"]
    );
}

#[test]
fn no_question_for_unseparated_rules_missing_or_wrong_frame_or_unsupported_body() {
    let mut i = choice();
    for frame in [None, Some(5)] {
        assert!(Evidence::read(&i, 4)
            .unwrap()
            .propose(&i, SOURCE, false, frame)
            .is_none());
    }
    // Trim and underscore vary together. No fixed probe tests both.
    i.test = i.test.replace("  Read Me  ", "Read Me");
    assert!(ask(&i).is_none());
    // Eight combinations of both separators and backslashes are too many
    // even though a single long probe distinguishes all of them.
    i = choice();
    i.test = i.test.replace("-2025", "").replace(r"C:\\Notes\\", "");
    assert!(ask(&i).is_none());
    i = choice();
    i.source = "export const documentName = (path: string) => path.split('/').pop()\n".into();
    assert!(ask(&i).is_none());
    i = choice();
    i.tree = true;
    i.regression = Some(input::Dependency {
        name: "archive.ts".into(),
        text: "import {documentName} from './filenames.ts'\nconst name = documentName('a_b')"
            .into(),
    });
    assert!(ask(&i).is_none());
}

#[test]
fn count_json_backslashes_and_crlf_on_the_longest_answer_and_limit_the_suite() {
    let mut i = fixture();
    i.test = TEST.replace(r"C:\\Notes\\", "");
    let q = ask(&i).unwrap();
    assert_eq!(q.probe, r"Dept\Report.pdf");
    assert_eq!(q.answers, [r"Dept\Report", "Report"]);
    let line = "assert.equal(documentName(\"Dept\\\\Report.pdf\"), \"Dept\\\\Report\")\r\n";
    let body = "x".repeat(16 * 1024 - line.len() - 2);
    assert!(q.fits(&format!("{body}\r\n")));
    assert!(!q.fits(&format!("{body}x\r\n")));
    // Account for the missing line ending on the previous assertion too.
    assert!(q.fits(&format!("\r\n{}", &body[2..])));
    assert!(!q.fits(&format!("\r\n{}", &body[1..])));
    for n in 0..57 {
        i.test
            .push_str(&format!("assert.equal(documentName('x{n}'), 'x{n}')\n"));
    }
    assert_eq!(ask(&i).unwrap().examples, 63);
    i.test
        .push_str("assert.equal(documentName('last'), 'last')\n");
    assert!(ask(&i).is_none());
}

#[test]
fn each_of_the_96_programs_is_distinguishable() {
    let mut seen = std::collections::HashSet::new();
    for rule in Rule::all() {
        let answers =
            [r"Docs\a_B-W.TXt", "  Qz_M-Y.mD  ", "A.B/name.Test.log"].map(|x| rule.apply(x));
        assert!(seen.insert(answers));
    }
    assert_eq!(seen.len(), 96);
}

#[test]
fn preserve_hidden_names_trailing_dots_and_unicode() {
    let rule = Rule {
        trim: true,
        backslash: true,
        strip: true,
        underscore: true,
        dash: false,
        case: Case::Keep,
    };
    for (text, expected) in [
        (r"drive\a.b/שנה_חדשה-🌕.docx", "שנה חדשה-🌕"),
        ("\u{feff} QuArTz_🪨.txt\u{a0}", "QuArTz 🪨"),
        ("/home/.profile", ".profile"),
        ("/home/..config", "..config"),
        ("x/.env.local", ".env"),
        ("x/file.tar.gz", "file.tar"),
        ("api.one/archive.", "archive."),
        ("..", ".."),
        ("a.b/", ""),
        ("", ""),
    ] {
        assert_eq!(rule.apply(text), expected);
    }
}

#[test]
fn abstain_on_ties_contradictions_effects_or_loose_binding() {
    let mut i = fixture();
    for test in [
        TEST.replace("-2025", ""), // no evidence about dash policy
        TEST.replace("  Read_Me  ", "Read_Me"),
        TEST.replace(r"C:\\Notes\\", ""),
        TEST.replace("Q1.summary'", "Q1'"),
        TEST.replace("node:assert/strict", "node:assert"),
        TEST.replace("./filenames.ts", "./other.ts"),
        format!("{TEST}assert.equal(documentName('/home/.env'), '')\n"),
        format!("{TEST}assert.equal(documentName(secret), 'example')\n"),
    ] {
        i.test = test;
        assert!(attempt(&i, 4, Some(4)).is_none(), "{}", i.test);
    }
    i.test = TEST.into();
    for source in [
        SOURCE.replace("path.split", "other.split"),
        SOURCE.replace("return path", "log(path); return path"),
        SOURCE.replace(" ?? ''", " ?? other()"),
        SOURCE.replace("path: string", "path: any"),
        format!("{SOURCE}documentName = replacement\n"),
        format!("{SOURCE}{SOURCE}"),
    ] {
        i.source = source;
        assert!(attempt(&i, 4, Some(4)).is_none(), "{}", i.source);
    }
}

#[test]
fn only_a_direct_passing_guard_may_break_a_tie() {
    let mut i = fixture();
    i.tree = true;
    i.test = TEST.replace("-2025", "");
    for (x, y, unique) in [
        ("dir/A-B", "A-B", true),
        ("dir/A-B", "A B", false),
        ("dir/A.txt", "A.txt", false),
    ] {
        i.regression = Some(input::Dependency {
            name: "held.ts".into(),
            text: format!("import {{ strictEqual as eq }} from 'node:assert'\nimport {{ documentName as label }} from './filenames.ts'\neq(label('{x}'), '{y}')\n"),
        });
        assert_eq!(attempt(&i, 4, Some(4)).is_some(), unique);
    }
}
