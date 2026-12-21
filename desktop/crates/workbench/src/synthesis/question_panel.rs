//! Small, fully public component test. No execution or model is simulated.
use super::{question, Evidence, Input};
use serde_json::json;

fn grid(n: usize, radius: i64) -> Vec<Vec<i64>> {
    let mut points = vec![vec![]];
    for _ in 0..n {
        points = points
            .into_iter()
            .flat_map(|p| {
                (-radius..=radius).map(move |x| {
                    let mut row = p.clone();
                    row.push(x);
                    row
                })
            })
            .collect();
    }
    points
}
fn dot(a: &[i64], b: &[i64]) -> i64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

// Two and three input functions. Each design omits one independent direction.
// The test fixture chooses every nonzero {-1,0,1} normal up to sign. An offset
// shifts the plane to a different location. No rank checker sees the normal.
#[test]
fn one_label_across_all_small_plane_orientations() {
    let mut counts = [0usize; 3];
    let mut cases = 0;
    for n in [2, 3] {
        let names = &["a", "b", "c"][..n];
        let sum = |weights: &[i64]| {
            names
                .iter()
                .zip(weights)
                .map(|(x, w)| format!("{x} * {w}"))
                .collect::<Vec<_>>()
                .join(" + ")
        };
        let prices = &[4, 5, 6][..n];
        let current = vec![2; n];
        for normal in grid(n, 1)
            .iter()
            .filter(|v| v.iter().find(|x| **x != 0) == Some(&1))
        {
            for affine in [false, true] {
                let offset = if affine { " + 7" } else { "" };
                let k = n + usize::from(affine);
                let data: Vec<_> = grid(n, 2)
                    .into_iter()
                    .filter(|x| dot(x, normal) == i64::from(affine))
                    .collect();
                let source = format!(
                    "export function rate({}) {{\n  return {}{offset}\n}}\n",
                    names.join(", "),
                    sum(&current)
                );
                let target = format!("  return {}{offset}", sum(prices));
                let label = |x: &[i64]| {
                    format!(
                        "eq(f({}), {})\n",
                        x.iter().map(i64::to_string).collect::<Vec<_>>().join(", "),
                        dot(prices, x) + 7 * i64::from(affine)
                    )
                };
                let mut test=String::from("import {strictEqual as eq} from 'node:assert'\nimport {rate as f} from './rate.ts'\n");
                for x in &data {
                    test += &label(x)
                }
                let line = 3 + data
                    .iter()
                    .position(|x| dot(x, prices) != dot(x, &current))
                    .unwrap();
                let item:Input=serde_json::from_value(json!({"target":"rate.ts","test_name":"rate.test.ts","source":source,"test":test})).unwrap();
                let fit = |text: &str| {
                    Evidence::from_test(text, &item.target, &item.test_name, Some(line))
                        .unwrap()
                        .propose(&source)
                };
                assert!(fit(&test).is_none());
                let q = question(&item, line).unwrap();
                assert_eq!((q.rank, q.unknowns, q.examples), (k - 1, k, data.len()));
                assert_ne!(dot(&q.args, normal), i64::from(affine));
                // Price is revealed only after each input was chosen. The
                // rank-only control uses homogeneous equations, no labels.
                let features = |x: &[i64]| {
                    let mut row = x.to_vec();
                    if affine {
                        row.push(1)
                    }
                    row.push(0);
                    row
                };
                let rank_only = grid(n, 1)
                    .into_iter()
                    .find(|p| {
                        let rows = data
                            .iter()
                            .map(|x| features(x))
                            .chain([features(p)])
                            .collect::<Vec<_>>();
                        super::super::solve(&rows, k).is_some()
                    })
                    .unwrap();
                let mut first_axis = vec![0; n];
                first_axis[0] = 1;
                for (i, p) in [first_axis, rank_only, q.args].iter().enumerate() {
                    if let Some(edit) = fit(&(test.clone() + &label(p))) {
                        assert_eq!(edit.replacement, target);
                        counts[i] += 1;
                    }
                }
                cases += 1;
            }
        }
    }
    eprintln!("One supplied label on {cases} public designs. Exact proposals for fixed axis, rank alone, bounded witnesses {counts:?}");
    assert_eq!(cases, 34);
    assert_eq!(counts, [17, 34, 34]);
}

#[test]
fn rank_alone_would_ask_unanswerable_or_redundant_questions() {
    let mut false_questions = [0, 0];
    // Every input design spans just one direction, and each augmented
    // homogeneous design has rank two. None permits two supported rules.
    for (x, y, expected) in [
        (2, 4, 5),           // even cannot equal odd
        (1, 0, 0),           // coefficient would have to vanish
        (1, 1, 2_000_000),   // only one point in the allowed box
        (1, -1, -2_000_000), // opposite corner
        (1, 1, 2_000_001),   // outside the allowed box
    ] {
        let mut body = String::from(
            "import {strictEqual as eq} from 'node:assert'\nimport {rate as f} from './rate.ts'\n",
        );
        let mut rows = vec![];
        for m in 1..=4 {
            let (a, b) = (x * m, y * m);
            body += &format!("eq(f({a},{b}), {})\n", m * expected);
            rows.push(vec![a, b, 0]);
        }
        let input: Input =
            serde_json::from_value(json!({"target":"rate.ts","test_name":"rate.test.ts",
            "source":"export function rate(a,b) { return a * 2 + b * 3 }","test":body}))
            .unwrap();
        assert!(super::super::solve(&rows, 2).is_none());
        rows.push(vec![0, 1, 0]);
        false_questions[0] += usize::from(super::super::solve(&rows, 2).is_some());
        false_questions[1] += usize::from(question(&input, 3).is_some());
    }
    eprintln!("Unnecessary questions on boundary controls for rank alone and bounded witnesses {false_questions:?}");
    assert_eq!(false_questions, [5, 0]);
}

// A separate determinant expansion checks the rank certificate on each
// proposed batch. It does not call the planner's elimination routine.
fn det(a: &[Vec<i64>]) -> i64 {
    if a.len() == 1 {
        return a[0][0];
    }
    a[0].iter()
        .enumerate()
        .map(|(i, v)| {
            let minor = a[1..]
                .iter()
                .map(|row| {
                    let mut x = row.clone();
                    x.remove(i);
                    x
                })
                .collect::<Vec<_>>();
            if i % 2 == 0 {
                v * det(&minor)
            } else {
                -v * det(&minor)
            }
        })
        .sum()
}

#[test]
fn sparse_and_affine_batches_span_all_parameters_and_still_need_extra_data() {
    let mut sizes = [0; 5];
    for n in 1..=3 {
        let names = &["a", "b", "c"][..n];
        let sum = |w: &[i64]| {
            names
                .iter()
                .zip(w)
                .map(|(x, v)| format!("{x} * {v}"))
                .collect::<Vec<_>>()
                .join(" + ")
        };
        for offset in [false, true] {
            let k = n + usize::from(offset);
            let start = &[2, 3, 4][..n];
            let target = &[11, 7, 13][..n];
            let source = format!(
                "export function cost({}) {{\n  return {}{}\n}}\n",
                names.join(", "),
                sum(start),
                if offset { " + 5" } else { "" }
            );
            let goal = format!(
                "  return {}{}",
                sum(target),
                if offset { " + 17" } else { "" }
            );
            let label = |p: &[i64]| {
                format!(
                    "eq(quote({}), {})\n",
                    p.iter().map(i64::to_string).collect::<Vec<_>>().join(", "),
                    dot(p, target) + if offset { 17 } else { 0 }
                )
            };
            for p in grid(n, 1) {
                if dot(&p, start) + if offset { 5 } else { 0 }
                    == dot(&p, target) + if offset { 17 } else { 0 }
                {
                    continue;
                }
                let test=format!("import {{ strictEqual as eq }} from 'node:assert'\nimport {{ cost as quote }} from './cost.ts'\n{}",label(&p));
                let item: Input=serde_json::from_value(json!({"target":"cost.ts","source":source,"test_name":"unit.test.ts","test":test})).unwrap();
                let q = question(&item, 3)
                    .unwrap_or_else(|| panic!("missing question for {p:?} {offset}"));
                let mut calls = vec![q.args];
                calls.extend(q.more);
                sizes[calls.len()] += 1;
                assert_eq!(q.rank, 1);
                assert_eq!(q.unknowns, k);
                assert_eq!(calls.len(), k.max(2));
                assert_eq!(q.validation, Some(calls.len() - (k - 1)));
                let mut features = vec![p.clone()];
                features.extend_from_slice(&calls[..k - 1]);
                if offset {
                    for row in &mut features {
                        row.push(1);
                    }
                }
                assert_ne!(det(&features), 0);
                let mut revised = test;
                let mut seen = std::collections::BTreeSet::from([p]);
                let fit = |body: &str| {
                    Evidence::from_test(body, "cost.ts", "unit.test.ts", Some(3))
                        .unwrap()
                        .propose(&source)
                };
                for point in &calls {
                    assert!(seen.insert(point.clone()));
                    assert!(fit(&revised).is_none());
                    revised += &label(point);
                }
                assert_eq!(fit(&revised).unwrap().replacement, goal);
            }
        }
    }
    eprintln!("One initial example. Number of designs by count of required answers {sizes:?}");
    assert!(sizes[2] > 0 && sizes[3] > 0 && sizes[4] > 0);
}

#[test]
fn check_only_questions_exclude_zero_fractional_unbounded_and_inconsistent_fits() {
    let header =
        "import { strictEqual as eq } from 'node:assert'\nimport { cost as f } from './cost.ts'\n";
    let make = |tests: &str| -> Input {
        serde_json::from_value(json!({"target":"cost.ts","source":"export const cost = (x, y) => x * 8 + y * 2","test_name":"cost.test.ts","test":format!("{header}{tests}")})).unwrap()
    };
    let valid = make("eq(f(1,0),10)\neq(f(0,1),3)\n");
    let check = question(&valid, 3).unwrap();
    assert_eq!(
        (check.rank, check.unknowns, check.args, check.validation),
        (2, 2, vec![1, 1], Some(1))
    );
    assert!(check.more.is_empty());
    for y in [0, 3, 2_000_002] {
        assert!(question(&make(&format!("eq(f(2,0),{y})\neq(f(0,1),3)\n")), 3).is_none());
    }
    for y in [13, 15] {
        let mut m = valid.clone();
        m.test += &format!("eq(f(1,1),{y})\n");
        assert!(question(&m, 3).is_none());
        let edit = Evidence::from_test(&m.test, &m.target, &m.test_name, Some(3))
            .unwrap()
            .propose(&m.source);
        assert_eq!(edit.is_some(), y == 13);
    }
}

#[test]
fn primary_count_and_rank_survive_a_stronger_guard() {
    let source = "export const cost = (x,y,z) => x * 8 + y * 2 + z * 4";
    let header =
        "import { strictEqual as eq } from 'node:assert'\nimport {cost as f} from './cost.ts'\n";
    let test = format!("{header}eq(f(0,1,1),9)\n");
    let guard = format!("{header}eq(f(1,0,0),8)\n");
    let mut task:Input=serde_json::from_value(json!({"target":"cost.ts","source":source,"tree":true,"test_name":"cost.test.ts","test":test,"regression":{"name":"guard.ts","text":guard}})).unwrap();
    let q = question(&task, 3).unwrap();
    assert_eq!(
        (q.rank, q.examples, q.unknowns, q.validation),
        (2, 2, 3, Some(2))
    );
    assert_eq!(q.more.len(), 2);
    for p in std::iter::once(&q.args).chain(&q.more) {
        assert_ne!(p, &[1, 0, 0]);
        task.test += &format!(
            "eq(f({}, {}, {}), {})\n",
            p[0],
            p[1],
            p[2],
            dot(p, &[8, 3, 6])
        );
    }
    let p = Evidence::from_test(&task.test, &task.target, &task.test_name, Some(3))
        .unwrap()
        .propose(source)
        .unwrap();
    assert!(p.replacement.contains("x * 8 + y * 3 + z * 6"));
}

#[test]
fn large_primary_reserves_room_for_the_whole_integer_and_crlf() {
    let source = include_str!("../../../../examples/repair/tariff/tariff.ts");
    let test =
        include_str!("../../../../examples/repair/tariff/tariff.test.ts").replace('\n', "\r\n");
    let mut task: Input = serde_json::from_value(
        json!({"target":"tariff.ts","source":source,"test_name":"tariff.test.ts","test":test}),
    )
    .unwrap();
    let first = "\r\nassert.equal(quote(1, 0, 0), -9007199254740991)\r\n".len();
    for free in [first * 2, first, first - 1, 0] {
        task.test = format!("{test}//{}", "x".repeat(16384 - test.len() - free - 2));
        let q = question(&task, 5);
        assert_eq!(
            q.as_ref().map(|q| q.more.len()),
            if free >= first * 2 {
                Some(1)
            } else if free >= first {
                Some(0)
            } else {
                None
            }
        );
        assert!(super::replay_question(&task, 5).is_some());
    }
}
