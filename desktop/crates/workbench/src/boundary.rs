//! A narrow candidate generator. Only the guest can give a proposal a verdict.
use crate::examples::{leading_imports, Import};
use souldex::patch::Proposal;

// The boundary rule also works when helper values prevent full numeric
// extraction. In that case require a direct named import of this export.
fn imports<'a>(test: &'a str, test_name: &str) -> Option<Vec<Import<'a>>> {
    if test.contains("/*") || test.contains('`') || test.lines().any(|s| s.ends_with('\\')) {
        return None;
    }
    leading_imports(test, test_name, false)
}

fn binding<'a>(imports: &'a [Import<'_>], file: &str, local: &str) -> Option<&'a str> {
    imports
        .iter()
        .filter(|i| i.module == file)
        .flat_map(|i| &i.names)
        .find_map(|&(export, alias)| (alias == local).then_some(export))
}

#[cfg(test)]
pub fn direct_import(source: &str, test: &str, file: &str) -> bool {
    direct_import_from(source, test, file, "examples.test.ts")
}

#[cfg(test)]
pub fn direct_import_from(source: &str, test: &str, file: &str, test_name: &str) -> bool {
    if !crate::project_path::valid(file) {
        return false;
    }
    let Some(name) = source.lines().find_map(|s| {
        s.trim()
            .strip_prefix("export function ")?
            .split_once('(')
            .map(|v| v.0.trim())
    }) else {
        return false;
    };
    imports(test, test_name).is_some_and(|imports| {
        imports
            .iter()
            .any(|i| i.module == file && i.names.iter().any(|&(export, _)| export == name))
    })
}

fn tested(test: &str, name: &str, threshold: &str, context: Option<(&[Import<'_>], &str)>) -> bool {
    test.lines().any(|line| {
        let Some((kind, args)) = line.trim().split_once('(') else {
            return false;
        };
        let Some((callee, input)) = args.trim_start().split_once('(') else {
            return false;
        };
        if !input
            .split_once(')')
            .is_some_and(|(value, _)| value.trim() == threshold)
        {
            return false;
        }
        let (object, method) = kind.trim().split_once('.').unwrap_or((kind.trim(), ""));
        let method_ok = matches!(method, "" | "ok" | "equal" | "strictEqual");
        let Some((imports, file)) = context else {
            return method_ok && object == "assert" && callee.trim() == name;
        };
        binding(imports, file, callee.trim()) == Some(name)
            && match binding(imports, "node:assert", object) {
                Some("default" | "*" | "strict") => method_ok,
                Some("ok" | "equal" | "strictEqual") => method.is_empty(),
                _ => false,
            }
    })
}

#[cfg(test)]
pub fn propose(excerpt: &str, _goal: &str, test: &str) -> Option<Proposal> {
    candidate(excerpt, test, None)
}

// A single direct Boolean assertion is sufficient to locate a possible
// boundary declaration. The candidate rule must still match its threshold.
pub(super) fn asserted_export(
    test: &str,
    file: &str,
    test_name: &str,
    row: &str,
) -> Option<String> {
    let imports = imports(test, test_name)?;
    let (kind, args) = row.trim().trim_end_matches(';').split_once('(')?;
    let (callee, args) = args.trim().split_once('(')?;
    let (n, result) = args.split_once(')')?;
    let expected = result
        .trim()
        .strip_prefix(',')?
        .trim()
        .strip_suffix(')')?
        .trim();
    if !matches!(expected, "true" | "false") || n.trim().parse::<u64>().is_err() {
        return None;
    }
    let name = binding(&imports, file, callee.trim())?;
    if matches!(name, "default" | "*")
        || !tested(row, name, n.trim(), Some((&imports, file)))
        || kind.is_empty()
    {
        return None;
    }
    Some(name.to_owned())
}

pub fn propose_from(
    source: &str,
    test: &str,
    file: &str,
    test_name: &str,
    failing_line: &str,
) -> Option<Proposal> {
    if !crate::project_path::valid(file) {
        return None;
    }
    let imports = imports(test, test_name)?;
    candidate(source, failing_line, Some((&imports, file)))
}

fn candidate(
    excerpt: &str,
    test: &str,
    context: Option<(&[Import<'_>], &str)>,
) -> Option<Proposal> {
    // Decline multiline literals, comments or a second comparison. Leave
    // unfamiliar syntax to the model instead of guessing at JS tokenization.
    for text in [excerpt, test] {
        if text.contains('`')
            || text.contains("/*")
            || text.contains("*/")
            || text.lines().any(|s| s.ends_with('\\'))
        {
            return None;
        }
    }
    if excerpt.matches(['<', '>']).count() != 1 || excerpt.matches("function ").count() != 1 {
        return None;
    }
    let mut lines = excerpt
        .lines()
        .enumerate()
        .filter(|(_, s)| !s.trim().is_empty());
    let (_, header) = lines.find(|(_, s)| s.trim().starts_with("export function "))?;
    let (name, params) = header
        .trim()
        .strip_prefix("export function ")?
        .split_once('(')?;
    let (param, rest) = params.split_once(')')?;
    if !rest.ends_with('{') || param.contains([',', '=']) {
        return None;
    }
    let arg = param.split(':').next()?.trim();
    let (index, line) = lines.next()?;
    let body = line.trim();
    let expr = if let Some(cond) = body.strip_prefix("if") {
        cond.trim_start().strip_prefix('(')?.split_once(')')?.0
    } else {
        body.strip_prefix("return ")?.trim_end_matches(';')
    };
    let rhs = expr.trim().strip_prefix(arg)?.trim_start();
    let (before, after) = [(">=", ">"), ("<=", "<"), (">", ">="), ("<", "<=")]
        .into_iter()
        .find(|(op, _)| rhs.starts_with(op))?;
    let threshold = rhs[before.len()..].trim();
    if threshold.is_empty()
        || !threshold.bytes().all(|b| b.is_ascii_digit())
        || !tested(test, name.trim(), threshold, context)
    {
        return None;
    }
    Some(Proposal {
        label: "repair".into(),
        diagnosis: format!(
            "Check whether {name} should use {after} at the tested boundary {threshold}."
        ),
        search: format!("@L{}", index + 1),
        replacement: line.replacen(before, after, 1),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const SRC: &str = "export function eligible(age: number): boolean {\n  return age >= 18;\n}";
    const TEST: &str = "assert.equal(eligible(18), false)";

    #[test]
    fn boundary_matches_the_failing_alias_and_its_resolved_module() {
        let file = "src/rules/cart.ts";
        let from = "tests/cart.test.ts";
        let call = "eq(checkAge(18), expected)";
        let test = format!(
            "import {{ strictEqual as eq }} from 'node:assert/strict'\n\
            import {{\n eligible as checkAge,\n }} from '../src/rules/cart.ts'\n\
            import {{ eligible, expected }} from './cart.ts'\n{call}"
        );
        assert!(direct_import_from(SRC, &test, file, from));
        let proposal = propose_from(SRC, &test, file, from, call).unwrap();
        assert_eq!(proposal.replacement, "  return age > 18;");
        assert!(propose_from(SRC, &test, "tests/cart.ts", from, call).is_none());
        assert!(propose_from(SRC, &test, file, from, "eq(eligible(18), expected)").is_none());
        for bad in [
            test.replace("../src", "../../src"),
            test.replace("../src", "/src"),
            test.replace("../src", "src"),
            test.replace("cart.ts'", "cart.ts#x'"),
            test.replace("node:assert/strict", "./fake.ts"),
            test.replace("eligible, expected", "eligible as checkAge, expected"),
            test.replace("eligible as checkAge", "other as checkAge"),
            test.replace("import {\n", "import type {\n"),
            test.replace("import {\n", "// import {\n"),
        ] {
            assert!(propose_from(SRC, &bad, file, from, call).is_none(), "{bad}");
        }
    }

    #[test]
    fn boundary_name_must_be_imported_directly_from_the_target() {
        let test="import assert from 'node:assert/strict'\nimport { eligible } from './cart.ts'\nimport { discount } from './price.ts'\nassert.equal(eligible(18),discount)";
        assert!(direct_import(SRC, test, "cart.ts"));
        assert!(!direct_import(SRC, test, "price.ts"));
        assert!(!direct_import(
            SRC,
            &test.replace("{ eligible }", "{ other as eligible }"),
            "cart.ts"
        ));
    }

    #[test]
    fn flips_only_the_operator_on_the_addressed_line() {
        let p = propose(SRC, "", TEST).unwrap();
        assert_eq!(p.search, "@L2");
        assert_eq!(p.replacement, "  return age > 18;");
        let src = SRC.replace("return age >= 18;", "if (age<18) return false");
        assert_eq!(
            propose(&src, "", TEST).unwrap().replacement,
            "  if (age<=18) return false"
        );
    }

    #[test]
    fn requires_a_unique_simple_comparison_and_direct_boundary_assertion() {
        for test in [
            "assert.equal(eligible(17), 18)",
            "assert.ok(other(18))",
            "// assert.ok(eligible(18))",
            "/*\nassert.ok(eligible(18))\n*/",
        ] {
            assert!(propose(SRC, "", test).is_none());
        }
        for expr in [
            "age >= 18 && age < 60",
            "age >= 18 + 1",
            "'age >= 18'",
            "/* age >= 18 */ true",
            "limit >= 18",
        ] {
            assert!(propose(&SRC.replace("age >= 18", expr), "", TEST).is_none());
        }
    }
}
