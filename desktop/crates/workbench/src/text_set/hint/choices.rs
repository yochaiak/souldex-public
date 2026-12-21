//! One fixed example separates the four list decisions without a guess
//! about any of them. Only the codes leave this module.
use super::*;

const PROBE: [&str; 6] = ["", " A ", "B", "b", "é", "e\u{301}"];

// The client expands a code to this output. Check the wire convention
// independently against actual execution of every surviving rule.
fn answer(code: usize) -> Vec<&'static str> {
    let mut result = Vec::new();
    if code & 2 == 0 {
        result.push("");
    }
    result.push(if code & 1 == 0 { " A " } else { "A" });
    result.push("B");
    if code & 8 == 0 {
        result.push("b");
    }
    result.push("é");
    if code & 4 == 0 {
        result.push("e\u{301}");
    }
    result
}

fn literal(values: &[&str]) -> Option<String> {
    Some(
        serde_json::to_string(values)
            .ok()?
            .replace('\u{301}', "\\u0301"),
    )
}

fn ending(test: &str) -> &'static str {
    if test.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn assertion(failed: &Sample, returned: &[&str]) -> Option<String> {
    Some(format!(
        "{}({}({}), {})",
        failed.assertion,
        failed.callee,
        literal(&PROBE)?,
        literal(returned)?
    ))
}

impl ListHint {
    pub(crate) fn codes(&self, input: &Input) -> Option<Vec<usize>> {
        if !(2..=16).contains(&self.rules.len()) || self.primary >= 64 {
            return None;
        }
        let probe = PROBE.map(String::from);
        if self.rows.iter().any(|s| s.input == probe) {
            return None;
        }
        let failed = self.rows.get(self.failure)?;
        let eol = ending(&input.test);
        let prefix = if input.test.ends_with('\n') { "" } else { eol };
        let mut codes = Vec::new();
        let mut outputs = HashSet::new();
        for rule in &self.rules {
            let code = rule.index();
            let returned = rule.run(&probe);
            if returned != answer(code) || !outputs.insert(returned.clone()) {
                return None;
            }
            // Exercise the real suite grammar and 16 KiB byte cap with
            // exactly the line the user would review, including its EOL.
            let test = format!(
                "{}{prefix}{}{eol}",
                input.test,
                assertion(failed, &returned)?
            );
            let rows = suite(&test, &input.target, &input.test_name)?;
            let last = rows.last()?;
            if rows.len() != self.primary + 1
                || last.function != failed.function
                || last.input != probe
                || last.expected != returned
            {
                return None;
            }
            codes.push(code);
        }
        codes.sort_unstable();
        Some(codes)
    }

    // A verified task stands on its own. Remove exactly one physical line
    // in memory and keep every other byte, including any passing guard.
    pub(crate) fn revisit(input: &Input, failed_line: usize) -> Option<PriorRepair<ListRevision>> {
        Self::reconstruct_as(input, failed_line, |rule| {
            let previous = rule.index();
            let text = input.test.strip_suffix(ending(&input.test))?;
            let cut = text.rfind('\n')? + 1;
            let mut earlier = input.clone();
            earlier.test.truncate(cut);
            let (hint, _) = Self::ambiguous(&earlier, failed_line)?;
            let failed = hint.rows.get(hint.failure)?;
            if text[cut..] != assertion(failed, &answer(previous))? {
                return None;
            }
            let codes = hint.codes(&earlier)?;
            codes.contains(&previous).then(|| ListRevision {
                line: input.test.lines().count(),
                previous,
                codes,
            })
        })
    }
}
