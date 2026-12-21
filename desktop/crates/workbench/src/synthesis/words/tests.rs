use super::*;
use crate::input;
use serde_json::json;
use std::collections::HashSet;

const SOURCE: &str = "export const rewrite = (word: string): string => word.trim()\n";
const AMBIGUOUS: &str = "eq(f('שלום עולם'), 'שע')\neq(f('נקודה'), 'נ')\neq(f(''), '')\n";

fn fixture(body: &str) -> Input {
    let test=format!("import {{ strictEqual as eq }} from 'node:assert'\nimport {{rewrite as f}} from './words.ts'\n{body}");
    serde_json::from_value(
        json!({"target":"words.ts","source":SOURCE,"test_name":"words.test.ts","test":test}),
    )
    .unwrap()
}

#[test]
fn thirty_six_programs_preserve_binding_and_derive_one_delimiter() {
    // Literal answers supplied independently of the fitter. Each column is a
    // separate projection. The single-word and empty cases consume no gap.
    let answers = [
        (["blue", "ROAD"], "TeSt"),
        (["BLUE", "ROAD"], "TEST"),
        (["blue", "road"], "test"),
        (["b", "R"], "T"),
        (["B", "R"], "T"),
        (["b", "r"], "t"),
        (["e", "D"], "t"),
        (["E", "D"], "T"),
        (["e", "d"], "t"),
    ];
    for separator in ["", "::", " / ", "-_,.|:+ "] {
        let mut distinct = HashSet::new();
        for (map, (pair, single)) in Map::all().zip(answers) {
            let answer = pair.join(separator);
            assert!(distinct.insert(answer.clone()));
            let input = fixture(&format!(
                "eq(f(' blue    ROAD '), '{answer}')\neq(f('TeSt'), '{single}')\neq(f(''), '')"
            ));
            let Some(Decision::Edit(edit)) = replay(&input, 3, false) else {
                panic!("No decision for {map:?}")
            };
            let (src, _) = input::apply(&input.target, SOURCE, SOURCE, edit).unwrap();
            assert_eq!(
                src,
                SOURCE.replace("word.trim()", &map.render("word", separator))
            );
            assert!(!src.contains("blue") && !src.contains("TeSt"));
            assert!(replay(&input, 4, false).is_none(), "Wrong first failure");
        }
        assert_eq!(distinct.len(), 9);
    }
}

#[test]
fn ambiguous_case_is_answerable_without_exposing_any_guessed_answer() {
    let item = fixture(AMBIGUOUS);
    let Some(Decision::Ask(q)) = replay(&item, 3, true) else {
        panic!("Expected one question")
    };
    assert_eq!(
        json!(&q),
        json!({"kind":"words","function":"rewrite","assertion":"eq","callee":"f",
        "primary_line":3,"examples":3,"rules":3,"probe":"blue ROAD"})
    );
    assert!(q.fits(&item.test));
    let room = 16 * 1024 - "eq(f(\"blue ROAD\"), \"ABCDEFGHIJKLMNOPQRSTUVWX\")\r\n".len();
    let padded = format!("{}\r\n", "a".repeat(room - 2));
    assert!(q.fits(&padded));
    assert!(!q.fits(&format!("x{padded}")));
    let mut results = HashSet::new();
    for answer in ["bR", "BR", "br"] {
        let next = fixture(&format!("{AMBIGUOUS}eq(f('blue ROAD'), '{answer}')"));
        let Some(Decision::Edit(p)) = replay(&next, 3, true) else {
            panic!("Missing answer for {answer}")
        };
        assert!(results.insert(p.replacement));
    }
    assert!(replay(
        &fixture(&format!("{AMBIGUOUS}eq(f('blue ROAD'), 'eD')")),
        3,
        false
    )
    .is_none());
}

#[test]
fn no_probe_when_peer_assertions_already_fill_the_suite() {
    let mut item = fixture(AMBIGUOUS);
    item.test = item.test.replace("rewrite as f", "rewrite as f, side");
    item.source
        .push_str("export function side(x) { return x }\n");
    for i in 0..60 {
        item.test.push_str(&format!("eq(side('{i}'), '{i}')\n"));
    }
    assert!(matches!(replay(&item, 3, false), Some(Decision::Ask(_))));
    item.test.push_str("eq(side('last'), 'last')\n");
    assert!(replay(&item, 3, false).is_none());
}

#[test]
fn unsupported_or_unsafe_examples_never_become_source() {
    for output in [
        "B/R/O",
        "B::R",
        "B'R",
        "B123R",
        "B🧪R",
        "B---------R",
        "B;R",
        "B$R",
        "BR\\n",
        "B\\u0027R",
    ] {
        let item=fixture(&format!("eq(f(\"blue ROAD\"), \"{output}\")\neq(f('red'), 'R')\neq(f('orange'), 'O')\neq(f('one two'), 'OT')"));
        assert!(replay(&item, 3, false).is_none(), "{output:?}");
    }
    for body in [
        "eq(f('a b'), 'AB')\neq(f('Z'), 'Z')",
        "eq(f('test'), 'T')\neq(f('u'), 'U')\neq(f('b'), 'B')",
        "eq(f('red oak pine'), 'R-O+P')\neq(f('u'), 'U')\neq(f('b'), 'B')",
        "eq(f('a b'), 'AB')\neq(f(' '), '')\neq(f(''), '')",
    ] {
        assert!(replay(&fixture(body), 3, false).is_none(), "{body}");
    }
}

#[test]
fn reject_ambiguous_bindings_side_effects_and_unsupported_signatures() {
    let mut item = fixture("eq(f('a boo'), 'AB')\neq(f('oak'), 'O')\neq(f('river'), 'R')");
    for source in [
        "export function rewrite(x) { return (print(x),x) }",
        "export function rewrite(x) { return helper(x) }",
        "export function rewrite(x: number) { return x }",
        "export function rewrite(x:string,y:string) { return x }",
        "export function rewrite(x) { return x }\nrewrite = other",
        "export function rewrite(x) { return x }\nexport function rewrite(x) { return x }",
        "export function rewrite(x) {\n  if (x === 0) return 0\n  return x\n}",
        "export const rewrite = (x) => x.trim().replaceAll('a', 'b')",
    ] {
        item.source = source.into();
        assert!(replay(&item, 3, false).is_none(), "{source}");
    }
    item.source = SOURCE.into();
    item.replacement = Some("manual".into());
    assert!(replay(&item, 3, false).is_none());
}

#[test]
fn runtime_whitespace_and_case_expansion_leave_code_point_boundaries_intact() {
    let item = fixture(
        r#"eq(f('\uFEFFßa\u00a0🌙x'), 'SS.🌙')
eq(f('  élise  a'), 'É.A')
eq(f('cat\u0085dog'), 'C')
eq(f('\uFEFF'), '')"#,
    );
    let Some(Decision::Edit(p)) = replay(&item, 3, false) else {
        panic!("No Unicode edit")
    };
    assert!(p.replacement.contains(".at(0)") && p.replacement.contains(".toUpperCase()"));
    assert!(p.replacement.ends_with(".join(\".\")"));
}

#[test]
fn a_passing_guard_can_resolve_or_veto_a_question() {
    let mut item = fixture(AMBIGUOUS);
    for (body, edit) in [
        ("eq(f('blue ROAD'), 'blue ROAD')", false),
        ("eq(f('b R'), 'b R')", false),
        ("eq(f('b'), 'b')\neq(f('R'), 'R')", true),
        ("const raw = 'blue ROAD'\neq(f(raw), raw)", false),
    ] {
        item.regression = Some(input::Dependency {
            name: "retained.ts".into(),
            text: fixture(body).test,
        });
        match replay(&item, 3, false) {
            Some(Decision::Edit(p)) if edit => assert!(!p.replacement.contains("Case()")),
            None if !edit => {}
            _ => panic!("Unexpected offer for {body}"),
        }
    }
}

#[test]
fn generated_word_matcher_does_not_hide_the_next_export() {
    let mut item = fixture("eq(f('blue ROAD'), 'BR')\neq(f('green'), 'G')\neq(f(''), '')");
    let second = "export function other(x) { return x }\n";
    item.source.push_str(second);
    let Some(Decision::Edit(p)) = replay(&item, 3, false) else {
        panic!("Missing edit")
    };
    let (next, _) = input::apply(&item.target, &item.source, SOURCE, p).unwrap();
    assert_eq!(crate::declaration::select(&next, "other"), Some(second));
    for variant in [r"/\S+/g", r"/.{2}/gu", r"/(\S+)/gu", r"/\S+/gu.test(x"] {
        assert!(crate::declaration::select(&next.replace(r"/\S+/gu", variant), "other").is_none());
    }
}
