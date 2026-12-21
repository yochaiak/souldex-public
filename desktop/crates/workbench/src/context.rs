//! Select one contiguous, addressable region. Never splice distant matches
//! together: line addresses must resolve against the original file verbatim.
use anyhow::{ensure, Result};
use std::collections::HashSet;

const BYTES: usize = 9_000;
const LINES: usize = 170;

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '$')))
        .filter(|s| !s.is_empty())
}

/// Prefer definitions of identifiers visible in the test (including named
/// imports), the goal or a failure frame. A common keyword is not an anchor.
fn anchors(text: &str) -> HashSet<&str> {
    const COMMON: &[&str] = &[
        "a",
        "an",
        "the",
        "of",
        "in",
        "to",
        "is",
        "and",
        "or",
        "import",
        "from",
        "as",
        "require",
        "export",
        "default",
        "function",
        "const",
        "let",
        "var",
        "class",
        "new",
        "this",
        "return",
        "if",
        "else",
        "for",
        "async",
        "await",
        "throw",
        "true",
        "false",
        "null",
        "undefined",
        "string",
        "number",
        "boolean",
        "type",
        "void",
        "test",
        "node",
        "assert",
        "strict",
        "ts",
        "js",
        "mts",
        "mjs",
        "at",
        "Error",
        "AssertionError",
    ];
    words(text)
        .filter(|w| !w.starts_with(|c: char| c.is_numeric()) && !COMMON.contains(w))
        .collect()
}

pub fn excerpt<'a>(source: &'a str, goal: &str, test: &str, observed: &str) -> Result<&'a str> {
    ensure!(!source.trim().is_empty(), "empty source");
    if source.len() <= BYTES && source.lines().count() <= LINES {
        return Ok(source);
    }

    let (goal, test, observed) = (anchors(goal), anchors(test), anchors(observed));
    let mut offsets = vec![0];
    let (mut first, mut end, mut best) = (0, 0, 0);
    for (n, line) in source.split_inclusive('\n').enumerate() {
        offsets.push(offsets[n] + line.len());
        let line = line.trim_start();
        if line.starts_with("//") || line.starts_with("/*") || line.starts_with('*') {
            continue;
        }
        let mut definition = false;
        for word in words(line) {
            let score = 4 * u8::from(goal.contains(word))
                + 2 * u8::from(test.contains(word))
                + u8::from(observed.contains(word));
            let score = if definition && score != 0 {
                score + 8
            } else {
                score
            };
            if score > best {
                best = score;
                first = n;
            }
            if score == best {
                end = n + 1;
            }
            definition = matches!(word, "function" | "const" | "let" | "var" | "class");
        }
    }
    ensure!(best > 0, "no source anchor; name the function in the task");
    let fits = |a: usize, b: usize| b - a <= LINES && offsets[b] - offsets[a] <= BYTES;
    ensure!(
        fits(first, end),
        "matches too broad; narrow the task or source"
    );

    // Keep all tied anchors and expand on whole lines. Prefer the function
    // body after a definition while retaining context from above it.
    loop {
        let before = (first, end);
        for _ in 0..2 {
            if end + 1 < offsets.len() && fits(first, end + 1) {
                end += 1;
            }
        }
        if first > 0 && fits(first - 1, end) {
            first -= 1;
        }
        if before == (first, end) {
            break;
        }
    }
    // Repeated identical line comments on the edges can crowd the actual
    // function out of a token budget. Keep two and fall back on ambiguity.
    let expanded = &source[offsets[first]..offsets[end]];
    let line = |i: usize| &source[offsets[i]..offsets[i + 1]];
    for leading in [true, false] {
        let edge = if leading { first } else { end - 1 };
        if !line(edge).trim_start().starts_with("//") {
            continue;
        }
        let n = (0..end - first)
            .take_while(|&d| line(if leading { first + d } else { end - 1 - d }) == line(edge))
            .count();
        if n >= 8 {
            if leading {
                first += n - 2
            } else {
                end -= n - 2
            }
        }
    }
    let shorter = &source[offsets[first]..offsets[end]];
    let selected = if source.find(shorter) == source.rfind(shorter) {
        shorter
    } else {
        expanded
    };
    // find + rfind also catches overlapping copies in repetitive files.
    ensure!(
        source.find(selected) == source.rfind(selected),
        "ambiguous excerpt"
    );
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_file_is_preserved_byte_for_byte() {
        let src = "export const π = 3.14;\r\n// סוף";
        assert_eq!(excerpt(src, "", "", "").unwrap(), src);
        assert!(excerpt("", "", "", "").is_err());
    }

    #[test]
    fn named_import_centers_large_utf8_file_on_whole_lines() {
        let pad = "// נתונים 🧩".repeat(14) + "\r\n";
        let target = "export function price() {\r\n  return 12;\r\n}\r\n";
        let src = format!("{}{}{}", pad.repeat(100), target, pad.repeat(100));
        let selected = excerpt(&src, "fix", "import {price as p} from './p.ts'", "").unwrap();
        assert!(selected.contains(target));
        assert!(selected.len() <= BYTES && selected.lines().count() <= LINES);
        assert_eq!(src.matches(selected).count(), 1);
        assert!(selected.starts_with("// ") && selected.ends_with("\r\n"));
    }

    #[test]
    fn distant_ties_need_disambiguation() {
        let src = format!(
            "export const left = 1;\n{}export const right = 2;",
            "\n".repeat(300)
        );
        let test = "import {left, right} from './lib.ts'";
        assert!(excerpt(&src, "", test, "").is_err());
        let selected = excerpt(&src, "", test, "at right (lib.ts:302:1)").unwrap();
        assert!(selected.ends_with("export const right = 2;"));
        assert_eq!(selected.lines().count(), LINES);
        assert!(!selected.contains("left"));
    }

    #[test]
    fn oversized_or_unrelated_source_cannot_be_edited() {
        let src = format!("export function total() {{ {} }}\n", "x".repeat(BYTES));
        assert!(excerpt(&src, "total", "", "").is_err());
        assert!(excerpt(
            &"export const other = 1;\n".repeat(200),
            "fix total",
            "",
            ""
        )
        .is_err());
    }
}

/// A diagnostic is a relevance hint only. It must point into the selected
/// test and cannot change the editable filename or the checks run in the VM.
pub struct TestView {
    pub text: String,
    pub anchors: String,
    pub line: Option<usize>,
}

fn failure_line(test: &str, name: &str, obs: &serde_json::Value) -> Option<usize> {
    if obs.get(1)?.as_str()? != "ERR_ASSERTION" {
        return None;
    }
    diagnostic_line(test, name, obs.get(3)?.as_str()?)?.checked_sub(1)
}

// A line displayed to the user must name this exact test. Accept a direct
// location or one Node stack frame, never a substring of an error message.
pub(super) fn diagnostic_line(test: &str, name: &str, frame: &str) -> Option<usize> {
    if frame.chars().any(char::is_control) {
        return None;
    }
    let location = if let Some(at) = frame.strip_prefix("at ") {
        let at = at.strip_prefix("async ").unwrap_or(at);
        if let Some((function, rest)) = at.split_once(" (") {
            if function.is_empty() || function.contains(['(', ')', '/', ':']) {
                return None;
            }
            rest.strip_suffix(')')?
        } else {
            at
        }
    } else {
        frame
    };
    let (prefix, col) = location.rsplit_once(':')?;
    let (path, row) = prefix.rsplit_once(':')?;
    let path = path.strip_prefix("file://").unwrap_or(path);
    if path.strip_prefix("/work/")? != name
        || ![row, col]
            .iter()
            .all(|n| n.bytes().all(|c| c.is_ascii_digit()))
        || col.parse::<usize>().ok()? == 0
    {
        return None;
    }
    let row = row.parse::<usize>().ok()?;
    (row > 0 && row <= test.lines().count()).then_some(row)
}

pub fn test_view(test: &str, name: &str, obs: &serde_json::Value) -> Result<TestView> {
    const LIMIT: usize = 4200;
    let lines: Vec<_> = test.split_inclusive('\n').collect();
    let focus = failure_line(test, name, obs);
    let mut anchors = obs.to_string();
    if let Some(i) = focus {
        anchors.push('\n');
        anchors.push_str(lines[i]);
    }
    let text = if test.len() <= LIMIT {
        test.to_owned()
    } else if let Some(i) = focus {
        // Include a contiguous neighborhood plus the opening imports. Never
        // silently omit a long failing assertion or split a UTF-8 character.
        let mut start = i;
        let mut end = i + 1;
        let mut bytes = lines[i].len();
        ensure!(
            bytes <= LIMIT - 100,
            "Failing assertion exceeds the test context. Split the assertion across lines."
        );
        for _ in 0..8 {
            if start > 0 && bytes + lines[start - 1].len() <= LIMIT - 600 {
                start -= 1;
                bytes += lines[start].len();
            }
            if end < lines.len() && bytes + lines[end].len() <= LIMIT - 600 {
                bytes += lines[end].len();
                end += 1;
            }
        }
        let mut text = String::new();
        for line in &lines[..start] {
            if text.len() + line.len() > 500
                || text.len() + line.len() + bytes + 100 > LIMIT
                || !line.trim_start().starts_with("import ")
            {
                break;
            }
            text.push_str(line);
        }
        text.push_str(&format!(
            "// Test excerpt, lines {}–{}. Failure on line {}.\n",
            start + 1,
            end,
            i + 1
        ));
        for line in &lines[start..end] {
            text.push_str(line)
        }
        text
    } else {
        let mut end = LIMIT - 32;
        while !test.is_char_boundary(end) {
            end -= 1
        }
        format!("{}\n// Remaining lines omitted", &test[..end])
    };
    Ok(TestView {
        text,
        anchors,
        line: focus.map(|i| i + 1),
    })
}

#[cfg(test)]
mod packet_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn display_line_requires_one_frame_for_the_exact_relative_test() {
        let number = |frame| diagnostic_line("test\r\nassert\r\n", "tests/guard.ts", frame);
        for frame in [
            "at file:///work/tests/guard.ts:2:1",
            "at fn (/work/tests/guard.ts:2:12)",
            "/work/tests/guard.ts:2:6",
        ] {
            assert_eq!(number(frame), Some(2));
        }
        for frame in [
            "at file:///work/guard.ts:2:1",
            "at file:///work/tests/Guard.ts:2:1",
            "at file:///work/tests/guard.ts:3:1",
            "at file:///work/tests/guard.ts:0:1",
            "at file:///work/tests/guard.ts:1:0",
            "at file:///work/tests/guard.ts:+1:1",
            "at /work/tests/guard.ts:2:1)",
            "message at /work/tests/guard.ts:2:1",
            "at /work/else.ts:1:1\nat /work/tests/guard.ts:2:1",
            "at file:///work/tests/guard.ts",
        ] {
            assert_eq!(number(frame), None, "{frame}");
        }
    }

    #[test]
    fn late_assertion_is_visible_and_breaks_ties() {
        let src = format!(
            "export function decoy(){{}}\n{}export function total(){{}}\n",
            "// עוד נתונים\n".repeat(260)
        );
        let suite = format!(
            "import {{decoy,total}} from './calc.ts'\n{}assert.equal(total(1), 7)\n",
            "assert.equal(decoy(),0)\n".repeat(200)
        );
        let obs = json!([
            false,
            "ERR_ASSERTION",
            "bad",
            "at fn (file:///work/calc.test.ts:202:8)"
        ]);
        let view = test_view(&suite, "calc.test.ts", &obs).unwrap();
        assert_eq!(view.line, Some(202));
        assert!(view.text.starts_with("import ") && view.text.contains("total(1)"));
        assert!(view.text.len() <= 4200);
        let chosen = excerpt(&src, "fix", &suite, &view.anchors).unwrap();
        assert!(chosen.contains("function total") && !chosen.contains("function decoy"));
    }

    #[test]
    fn wrong_file_invalid_positions_and_no_frame_are_ignored() {
        let text = "assert.ok(outcome)\n";
        for frame in [
            "at /work/other.ts:1:1",
            "/work/x.ts:0:1",
            "bad/work/x.ts:1:1",
            "/work/x.ts:2:1",
            "/work/x.ts:1:0",
            "/work/x.ts:1:1junk",
            "message at /work/x.ts:1:1",
            "at /work/x.ts:1:1)",
        ] {
            let packet =
                test_view(text, "x.ts", &json!([false, "ERR_ASSERTION", "bad", frame])).unwrap();
            assert_eq!(packet.line, None);
            assert_eq!(packet.text, text);
        }
        let big = "א".repeat(6000);
        assert!(test_view(
            &big,
            "x.ts",
            &json!([false, "ERR_ASSERTION", "bad", "at /work/x.ts:1:1"])
        )
        .is_err());
        assert!(test_view(&big, "x.ts", &json!([])).unwrap().text.len() <= 4200);
    }
}
