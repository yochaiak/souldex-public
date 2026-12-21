//! Differential against the 0.2.17 filter and its independent collision check.
use super::*;
use std::hint::black_box;

fn original(rows: &[Sample]) -> Vec<Rule> {
    Rule::all()
        .filter(|r| rows.iter().all(|s| r.explains(s)))
        .collect()
}

fn hashed(rows: &[Sample], rule: Rule) -> bool {
    rows.iter().any(|s| {
        let mut keys = HashSet::new();
        s.input.iter().any(|raw| {
            let v = rule.value(raw);
            !v.is_empty() && !keys.insert(rule.key(v))
        })
    })
}

fn sample(input: Vec<String>, rule: Rule) -> Sample {
    let expected = rule.run(&input).into_iter().map(str::to_owned).collect();
    Sample {
        input,
        expected,
        function: "f".into(),
        assertion: "eq".into(),
        callee: "f".into(),
        line: 1,
        end_line: 1,
    }
}

#[test]
fn projection_and_nonempty_witness_match_direct_execution() {
    let words = [
        "", " ", "\u{feff}", "\u{85}", " x", "x", "X", "Å", "A\u{30a}", "ΟΣ", "ος", "א", "א ",
    ];
    for n in 0..=3 {
        for mut i in 0..words.len().pow(n) {
            let input: Vec<_> = (0..n)
                .map(|_| {
                    let x = words[i % words.len()].to_owned();
                    i /= words.len();
                    x
                })
                .collect();
            let mask = relevant(&input);
            let mut distinct = [const { None }; 16];
            for (id, rule) in Rule::all().enumerate() {
                assert_eq!(rule.index(), id);
                let s = sample(input.clone(), rule);
                let rep = distinct[id & mask].get_or_insert_with(|| s.expected.clone());
                assert_eq!(*rep, s.expected, "{input:?} {rule:?}");
                let rows = std::slice::from_ref(&s);
                assert_eq!(
                    hashed(rows, rule),
                    observed_collision(rows, rule),
                    "{input:?} {rule:?}"
                );
            }
        }
    }
}

fn panels() -> Vec<(&'static str, Vec<Sample>)> {
    let labels = suite(
        include_str!("../../../../../examples/repair/labels/labels.test.ts"),
        "labels.ts",
        "labels.test.ts",
    )
    .unwrap();
    let mixed = extract(
        include_str!("../../../../../examples/repair/directory/catalog.test.ts"),
        "catalog.ts",
        "catalog.test.ts",
        5,
    )
    .unwrap();
    let mut late: Vec<_> = (0..60)
        .map(|n| {
            sample(
                vec![format!("x{n}"), "y".into(), "y".into()],
                Rule::default(),
            )
        })
        .collect();
    let yes = Rule::all().last().unwrap();
    let mut split = vec![];
    for data in [vec![" a "], vec![""], vec!["B", "b"], vec!["Å", "A\u{30a}"]] {
        split.push(sample(data.into_iter().map(String::from).collect(), yes));
    }
    late.extend(split.clone());
    let mut impossible = split.clone();
    impossible.push(sample(vec![" X".into(), "x".into()], Rule::default()));
    let complex = (0..8)
        .map(|n| {
            sample(
                vec![format!(" {n}é "), String::new(), "אב".into(), "אב".into()],
                Rule::default(),
            )
        })
        .collect();
    vec![
        ("labels", labels),
        ("directory", mixed),
        ("late", late),
        ("split", split),
        ("none", impossible),
        ("unicode", complex),
    ]
}

#[test]
fn every_prefix_keeps_all_rivals_in_order_including_after_a_singleton() {
    for (name, rows) in panels() {
        for end in 0..=rows.len() {
            let prefix = &rows[..end];
            let kept = fit(prefix);
            assert_eq!(kept, original(prefix), "{name} {end}");
            for rule in kept {
                assert_eq!(observed_collision(prefix, rule), hashed(prefix, rule));
            }
        }
        match name {
            "split" | "late" | "labels" | "directory" => assert_eq!(fit(&rows).len(), 1),
            "none" => assert!(fit(&rows).is_empty()),
            "unicode" => assert!(fit(&rows).len() > 1),
            _ => unreachable!(),
        }
    }
}

// Matching work on parsed rows only. Include the original, each change on
// its own and the combination. Rotate order, compare medians, no timing gate.
#[test]
#[ignore = "local microtiming on development inputs"]
fn compare_screening() {
    for (name, rows) in panels() {
        let mut times = [const { Vec::new() }; 4];
        let repeats = if rows.len() > 16 { 12 } else { 128 };
        for round in 0..13 {
            for offset in 0..4 {
                let arm = (offset + round) % 4;
                let solver = if arm & 1 == 0 { original } else { fit };
                let witness = if arm & 2 == 0 {
                    hashed
                } else {
                    observed_collision
                };
                let start = std::time::Instant::now();
                for _ in 0..repeats {
                    let rows = black_box(rows.as_slice());
                    let rules = solver(rows);
                    black_box(rules.iter().all(|&r| witness(rows, r)));
                    black_box(rules);
                }
                let ns = start.elapsed().as_nanos() / repeats;
                if round != 0 {
                    times[arm].push(ns)
                }
            }
        }
        let medians = times.map(|mut v| {
            v.sort_unstable();
            (v[5] + v[6]) / 2
        });
        eprintln!("{name} ns [original, sharing, count, both] {medians:?}");
    }
}

#[test]
fn group_only_when_all_combinations_survive_and_fit_in_the_test() {
    let rows = panels()
        .into_iter()
        .find(|(name, _)| *name == "split")
        .unwrap()
        .1;
    let rules = Rule::all().collect::<Vec<_>>();
    for n in 0..16 {
        for v in 0..16 {
            let cube = rules
                .iter()
                .copied()
                .filter(|r| r.index() & n == v & n)
                .collect::<Vec<_>>();
            if cube.len() == 1 {
                continue;
            }
            let q = question(&cube, &rows[0], 3, 4).unwrap();
            assert_eq!(cube.len(), 1 << (1 + q.extra.len()));
            let mut probes = vec![q.probe];
            probes.extend(q.extra);
            let answers = cube
                .iter()
                .map(|r| {
                    probes
                        .iter()
                        .map(|key| match *key {
                            "case" => r.lower,
                            "nfc" => r.nfc,
                            "empty" => r.skip_empty,
                            "trim" => r.trim,
                            _ => unreachable!(),
                        })
                        .collect::<Vec<_>>()
                })
                .collect::<HashSet<_>>();
            assert_eq!(answers.len(), cube.len());
            // All but one assignment, and not enough room for every answer.
            if cube.len() > 2 {
                assert!(question(&cube[1..], &rows[0], 3, 4)
                    .unwrap()
                    .extra
                    .is_empty());
                assert!(question(&cube, &rows[0], 3, probes.len() - 1)
                    .unwrap()
                    .extra
                    .is_empty());
            }
        }
    }
    // Four survivors alone do not imply an unconstrained two-bit product.
    let coupled = [rules[0], rules[1], rules[6], rules[7]];
    assert!(question(&coupled, &rows[0], 3, 4).unwrap().extra.is_empty());
}

#[test]
fn all_eight_grouped_answer_sets_leave_one_rule_and_no_default() {
    let src = include_str!("../../../../../examples/repair/labels/labels.ts");
    let body = include_str!("../../../../../examples/repair/labels/choices.test.ts");
    let mut task: Input = serde_json::from_value(
        json!({"target":"labels.ts","test_name":"labels.test.ts","source":src,"test":body}),
    )
    .unwrap();
    let Some(Decision::Ask(q)) = replay(&task, 4, true) else {
        panic!("expected a question")
    };
    assert_eq!(
        (q.probe, q.extra, q.rules),
        ("empty", vec!["trim", "nfc"], 8)
    );
    let mut proposals = HashSet::new();
    for rule in Rule::all().filter(|r| r.lower) {
        task.test = body.into();
        for input in [
            vec![String::new()],
            vec![" A ".into()],
            vec!["é".into(), "e\u{301}".into()],
        ] {
            task.test += &format!(
                "assert.deepEqual(uniqueLabels({}), {})\n",
                json!(input),
                json!(rule.run(&input))
            );
        }
        let Some(Decision::Edit(p)) = replay(&task, 4, false) else {
            panic!("missing {rule:?}")
        };
        assert!(proposals.insert(p.replacement));
    }
    task.test = format!("{body}//{}\n", "x".repeat(16382 - body.len() - 3));
    let Some(Decision::Ask(q)) = replay(&task, 4, false) else {
        panic!("missing isolated fallback")
    };
    assert!(q.extra.is_empty());
}
