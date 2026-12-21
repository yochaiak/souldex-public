//! Flat suites of strict comparisons on strings or string arrays. Keep
//! spelling and order after JS escape decoding. Normalization belongs to the solver.
use super::{project_path, string, HashMap, HashSet, Tokens};
use std::str::Chars;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Sample<T = Vec<String>> {
    pub function: String,
    pub assertion: String,
    pub callee: String,
    pub input: T,
    pub expected: T,
    pub line: usize,
    pub end_line: usize,
}

pub(crate) type Scalar = Sample<String>;

// The numeric lexer intentionally does not accept arrays or Unicode escapes.
// Supply the same token interface to the shared relative import resolver.
fn tokenize(mut text: &str) -> Option<Tokens<'_>> {
    if text.len() > 16 * 1024
        || text.contains(['\0', '\u{2028}', '\u{2029}'])
        || text
            .match_indices('\r')
            .any(|(i, _)| !text[i..].starts_with("\r\n"))
    {
        return None;
    }
    text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut tokens = Vec::new();
    let mut line = 1;
    while let Some(&first) = text.as_bytes().first() {
        let (len, skip) = match first {
            b' ' | b'\t' | b'\r' | b'\n' => (1, true),
            b'/' if text.starts_with("//") => (text.find('\n').unwrap_or(text.len()), true),
            b'/' if text.starts_with("/*") => (text[2..].find("*/")? + 4, true),
            b'"' | b'\'' => {
                let mut tail = text[1..].char_indices();
                loop {
                    match tail.next()? {
                        (n, c) if c == first as char => break (n + 2, false),
                        (_, '\r' | '\n') => return None,
                        (_, '\\') => {
                            if matches!(tail.next()?.1, '\r' | '\n') {
                                return None;
                            }
                        }
                        _ => {}
                    }
                }
            }
            b'{' | b'}' | b'(' | b')' | b'[' | b']' | b',' | b'.' | b';' | b'*' => (1, false),
            b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'$' => (
                text.bytes()
                    .take_while(|c| c.is_ascii_alphanumeric() || b"_$".contains(c))
                    .count(),
                false,
            ),
            _ => return None,
        };
        let (token, rest) = text.split_at(len);
        if skip {
            line += token.matches('\n').count();
        } else {
            tokens.push((token, line));
        }
        text = rest;
    }
    Some(Tokens(tokens.into_iter().peekable()))
}

fn hex(chars: &mut Chars<'_>, digits: usize) -> Option<u32> {
    (0..digits).try_fold(0, |value, _| Some(value * 16 + chars.next()?.to_digit(16)?))
}

fn unicode(chars: &mut Chars<'_>) -> Option<char> {
    if chars.as_str().starts_with('{') {
        chars.next()?;
        let n = chars.as_str().find('}')?;
        if !(1..=6).contains(&n) {
            return None;
        }
        let code = hex(chars, n)?;
        if chars.next()? != '}' {
            return None;
        }
        return char::from_u32(code);
    }
    let high = hex(chars, 4)?;
    if (0xd800..=0xdbff).contains(&high) {
        if chars.next()? != '\\' || chars.next()? != 'u' {
            return None;
        }
        let low = hex(chars, 4)?;
        if !(0xdc00..=0xdfff).contains(&low) {
            return None;
        }
        char::from_u32(0x10000 + (high - 0xd800) * 1024 + low - 0xdc00)
    } else {
        char::from_u32(high)
    }
}

fn literal(token: &str) -> Option<String> {
    let mut chars = string(token)?.chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        let value = if c != '\\' {
            c
        } else {
            match chars.next()? {
                mark @ ('\'' | '"' | '/' | '\\') => mark,
                'b' => '\x08',
                'f' => '\x0c',
                'n' => '\n',
                'r' => '\r',
                't' => '\t',
                'v' => '\x0b',
                'x' => char::from_u32(hex(&mut chars, 2)?)?,
                'u' => unicode(&mut chars)?,
                _ => return None,
            }
        };
        out.push(value);
        if value == '\0' || out.len() > 512 {
            return None;
        }
    }
    Some(out)
}

// The same type is required for the argument and result on every row,
// including peers. Select its assertion family before resolving imports.
trait TextValue: Clone + Eq + std::hash::Hash {
    const STRICT: &'static str;
    const EQUAL: &'static str;
    fn read(t: &mut Tokens<'_>) -> Option<Self>;
}

impl TextValue for String {
    const STRICT: &'static str = "strictEqual";
    const EQUAL: &'static str = "equal";

    fn read(t: &mut Tokens<'_>) -> Option<Self> {
        literal(t.0.next()?.0)
    }
}

impl TextValue for Vec<String> {
    const STRICT: &'static str = "deepStrictEqual";
    const EQUAL: &'static str = "deepEqual";

    fn read(t: &mut Tokens<'_>) -> Option<Self> {
        t.want("[")?;
        let mut values = Vec::new();
        while t.0.peek()?.0 != "]" {
            if values.len() == 64 {
                return None;
            }
            values.push(String::read(t)?);
            if !t.eat(",") {
                break;
            }
        }
        t.want("]")?;
        Some(values)
    }
}

enum Binding<'a> {
    Assert(bool),
    Compare,
    Function(&'a str),
}

fn bindings<'a, T: TextValue>(
    t: &mut Tokens<'a>,
    target: &str,
    test_name: &str,
) -> Option<HashMap<&'a str, Binding<'a>>> {
    // Imports normalize both Node module names. Preserve the raw specifier
    // to distinguish equal/deepEqual from a strict comparator. A type-only
    // declaration leaves an unmatched specifier and rejects the suite.
    let tokens = t.0.clone();
    let imports = t.imports(test_name, false)?;
    let count = tokens.len() - t.0.len();
    let mut modules = tokens.take(count).filter_map(|(s, _)| string(s));
    let mut bindings = HashMap::new();
    let mut exported = HashSet::new();
    for import in imports {
        let strict = modules.next()? == "node:assert/strict";
        for (export, local) in import.names {
            // An alias cannot turn a control statement into an assertion.
            const RESERVED: &str = "arguments await break case catch class const continue debugger \
                default delete do else enum eval export extends false finally for function if implements \
                import in instanceof interface let new null package private protected public return \
                static super switch this throw true try typeof var void while with yield";
            if RESERVED.split_ascii_whitespace().any(|word| word == local) {
                return None;
            }
            let role = if import.module == "node:assert" {
                match export {
                    "default" | "*" => Binding::Assert(strict),
                    "strict" => Binding::Assert(true),
                    name if name == T::STRICT || strict && name == T::EQUAL => Binding::Compare,
                    _ => return None,
                }
            } else if import.module == target && exported.insert(export) {
                // A mixed import may have an unused default binding.
                // Only a direct named export may be called by an assertion.
                if matches!(export, "default" | "*") {
                    continue;
                }
                Binding::Function(export)
            } else {
                return None;
            };
            bindings.insert(local, role);
        }
    }
    modules.next().is_none().then_some(bindings)
}

pub(crate) fn extract(
    test: &str,
    target: &str,
    test_name: &str,
    line: usize,
) -> Option<Vec<Sample>> {
    focused_rows(test, target, test_name, line).map(|p| p.0)
}

pub(crate) fn focused_rows(
    test: &str,
    target: &str,
    test_name: &str,
    line: usize,
) -> Option<(Vec<Sample>, usize)> {
    focused(test, target, test_name, line)
}

pub(crate) fn scalar_rows(
    test: &str,
    target: &str,
    test_name: &str,
    line: usize,
) -> Option<(Vec<Scalar>, usize)> {
    focused(test, target, test_name, line)
}

fn focused<T: TextValue>(
    test: &str,
    target: &str,
    test_name: &str,
    line: usize,
) -> Option<(Vec<Sample<T>>, usize)> {
    if line == 0 {
        return None;
    }
    // Validate the entire file, including every peer, before selecting
    // evidence for the one export at the failed assertion.
    let mut samples = parse::<T>(test, target, test_name)?;
    let function = samples
        .iter()
        .find(|s| (s.line..=s.end_line).contains(&line))?
        .function
        .clone();
    let total = samples.len();
    samples.retain(|s| s.function == function);
    Some((samples, total))
}

// A passing suite has no failed location to select one of several exports.
pub(crate) fn suite(test: &str, target: &str, test_name: &str) -> Option<Vec<Sample>> {
    let samples = parse(test, target, test_name)?;
    let first = samples.first()?;
    samples
        .iter()
        .all(|s| s.function == first.function)
        .then_some(samples)
}

/// A direct, passing suite for the same named export may disambiguate a
/// transformation. Opaque checks still run in the guest, but cannot justify
/// soliciting another answer. Reject contradictory duplicate observations.
pub(crate) fn merge_guard<T: Eq>(
    primary: &mut Vec<Sample<T>>,
    guard: Option<Vec<Sample<T>>>,
    explains: impl Fn(&Sample<T>) -> bool,
) -> Option<bool> {
    let Some(guard) = guard else {
        return Some(false);
    };
    let name = &primary.first()?.function;
    if guard.iter().any(|r| &r.function != name) {
        return Some(false);
    }
    for row in guard {
        if !explains(&row) {
            return None;
        }
        if let Some(previous) = primary.iter().find(|r| r.input == row.input) {
            if row.expected != previous.expected {
                return None;
            }
        } else {
            primary.push(row);
        }
    }
    Some(true)
}

pub(crate) fn scalar_suite(test: &str, target: &str, test_name: &str) -> Option<Vec<Scalar>> {
    parse(test, target, test_name)
}

fn parse<T: TextValue>(test: &str, target: &str, test_name: &str) -> Option<Vec<Sample<T>>> {
    if !project_path::valid(target) || target.eq_ignore_ascii_case(test_name) {
        return None;
    }
    let mut t = tokenize(test)?;
    let roles = bindings::<T>(&mut t, target, test_name)?;
    let mut samples: Vec<Sample<T>> = Vec::new();
    let mut seen = HashSet::new();
    while let Some((head, start)) = t.0.next() {
        if head == ";" {
            continue;
        }
        if samples.len() == 64 || samples.last().is_some_and(|r| r.end_line >= start) {
            return None;
        }
        // Keep the bound names and access chain, excluding arbitrary trivia.
        let mut assertion = head.to_owned();
        match roles.get(head)? {
            Binding::Assert(strict) => {
                t.want(".")?;
                let explicit = t.eat("strict");
                if explicit {
                    t.want(".")?;
                    assertion.push_str(".strict");
                }
                let method = if t.eat(T::STRICT) {
                    T::STRICT
                } else {
                    if !strict && !explicit {
                        return None;
                    }
                    t.want(T::EQUAL)?;
                    T::EQUAL
                };
                assertion.push('.');
                assertion.push_str(method);
            }
            Binding::Compare => {}
            Binding::Function(_) => return None,
        }
        t.want("(")?;
        let callee = t.name()?;
        let &Binding::Function(function) = roles.get(callee)? else {
            return None;
        };
        t.want("(")?;
        let input = T::read(&mut t)?;
        if !seen.insert((function, input.clone())) {
            return None;
        }
        t.eat(",");
        t.want(")")?;
        t.want(",")?;
        let expected = T::read(&mut t)?;
        if t.eat(",") && t.0.peek()?.0 != ")" {
            literal(t.0.next()?.0)?;
            t.eat(",");
        }
        let end_line = t.want(")")?;
        samples.push(Sample {
            function: function.to_owned(),
            assertion,
            callee: callee.to_owned(),
            input,
            expected,
            line: start,
            end_line,
        });
    }
    (!samples.is_empty()).then_some(samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str =
        "import assert from 'node:assert/strict'\nimport {labels as f} from '../src/list.ts'\n";
    const CALL: &str = "assert.deepEqual(f(['a','a']), ['a'])";
    fn read(text: &str, line: usize) -> Option<Vec<Sample>> {
        extract(text, "src/list.ts", "tests/checks.ts", line)
    }

    fn scalars(text: &str, line: usize) -> Option<Vec<Scalar>> {
        scalar_rows(text, "src/list.ts", "tests/checks.ts", line).map(|p| p.0)
    }

    #[test]
    fn scalar_focus_decodes_escapes_and_selects_the_failed_named_export() {
        let text = r#"import a, { strictEqual as eq } from 'node:assert'
import fallback, { initials as f, peer as g } from '../src/list.ts'
eq(g(''), 'empty')
// eq(f('fiction'), 'F')
a /* names */ . strict . equal(
  f(' Éva\tאב\nzoe\u0301 ',),
  'ÉאZ',
  "ignore eq(g('a'),'b')",
);
eq(f(""), "")
a.strictEqual(f('\uD83D\uDE03 \u{1F680}'), '😃🚀')
"#
        .replace('\n', "\r\n");
        let rows = scalars(&text, 6).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows[0],
            Scalar {
                function: "initials".into(),
                assertion: "a.strict.equal".into(),
                callee: "f".into(),
                input: " Éva\tאב\nzoe\u{301} ".into(),
                expected: "ÉאZ".into(),
                line: 5,
                end_line: 9,
            }
        );
        assert!(rows[1].input.is_empty() && rows[1].expected.is_empty());
        assert_eq!(rows[2].input, "😃 🚀");
        assert_eq!(rows[2].expected, "😃🚀");
        assert_eq!(scalars(&text, 9).unwrap(), rows);
        let peer = scalars(&text, 3).unwrap();
        assert_eq!(peer.len(), 1);
        assert_eq!(peer[0].function, "peer");
        for line in [0, 2, 4, 12, usize::MAX] {
            assert!(scalars(&text, line).is_none());
        }
        assert!(read(&text, 6).is_none());
    }

    #[test]
    fn scalar_evidence_requires_strict_binding_and_whole_literal_suite() {
        let text = format!("{HEADER}assert.equal(f('a'), 'A')\nassert.equal(f('b'), 'B')");
        let named = text
            .replace("assert from", "{equal as same} from")
            .replace("assert.equal", "same");
        for good in [
            text.clone(),
            named.clone(),
            text.replace("assert from", "{strict as assert} from")
                .replace("/strict", ""),
            text.replace("assert from", "* as assert from")
                .replace("/strict", "")
                .replace("assert.equal", "assert.strictEqual"),
        ] {
            assert_eq!(scalars(&good, 3).unwrap().len(), 2);
        }
        for bad in [
            text.replace("/strict", ""),
            named.replace("/strict", ""),
            text.replace("labels as f", "labels as f, labels as other"),
            text.replace("labels as f", "labels as f, other as f"),
            text.replace("import {labels", "import type {labels"),
            text.replace("../src/list.ts", "./list.ts"),
            text.replace("labels as f", "labels as eval")
                .replace("f(", "eval("),
            named.replace("same", "if"),
            text.replace("f('b')", "f('\\x61')"),
            text.replace("f('b')", "f('a')").replace("'B'", "'A'"),
            text.replace("f('b')", "f('b','c')"),
            text.replace("f('b')", "f(['b'])"),
            text.replace("f('b')", "f(value)"),
            text.replace("'B'", "value"),
            text.replace("'B'", "'B' + ''"),
            text.replace("'B'", "'\\uD800'"),
            text.replace("assert.equal(f('b')", "if(false) assert.equal(f('b')"),
            text.replace("assert.equal(f('b')", "assert.deepEqual(f('b')"),
            text.replace(")\nassert", "); assert"),
            format!("{HEADER}{CALL}"),
        ] {
            assert!(scalars(&bad, 3).is_none(), "{bad}");
        }
    }

    #[test]
    fn scalar_bounds_and_invalid_peers_apply_before_filtering() {
        let head = HEADER.replace("labels as f", "labels as f, peer as g");
        let text = format!("{head}assert.equal(f('a'),'A')\n");
        let peers = (1..64)
            .map(|i| format!("assert.equal(g('{i}'),'')\n"))
            .collect::<String>();
        assert_eq!(scalars(&format!("{text}{peers}"), 3).unwrap().len(), 1);
        for bad in [
            format!("{peers}assert.equal(g('64'),'')"),
            "assert.equal(g('b'),result())".into(),
            "assert.equal(g('b'),'B')\nassert.equal(g('\\u0062'),'B')".into(),
            format!("assert.equal(g('b'),'{}')", "א".repeat(257)),
            format!("//{}", " ".repeat(16384)),
        ] {
            assert!(scalars(&format!("{text}{bad}"), 3).is_none());
        }
    }

    #[test]
    fn public_labels_preserve_spacing_unicode_and_empty_lists() {
        let suite = include_str!("../../../../examples/repair/labels/labels.test.ts");
        let rows = extract(suite, "labels.ts", "labels.test.ts", 4).unwrap();
        assert_eq!(rows.len(), 7);
        assert!(rows.iter().all(|r| r.function == "uniqueLabels"));
        assert_eq!(rows[0].input, [" Green ", "green", "GREEN", "Blue"]);
        assert_eq!(rows[2].input, [" Café", "cafe\u{301}", "CAFÉ", "Cafe"]);
        assert_eq!(rows[3].expected, ["a\u{30a}", "a"]);
        assert_eq!(rows[4].input, [" שלום ", "", "שלום", "עולם"]);
        assert_eq!(rows[5].input, ["", "  ", "\t"]);
        assert!(rows[5].expected.is_empty());
        assert!(rows[6].input.is_empty() && rows[6].expected.is_empty());
        assert_eq!((rows[6].line, rows[6].end_line), (10, 10));
    }

    #[test]
    fn named_aliased_strict_check_resolves_multiline_crlf_and_escapes() {
        let suite = r#"import { deepStrictEqual as compare } from "node:assert";
import {
  labels as clean,
} from "../src/list.ts"
// compare(clean(['fake']), [])
compare(
  clean([
    'a\'b', "\uD83D\uDE03", '\u{1f603}', "\x41", '\\', "a//b", '/*',
  ],),
  ['😃', /* comment */ 'a\nb', 'שָׁלוֹם'],
  'skip quoted compare(clean(["x"]), [])',
);
"#
        .replace('\n', "\r\n");
        let rows = read(&suite, 8).unwrap();
        assert_eq!(rows.len(), 1);
        let one = &rows[0];
        assert_eq!(one.function, "labels");
        assert_eq!(one.assertion, "compare");
        assert_eq!(one.callee, "clean");
        assert_eq!((one.line, one.end_line), (6, 12));
        assert_eq!(one.input, ["a'b", "😃", "😃", "A", "\\", "a//b", "/*"]);
        assert_eq!(one.expected, ["😃", "a\nb", "שָׁלוֹם"]);
        for line in [0, 2, 5, 13, usize::MAX] {
            assert!(read(&suite, line).is_none());
        }
    }

    #[test]
    fn guard_suite_keeps_each_binding_without_guessing_a_failure_line() {
        let checks = "import * as verify from 'node:assert'\n\
            import {deepStrictEqual as same} from 'node:assert'\n\
            import {labels as clean} from '../src/list.ts'\n\
            verify.deepStrictEqual(clean(['first']),['first'])\n\
            verify /* no text copied */ . strict . deepEqual(clean([]),[])\n\
            same(clean(['third']),['third'])\n";
        let guard = |text: &str| suite(text, "src/list.ts", "tests/checks.ts");
        let rows = guard(checks).unwrap();
        assert_eq!(rows, read(checks, 5).unwrap());
        assert!(read(checks, 1).is_none());
        assert!(rows
            .iter()
            .all(|s| s.function == "labels" && s.callee == "clean"));
        assert_eq!(
            rows.iter()
                .map(|s| s.assertion.as_str())
                .collect::<Vec<_>>(),
            ["verify.deepStrictEqual", "verify.strict.deepEqual", "same"]
        );
        for invalid in [
            String::new(),
            HEADER.to_string(),
            format!("{HEADER}// {CALL}"),
            format!("{checks}same(clean(xs),[])"),
            checks.replace(". strict .", "."),
        ] {
            assert!(guard(&invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn failed_span_selects_only_the_called_named_export_and_its_alias() {
        let checks = "import a, { deepEqual as same } from 'node:assert/strict'\n\
            import fallback, { tags as clean, codes as list } from '../src/list.ts'\n\
            same(list(['X', 'x']), ['X', 'x'])\n\
            a.deepEqual(\n  clean(['X', 'x']),\n  ['X'])\n\
            a.deepEqual(list([' ', '']), [' ', ''])\n\
            same(clean([' ', '']), [])";
        let clean = read(checks, 5).unwrap();
        assert_eq!(clean.len(), 2);
        assert!(clean
            .iter()
            .all(|r| r.function == "tags" && r.callee == "clean"));
        assert_eq!((clean[0].line, clean[0].end_line), (4, 6));
        assert_eq!(clean[0].assertion, "a.deepEqual");
        assert_eq!(clean[0].expected, ["X"]);
        assert_eq!(clean[1].line, 8);
        assert_eq!(clean[1].assertion, "same");
        let other = read(checks, 7).unwrap();
        assert_eq!(other.len(), 2);
        assert!(other
            .iter()
            .all(|r| r.function == "codes" && r.callee == "list"));
        assert_eq!(other[0].expected, ["X", "x"]);
        assert!(read(checks, 2).is_none());
        assert!(suite(checks, "src/list.ts", "tests/checks.ts").is_none());
        let single = checks
            .lines()
            .filter(|l| !l.contains("list(["))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(
            suite(&single, "src/list.ts", "tests/checks.ts")
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn every_peer_must_be_strict_literal_and_bound_to_the_same_source() {
        let checks = "import a from 'node:assert'\n\
            import backup, { labels as clean, tags as other } from '../src/list.ts'\n\
            a.deepStrictEqual(clean(['a']),['a'])\n\
            a.deepStrictEqual(other(['b']),['b'])";
        assert_eq!(read(checks, 3).unwrap().len(), 1);
        for bad in [
            checks.replace("other(['b'])", "backup(['b'])"),
            checks.replace("other(['b'])", "other(items)"),
            checks.replace("deepStrictEqual(other", "deepEqual(other"),
            checks.replace("tags as other", "labels as other"),
            checks.replace("backup, {", "clean, {"),
            checks.replace("['a'])\na.", "['a']); a."),
            // The helper has the same basename as the selected source.
            checks.replace(
                ", tags as other } from '../src/list.ts'",
                " } from '../src/list.ts'; import { tags as other } from './list.ts'",
            ),
            format!(
                "import * as api from '../src/list.ts'; {}",
                checks.replace("other(['b'])", "api.tags(['b'])")
            ),
            format!("{checks}\na.deepStrictEqual(other(['\\u0062']),['b'])"),
            format!("{checks}\na.deepStrictEqual(clean(['a']),[])"),
        ] {
            assert!(read(&bad, 3).is_none(), "{bad}");
        }
    }

    #[test]
    fn assertion_binding_and_imports_are_exact() {
        let suite = format!("{HEADER}{CALL}");
        for good in [
            suite.clone(),
            suite
                .replace("assert from", "{strict as assert} from")
                .replace("/strict", ""),
            suite
                .replace("/strict", "")
                .replace("assert.deepEqual", "assert.strict.deepEqual"),
            suite
                .replace("/strict", "")
                .replace("deepEqual", "deepStrictEqual"),
            suite
                .replace("assert from", "{deepEqual as same} from")
                .replace("assert.deepEqual", "same"),
        ] {
            assert!(read(&good, 3).is_some(), "{good}");
        }
        for bad in [
            suite.replace("/strict", ""),
            suite
                .replace("assert from", "{deepEqual as same} from")
                .replace("assert.deepEqual", "same")
                .replace("/strict", ""),
            suite.replace("deepEqual", "strictEqual"),
            suite.replace("../src/list.ts", "./list.ts"),
            suite.replace("../src/list.ts", "../../src/list.ts"),
            suite.replace("import {labels", "import type {labels"),
            suite.replace("labels as f", "labels as f, other as f"),
            suite.replace("labels as f", "labels as f, labels as g"),
            suite.replace("labels as f", "labels as assert"),
            suite
                .replace("assert from", "{deepStrictEqual as if} from")
                .replace("assert.deepEqual", "if"),
            suite.replace("labels as f", "other"),
            suite.replace("node:assert/strict", "../src/test.ts"),
        ] {
            assert!(read(&bad, 3).is_none(), "{bad}");
        }
    }

    #[test]
    fn no_partial_suite_or_dynamic_array_evidence() {
        for bad in [
            "if (false) assert.deepEqual(f(['b']),[])",
            "const message = 'assert.deepEqual(f([]),[])'",
            "assert.deepEqual(f(list),[])",
            "assert.deepEqual(f(['b',,]),[])",
            "assert.deepEqual(f([null]),[])",
            "assert.deepEqual(f(['b',...rest]),[])",
            "assert.deepEqual(f(['b'] as const),[])",
            "assert.deepEqual(f([]), Array.from(xs))",
            "assert.deepEqual(f([new String('b')]),[])",
            "assert.deepEqual(f([\"x\"+\"y\"]),[])",
            "assert.deepEqual(f([['b']]),[])",
            "assert.deepEqual(f([`b`]),[])",
            "assert.deepEqual(f(['b']),[],message())",
            "assert.deepEqual(f(['b']),['ok']) /* missing",
            "assert.deepEqual(f(['b']),[]); assert.deepEqual(f(['c']),[])",
            "assert.deepEqual(f(['a','a']),[])",
            "assert.deepEqual(f(['\\u0061','a']),['a'])",
        ] {
            assert!(
                read(&format!("{HEADER}{CALL}\n{bad}"), 3).is_none(),
                "{bad}"
            );
        }
        for value in [
            r"\u",
            r"\u{110000}",
            r"\u{}",
            r"\uDE00",
            r"\uD83D",
            r"\uD83D\u0041",
            r"\u{d800}",
            r"\x0g",
            r"\x00",
            r"\07",
            "unclosed\\",
            "ש\nש",
            "ש\u{2028}ש",
        ] {
            assert!(
                read(&format!("{HEADER}assert.deepEqual(f(['{value}']),[])"), 3).is_none(),
                "{value:?}"
            );
        }
    }

    #[test]
    fn bounds_include_utf8_bytes_and_whole_suite_size() {
        let literal = |value: &str| format!("{HEADER}assert.deepEqual(f(['{value}']),[])");
        assert!(read(&literal(&"א".repeat(256)), 3).is_some());
        assert!(read(&literal(&"א".repeat(257)), 3).is_none());
        for count in [64, 65] {
            let many = format!("{HEADER}assert.deepEqual(f([{}]),[])", "'a',".repeat(count));
            assert_eq!(read(&many, 3).is_some(), count == 64);
            let rows = (0..count)
                .map(|i| format!("assert.deepEqual(f(['{i}']),[])\n"))
                .collect::<String>();
            assert_eq!(read(&format!("{HEADER}{rows}"), 3).is_some(), count == 64);
        }
        assert!(read(&format!("{HEADER}{CALL}{}", " ".repeat(16384)), 3).is_none());
    }
}
