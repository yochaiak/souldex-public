//! Contradictions between strict integer examples under a pure numeric rule.
use crate::{examples::Observation, Input};
use std::collections::HashSet;

fn identifier(name: &str) -> bool {
    !name.is_empty()
        && !name.as_bytes()[0].is_ascii_digit()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_$".contains(&b))
}

// A named ES export is a live binding. Even an arithmetic declaration can
// be replaced before a check by an initializer or a different function.
// For an early refusal, account for every other statement in every module.
// Unknown syntax simply restores the ordinary candidate verification path.
pub(super) fn fixed_module(
    input: &Input,
    declaration: std::ops::RangeInclusive<usize>,
) -> Option<()> {
    fixed_export(input, declaration, None)
}

// For new proofs, also check that no other top-level binding
// shadows this export. Keep the previous replay grammar for existing proofs.
pub(super) fn fixed_export(
    input: &Input,
    declaration: std::ops::RangeInclusive<usize>,
    export: Option<&str>,
) -> Option<()> {
    let mut declared = HashSet::new();
    if let Some(name) = export {
        declared.insert(name);
    }
    let mut constants = HashSet::new();
    for dep in &input.dependencies {
        for line in dep.text.lines().map(str::trim).filter(|s| !s.is_empty()) {
            let (name, value) = line.strip_prefix("export const ")?.split_once('=')?;
            let name = name.trim();
            let value = value.trim_end_matches(';').trim();
            if !identifier(name) || value.parse::<i64>().ok()?.to_string() != value {
                return None;
            }
            if !constants.insert((dep.name.as_str(), name)) && export.is_some() {
                return None;
            }
        }
    }
    let mut imported = HashSet::new();
    let mut rest = input
        .source
        .lines()
        .enumerate()
        .filter(|(index, _)| !declaration.contains(index))
        .map(|(_, line)| line.trim())
        .filter(|s| !s.is_empty());
    while let Some(line) = rest.next() {
        if line.starts_with("import ") {
            let import = crate::examples::constant_import(line, &input.target)?;
            for (name, alias) in import.names {
                if !constants.contains(&(import.module.as_str(), name))
                    || !imported.insert(alias)
                    || (export.is_some() && !declared.insert(alias))
                {
                    return None;
                }
            }
            continue;
        }
        // A separate parameterless getter may expose an imported constant.
        let (name, after) = line.strip_prefix("export function ")?.split_once("()")?;
        if !identifier(name.trim())
            || !matches!(after.trim(), "{" | ": number {")
            || (export.is_some() && !declared.insert(name.trim()))
        {
            return None;
        }
        let value = rest
            .next()?
            .strip_prefix("return ")?
            .trim_end_matches(';')
            .trim();
        if !imported.contains(value) || !matches!(rest.next()?, "}" | "};") {
            return None;
        }
    }
    Some(())
}

#[derive(serde::Serialize, Debug, PartialEq, Eq)]
pub(crate) struct Conflict {
    pub function: String,
    pub args: Vec<i64>,
    pub primary_line: usize,
    pub primary_expected: i64,
    pub regression_line: usize,
    pub regression_expected: i64,
}

pub(crate) fn detect(input: &Input, failed_line: usize) -> Option<Conflict> {
    read_pair(input, failed_line, false).map(|(pair, _, _)| pair)
}

// Keep the parsed suites for a separate check against the original rule.
// Historical conflict_v1 records only used the pair.
pub(crate) fn witnesses(
    input: &Input,
    failed_line: usize,
) -> Option<(Conflict, Vec<Observation>, Vec<Observation>)> {
    read_pair(input, failed_line, true)
}

fn read_pair(
    input: &Input,
    failed_line: usize,
    require_primary_prefix: bool,
) -> Option<(Conflict, Vec<Observation>, Vec<Observation>)> {
    use crate::examples::strict_examples;

    let guard = input.regression.as_ref()?;
    if !input.tree || input.replacement.is_some() || failed_line == 0 {
        return None;
    }
    input.validate().ok()?;
    let primary = if require_primary_prefix {
        crate::examples::conflict_primary(input, failed_line)?
    } else {
        strict_examples(input, &input.test, &input.test_name)?
    };
    let mut failing = primary
        .iter()
        .filter(|r| (r.line..=r.end_line).contains(&failed_line));
    let failed = failing.next()?;
    if failing.next().is_some() {
        return None;
    }
    let regression = strict_examples(input, &guard.text, &guard.name)?;
    let mut same = regression
        .iter()
        .filter(|r| r.function == failed.function && r.args == failed.args);
    let other = same.next()?;
    if same.next().is_some() || other.expected == failed.expected {
        return None;
    }
    let pair = Conflict {
        function: failed.function.clone(),
        args: failed.args.clone(),
        primary_line: failed.line,
        primary_expected: failed.expected,
        regression_line: other.line,
        regression_expected: other.expected,
    };
    Some((pair, primary, regression))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PRIMARY: &str = include_str!("../../../examples/repair/dispatch/tests/quote.test.ts");
    const GUARD: &str =
        include_str!("../../../examples/repair/dispatch/tests/guard/retained.test.ts");
    const CONFLICT: &str = "assert.equal(freightCents(1,0,0),70)";

    fn fixture(last: &str) -> Input {
        serde_json::from_value(json!({
            "tree":true,
            "target":"src/rates/total.ts",
            "source":include_str!("../../../examples/repair/dispatch/src/rates/total.ts"),
            "test_name":"tests/quote.test.ts", "test":PRIMARY,
            "regression":{"name":"tests/guard/retained.test.ts","text":format!("{GUARD}\n{last}")},
            "dependencies":[{"name":"src/policy/base.ts","text":"export const floorCents = 20"}]
        }))
        .unwrap()
    }

    #[test]
    fn early_refusal_requires_an_inert_surrounding_module() {
        let original = fixture(CONFLICT);
        let check = |i: &Input| crate::synthesis::incompatible(i, 5).is_some();
        let current = |i: &Input| crate::synthesis::cross_conflict(i, 5).is_some();
        assert!(check(&original));
        assert!(current(&original));
        let mut input = original.clone();
        input.source = input
            .source
            .replace("floorCents }", "floorCents as floor }")
            .replace("return floorCents", "return floor;");
        assert!(check(&input));
        assert!(current(&input));
        for extra in [
            "freightCents = x => x",
            r"freight\u0043ents = x => x",
            "export function init() { freightCents = legacy }",
            "import { floorCents as f } from '../policy/base.ts'; init()",
            "export const setup = init()",
        ] {
            input.source = format!("{}\n{extra}", original.source);
            assert!(!check(&input), "{extra}");
            assert!(!current(&input), "{extra}");
        }
        input.source = original
            .source
            .replace("return floorCents", "return floorCents()");
        assert!(!check(&input));
        assert!(!current(&input));
        for dep in [
            "export const floorCents = 20; init()",
            "export let floorCents = 20",
            "export const floorCents = init()",
            "export const floorCents = 20\nimport './init.ts'",
        ] {
            let mut other = original.clone();
            other.dependencies[0].text = dep.to_string();
            assert!(!check(&other), "{dep}");
            assert!(!current(&other), "{dep}");
        }
    }

    #[test]
    fn aliases_and_multiline_span_bind_only_the_observed_literal_conflict() {
        let mut input = fixture(CONFLICT);
        let expected = Conflict {
            function: "freightCents".into(),
            args: vec![1, 0, 0],
            primary_line: 5,
            primary_expected: 95,
            regression_line: 9,
            regression_expected: 70,
        };
        for n in 5..=9 {
            assert_eq!(detect(&input, n).as_ref(), Some(&expected));
            assert_eq!(
                crate::synthesis::cross_conflict(&input, n).as_ref(),
                Some(&expected)
            );
        }
        for n in [0, 1, 4, 10, 500] {
            assert_eq!(detect(&input, n), None);
        }
        input.test = input.test.replace('\n', "\r\n");
        assert_eq!(detect(&input, 5), Some(expected));
        assert!(detect(&fixture(""), 5).is_none());
    }

    #[test]
    fn only_v2_requires_a_replayable_primary_prefix_before_the_failure() {
        let mut input = fixture(CONFLICT);
        let header = PRIMARY
            .replace("as quote }", "as quote, minimumCents }")
            .replace(
                "\n\n",
                "\nimport { floorCents } from '../src/policy/base.ts'\n",
            );
        let prefix = "assert.equal(quote(0, 0, 0), 20)";
        let expected = detect(&input, 5).unwrap();
        for earlier in [
            r"assert.equal(minimumCents(), 21, 'earlier\nat /work/tests/quote.test.ts:5:1')",
            r"assert.equal(quote(0, 2, 0), floorCents, 'earlier\nat /work/tests/quote.test.ts:5:1')",
        ] {
            input.test = header.replace(prefix, earlier);
            assert_eq!(detect(&input, 5).as_ref(), Some(&expected));
            assert!(crate::synthesis::cross_conflict(&input, 5).is_none());
            // The same-test parser already requires every row to be literal.
            input.test.push_str("\nassert.equal(quote(1,0,0),70)");
            assert!(crate::examples::repeated_examples(&input).is_none());
        }
        input.test = format!("{header}\nassert.equal(minimumCents(), 20)");
        assert_eq!(crate::synthesis::cross_conflict(&input, 5), Some(expected));
    }

    #[test]
    fn strict_forms_and_zero_are_supported_without_coercion() {
        let primary = "import {strict as a} from 'node:assert'\nimport { freightCents as quote } from '../src/rates/total.ts'\na.equal(quote(-3,4),0)";
        for (binding, invocation) in [
            ("assert from 'node:assert'", "assert.strict.equal"),
            ("* as a from 'node:assert'", "a.strictEqual"),
            ("{strictEqual as same} from 'node:assert'", "same"),
            ("{equal as same} from 'node:assert/strict'", "same"),
        ] {
            let mut q = fixture("");
            q.test = primary.to_owned();
            q.regression.as_mut().unwrap().text=format!("import {binding}\nimport {{freightCents as sum}} from '../../src/rates/total.ts'\n{invocation}(sum(-3,4),-7)");
            let c = detect(&q, 3).unwrap();
            assert_eq!((c.primary_expected, c.regression_expected), (0, -7));
            assert_eq!(c.args, [-3, 4]);
        }
    }

    #[test]
    fn matching_spelling_does_not_authorize_loose_or_wrong_bindings() {
        let input = fixture(CONFLICT);
        let guard = &input.regression.as_ref().unwrap().text;
        for bad in [
            guard.replace("node:assert/strict", "node:assert"),
            guard.replace("import assert", "import type assert"),
            guard.replace("import { freightCents", "import type { freightCents"),
            guard.replace("minimumCents }", "minimumCents, freightCents as alias }"),
            guard.replace("policy/base.ts", "rates/total.ts?raw"),
            guard.replace("../../src/rates/total.ts", "../../src/policy/base.ts"),
            guard.replace("../../src/rates/total.ts", "../../../src/rates/total.ts"),
            guard.replace("../../src/rates/total.ts", "./total.ts"),
            guard
                .replace("import assert", "import {equal as assert}")
                .replace("node:assert/strict", "node:assert")
                .replace("assert.equal(", "assert("),
        ] {
            let mut q = input.clone();
            q.regression.as_mut().unwrap().text = bad.clone();
            assert!(detect(&q, 5).is_none(), "{bad}");
        }
        let mut q = input.clone();
        q.test = q
            .test
            .replace("node:assert/strict", "node:assert")
            .replace("assert.strictEqual(", "assert.equal(");
        assert!(detect(&q, 5).is_none());
        // Existing proposal extraction intentionally has a broader grammar.
        assert!(crate::examples::extract_from(&q.test, &q.target, &q.test_name).is_some());
    }

    #[test]
    fn no_values_from_repeats_expressions_comments_or_opaque_bindings() {
        for bad in [
            "// assert.equal(freightCents(1,0,0),70)",
            "if (enabled) assert.equal(freightCents(1,0,0),70)",
            "setup(); assert.equal(freightCents(1,0,0),70)",
            "assert.equal(freightCents(1,0,0),70); assert.equal(freightCents(2,0,0),120)",
            "assert.equal(freightCents(1,0,0),70)\nassert.equal(freightCents(1,0,0),70)",
            "assert.equal(freightCents(1,0,0),floorCents)\nassert.equal(freightCents(1,0,0),70)",
            "assert.equal(freightCents(1,0,0),floorCents)",
            "assert.equal(freightCents(1,0,0),minimumCents())",
            "assert.equal(freightCents(1,0,0),{valueOf(){return 70}})",
            "assert.equal(freightCents(1,0,0),'70')",
            "assert.equal(freightCents(1,0,0),70 as number)",
            "assert.equal(freightCents(1,0,0),70n)",
            "assert.equal(freightCents(1,0,0),9007199254740992)",
            "assert.equal(freightCents(1,0,-0),70)",
            "assert.equal(freightCents(1,0,0),95)",
            "assert.equal(freightCents(1,0,1),70)",
            "assert.equal(freightCents(1,0,0),70",
        ] {
            assert_eq!(detect(&fixture(bad), 5), None, "{bad}");
        }
        let mut q = fixture(CONFLICT);
        q.test.push_str("\nassert.equal(quote(1,0,0),95)");
        assert_eq!(detect(&q, 5), None);
        let mut q = fixture(CONFLICT);
        q.test = q.test.replace("quote(1, 0, 0)", "quote(1000001, 0, 0)");
        q.regression.as_mut().unwrap().text =
            GUARD.to_owned() + "\nassert.equal(freightCents(1000001,0,0),70)";
        assert_eq!(detect(&q, 5), None);
    }
}
