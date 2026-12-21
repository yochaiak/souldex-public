//! Derive a candidate for one exported function, using only literal
//! public assertions for the call that actually failed. No JS runs on the host.
//! The original implementation restricts the hypothesis family. A fit is a
//! proposal only: every candidate still needs the complete isolated test.
use crate::{examples, patch::Proposal};
use std::collections::BTreeMap;

mod clamp;
mod inconsistency;
mod question;
pub(super) mod text;
pub(super) mod words;
pub(crate) use inconsistency::{
    cross_conflict, inconsistency, inconsistency_with_sites, ExpectationSites, Inconsistency,
};
pub(crate) use question::{question, replay_question};

/// Historical conflict_v1 replay only. This version required a fitted proposal.
pub(super) fn incompatible(
    input: &crate::Input,
    failed_line: usize,
) -> Option<crate::contradiction::Conflict> {
    if !input.tree || input.regression.is_none() || input.replacement.is_some() {
        return None;
    }
    let pair = crate::contradiction::detect(input, failed_line)?;
    let evidence = Evidence::from_test(
        &input.test,
        &input.target,
        &input.test_name,
        Some(failed_line),
    )?;
    if evidence.name != pair.function
        || evidence.failed != pair.args
        || evidence.points.get(&pair.args) != Some(&pair.primary_expected)
    {
        return None;
    }
    let body = Return::find(&input.source, &pair.function)?;
    if body.names.len() != pair.args.len() {
        return None;
    }
    let mut operands = pair.args.clone();
    let terms = Terms::parse(body.expr, &body.names)?;
    crate::contradiction::fixed_module(input, body.declaration)?;
    if terms.weights.len() > operands.len() {
        operands.push(1);
    }
    // Both coefficients and arguments have magnitude at most 10^6.
    let prior = terms
        .weights
        .iter()
        .zip(operands)
        .map(|(w, x)| w * x)
        .sum::<i64>();
    if prior != pair.regression_expected {
        return None;
    }
    evidence.propose(&input.source)?;
    Some(pair)
}

pub(crate) struct Evidence {
    pub name: String,
    pub failed: Vec<i64>,
    pub points: BTreeMap<Vec<i64>, i64>,
}

impl Evidence {
    #[cfg(test)]
    pub fn read(test: &str, target: &str, line: Option<usize>) -> Option<Self> {
        Self::from_test(test, target, "example.test.ts", line)
    }
    pub fn from_test(
        test: &str,
        target: &str,
        test_name: &str,
        line: Option<usize>,
    ) -> Option<Self> {
        let line = line?;
        let observations = examples::extract_from(test, target, test_name)?;
        let mut failing = observations
            .iter()
            .filter(|x| (x.line..=x.end_line).contains(&line));
        let focus = failing.next()?;
        if failing.next().is_some() {
            return None;
        }
        let mut points = BTreeMap::new();
        for o in observations.iter().filter(|x| x.function == focus.function) {
            if o.args.len() != focus.args.len()
                || o.args.iter().any(|x| x.unsigned_abs() > 1_000_000)
                || o.expected.unsigned_abs() > 9_007_199_254_740_991
                || points
                    .insert(o.args.clone(), o.expected)
                    .is_some_and(|v| v != o.expected)
            {
                return None;
            }
        }
        Some(Self {
            name: focus.function.clone(),
            failed: focus.args.clone(),
            points,
        })
    }

    pub fn propose(&self, source: &str) -> Option<Proposal> {
        if self.points.len() < 3
            || source.contains(['`', '\u{2028}', '\u{2029}'])
            || source.contains("/*")
            || source.contains("*/")
            || source.lines().any(|s| s.ends_with('\\'))
        {
            return None;
        }
        let body = Return::find(source, &self.name)?;
        if body.names.len() != self.failed.len() {
            return None;
        }
        let (expr, why) = if body.expr.starts_with("Math.") {
            self.rounding(&body)?
        } else {
            self.linear(&body)?
        };
        Some(body.replace(
            &expr,
            format!(
                "{why} Matched {} distinct public inputs for {}.",
                self.points.len(),
                self.name
            ),
        ))
    }

    // Only nonnegative counts with positive capacities. On this domain floor
    // and trunc coincide. Require a unique answer across floor, ceil and round.
    fn rounding(&self, b: &Return<'_>) -> Option<(String, String)> {
        let (op, args) = b.expr.strip_prefix("Math.")?.split_once('(')?;
        let (a, d) = args.strip_suffix(')')?.split_once('/')?;
        if b.names != [a.trim(), d.trim()] || self.points.keys().any(|p| p[0] < 0 || p[1] <= 0) {
            return None;
        }
        let methods = ["floor", "ceil", "round"];
        let original = methods.iter().position(|&m| m == op)?;
        let eval = |p: &[i64], i: usize| {
            let (n, d) = (p[0], p[1]);
            [n / d, (n + d - 1) / d, (2 * n + d) / (2 * d)][i]
        };
        if eval(&self.failed, original) == self.points[&self.failed] {
            return None;
        }
        let mut choices = (0..3).filter(|&i| self.points.iter().all(|(p, y)| eval(p, i) == *y));
        let best = methods[choices.next()?];
        if choices.next().is_some() {
            return None;
        }
        Some((
            b.expr.replacen(op, best, 1),
            format!("Only Math.{best} matches among floor, ceil and round for these counts."),
        ))
    }

    fn linear(&self, b: &Return<'_>) -> Option<(String, String)> {
        let form = Terms::parse(b.expr, &b.names)?;
        let k = form.weights.len();
        if self.points.len() <= k {
            return None;
        }
        let features = |p: &[i64]| {
            let mut x = p.to_vec();
            if k > p.len() {
                x.push(1)
            }
            x
        };
        let failed = features(&self.failed);
        let current: i64 = form.weights.iter().zip(failed).map(|(w, x)| w * x).sum();
        if current == self.points[&self.failed] {
            return None;
        }
        let mut rows = Vec::with_capacity(self.points.len());
        for (p, y) in &self.points {
            let mut row = features(p);
            row.push(*y);
            rows.push(row);
        }
        let weights = solve(&rows, k)?;
        // Do not silently remove a parameter or an existing offset. A
        // constant function can satisfy an uninformative set of examples.
        if weights.contains(&0) {
            return None;
        }
        Some((
            form.render(&weights, &b.names),
            format!(
                "Solved {k} independent integer coefficients and checked {} additional inputs.",
                rows.len() - k
            ),
        ))
    }
}

// At most three parameters and one existing offset. Fraction-free elimination
// keeps integer evidence exact. A missing pivot, overflow, fractional scale,
// or inconsistent extra example always vetoes the proposal.
fn solve(rows: &[Vec<i64>], k: usize) -> Option<Vec<i64>> {
    let mut a: Vec<Vec<i128>> = rows
        .iter()
        .map(|row| row.iter().map(|&x| i128::from(x)).collect())
        .collect();
    let mut last = 1i128;
    for i in 0..k {
        let pivot = (i..a.len()).find(|&r| a[r][i] != 0)?;
        a.swap(i, pivot);
        // The last pivot determines the last coefficient. Eliminating the
        // extra rows again can overflow even for a consistent system.
        if i + 1 == k {
            break;
        }
        let (top, rest) = a.split_at_mut(i + 1);
        let p = &top[i];
        for row in rest {
            for j in i + 1..=k {
                let value = row[j]
                    .checked_mul(p[i])?
                    .checked_sub(row[i].checked_mul(p[j])?)?;
                if value.checked_rem(last)? != 0 {
                    return None;
                }
                row[j] = value.checked_div(last)?;
            }
            row[i] = 0;
        }
        last = p[i];
    }
    let mut w = vec![0i64; k];
    for i in (0..k).rev() {
        let mut remaining = a[i][k];
        for (j, &coefficient) in w.iter().enumerate().skip(i + 1) {
            remaining = remaining.checked_sub(a[i][j].checked_mul(i128::from(coefficient))?)?;
        }
        if remaining.checked_rem(a[i][i])? != 0 {
            return None;
        }
        w[i] = i64::try_from(remaining.checked_div(a[i][i])?).ok()?;
        if w[i].unsigned_abs() > 1_000_000 {
            return None;
        }
    }
    // Check all original equations directly. The operand bounds restrict
    // every JS product and partial sum to an exactly representable integer.
    rows.iter()
        .all(|row| row.iter().zip(&w).map(|(x, c)| x * c).sum::<i64>() == row[k])
        .then_some(w)
}

struct Terms {
    weights: Vec<i64>,
    // Retain the order of source terms, even when the parameters differ.
    order: Vec<usize>,
}

/// A single canonical signed decimal token. The round trip excludes -0,
/// plus signs and leading zeroes. Callers own the whitespace grammar.
pub(super) fn integer(s: &str) -> Option<i64> {
    let n = s.parse::<i64>().ok()?;
    (n.unsigned_abs() <= 1_000_000 && n.to_string() == s).then_some(n)
}

fn positive(s: &str) -> Option<i64> {
    integer(s).filter(|&n| n > 0)
}

impl Terms {
    fn parse(mut expr: &str, names: &[&str]) -> Option<Self> {
        let mut weights = vec![0; names.len()];
        let mut order = vec![];
        while !expr.is_empty() {
            let sign = match expr.as_bytes()[0] {
                b'-' => {
                    expr = &expr[1..];
                    -1
                }
                b'+' if !order.is_empty() => {
                    expr = &expr[1..];
                    1
                }
                _ if order.is_empty() => 1,
                _ => return None,
            };
            let end = expr.find(['+', '-']).unwrap_or(expr.len());
            let term = expr[..end].trim();
            expr = &expr[end..];
            let param = |name: &str| names.iter().position(|p| *p == name.trim());
            let (i, scale) = if let Some((l, r)) = term.split_once('*') {
                if let Some(i) = param(l) {
                    (i, positive(r.trim())?)
                } else {
                    (param(r)?, positive(l.trim())?)
                }
            } else if let Some(i) = param(term) {
                (i, 1)
            } else {
                if weights.len() != names.len() {
                    return None;
                }
                weights.push(0);
                (names.len(), positive(term)?)
            };
            if weights[i] != 0 {
                return None;
            }
            weights[i] = sign * scale;
            order.push(i);
        }
        if order.len() != weights.len() {
            return None;
        }
        Some(Self { weights, order })
    }

    fn render(&self, weights: &[i64], names: &[&str]) -> String {
        let mut out = String::new();
        for &i in &self.order {
            let w = weights[i];
            if !out.is_empty() {
                out.push_str(if w < 0 { " - " } else { " + " })
            } else if w < 0 {
                // Unary minus on zero produces -0, which fails strictEqual
                // against a supplied 0. Integer subtraction keeps positive zero.
                out.push_str(if i < names.len() { "0 - " } else { "-" })
            }
            if let Some(name) = names.get(i) {
                out.push_str(name);
                if w.abs() != 1 {
                    out.push_str(&format!(" * {}", w.abs()))
                }
            } else {
                out.push_str(&w.abs().to_string())
            }
        }
        out
    }
}

struct Return<'a> {
    // Zero-based source lines including the opening and closing delimiters.
    declaration: std::ops::RangeInclusive<usize>,
    names: Vec<&'a str>,
    original: &'a str,
    line: usize,
    offset: usize,
    expr: &'a str,
}
impl<'a> Return<'a> {
    fn replace(&self, expr: &str, diagnosis: String) -> Proposal {
        let mut replacement = self.original.to_owned();
        replacement.replace_range(self.offset..self.offset + self.expr.len(), expr);
        Proposal {
            label: "repair".into(),
            search: format!("@L{}", self.line),
            diagnosis,
            replacement,
        }
    }

    fn find(source: &'a str, function: &str) -> Option<Self> {
        Self::typed(source, function, "number")
    }

    fn typed(source: &'a str, function: &str, kind: &str) -> Option<Self> {
        let mut found = None;
        let mut lines = source.lines().enumerate();
        while let Some((mut n, mut line)) = lines.next() {
            let text = line.trim();
            let (arrow, signature) = if let Some(header) = text.strip_prefix("export function ") {
                (false, header)
            } else if let Some(header) = text.strip_prefix("export const ") {
                (true, header)
            } else {
                continue;
            };
            let Some((head, rest)) = signature.split_once('(') else {
                continue;
            };
            let name = if arrow {
                head.trim().strip_suffix('=').unwrap_or("").trim()
            } else {
                head.trim()
            };
            if name != function {
                continue;
            }
            if found.is_some() {
                return None;
            }
            let (args, after) = rest.split_once(')')?;
            let mut names = vec![];
            for parameter in args.split(',') {
                let alias = match parameter.split_once(':') {
                    Some((arg, ty)) if ty.trim() == kind => arg.trim(),
                    None => parameter.trim(),
                    _ => return None,
                };
                if names.len() >= 3
                    || alias.is_empty()
                    || alias.len() > 128
                    || alias.starts_with(|c: char| c.is_ascii_digit())
                    || !alias
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_$".contains(&c))
                    || names.contains(&alias)
                {
                    return None;
                }
                names.push(alias)
            }
            let after = after.trim();
            let after = if let Some(ty) = after.strip_prefix(':') {
                ty.trim_start().strip_prefix(kind)?.trim_start()
            } else {
                after
            };
            let content = if arrow {
                after.strip_prefix("=>")?.trim()
            } else {
                after
            };
            let mut zero_guard = false;
            let start = n;
            let mut end = n;
            let body = if let Some(block) = content.strip_prefix('{') {
                let block = block.trim();
                let statement = if block.is_empty() {
                    (n, line) = lines.next()?;
                    let guard = format!("if ({} === 0) return 0", names.first()?);
                    if kind == "number" && line.trim().trim_end_matches(';') == guard {
                        (n, line) = lines.next()?;
                        zero_guard = true;
                    }
                    let (last, close) = lines.next()?;
                    end = last;
                    if !matches!(close.trim(), "}" | "};") {
                        return None;
                    }
                    line.trim()
                } else {
                    block.trim_end_matches(';').strip_suffix('}')?.trim()
                };
                statement.strip_prefix("return ")?
            } else if arrow {
                content
            } else {
                return None;
            };
            let expr = body.trim_end_matches(';').trim();
            if expr.is_empty() || (zero_guard && !expr.starts_with("Math.")) {
                return None;
            }
            let offset = line.rfind(expr)?;
            found = Some(Self {
                declaration: start..=end,
                names,
                original: line,
                line: n + 1,
                offset,
                expr,
            });
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{arithmetic, boundary};
    #[test]
    fn previously_unsupported_examples_require_new_evidence() {
        for (target, source, test, line, expected) in [
            (
                "duration.ts",
                include_str!("../../../examples/repair/duration.ts"),
                include_str!("../../../examples/repair/duration.test.ts"),
                5,
                "  return minutes * 60 + seconds",
            ),
            (
                "timecode.ts",
                include_str!("../../../examples/repair/timecode.ts"),
                include_str!("../../../examples/repair/timecode.test.ts"),
                6,
                "  return hours * 3600 + minutes * 60 + seconds",
            ),
            (
                "packing.ts",
                include_str!("../../../examples/repair/cartons/updated/packing.ts"),
                include_str!("../../../examples/repair/cartons/updated/packing.test.ts"),
                8,
                "  return Math.ceil(items / perBox)",
            ),
        ] {
            assert!(boundary::propose(source, "", test).is_none());
            let e = Evidence::read(test, target, Some(line)).unwrap();
            assert!(arithmetic::propose(source, &e).is_none());
            assert_eq!(e.propose(source).unwrap().replacement, expected);
            assert!(Evidence::read(test, target, None).is_none());
        }
    }

    fn evidence(samples: &[(i64, i64, i64)]) -> Evidence {
        Evidence {
            name: "cost".into(),
            failed: vec![samples[0].0, samples[0].1],
            points: samples.iter().map(|&(x, y, z)| (vec![x, y], z)).collect(),
        }
    }

    #[test]
    fn preserves_layout_and_handles_signed_coefficients_and_swaps() {
        let obs = evidence(&[(2, 1, 4), (0, 3, 10), (1, 0, 3), (-3, 5, 17)]);
        let src = "// חיוב\nexport const cost = (x: number, y: number): number => 8 + y - x;";
        let p = obs.propose(src).unwrap();
        assert_eq!(p.search, "@L2");
        assert_eq!(
            p.replacement,
            "export const cost = (x: number, y: number): number => 4 + y * 2 - x;"
        );
        assert!(obs.propose(&p.replacement).is_none());
        let src = "export function cost(x,y) { return 8 + 5*y-x; }";
        assert_eq!(
            obs.propose(src).unwrap().replacement,
            "export function cost(x,y) { return 4 + y * 2 - x; }"
        );
    }

    #[test]
    fn negative_first_coefficient_preserves_positive_zero() {
        let test="import assert from 'node:assert/strict'\nimport {neg} from './delta.ts'\nassert.equal(neg(0),0)\nassert.equal(neg(2),-2)\nassert.equal(neg(4),-4)";
        let e = Evidence::read(test, "delta.ts", Some(4)).unwrap();
        let p = e.propose("export const neg = (x:number) => x * 2").unwrap();
        assert_eq!(p.replacement, "export const neg = (x:number) => 0 - x");
    }

    #[test]
    fn declines_rank_deficiency_overfitting_or_untrusted_expressions() {
        let src = "export const cost = (x, y) => x + y";
        for points in [
            &[(3, 1, 10), (1, 0, 3)][..],          // exactly determined, no check
            &[(1, 1, 3), (2, 2, 6), (-1, -1, -3)], // dependent
            &[(1, 0, 3), (2, 1, 7), (0, 1, 9)],    // inconsistent
            &[(2, 0, 3), (0, 1, 1), (4, 1, 7)],    // non-integral
            &[(1, 0, 7), (2, 1, 14), (0, 1, 0)],   // discards y
            &[(1, 0, 1_000_001), (0, 1, 1), (1, 1, 1_000_002)],
        ] {
            assert!(evidence(points).propose(src).is_none());
        }
        let e = evidence(&[(1, 1, 4), (2, 1, 7), (-1, 1, -2)]);
        for expr in [
            "x * y",
            "x + y + y",
            "x + y + callback()",
            "other * x + y",
            "x-y // note",
            "x*y+1",
            "x + 1",
            "x + y /*ignored*/",
            "x+y+00",
            "x+y++",
            "x+y; run()",
        ] {
            assert!(e.propose(&src.replace("x + y", expr)).is_none(), "{expr}");
        }
        assert!(e.propose(&format!("{src}\n{src}")).is_none());
    }

    #[test]
    fn ambiguous_rounding_and_invalid_denominators_are_declined() {
        let src = "export const cost = (x,y) => Math.floor(x / y)";
        for points in [
            [(3, 4, 1), (4, 4, 1), (8, 4, 2)],
            [(3, 4, 1), (4, 0, 1), (1, 4, 1)],
            [(3, 4, 1), (-1, 4, 0), (1, 4, 1)],
        ] {
            assert!(evidence(&points).propose(src).is_none());
        }
        assert!(evidence(&[(1, 4, 1), (4, 4, 1), (8, 4, 2)])
            .propose(src)
            .is_some());
    }

    #[test]
    fn large_redundant_rows_do_not_overflow_the_last_pivot() {
        let m = 1_000_000;
        let rows = vec![
            vec![0, 0, m, 1000 * m],
            vec![0, m, 0, m],
            vec![m, 0, 0, m],
            vec![m, 0, m, 1001 * m],
        ];
        assert_eq!(solve(&rows, 3), Some(vec![1, 1, 1000]));
    }

    #[test]
    fn rank_and_uniqueness_survive_reordered_synthetic_equations() {
        let mut n = 0;
        for a in -5..=5 {
            for b in -4..=4 {
                for c in [-7, 4] {
                    let mut rows = vec![
                        vec![0, 0, 1, c],
                        vec![0, 2, 1, 2 * b + c],
                        vec![3, 0, 1, 3 * a + c],
                        vec![-8, 3, 1, -8 * a + 3 * b + c],
                        vec![10, -2, 1, 10 * a - 2 * b + c],
                    ];
                    for _ in 0..rows.len() {
                        rows.rotate_left(1);
                        assert_eq!(solve(&rows, 3), Some(vec![a, b, c]));
                        let mut wrong = rows.clone();
                        wrong[4][3] += 1;
                        assert!(solve(&wrong, 3).is_none());
                        n += 1;
                    }
                }
            }
        }
        assert_eq!(n, 990);
    }
}
