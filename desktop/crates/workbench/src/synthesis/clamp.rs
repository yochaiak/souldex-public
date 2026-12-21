//! A strict integer witness x < y forces the lower bound to y in a clamp.
//! Likewise x > y forces the upper bound. Two distinct interior identities
//! check the middle independently. The guest must still verify the edit.
use super::{Evidence, Proposal, Return};
use crate::{declaration, examples, Input};

#[derive(Clone, Copy)]
enum Bound {
    Min(i64),
    Max(i64),
}

impl Bound {
    // One operand must be a canonical signed decimal integer. Looking at
    // the first and last commas works for either nesting order. The other
    // operand must subsequently parse in full, never as an arbitrary suffix.
    fn parse(expr: &str) -> Option<(Self, &str)> {
        let literal = |text: &str| super::integer(text.trim());
        let (op, args) = expr.strip_prefix("Math.")?.split_once('(')?;
        let args = args.strip_suffix(')')?;
        let (first, rest) = args.split_once(',')?;
        let (n, other) = if let Some(n) = literal(first) {
            (n, rest)
        } else {
            let (rest, last) = args.rsplit_once(',')?;
            (literal(last)?, rest)
        };
        let bound = match op.trim_end() {
            "min" => Self::Min(n),
            "max" => Self::Max(n),
            _ => return None,
        };
        Some((bound, other.trim()))
    }

    fn apply(self, x: i64) -> i64 {
        match self {
            Self::Min(n) => x.min(n),
            Self::Max(n) => x.max(n),
        }
    }
}

impl Evidence {
    fn clamp_calls(
        &self,
        input: &Input,
        test: &str,
        test_name: &str,
    ) -> Option<impl Iterator<Item = examples::Observation>> {
        // A peer invoked by a test could replace Math.min/max before the
        // focused assertion. Check imports too, since the shared extractor
        // can omit peer calls with no numeric arguments.
        for import in examples::leading_imports(test, test_name, false)? {
            if import.module != "node:assert"
                && (import.module != input.target
                    || import.names.iter().any(|(export, _)| *export != self.name))
            {
                return None;
            }
        }
        let rows = examples::question_examples(input, test, test_name, &self.name)?;
        Some(rows.into_iter().map(|(row, _, _)| row))
    }

    fn clamp_bounds(&self) -> Option<(i64, i64)> {
        let (first, &low) = self.points.first_key_value()?;
        let (last, &high) = self.points.last_key_value()?;
        if low >= high || *first.first()? >= low || *last.first()? <= high {
            return None;
        }
        let mut interior = 0;
        for (args, &expected) in &self.points {
            let &[x] = args.as_slice() else { return None };
            if x.unsigned_abs() > 1_000_000 || x.clamp(low, high) != expected {
                return None;
            }
            interior += usize::from(low < x && x < high);
        }
        (interior >= 2).then_some((low, high))
    }

    pub(crate) fn propose_clamp(
        &self,
        input: &Input,
        source: &str,
        line: usize,
    ) -> Option<Proposal> {
        if self.failed.len() != 1
            || self.points.len() < 4
            || input.replacement.is_some()
            || !source.contains("Math.")
            || !input.dependencies.is_empty()
        {
            return None;
        }
        // A fallback excerpt might omit a shadowing declaration. Bind the
        // entire original module before permitting a built-in operation.
        input.validate().ok()?;
        if declaration::select(&input.source, &self.name)?.replace("\r\n", "\n") != source {
            return None;
        }
        let body = Return::find(source, &self.name)?;
        let &[name] = body.names.as_slice() else {
            return None;
        };
        // Require the single return to cover the entire selected export.
        // A declaration inside a block comment is never the live function.
        let lines = source.lines().count();
        if name == "Math" || !matches!(lines, 1 | 3) || body.declaration != (0..=lines - 1) {
            return None;
        }
        let (outer, rest) = Bound::parse(body.expr)?;
        let inner = if rest == name {
            None
        } else {
            let (inner, leaf) = Bound::parse(rest)?;
            if leaf != name
                || !matches!(
                    (outer, inner),
                    (Bound::Min(_), Bound::Max(_)) | (Bound::Max(_), Bound::Min(_))
                )
            {
                return None;
            }
            Some(inner)
        };
        // Preserve the actual order even for reversed or crossed bounds.
        let prior = |x| outer.apply(inner.map_or(x, |op| op.apply(x)));
        let (low, high) = self.clamp_bounds()?;
        // Strict equality distinguishes the two zeros. For min/max with
        // integer literals (never -0), the sign bit at -0 equals the sign
        // at -1. Preserve it whenever the old and new result are both zero.
        if prior(0) == 0 && (low..=high).contains(&0) && (prior(-1) < 0) != (low < 0) {
            return None;
        }
        // General proposal extraction also supports loose equality hints.
        // Re-read strict calls, and verify the first actual failure location.
        let mut count = 0;
        let mut failed = false;
        for row in self.clamp_calls(input, &input.test, &input.test_name)? {
            let &[x] = row.args.as_slice() else {
                return None;
            };
            if self.points.get(&row.args) != Some(&row.expected) {
                return None;
            }
            count += 1;
            if !failed && prior(x) != row.expected {
                if row.args != self.failed || !(row.line..=row.end_line).contains(&line) {
                    return None;
                }
                failed = true;
            }
        }
        if !failed || count != self.points.len() {
            return None;
        }
        if let Some(guard) = &input.regression {
            for row in self.clamp_calls(input, &guard.text, &guard.name)? {
                let &[x] = row.args.as_slice() else {
                    return None;
                };
                if prior(x) != row.expected || x.clamp(low, high) != row.expected {
                    return None;
                }
            }
        }
        let expr = match outer {
            Bound::Max(_) => format!("Math.max({low}, Math.min({high}, {name}))"),
            Bound::Min(_) => format!("Math.min({high}, Math.max({low}, {name}))"),
        };
        let reason = format!(
            "The examples fix the bounds at {low} and {high}. All {count} inputs fit, including two distinct interior values."
        );
        Some(body.replace(&expr, reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HEADER: &str =
        "import a from 'node:assert/strict'\nimport {limit as f} from './range.ts'\n";
    const POINTS: &[(i64, i64)] = &[
        (-9, 0),
        (-1, 0),
        (0, 0),
        (20, 20),
        (70, 70),
        (100, 100),
        (101, 100),
        (140, 100),
    ];

    fn fixture(expr: &str, points: &[(i64, i64)]) -> Input {
        let mut test = HEADER.to_owned();
        for (x, y) in points {
            test.push_str(&format!("a.equal(f({x}), {y})\n"));
        }
        serde_json::from_value(json!({
            "target":"range.ts","test_name":"range.test.ts","test":test,
            "source":format!("export function limit(n: number): number {{\n  return {expr}\n}}\n")
        }))
        .unwrap()
    }

    fn attempt(input: &Input, line: usize) -> Option<Proposal> {
        let e = Evidence::from_test(&input.test, &input.target, &input.test_name, Some(line))?;
        let src = declaration::select(&input.source, &e.name)?.replace("\r\n", "\n");
        e.propose_clamp(input, &src, line)
    }

    #[test]
    fn binds_the_failed_call_and_repairs_only_the_return_line() {
        let mut input = fixture("Math.max(0, Math.min(99, n))", POINTS);
        let p = attempt(&input, 8).unwrap();
        assert_eq!(p.search, "@L2");
        assert_eq!(p.replacement, "  return Math.max(0, Math.min(100, n))");
        for line in [3, 7, 9] {
            assert!(attempt(&input, line).is_none());
        }
        input.source = input.source.replace("99", "100");
        assert!(attempt(&input, 8).is_none());
    }

    #[test]
    fn translated_scaled_signed_and_one_sided_clamps() {
        for (low, step) in [(-450, 7), (-30, 20), (41, 13), (-999_999, 100_000)] {
            let high = low + 3 * step;
            let rows = [
                (low - 1, low),
                (low + step, low + step),
                (low + step * 2, low + step * 2),
                (high + 1, high),
            ];
            for expr in [
                "Math.min(n, 1000000)",
                "Math.max(-1000000, n)",
                "Math.min(Math.max(n,-1000000),1000000)",
                "Math.max(Math.min(0,n),1000000)",
            ] {
                let mut input = fixture(expr, &rows);
                input.source = format!("export const limit = (n: number) => {expr};\r\n");
                let text = attempt(&input, 3).unwrap().replacement;
                let expected = if expr.starts_with("Math.max") {
                    format!("Math.max({low}, Math.min({high}, n))")
                } else {
                    format!("Math.min({high}, Math.max({low}, n))")
                };
                assert_eq!(
                    text,
                    format!("export const limit = (n: number) => {expected};")
                );
            }
        }
    }

    #[test]
    fn no_identity_guess_missing_outside_witness_or_inconsistent_row() {
        for rows in [
            &[(0, 0), (3, 3), (5, 5), (7, 7)][..],
            &[(0, 0), (2, 2), (4, 4), (9, 8)],
            &[(-1, 0), (1, 1), (4, 4), (8, 8)],
            &[(-1, 0), (0, 0), (2, 2), (8, 8), (10, 8)],
            &[(-1, 0), (2, 2), (4, 4), (5, 3), (10, 8)],
            &[(-1, 0), (2, 2), (4, 4), (10, 8), (10, 9)],
            &[(-1, 0), (2, 2), (4, 4), (10, 8), (15, 9)],
        ] {
            assert!(attempt(&fixture("Math.min(99,n)", rows), 3).is_none());
        }
    }

    #[test]
    fn preserves_the_sign_of_zero_when_both_ranges_contain_it() {
        assert!(attempt(&fixture("Math.min(99,n)", POINTS), 3).is_none());
        let wider = [(-11, -9), (-3, -3), (2, 2), (11, 9)];
        assert!(attempt(&fixture("Math.max(0, Math.min(9,n))", &wider), 3).is_none());
        assert!(attempt(&fixture("Math.min(9, Math.max(-8,n))", &wider), 3).is_some());
        let upper_zero = [(-10, -9), (-8, -8), (-2, -2), (2, 0)];
        assert!(attempt(&fixture("Math.min(1,n)", &upper_zero), 3).is_some());
        assert!(attempt(&fixture("Math.min(0, Math.max(2,n))", &upper_zero), 3).is_none());
    }

    #[test]
    fn a_commented_declaration_cannot_supply_the_selected_body() {
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        input.source = format!("export  function limit(n: number): number {{\n/*\n{}*/\n  return Math.max(1,Math.min(99,n))\n}}\n",input.source);
        let selected = declaration::select(&input.source, "limit").unwrap();
        assert!(Return::find(selected, "limit").is_some());
        assert!(attempt(&input, 3).is_none());
    }

    #[test]
    fn rejects_loose_assertions_opaque_code_and_shadowing() {
        for expr in [
            "n",
            "0",
            "Math.max(0,Math.max(1,n))",
            "Math.min(99, next(n))",
            "Math.min(0,n,4)",
            "Math.min(1e2,n)",
            "Math.min(99.0,n)",
            "Math.min(-0.0,n)",
            "Math.max(-9223372036854775808, n)",
            "Math.min(01,n)",
            "Math.min(-0,n)",
            "Math.min(n + 1,99)",
            "Math.min(99,n); log()",
            "Math.min(99, n) /*x*/",
            "Math.min(99, /*comment*/ n)",
            "Math.min(99, n) // Math.min(50,n)",
            "Math.min(MAX,n)",
            "Math.min(1000001,n)",
        ] {
            assert!(attempt(&fixture(expr, POINTS), 3).is_none(), "{expr}");
        }
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        let src = input.source.clone();
        for unsafe_body in [
            format!("const Math = 1\n{src}"),
            src.replace("n: number", "Math: number")
                .replace("99,n", "99,Math"),
            src.replace("n: number", "n: number, m: number"),
            src.replace("  return", "  if (n === 0) return 0\n  return"),
        ] {
            input.source = unsafe_body;
            assert!(attempt(&input, 3).is_none());
        }
        input.source = src;
        input.test = input.test.replace("node:assert/strict", "node:assert");
        assert!(attempt(&input, 3).is_none());
    }

    #[test]
    fn rejects_noncanonical_numeric_evidence_even_with_enough_other_points() {
        // Each added call would agree with the range if coerced. Keep
        // zero absent from the other inputs to isolate the sign check.
        for (value, expected) in [
            ("-0", "0"),
            ("0.5", "0.5"),
            ("1e2", "100"),
            ("5n", "5"),
            ("01", "1"),
            ("+2", "2"),
            ("1000001", "100"),
            ("9007199254740993", "100"),
        ] {
            let mut input = fixture(
                "Math.max(1,Math.min(99,n))",
                &[(-9, 0), (20, 20), (70, 70), (140, 100)],
            );
            input
                .test
                .push_str(&format!("a.equal(f({value}), {expected})\n"));
            assert!(attempt(&input, 3).is_none(), "{value}");
        }
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        input.test.push_str("a.equal(f(-5), -0)\n");
        assert!(attempt(&input, 3).is_none());
    }

    #[test]
    fn inert_comments_are_not_evidence_and_peer_side_effects_are_out_of_scope() {
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        input.test.push_str("// a.equal(f(-5), 42)\n");
        input
            .source
            .insert_str(0, "/* export function limit(x) { return x } */\n");
        assert!(attempt(&input, 3).is_some());
        input
            .source
            .push_str("export function init(x) { Math.max = () => 0; return x }\n");
        input.test = input
            .test
            .replace("limit as f", "limit as f, init")
            .replace("a.equal(f(-9)", "a.equal(init(1), 1)\na.equal(f(-9)");
        assert!(attempt(&input, 4).is_none());
    }

    #[test]
    fn changed_evidence_and_conflicting_passing_guard_veto_a_candidate() {
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        let evidence = Evidence::read(&input.test, &input.target, Some(3)).unwrap();
        input.test = input.test.replace("f(70), 70", "f(70), 69");
        assert!(evidence.propose_clamp(&input, &input.source, 3).is_none());
        let mut input = fixture("Math.max(1,Math.min(99,n))", POINTS);
        input.tree = true;
        input.regression = Some(crate::input::Dependency {
            name: "guard.ts".into(),
            text: format!("{HEADER}a.equal(f(12), 12)\n"),
        });
        assert!(attempt(&input, 3).is_some());
        input.regression.as_mut().unwrap().text = format!("{HEADER}a.equal(f(140), 99)\n");
        assert!(attempt(&input, 3).is_none());
    }
}
