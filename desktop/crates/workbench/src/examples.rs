//! Read only flat, public assertion suites. Parse the whole file or abstain:
//! a matching substring inside a branch, message or callback is not evidence.
use crate::project_path;
use std::collections::{HashMap, HashSet};

#[path = "imports.rs"]
mod imports;
pub(crate) mod text_lists;
#[cfg(test)]
use imports::relative;
pub(crate) use imports::{leading_imports, Import};
use imports::{lex, string, Tokens};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Observation {
    pub function: String,
    pub args: Vec<i64>,
    pub expected: i64,
    pub line: usize,
    pub end_line: usize,
}

#[derive(Clone, Copy)]
enum Binding<'a> {
    Assert,
    Equal,
    Function(&'a str),
    Helper,
}

impl<'a> Tokens<'a> {
    // Other literal-only calls (e.g. isFragile('glass') === true) may
    // coexist with a numeric function. Never infer from their values.
    fn literal(&mut self) -> Option<Option<i64>> {
        let t = self.0.next()?.0;
        if string(t).is_some() || matches!(t, "true" | "false") {
            return Some(None);
        }
        let n = t.parse::<i64>().ok()?;
        (n.unsigned_abs() <= 9_007_199_254_740_991 && n.to_string() == t).then_some(Some(n))
    }
}

pub fn extract(test: &str, target: &str) -> Option<Vec<Observation>> {
    extract_from(test, target, "examples.test.ts")
}

pub fn extract_from(test: &str, target: &str, test_name: &str) -> Option<Vec<Observation>> {
    if !project_path::valid(target) {
        return None;
    }
    let mut t = lex(test, false)?;
    let mut bindings = HashMap::new();
    for import in t.imports(test_name, false)? {
        for (export, local) in import.names {
            let binding = if import.module == "node:assert" {
                match export {
                    "default" | "*" | "strict" => Binding::Assert,
                    "equal" | "strictEqual" => Binding::Equal,
                    _ => return None,
                }
            } else if import.module == target && !matches!(export, "default" | "*") {
                Binding::Function(export)
            } else {
                Binding::Helper
            };
            bindings.insert(local, binding);
        }
    }
    let mut other = HashSet::new();
    let mut other_end = 0;
    let mut seen = HashMap::new();
    let mut result = Vec::new();
    while let Some((head, line)) = t.0.next() {
        if head == ";" {
            continue;
        }
        let end = {
            match bindings.get(head)? {
                Binding::Assert => {
                    t.want(".")?;
                    if t.eat("strict") {
                        t.want(".")?;
                    }
                    if !t.eat("equal") {
                        t.want("strictEqual")?;
                    }
                }
                Binding::Equal => {}
                Binding::Function(_) | Binding::Helper => return None,
            }
            t.want("(")?;
            let function = match *bindings.get(t.name()?)? {
                Binding::Function(name) => Some(name),
                Binding::Helper => None,
                _ => return None,
            };
            t.want("(")?;
            let mut args = Vec::new();
            loop {
                if args.len() == 3 {
                    return None;
                }
                args.push(t.literal()?);
                if !t.eat(",") || t.0.peek()?.0 == ")" {
                    break;
                }
            }
            t.want(")")?;
            t.want(",")?;
            let expected = t.literal()?;
            if t.eat(",") && t.0.peek()?.0 != ")" {
                string(t.0.next()?.0)?;
                t.eat(",");
            }
            let end_line = t.want(")")?;
            let args = args.into_iter().collect::<Option<Vec<_>>>();
            if let (Some(function), Some(args), Some(expected)) = (function, args, expected) {
                // A failure on a skipped assertion must not be assigned to a
                // numeric call that happens to share its line.
                if line == other_end
                    || seen
                        .insert((function, args.clone()), expected)
                        .is_some_and(|v| v != expected)
                {
                    return None;
                }
                result.push(Observation {
                    function: function.into(),
                    args,
                    expected,
                    line,
                    end_line,
                });
            } else {
                if result.last().is_some_and(|r| r.end_line == line) {
                    return None;
                }
                other_end = end_line;
                if let Some(name) = function {
                    other.insert(name);
                }
            }
            end_line
        };
        if t.0
            .peek()
            .is_some_and(|&(next, line)| next != ";" && line == end)
        {
            return None;
        }
    }
    (!result.is_empty() && !result.iter().any(|v| other.contains(v.function.as_str())))
        .then_some(result)
}

// A full declaration, unlike the partial header scan used for preview.
pub(crate) fn constant_import<'a>(line: &'a str, from: &str) -> Option<Import<'a>> {
    let mut t = lex(line, false)?;
    let mut imports = t.imports(from, false)?;
    if imports.len() != 1 || t.0.next().is_some() {
        return None;
    }
    imports.pop()
}

// Conflict evidence is deliberately stricter than proposal hints. A loose
// numeric comparison must never be treated as a required integer result.
pub(crate) fn strict_examples(
    input: &crate::Input,
    test: &str,
    test_name: &str,
) -> Option<Vec<Observation>> {
    let rows = strict_rows(input, test, test_name, StrictUse::Unique)?;
    Some(rows.into_iter().map(|row| row.observation).collect())
}

// New cross-test proofs must account for every primary assertion through
// the reported failure. A prior error's message can resemble a later frame.
pub(crate) fn conflict_primary(
    input: &crate::Input,
    failed_line: usize,
) -> Option<Vec<Observation>> {
    let rows = strict_rows(
        input,
        &input.test,
        &input.test_name,
        StrictUse::ConflictPrimary(failed_line),
    )?;
    Some(rows.into_iter().map(|row| row.observation).collect())
}

// A new example must use the actual names in scope in this test module.
// Parse the same narrow grammar as contradiction detection. A nonliteral
// result for the focused function may already disambiguate it, so abstain.
pub(crate) fn question_examples(
    input: &crate::Input,
    test: &str,
    test_name: &str,
    function: &str,
) -> Option<Vec<(Observation, String, String)>> {
    let rows = strict_rows(input, test, test_name, StrictUse::Question(function))?;
    Some(
        rows.into_iter()
            .map(|row| (row.observation, row.assertion, row.callee.to_owned()))
            .collect(),
    )
}

// The only caller allowed to see repeated tuples must account for *all*
// assertions, including those normally omitted from numeric hints.
pub(crate) fn repeated_examples(input: &crate::Input) -> Option<Vec<(Observation, &str)>> {
    let rows = strict_rows(input, &input.test, &input.test_name, StrictUse::Repeated)?;
    Some(
        rows.into_iter()
            .map(|row| (row.observation, row.expected_token))
            .collect(),
    )
}

struct StrictRow<'a> {
    observation: Observation,
    assertion: String,
    callee: &'a str,
    expected_token: &'a str,
}

#[derive(Clone, Copy)]
enum StrictUse<'a> {
    Unique,
    ConflictPrimary(usize),
    Question(&'a str),
    Repeated,
}

pub(crate) fn numeric_binding(name: &str) -> bool {
    // In particular, a TS this parameter is erased, changing runtime arity.
    const RESERVED: &str = "arguments await break case catch class const continue debugger \
        default delete do else enum eval export extends false finally for function if implements \
        import in instanceof interface let new null package private protected public return \
        static super switch this throw true try typeof var void while with yield";
    !RESERVED.split_ascii_whitespace().any(|word| word == name)
}

fn strict_rows<'src>(
    input: &crate::Input,
    test: &'src str,
    test_name: &str,
    purpose: StrictUse<'_>,
) -> Option<Vec<StrictRow<'src>>> {
    enum Role<'a> {
        Assert { strict: bool },
        StrictEqual,
        Target(&'a str),
        ReadOnly,
    }
    let repeated = matches!(purpose, StrictUse::Repeated);
    let mut t = lex(test, false)?;
    // The shared import parser normalizes both Node assertion modules. Keep
    // the original specifiers of these exact parsed declarations, in order.
    // Each header has one string token. A skipped type import vetoes the file.
    let tokens = t.0.clone();
    let imports = t.imports(test_name, false)?;
    let headers = tokens.len() - t.0.len();
    let mut modules = tokens.take(headers).filter_map(|(s, _)| string(s));
    let mut bindings = HashMap::new();
    let mut exported = HashSet::new();
    for import in imports {
        let strict = modules.next()? == "node:assert/strict";
        for (export, local) in import.names {
            if repeated && !numeric_binding(local) {
                return None;
            }
            let role = if import.module == "node:assert" {
                match export {
                    "default" | "*" => Role::Assert { strict },
                    "strict" => Role::Assert { strict: true },
                    "strictEqual" => Role::StrictEqual,
                    "equal" if strict => Role::StrictEqual,
                    _ => return None,
                }
            } else if matches!(export, "*" | "default") {
                return None;
            } else if import.module == input.target {
                if !exported.insert(export) {
                    return None;
                }
                Role::Target(export)
            } else if input.dependencies.iter().any(|d| d.name == import.module) {
                Role::ReadOnly
            } else {
                return None;
            };
            bindings.insert(local, role);
        }
    }
    if modules.next().is_some() {
        return None;
    }
    let mut rows = Vec::new();
    let mut calls = HashSet::new();
    let mut arity = HashMap::new();
    let mut previous_end = 0;
    while let Some((head, line)) = t.0.next() {
        if head == ";" {
            continue;
        }
        if line <= previous_end {
            return None;
        }
        let mut assertion = head.to_owned();
        match bindings.get(head)? {
            Role::Assert { strict } => {
                t.want(".")?;
                let explicit = t.eat("strict");
                if explicit {
                    t.want(".")?;
                    assertion.push_str(".strict");
                }
                if t.eat("strictEqual") {
                    assertion.push_str(".strictEqual");
                } else {
                    if !strict && !explicit {
                        return None;
                    }
                    t.want("equal")?;
                    assertion.push_str(".equal");
                }
            }
            Role::StrictEqual => {}
            _ => return None,
        }
        t.want("(")?;
        let callee = t.name()?;
        let &Role::Target(function) = bindings.get(callee)? else {
            return None;
        };
        t.want("(")?;
        let mut args = Vec::new();
        while t.0.peek()?.0 != ")" {
            let arg = t.literal()??;
            if args.len() == 3 || arg.unsigned_abs() > 1_000_000 {
                return None;
            }
            args.push(arg);
            if !t.eat(",") {
                break;
            }
        }
        t.want(")")?;
        t.want(",")?;
        // A separate check may use an imported constant. Never evaluate
        // the binding or use its value, even when the helper is attached.
        // Keep the lexer's borrowed slice of the original file. Only a
        // successfully parsed integer literal can reach a StrictRow.
        let expected_token = t.0.peek()?.0;
        let expected = if matches!(bindings.get(expected_token), Some(Role::ReadOnly)) {
            t.0.next()?;
            None
        } else {
            Some(t.literal()??)
        };
        if t.eat(",") && t.0.peek()?.0 != ")" {
            string(t.0.next()?.0)?;
            t.eat(",");
        }
        let end_line = t.want(")")?;
        if (!repeated && !calls.insert((function, args.clone())))
            || arity
                .insert(function, args.len())
                .is_some_and(|n| n != args.len())
        {
            return None;
        }
        previous_end = end_line;
        if (repeated || matches!(purpose, StrictUse::Question(name) if name == function))
            && (args.is_empty()
                || expected.is_none()
                || head.len() > 128
                || callee.len() > 128
                || function.len() > 128)
        {
            return None;
        }
        if let Some(expected) = expected.filter(|_| !args.is_empty()) {
            rows.push(StrictRow {
                observation: Observation {
                    function: function.into(),
                    args,
                    expected,
                    line,
                    end_line,
                },
                assertion,
                callee,
                expected_token,
            });
        } else if matches!(purpose, StrictUse::ConflictPrimary(failed) if line <= failed) {
            // Getters and nonliteral expectations cannot be replayed by
            // the pure arithmetic evaluator. Later checks are not reached.
            return None;
        }
    }
    Some(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "import assert from 'node:assert'; import {f as g} from './cost.ts';\n";

    #[test]
    fn mixed_targets_expose_only_the_exact_named_runtime_export() {
        let test = "import a, { strictEqual as eq } from 'node:assert'\n\
            import fallback, { rate as quote } from '../src/rate.ts'\n\
            import sibling, * as rates from './rate.ts'\n\
            eq(sibling(1), 90)\n\
            a.strictEqual(quote(1), 7)";
        let read = |s: &str| extract_from(s, "src/rate.ts", "tests/spec.ts");
        let rows = read(test).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            (rows[0].function.as_str(), rows[0].line, rows[0].expected),
            ("rate", 5, 7)
        );
        for bad in [
            test.replace("quote(1)", "fallback(1)"),
            test.replace("quote(1)", "rates.rate(1)"),
            test.replace("rate as quote", "default as quote"),
            test.replace("* as rates", "* as quote"),
            test.replace("fallback, { rate as quote }", "type { rate as quote }"),
        ] {
            assert!(read(&bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn list_evidence_keeps_strict_assertion_aliases_and_named_subject_only() {
        let test = "import verify, { deepEqual as same } from 'node:assert/strict'\n\
            import { tags as collect } from './labels.ts'\n\
            same(collect(['z','z']), ['z'])\n\
            verify.deepEqual(collect([]), [])";
        let read = |s: &str| text_lists::extract(s, "labels.ts", "spec.ts", 3);
        let rows = read(test).unwrap();
        assert_eq!(rows[0].function, "tags");
        assert_eq!(rows[0].assertion, "same");
        assert_eq!(rows[1].assertion, "verify.deepEqual");
        let namespace = test
            .replace("{ deepEqual as same }", "* as methods")
            .replace("same(", "methods.deepStrictEqual(");
        assert_eq!(
            read(&namespace).unwrap()[0].assertion,
            "methods.deepStrictEqual"
        );
        for bad in [
            test.replace("/strict", ""),
            test.replace("{ tags as collect }", "collect, { tags }"),
            test.replace("{ tags as collect }", "collect, * as api"),
            test.replace("import { tags", "import type { tags"),
            test.replace("verify,", "collect,"),
        ] {
            assert!(read(&bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn questions_preserve_the_real_binding_and_exclude_uncertain_answers() {
        let input: crate::Input = serde_json::from_value(serde_json::json!({
            "target":"cost.ts","source":"export function f(x) { return x }",
            "test_name":"fee.test.ts","test":"public",
            "dependencies":[{"name":"constants.ts","text":"export const fee = 12"}]
        }))
        .unwrap();
        for (import, call, expected) in [
            (
                "assert from 'node:assert'",
                "assert.strict.equal",
                "assert.strict.equal",
            ),
            (
                "{strictEqual as check} from 'node:assert'",
                "check",
                "check",
            ),
            (
                "a from 'node:assert/strict'",
                "a\n .strictEqual",
                "a.strictEqual",
            ),
        ] {
            let text=format!("import {import}\nimport {{ f as price }} from './cost.ts'\nimport {{ fee }} from './constants.ts'\n{call}(price(2), 12)");
            let read = |test: &str| question_examples(&input, test, &input.test_name, "f");
            let rows = read(&text).unwrap();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].0.line, 4);
            assert_eq!(rows[0].1, expected);
            assert_eq!(rows[0].2, "price");
            assert!(read(&text.replace(", 12)", ", fee)")).is_none());
        }
        assert!(question_examples(
            &input,
            &format!("{HEADER}assert.equal(g(1),2)"),
            "fee.test.ts",
            "f"
        )
        .is_none());
    }

    #[test]
    fn folder_observations_preserve_aliases_and_skip_other_files() {
        let test = r#"import { strictEqual as eq } from 'node:assert'
import {
  add as sum,
} from '../src/tools/calc.ts'
import { add as helper } from './calc.ts'
eq(helper(2, 3), 17)
eq(
  sum(2, 3),
  5)
"#;
        let read = |text: &str, target: &str| extract_from(text, target, "test/calc.test.ts");
        let target = "src/tools/calc.ts";
        let rows = read(test, target).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].function, "add");
        assert_eq!(
            (rows[0].line, rows[0].end_line, rows[0].expected),
            (7, 9, 5)
        );
        assert_eq!(read(test, "test/calc.ts").unwrap()[0].expected, 17);
        assert!(read(test, "calc.ts").is_none());
        assert!(read(&test.replace("as helper", "as sum"), target).is_none());
        assert!(read(&test.replace("17)\neq", "17); eq"), target).is_none());
        assert!(read(&test.replace("./calc.ts", "../../calc.ts"), target).is_none());
    }

    #[test]
    fn dispatch_keeps_the_exported_name_and_multiline_failure_span() {
        let test = include_str!("../../../examples/repair/dispatch/tests/quote.test.ts");
        let target = "src/rates/total.ts";
        let rows = extract_from(test, target, "tests/quote.test.ts").unwrap();
        assert_eq!(rows.len(), 6);
        assert!(rows.iter().all(|r| r.function == "freightCents"));
        assert_eq!(rows[1].args, [1, 0, 0]);
        assert_eq!(
            (rows[1].line, rows[1].end_line, rows[1].expected),
            (5, 9, 95)
        );
        assert!(extract_from(test, target, "tests/other/quote.test.ts").is_none());
    }

    #[test]
    fn resolve_only_explicit_relative_paths_inside_snapshot() {
        let from = "tests/spec/a.test.js";
        assert_eq!(relative(from, "./a.js").as_deref(), Some("tests/spec/a.js"));
        assert_eq!(
            relative(from, "../../src/./lib/../a.mts").as_deref(),
            Some("src/a.mts")
        );
        for bad in [
            "../../../src/a.js",
            "/src/a.js",
            "src/a.js",
            "file:///src/a.js",
            "./a.js?x=1",
            "./a.js#x",
            "./%61.js",
            "../src//a.js",
            r"..\src\a.js",
            "./hidden?x/../a.js",
            "./.git/../a.js",
            "./a",
            "./a.js/..",
            "./a.js/",
            "./node_modules/a.js",
            "./💡.js",
        ] {
            assert!(relative(from, bad).is_none(), "{bad}");
        }
        let valid = format!("{HEADER}assert.equal(g(3), 4)");
        assert!(extract_from(&valid, "cost.ts", "../test.ts").is_none());
        assert!(extract_from(&valid, "cost.ts", "tests/a.ts").is_none());
    }

    #[test]
    fn tracks_multiline_crlf_and_ignores_quoted_or_commented_checks() {
        let test = r#"import {strict as a} from "node:assert"
import { f as g, } from './cost.ts'
// a.equal(g(0), 0)
/* a.equal(g(4), 1)
   a.equal(g(4), 9) */ a
   .strictEqual(
       g(-4, /* , */ 0, 7),
       -12, 'בדיקה \' a.equal(g(4), 10) /*',
   ); a.equal(g(1), 2)
"#;
        let rows = extract(&test.replace('\n', "\r\n"), "cost.ts").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0],
            Observation {
                function: "f".into(),
                args: vec![-4, 0, 7],
                expected: -12,
                line: 5,
                end_line: 9
            }
        );
        assert_eq!((rows[1].line, rows[1].end_line), (9, 9));
    }

    #[test]
    fn unrelated_literal_assertions_must_not_share_a_failure_line() {
        let header = HEADER.replace("f as g", "f as g, check");
        let call = "assert.equal(g(1), 2)";
        let other = "assert.equal(check('red'), false)";
        for body in [format!("{other}; {call}"), format!("{call}; {other}")] {
            assert!(extract(&format!("{header}{body}"), "cost.ts").is_none());
        }
        assert!(extract(&format!("{header}{other};\n{call}"), "cost.ts").is_some());
    }

    #[test]
    fn fixture_keeps_only_numeric_functions() {
        let test = include_str!("../../../examples/repair/cartons/updated/packing.test.ts");
        let rows = extract(test, "packing.ts").unwrap();
        assert_eq!(rows.len(), 5);
        assert!(rows.iter().all(|r| r.function == "cartons"));
        assert_eq!(rows[4].args, [101, 10]);
        assert_eq!(rows[4].expected, 11);
        assert_eq!(rows[4].line, 10);
        assert!(extract(test, "other.ts").is_none());
    }

    #[test]
    fn named_assertion_imports_keep_duplicate_sites_and_reject_conflicts() {
        let test = "import {equal, strictEqual as eq} from 'node:assert/strict';\n\
                    import {cost as price} from './cost.ts';\n\
                    equal(price(3, 2), 6);\neq(price(3, 2), 6)";
        let rows = extract(test, "cost.ts").unwrap();
        assert_eq!((rows[0].line, rows[1].line), (3, 4));
        assert!(extract(&format!("{test}; eq(price(3, 2), 7)"), "cost.ts").is_none());
    }

    #[test]
    fn declines_uncertain_execution_and_malformed_or_dynamic_values() {
        for bad in [
            "if (false) assert.equal(g(1), 9)",
            "false && assert.equal(g(1), 9)",
            "function x() { assert.equal(g(1), 9) }",
            "const x = 'assert.equal(g(1), 9)'",
            "assert.equal(g(-0), 0)",
            "assert.equal(g(0x01), 0)",
            "assert.equal(g(2), 00)",
            "assert.equal(g(9007199254740992), 0)",
            "assert.equal(g(1.5), 2)",
            "assert.equal(g(1e3), 5)",
            "assert.equal(g(1,2,3,4), 1)",
            "assert.equal(g(), 1)",
            "assert.equal(g('4'), 4)",
            "assert.equal(g(3), x)",
            "assert.equal(g(3), 0, getMessage())",
            "assert.equal(g(3), 0, 'unterminated)",
            "assert.equal(g(4), 0) assert.equal(g(1), 2)",
            "assert.equal(f(4), 0)",
            "assert.equal(g(4), 0); /*",
        ] {
            assert!(
                extract(&format!("{HEADER}assert.equal(g(2), 7);\n{bad}"), "cost.ts").is_none(),
                "{bad}"
            );
        }
    }

    #[test]
    fn requires_unambiguous_imports_and_bounded_inputs() {
        let valid = format!("{HEADER}assert.strict.equal(g(-1), 6)");
        assert!(extract(&valid, "cost.ts").is_some());
        for bad in [
            valid.replace("node:assert", "./bogus.ts"),
            valid.replace("./cost.ts", "./sub/cost.ts"),
            valid.replace("f as g", "f as g, x as g"),
            valid.replace("f as g", "f as g, x as assert"),
            valid.replace("f as g", "f"),
            valid.replace("import {f as g}", "import type {f as g}"),
            format!("{}{}", " ".repeat(16 * 1024), valid),
        ] {
            assert!(extract(&bad, "cost.ts").is_none());
        }
    }
}
