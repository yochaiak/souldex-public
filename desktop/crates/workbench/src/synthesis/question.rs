//! Choose independent probes using bounded witnesses. When a unique
//! integer fit lacks a consistency check, request a fresh input instead.
//! No coefficient or expected result is included in the question.
mod design;
use super::{examples, Evidence, Return, Terms};
use crate::Input;

#[derive(serde::Serialize, Debug)]
pub(crate) struct Question {
    pub function: String,
    pub args: Vec<i64>,
    pub parameters: Vec<String>,
    pub rank: usize,
    pub unknowns: usize,
    pub examples: usize,
    pub primary_line: usize,
    pub assertion: String,
    pub callee: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub validation: Option<usize>,
}

const LIMIT: i128 = 1_000_000;
type Vector = Vec<i128>;

fn dot(a: &[i128], b: &[i128]) -> Option<i128> {
    a.iter()
        .zip(b)
        .try_fold(0i128, |sum, (x, y)| sum.checked_add(x.checked_mul(*y)?))
}

fn combine(a: &[i128], m: i128, b: &[i128], n: i128) -> Option<Vector> {
    a.iter()
        .zip(b)
        .map(|(x, y)| x.checked_mul(m)?.checked_add(y.checked_mul(n)?))
        .collect()
}

// Return g, m, n with ma + nb = g. The sign of g is immaterial.
fn bezout(mut a: i128, mut b: i128) -> Option<(i128, i128, i128)> {
    let (mut m, mut n, mut u, mut v) = (1i128, 0i128, 0i128, 1i128);
    while b != 0 {
        let q = a.checked_div(b)?;
        (a, b) = (b, a.checked_rem(b)?);
        (m, u) = (u, m.checked_sub(q.checked_mul(u)?)?);
        (n, v) = (v, n.checked_sub(q.checked_mul(v)?)?);
    }
    Some((a, m, n))
}

// Intersect the integer solutions origin + span(basis) with one equation
// at a time. Each independent row consumes exactly one basis vector. The
// two-column changes below have determinant one, so no fractions are rounded.
fn lattice(rows: &[(Vector, i128)], k: usize) -> Option<(Vector, Vec<Vector>)> {
    let mut origin = vec![0; k];
    let mut basis: Vec<Vector> = (0..k)
        .map(|i| {
            let mut v = vec![0; k];
            v[i] = 1;
            v
        })
        .collect();
    for (x, y) in rows {
        let residual = y.checked_sub(dot(x, &origin)?)?;
        let mut g = 0;
        let mut pivot = 0;
        for (i, col) in basis.iter().enumerate() {
            g = dot(x, col)?;
            if g != 0 {
                pivot = i;
                break;
            }
        }
        if g == 0 {
            if residual != 0 {
                return None;
            }
            continue;
        }
        let mut along = basis.swap_remove(pivot);
        // Full rank leaves no freedom to distinguish two rules.
        if basis.is_empty() {
            return None;
        }
        for col in &mut basis {
            let c = dot(x, col)?;
            if c == 0 {
                continue;
            }
            let (d, m, n) = bezout(g, c)?;
            let next = combine(&along, m, col, n)?;
            *col = combine(
                &along,
                c.checked_div(d)?.checked_neg()?,
                col,
                g.checked_div(d)?,
            )?;
            along = next;
            g = d;
        }
        if residual.checked_rem(g)? != 0 {
            return None;
        }
        origin = combine(&origin, 1, &along, residual.checked_div(g)?)?;
        // Keep the representative small before the next row. Subtraction
        // of an integer multiple of a free direction preserves every equation.
        if basis.len() > 1 {
            for col in &basis {
                let step = dot(&origin, col)?.checked_div(dot(col, col)?)?;
                origin = combine(&origin, 1, col, step.checked_neg()?)?;
            }
        }
    }
    Some((origin, basis))
}

// Intersect one integer line with the coefficient box exactly. At most k
// admissible steps can have a zero coefficient, so k+2 trials suffice.
fn witnesses(origin: &[i128], direction: &[i128]) -> Option<(Vector, Vector)> {
    let (mut low, mut high) = (i128::MIN, i128::MAX);
    for (&u, &v) in origin.iter().zip(direction) {
        if v == 0 {
            if u == 0 || u.checked_abs()? > LIMIT {
                return None;
            }
            continue;
        }
        let start = u.checked_mul(v.signum())?;
        let step = v.checked_abs()?;
        low = low.max(
            start
                .checked_add(LIMIT)?
                .checked_div_euclid(step)?
                .checked_neg()?,
        );
        high = high.min(LIMIT.checked_sub(start)?.checked_div_euclid(step)?);
    }
    if low >= high {
        return None;
    }
    let mut first = None;
    for i in 0..origin.len() + 2 {
        let step = low.checked_add(i as i128)?;
        if step > high {
            break;
        }
        let w = combine(origin, 1, direction, step)?;
        if w.iter().any(|x| *x == 0 || !(-LIMIT..=LIMIT).contains(x)) {
            continue;
        }
        if let Some(a) = first {
            return Some((a, w));
        }
        first = Some(w);
    }
    None
}

#[cfg(test)]
fn distinguish(rows: &[(Vector, i128)], k: usize, n: usize) -> Option<(usize, Vec<i64>)> {
    let primary = rows.iter().map(|(x, _)| x.clone()).collect();
    let mut q = design::plan(rows, &primary, k, n)?;
    (q.rank < k).then(|| (q.rank, q.points.remove(0)))
}

pub(crate) fn question(input: &Input, failed_line: usize) -> Option<Question> {
    let q = replay_question(input, failed_line)?;
    q.fits(&input.test).then_some(q)
}

impl Question {
    // Reserve the longest allowed integer for every row. Do not narrow the
    // answer range based on the remaining bytes or estimate the answer.
    fn fits(&self, test: &str) -> bool {
        let eol = if test.contains("\r\n") { "\r\n" } else { "\n" };
        let mut size = test.len() + if test.ends_with('\n') { 0 } else { eol.len() };
        for row in std::iter::once(&self.args).chain(&self.more) {
            let args = row
                .iter()
                .map(i64::to_string)
                .collect::<Vec<_>>()
                .join(", ");
            size += format!(
                "{}({}({args}), -9007199254740991){eol}",
                self.assertion, self.callee
            )
            .len();
        }
        size <= 16 * 1024
    }
}

// Keep pre-existing single-question receipts readable at the byte limit.
pub(crate) fn replay_question(input: &Input, failed_line: usize) -> Option<Question> {
    if input.replacement.is_some() || failed_line == 0 {
        return None;
    }
    input.validate().ok()?;
    let evidence = Evidence::from_test(
        &input.test,
        &input.target,
        &input.test_name,
        Some(failed_line),
    )?;
    let function = evidence.name;
    let body = Return::find(&input.source, &function)?;
    let terms = Terms::parse(body.expr, &body.names)?;
    crate::contradiction::fixed_module(input, body.declaration)?;
    let n = body.names.len();
    let unknowns = terms.weights.len();
    let current: Vector = terms.weights.into_iter().map(i128::from).collect();
    let mut points = std::collections::BTreeMap::new();
    let mut focus = None;
    let mut primary_rows = std::collections::BTreeSet::new();
    for (name, text) in std::iter::once((&input.test_name, &input.test))
        .chain(input.regression.iter().map(|d| (&d.name, &d.text)))
    {
        let primary = name == &input.test_name;
        for (obs, assertion, callee) in examples::question_examples(input, text, name, &function)? {
            if obs.function != function {
                continue;
            }
            if obs.args.len() != n {
                return None;
            }
            let mut x: Vector = obs.args.into_iter().map(i128::from).collect();
            if x.iter().any(|v| !(-LIMIT..=LIMIT).contains(v)) {
                return None;
            }
            if unknowns > n {
                x.push(1);
            }
            let y = i128::from(obs.expected);
            let matches = dot(&x, &current)? == y;
            if primary && (obs.line..=obs.end_line).contains(&failed_line) {
                if matches || focus.is_some() {
                    return None;
                }
                focus = Some((obs.line, assertion, callee));
            } else if (!primary || obs.end_line < failed_line) && !matches {
                return None;
            }
            if primary {
                primary_rows.insert(x.clone());
            }
            if points.insert(x, y).is_some_and(|prior| prior != y) {
                return None;
            }
        }
    }
    let (primary_line, assertion, callee) = focus?;
    let examples = points.len();
    let mut plan = design::plan(
        &points.into_iter().collect::<Vec<_>>(),
        &primary_rows,
        unknowns,
        n,
    )?;
    let args = plan.points.remove(0);
    let rank = plan.rank;
    let mut q = Question {
        function,
        args,
        parameters: body.names.into_iter().map(str::to_owned).collect(),
        rank,
        unknowns,
        examples,
        primary_line,
        assertion,
        callee,
        more: plan.points,
        validation: (plan.validation != 0).then_some(plan.validation),
    };
    if !q.more.is_empty() && rank < unknowns && !q.fits(&input.test) {
        q.more.clear();
        q.validation = None;
    }
    Some(q)
}

#[cfg(test)]
#[path = "question_panel.rs"]
mod panel;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SOURCE:&str="export function postage(boxes: number, letters: number) {\n  return boxes * 8 + letters * 2\n}\n";
    const IMPORTS: &str =
        "import assert from 'node:assert/strict'\nimport {postage as price} from './post.ts'\n";
    const EXAMPLES:&str="assert.equal(price(0,0),0)\nassert.equal(price(1,1),13)\nassert.equal(price(2,2),26)\nassert.equal(price(3,3),39)\n";

    fn fixture(source: &str, tests: &str, guard: Option<&str>) -> Input {
        let mut input = json!({"target":"post.ts","source":source,"test_name":"post.test.ts",
            "test": format!("{IMPORTS}{tests}")});
        if let Some(extra) = guard {
            input["tree"] = json!(true);
            input["regression"] = json!({"name":"retained.ts","text":format!("{IMPORTS}{extra}")});
        }
        serde_json::from_value(input).unwrap()
    }

    #[test]
    fn postage_question_carries_only_the_request_and_its_evidence() {
        let input = fixture(SOURCE, EXAMPLES, None);
        let value = serde_json::to_value(question(&input, 4).unwrap()).unwrap();
        assert_eq!(
            value,
            json!({
                "function":"postage","callee":"price","assertion":"assert.equal",
                "parameters":["boxes","letters"],"args":[1,0],"rank":1,"unknowns":2,
                "examples":4,"primary_line":4
            })
        );
        for line in [0, 1, 3, 5, 7] {
            assert!(question(&input, line).is_none());
        }
    }

    #[test]
    fn affine_rule_combines_guard_and_primary_and_preserves_the_failed_alias() {
        let mut input = fixture(
            "export const postage = (x,y,z) => x * 2 + y * 3 + z * 4 + 5",
            "assert.equal(price(0,0,0),5)\nassert.equal(\n price(0,1,1),14)\n",
            Some("assert.equal(price(1,0,0),7)\nassert.equal(price(0,0,0),5)"),
        );
        input.test = input
            .test
            .replace("assert from", "{strictEqual as eq} from")
            .replace("assert.equal", "eq");
        let q = question(&input, 5).unwrap();
        assert_eq!(
            (q.rank, q.unknowns, q.examples, q.primary_line),
            (3, 4, 3, 4)
        );
        assert_eq!(q.parameters, ["x", "y", "z"]);
        assert_eq!(q.assertion, "eq");
        assert_eq!(q.callee, "price");
        assert_eq!(q.args, [0, 1, 0]);
    }

    #[test]
    fn regression_can_complete_or_invalidate_the_constraints() {
        for guard in [
            "assert.equal(price(1,0),8)",  // resolves the unused direction
            "assert.equal(price(1,1),10)", // contradictory expectation
            "assert.equal(price(4,4),40)", // incompatible with other rows
            "assert.equal(price(1,0),9)",  // fails on the original
            "assert.equal(price(1,0),measure())",
        ] {
            assert!(
                question(&fixture(SOURCE, EXAMPLES, Some(guard)), 4).is_none(),
                "{guard}"
            );
        }
        let mut opaque = fixture(SOURCE, EXAMPLES, Some("assert.equal(price(1,0),base)"));
        opaque.dependencies = vec![crate::input::Dependency {
            name: "base.ts".into(),
            text: "export const base = 8".into(),
        }];
        opaque
            .regression
            .as_mut()
            .unwrap()
            .text
            .insert_str(0, "import {base} from './base.ts'\n");
        assert!(question(&opaque, 4).is_none());
    }

    #[test]
    fn no_question_for_unsafe_modules_loose_checks_or_full_rank() {
        let mut loose = fixture(SOURCE, EXAMPLES, None);
        loose.test = loose.test.replace("node:assert/strict", "node:assert");
        assert!(question(&loose, 4).is_none());
        for source in [
            format!("{SOURCE}\npostage = (x,y) => x + y"),
            SOURCE.replace("boxes * 8 + letters * 2", "boxes * letters"),
            SOURCE.replace("boxes * 8", "boxes * 11"), // already meets the samples
        ] {
            assert!(question(&fixture(&source, EXAMPLES, None), 4).is_none());
        }
        let enough = format!("{EXAMPLES}assert.equal(price(1,0),11)");
        assert!(question(&fixture(SOURCE, &enough, None), 4).is_none());
    }

    #[test]
    fn exact_integer_limits_exclude_zero_fractional_and_unique_solutions() {
        for (x, y) in [
            ([1, 0], 0),         // first weight must vanish
            ([2, 4], 5),         // gcd cannot divide the result
            ([1, 1], 2_000_000), // only the upper corner
            ([1, -1], -2_000_000),
            ([1, 1], 2_000_001),
        ] {
            assert!(distinguish(&[(x.to_vec(), y)], 2, 2).is_none());
        }
        for (x, y) in [([1, 1], 1_999_999), ([-2, 3], 7), ([999_999, 1_000_000], 1)] {
            assert!(distinguish(&[(x.to_vec(), y)], 2, 2).is_some());
        }
        assert!(distinguish(&[(vec![2, 3], 7), (vec![4, 6], 15)], 2, 2).is_none());
    }

    #[test]
    fn prefers_an_in_range_axis_and_can_separate_multiple_free_parameters() {
        let rows = vec![(vec![2, 2], 6), (vec![4, 4], 12)];
        assert_eq!(distinguish(&rows, 2, 2), Some((1, vec![3, 2])));
        let rows = vec![(vec![1, 0, 0], 9), (vec![2, 0, 0], 18)];
        assert_eq!(distinguish(&rows, 3, 3), Some((1, vec![0, 1, 0])));
        // The unused third argument is a valid free direction, but there
        // is also an informative question within all three observed ranges.
        let rows = vec![(vec![1, 1, 0], 13), (vec![2, 2, 0], 26)];
        assert_eq!(distinguish(&rows, 3, 3), Some((1, vec![2, 1, 0])));
    }
}
