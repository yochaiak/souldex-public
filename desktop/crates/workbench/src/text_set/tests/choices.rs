use super::*;

fn confirmed(item: &Input) -> Option<ListHint> {
    let Decision::Ask(q) = replay(item, 4, false)? else {
        return None;
    };
    ListHint::pending(item, 4, &json!(q))
}

#[test]
fn every_code_selects_exactly_one_rule_using_one_fresh_literal() {
    let mut outcomes = HashSet::new();
    for trim in [false, true] {
        let source = if trim { DECL } else { LOOP };
        let expected = if trim { "X" } else { " X " };
        let item = input(
            source,
            &format!("eq(f(['a','a','b']),['a','b'])\neq(f([' X ']),['{expected}'])\neq(f([]),[])"),
            None,
        );
        let hint = confirmed(&item).unwrap();
        let codes = hint.codes(&item).unwrap();
        assert_eq!(
            codes,
            (usize::from(trim)..16).step_by(2).collect::<Vec<_>>()
        );
        for &code in &codes {
            let mut answer = vec![
                "",
                if trim { "A" } else { " A " },
                "B",
                "b",
                "é",
                "e\u{301}",
            ];
            for (flag, index) in [(4, 5), (8, 3), (2, 0)] {
                if code & flag != 0 {
                    answer.remove(index);
                }
            }
            let literal = json!(answer).to_string().replace('\u{301}', "\\u0301");
            assert!(outcomes.insert(literal.clone()));
            let mut answered = item.clone();
            answered.test +=
                &format!("\neq(f([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), {literal})\n");
            let edited = file(&answered, 4);
            let revision = ListHint::revisit(&answered, 4).unwrap();
            assert_eq!(revision.source, edited);
            assert_eq!(revision.answer.line, 6);
            assert_eq!(revision.answer.previous, code);
            assert_eq!(revision.answer.codes, codes);
            assert_eq!(edited.contains(".trim()"), trim);
            assert_eq!(edited.contains("if (!"), code & 2 != 0);
            assert_eq!(edited.contains(".normalize('NFC')"), code & 4 != 0);
            assert_eq!(edited.contains(".toLowerCase()"), code & 8 != 0);
        }
    }
    assert_eq!(outcomes.len(), 16);
}

#[test]
fn revise_list_requires_the_exact_terminal_assertion_and_original_binding() {
    let partial = OBS.lines().take(4).collect::<Vec<_>>().join("\n");
    let row = r#"eq(f([""," A ","B","b","é","e\u0301"]), ["A","B","é"])"#;
    let make = |last: &str| input(DECL, &format!("{partial}\n{last}"), None);
    let mut valid = make(&format!("{row}\n"));
    valid.test = valid.test.replace('\n', "\r\n");
    let answer = ListHint::revisit(&valid, 4).unwrap().answer;
    assert_eq!(
        (answer.previous, answer.line, answer.codes),
        (15, 7, vec![11, 15])
    );
    assert!(ListHint::revisit(&valid, 7).is_none());
    for other in [
        row.to_owned(),
        format!("{row}\n\n"),
        format!("{row};\n"),
        format!(" {row}\n"),
        format!("{row}\n// suffix\n"),
        format!("{row}\n{row}\n"),
        format!("{row}\neq(f(['x']),['x'])\n"),
        format!("{}\n", row.replace("\\u0301", "\u{301}")),
        format!("{}\n", row.replace("), [", "),[")),
    ] {
        assert!(ListHint::revisit(&make(&other), 4).is_none(), "{other:?}");
    }
    let mut different = make(&format!("{}\n", row.replace("eq(", "other(")));
    different.test = different
        .test
        .replace("as eq}", "as eq, deepStrictEqual as other}");
    assert!(matches!(
        replay(&different, 4, false),
        Some(Decision::Edit(_))
    ));
    assert!(ListHint::revisit(&different, 4).is_none());
    valid.dependencies.push(input::Dependency {
        name: "other.ts".into(),
        text: "export const c = 1".into(),
    });
    assert!(ListHint::revisit(&valid, 4).is_none());
}

#[test]
fn revise_list_keeps_the_guard_and_withholds_every_choice_if_one_would_overflow() {
    let partial = OBS.lines().take(3).collect::<Vec<_>>().join("\n");
    let row = r#"eq(f([""," A ","B","b","é","e\u0301"]), ["A","B","é","e\u0301"])"#;
    let body = format!("{partial}\n{row}\n");
    let item = input(
        DECL,
        &body,
        Some(r#"eq(f(["É","e\u0301"]), ["É","e\u0301"])"#),
    );
    let revision = ListHint::revisit(&item, 4).unwrap().answer;
    assert_eq!(revision.codes, [3, 7, 11]);
    assert_eq!(revision.previous, 11);
    for guard in [
        row,
        "eq(f(['Y','y']),['Y','y'])",
        "const values = []\neq(f(values), [])",
    ] {
        assert!(ListHint::revisit(&input(DECL, &body, Some(guard)), 4).is_none());
    }
    let mut crowded = input(DECL, &body, None);
    // The existing answer fits, but another surviving rule retains "b".
    crowded
        .test
        .insert_str(0, &" ".repeat(16384 - crowded.test.len()));
    assert!(matches!(
        replay(&crowded, 4, false),
        Some(Decision::Edit(_))
    ));
    assert!(ListHint::revisit(&crowded, 4).is_none());
    assert!(ListHint::revisit(&input(DECL, &format!("{OBS}{row}\n"), None), 4).is_none());
}

#[test]
fn non_cartesian_choices_keep_the_guard_and_do_not_expand_the_legacy_question() {
    let partial = OBS.lines().take(3).collect::<Vec<_>>().join("\n");
    let item = input(
        DECL,
        &partial,
        Some(r#"eq(f(["É","e\u0301"]), ["É","e\u0301"])"#),
    );
    let hint = confirmed(&item).unwrap();
    // NFC and lowercasing together would collapse this guard pair.
    assert_eq!(hint.probes, ["case"]);
    assert_eq!(hint.codes(&item).unwrap(), [3, 7, 11]);
    let plain = input(DECL, &partial, None);
    let Some(Decision::Ask(q)) = replay(&plain, 4, false) else {
        panic!("missing question")
    };
    let mut wire = json!(q);
    assert_eq!(
        wire.as_object_mut().unwrap().remove("extra"),
        Some(json!(["nfc"]))
    );
    let prior = ListHint::pending(&plain, 4, &wire).unwrap();
    assert_eq!(prior.probes, ["case"]);
    assert_eq!(prior.codes(&plain).unwrap(), [3, 7, 11, 15]);
    wire["rules"] = json!(3);
    assert!(ListHint::pending(&plain, 4, &wire).is_none());
    assert!(confirmed(&input(DECL, &partial, Some("eq(f(dynamic), [])"))).is_none());
}

#[test]
fn reserve_room_for_the_longest_mixed_answer_and_the_actual_primary_row_limit() {
    let partial = OBS.lines().take(4).collect::<Vec<_>>().join("\n");
    let mut item = input(DECL, &partial, None);
    item.test = item.test.replace('\n', "\r\n");
    let line = "\r\neq(f([\"\",\" A \",\"B\",\"b\",\"é\",\"e\\u0301\"]), [\"A\",\"B\",\"é\",\"e\\u0301\"])\r\n";
    item.test += &format!("//{}", "x".repeat(16384 - item.test.len() - line.len() - 2));
    assert_eq!(confirmed(&item).unwrap().codes(&item).unwrap(), [11, 15]);
    item.test.push('x');
    assert!(confirmed(&item).unwrap().codes(&item).is_none());
    let mut crowded = input(DECL, &partial, None);
    for id in 4..63 {
        crowded.test += &format!("\neq(f(['{id}']), ['{id}'])");
    }
    assert_eq!(
        confirmed(&crowded).unwrap().codes(&crowded).unwrap(),
        [11, 15]
    );
    crowded.test += "\neq(f(['63']), ['63'])";
    assert!(confirmed(&crowded).is_none());
}
