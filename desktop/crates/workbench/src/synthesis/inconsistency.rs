//! Two incompatible requirements, one at the actual primary failure. A later
//! primary assertion is evidence of intent only. A guard must have passed.
use super::{Return, Terms};
use crate::{contradiction, examples, Input};
use std::collections::HashSet;

#[derive(serde::Serialize, Debug, Eq, PartialEq)]
pub(crate) struct Inconsistency {
    pub function: String,
    pub args: Vec<i64>,
    pub primary_line: usize,
    pub primary_expected: i64,
    pub other_line: usize,
    pub other_expected: i64,
}

// Keep transient editor positions out of the persisted v1 evidence digest.
#[derive(serde::Serialize, Debug, Eq, PartialEq)]
pub(crate) struct ExpectationSites {
    pub primary: usize,
    pub other: usize,
    pub test_sha256: String,
}

pub(crate) fn inconsistency(input: &Input, failed_line: usize) -> Option<Inconsistency> {
    proof(input, failed_line).map(|(pair, _, _)| pair)
}

pub(crate) fn inconsistency_with_sites(
    input: &Input,
    failed_line: usize,
) -> Option<(Inconsistency, ExpectationSites)> {
    let (pair, primary, other) = proof(input, failed_line)?;
    // lex() returns subslices of the unmodified UTF-8 input. Measure from
    // its original start, including any BOM, CRLFs and skipped comments.
    let offset = |literal: &str| {
        let start = literal
            .as_ptr()
            .addr()
            .checked_sub(input.test.as_ptr().addr())?;
        let end = start.checked_add(literal.len())?;
        (input.test.get(start..end)? == literal).then_some(start)
    };
    let sites = ExpectationSites {
        primary: offset(primary)?,
        other: offset(other)?,
        test_sha256: crate::hash(&input.test),
    };
    Some((pair, sites))
}

fn proof(input: &Input, failed_line: usize) -> Option<(Inconsistency, &str, &str)> {
    if input.replacement.is_some() || failed_line == 0 {
        return None;
    }
    input.validate().ok()?;
    let rows = examples::repeated_examples(input)?;
    // The strict parser requires disjoint line ranges in execution order.
    let (failed, primary_token) = rows
        .iter()
        .find(|(r, _)| (r.line..=r.end_line).contains(&failed_line))?;
    let function = failed.function.as_str();
    let mut seen = HashSet::new();
    let mut other = None;
    for (row, token) in &rows {
        if row.function != function || row.args.len() != failed.args.len() {
            return None;
        }
        if row.args == failed.args {
            if row.line != failed.line
                && (row.expected == failed.expected || other.replace((row, *token)).is_some())
            {
                return None;
            }
        } else if !seen.insert(&row.args) {
            return None;
        }
    }
    // Ordinary suites without a contradictory pair need no source analysis.
    let (other, other_token) = other?;
    let terms = pure_rule(input, function, failed.args.len())?;
    for (row, _) in rows.iter().take_while(|(row, _)| row.line <= failed.line) {
        let matches = original(&terms, &row.args)? == row.expected;
        if matches == (row.line == failed.line) {
            return None;
        }
    }
    let pair = Inconsistency {
        function: failed.function.clone(),
        args: failed.args.clone(),
        primary_line: failed.line,
        primary_expected: failed.expected,
        other_line: other.line,
        other_expected: other.expected,
    };
    Some((pair, *primary_token, other_token))
}

// A single incompatible call is sufficient, even when the primary examples
// do not span the coefficient space. The strict grammar allows other checks
// on inert getters / constants. Only literal rows can witness a conflict.
pub(crate) fn cross_conflict(input: &Input, failed_line: usize) -> Option<contradiction::Conflict> {
    let (pair, primary, guard) = contradiction::witnesses(input, failed_line)?;
    let terms = pure_rule(input, &pair.function, pair.args.len())?;
    for (rows, primary) in [(&primary, true), (&guard, false)] {
        for row in rows {
            if row.function != pair.function || row.args.len() != pair.args.len() {
                return None;
            }
            if primary && row.line > pair.primary_line {
                continue; // never assume a later primary assertion was reached
            }
            let matches = original(&terms, &row.args)? == row.expected;
            if matches == (primary && row.line == pair.primary_line) {
                return None;
            }
        }
    }
    Some(pair)
}

fn pure_rule(input: &Input, function: &str, arity: usize) -> Option<Terms> {
    if !examples::numeric_binding(function) || input.source.contains(['\u{2028}', '\u{2029}']) {
        return None;
    }
    let body = Return::find(&input.source, function)?;
    if body.names.len() != arity
        || body
            .names
            .iter()
            .any(|&n| n == function || !examples::numeric_binding(n))
    {
        return None;
    }
    contradiction::fixed_export(input, body.declaration, Some(function))?;
    Terms::parse(body.expr, &body.names)
}

fn original(terms: &Terms, args: &[i64]) -> Option<i64> {
    // Strict equality distinguishes -0. Only a leading unary minus
    // applied to a zero term can introduce it in this integer grammar.
    let first = *terms.order.first()?;
    if terms.weights[first] < 0 && args.get(first) == Some(&0) {
        return None;
    }
    // Up to three products of magnitude <= 10^12 and one offset <= 10^6.
    // All intermediate sums are exact in both JS Number and i64.
    Some(
        terms
            .weights
            .iter()
            .zip(args.iter().copied().chain([1]))
            .map(|(w, x)| w * x)
            .sum(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SOURCE: &str = "export function total(x: number, y: number): number { return x * 3 + y }";
    const HEADER: &str =
        "import assert from 'node:assert/strict'\nimport {total as sum} from './total.ts'\n";
    const PAIR: &str = "assert.equal(sum(1,2),5)\nassert.equal(sum(1,2),7)";

    fn flat(source: &str, calls: &str) -> Input {
        serde_json::from_value(json!({
            "target":"total.ts", "source":source, "test_name":"total.test.ts",
            "test":format!("{HEADER}{calls}")
        }))
        .unwrap()
    }

    #[test]
    fn expectation_sites_point_only_at_literals_in_the_original_utf8_file() {
        let mut input = flat(SOURCE, PAIR);
        let mut test = concat!(
            "\u{feff}import {strictEqual as same} from 'node:assert'\r\n",
            "import {total as sum} from './total.ts'\r\n",
            "// בדיקה 🔍 same(sum(0,-8), -9007199254740991)\r\n",
            "same(sum(0,-8), /* -8 */ ",
        )
        .to_owned();
        let other = test.len();
        test.push_str(concat!(
            "-8, 'same(sum(0,-8), -9007199254740991)')\r\n",
            "same(\r\n",
            "  sum(0,-8), // -9007199254740991\r\n",
            "  /* -8\r\n",
            "     שלום -9007199254740991 */\t",
        ));
        let primary = test.len();
        test.push_str("-9007199254740991, '🧪 -9007199254740991',\r\n)\r\n");
        input.test = test;
        let expected_sites = ExpectationSites {
            primary,
            other,
            test_sha256: crate::hash(input.test.as_bytes()),
        };
        for line in 5..=9 {
            let (pair, sites) = inconsistency_with_sites(&input, line).unwrap();
            assert_eq!(sites, expected_sites);
            assert_eq!(
                serde_json::to_string(&pair).unwrap(),
                r#"{"function":"total","args":[0,-8],"primary_line":5,"primary_expected":-9007199254740991,"other_line":4,"other_expected":-8}"#
            );
            assert_eq!(inconsistency(&input, line), Some(pair));
        }
        assert_eq!(inconsistency_with_sites(&input, 4), None);
        assert_eq!(inconsistency_with_sites(&input, 10), None);
    }

    #[test]
    fn later_zero_and_first_failure_sites_are_recomputed_after_edits() {
        let first = "assert.equal(sum(0,0),";
        let middle = "9007199254740991)\nassert.equal(sum(0,0),";
        let mut input = flat(SOURCE, &format!("{first}{middle}0)"));
        let (pair, old) = inconsistency_with_sites(&input, 3).unwrap();
        assert_eq!(old.primary, HEADER.len() + first.len());
        assert_eq!(old.other, old.primary + middle.len());
        let prefix = "/* 🧭 0, 9007199254740991 */ ";
        input.test.insert_str(0, prefix);
        let (again, shifted) = inconsistency_with_sites(&input, 3).unwrap();
        assert_eq!(again, pair);
        assert_eq!(shifted.primary, old.primary + prefix.len());
        assert_eq!(shifted.other, old.other + prefix.len());
        assert_ne!(shifted.test_sha256, old.test_sha256);
        input.test.push_str(" // trailing change");
        let (_, appended) = inconsistency_with_sites(&input, 3).unwrap();
        assert_eq!(appended.primary, shifted.primary);
        assert_eq!(appended.other, shifted.other);
        assert_ne!(appended.test_sha256, shifted.test_sha256);
        for invalid in ["0", "-0", "9007199254740992", "'9007199254740991'"] {
            let mut edited = input.clone();
            edited
                .test
                .replace_range(appended.primary..appended.primary + 16, invalid);
            assert_eq!(inconsistency_with_sites(&edited, 3), None);
        }
    }

    #[test]
    fn either_order_is_bound_to_the_first_failure_and_only_the_new_parser_allows_repeats() {
        let input = flat(SOURCE, PAIR);
        let forward = Inconsistency {
            function: "total".into(),
            args: vec![1, 2],
            primary_line: 4,
            primary_expected: 7,
            other_line: 3,
            other_expected: 5,
        };
        assert_eq!(inconsistency(&input, 4).as_ref(), Some(&forward));
        for line in [0, 1, 2, 3, 5, usize::MAX] {
            assert_eq!(inconsistency(&input, line), None);
        }
        assert!(examples::strict_examples(&input, &input.test, &input.test_name).is_none());
        assert!(
            examples::question_examples(&input, &input.test, &input.test_name, "total").is_none()
        );
        assert!(examples::extract(&input.test, &input.target).is_none());
        let mut reverse = flat(
            "export const total = (x,y) => y + 3*x",
            "assert.strictEqual(\n  sum(1,2),\n  7, 'first'\n)\nassert.equal(sum(1,2),5)",
        );
        reverse.test = reverse.test.replace('\n', "\r\n");
        let backward = Inconsistency {
            primary_line: 3,
            other_line: 7,
            ..forward
        };
        for line in 3..=6 {
            assert_eq!(inconsistency(&reverse, line).as_ref(), Some(&backward));
        }
        assert_eq!(inconsistency(&reverse, 7), None);
    }

    #[test]
    fn primary_tree_conflict_is_independent_of_an_optional_guard() {
        let mut input: Input = serde_json::from_value(json!({
            "tree":true, "target":"src/rates/total.ts",
            "source":include_str!("../../../../examples/repair/dispatch/src/rates/total.ts"),
            "test_name":"tests/quote.test.ts",
            "test":concat!(include_str!("../../../../examples/repair/dispatch/tests/quote.test.ts"),
                "assert.strictEqual(quote(1,0,0),70)\n"),
            "dependencies":[{"name":"src/policy/base.ts","text":"export const floorCents = 20"}],
            "regression":{"name":"tests/guard/retained.test.ts",
                "text":include_str!("../../../../examples/repair/dispatch/tests/guard/retained.test.ts")}
        })).unwrap();
        let proof = inconsistency(&input, 5).unwrap();
        assert_eq!((proof.primary_line, proof.primary_expected), (5, 95));
        assert_eq!((proof.other_line, proof.other_expected), (14, 70));
        input.regression = None;
        assert_eq!(inconsistency(&input, 6), Some(proof));
        let mut shadowed = input.clone();
        shadowed.source = shadowed
            .source
            .replace("floorCents }", "floorCents as freightCents }")
            .replace("return floorCents", "return freightCents");
        assert_eq!(inconsistency(&shadowed, 5), None);
        input.dependencies[0].text.push_str("\nsetup()");
        assert_eq!(inconsistency(&input, 5), None);
    }

    #[test]
    fn no_ambiguous_rows_and_no_assumption_that_a_later_assertion_passed() {
        let two_wrong = "assert.equal(sum(1,2),6)\nassert.equal(sum(1,2),7)";
        let input = flat(SOURCE, two_wrong);
        assert!(inconsistency(&input, 3).is_some());
        assert_eq!(inconsistency(&input, 4), None);
        for calls in [
            PAIR.replace(",7)", ",5)"),
            PAIR.replace(",7)", ",-0)"),
            PAIR.replace(",7)", ",9007199254740992)"),
            PAIR.replace("(1,2)", "(1000001,2)"),
            PAIR.replace("(1,2)", "(1,-0)"),
            PAIR.replace("(1,2)", "(1,2,0)"),
            PAIR.replace('\n', "; "),
            PAIR.replace('\n', "\u{2028}"),
            format!("{PAIR}\nassert.equal(sum(1,2),5)"),
            format!("{PAIR}\nassert.equal(sum(0,1),1)\nassert.equal(sum(0,1),2)"),
            format!("{PAIR}\nassert.equal(sum(0,1),other())"),
            format!("{PAIR}\nif (x) assert.equal(sum(0,0),0)"),
        ] {
            assert_eq!(inconsistency(&flat(SOURCE, &calls), 4), None, "{calls}");
        }
        let prior = flat(SOURCE, &format!("assert.equal(sum(0,1),9)\n{PAIR}"));
        assert_eq!(inconsistency(&prior, 5), None);
        assert_eq!(inconsistency(&prior, 3), None);
    }

    #[test]
    fn refuse_state_shadowing_non_strict_tests_and_signed_zero() {
        let input = flat(SOURCE, PAIR);
        for test in [
            input.test.replace("node:assert/strict", "node:assert"),
            input.test.replace("import {total", "import type {total"),
            input
                .test
                .replace("total as sum", "total as sum, total as second"),
            input.test.replace("./total.ts", "./alias.ts"),
            input.test.replace("as sum", "as assert"),
            input.test.replace("assert.equal", "//assert.equal"),
        ] {
            assert_eq!(
                inconsistency(
                    &Input {
                        test,
                        ..input.clone()
                    },
                    4
                ),
                None
            );
        }
        for source in [
            format!("{SOURCE}\ntotal = () => 5"),
            format!("let count = 0\n{SOURCE}"),
            SOURCE.replace("return ", "return \u{2028}"),
            SOURCE.replace("x * 3 + y", "x * 3 + y++"),
            SOURCE.replace("x * 3 + y", "x * 3 + Date.now()"),
            SOURCE
                .replace("x: number", "this: number")
                .replace("x * 3", "this * 3"),
            SOURCE.replace("x: number", "x = 4"),
        ] {
            assert_eq!(inconsistency(&flat(&source, PAIR), 4), None, "{source}");
        }
        let zero = flat(
            "export function total(x,y) { return -x - y }",
            "assert.equal(sum(0,0),0)\nassert.equal(sum(0,0),1)",
        );
        assert_eq!(inconsistency(&zero, 4), None);
        let mut manual = input;
        manual.replacement = Some(SOURCE.replace('3', "5"));
        assert_eq!(inconsistency(&manual, 4), None);
    }
}
