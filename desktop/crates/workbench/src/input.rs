use super::*;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Dependency {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub target: String,
    pub source: String,
    pub test_name: String,
    pub test: String,
    // Omitting an empty list preserves existing local-files-v1 digests.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<Dependency>,
    #[serde(
        default,
        deserialize_with = "tree_only",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub tree: bool,
    #[serde(
        default,
        deserialize_with = "present_file",
        skip_serializing_if = "Option::is_none"
    )]
    pub regression: Option<Dependency>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<String>,
}

fn tree_only<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    match bool::deserialize(d)? {
        true => Ok(true),
        false => Err(serde::de::Error::custom("Omit tree or set it to true")),
    }
}
fn present_file<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Dependency>, D::Error> {
    Dependency::deserialize(d).map(Some)
}

pub fn valid_name(name: &str) -> bool {
    name.len() <= 128
        && !name.contains("node_modules")
        && !name.eq_ignore_ascii_case("check.ts")
        && name.split('.').all(|p| {
            !p.is_empty()
                && p.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        })
        && matches!(
            name.rsplit_once('.'),
            Some((_, "js" | "ts" | "mjs" | "mts"))
        )
}

/// Require the canonical byte order in stored snapshots and task metadata.
/// Case aliases are rejected even when non-adjacent after the sort.
pub fn valid_layout<'a>(target: &str, test: &str, names: impl Iterator<Item = &'a str>) -> bool {
    if !valid_name(target) || !valid_name(test) || target.eq_ignore_ascii_case(test) {
        return false;
    }
    let mut seen = std::collections::HashSet::new();
    let mut prior = None;
    for name in names {
        if seen.len() == 12
            || !valid_name(name)
            || name.eq_ignore_ascii_case(target)
            || name.eq_ignore_ascii_case(test)
            || prior.is_some_and(|p| name <= p)
            || !seen.insert(name.to_ascii_lowercase())
        {
            return false;
        }
        prior = Some(name);
    }
    true
}

fn check_text(name: &str, text: &str, limit: usize) -> Result<()> {
    ensure!(
        !text.trim().is_empty() && text.len() <= limit && !text.contains('\0'),
        "Invalid or oversized text in {name}"
    );
    if text.contains('\r') {
        ensure!(
            !text.replace("\r\n", "").contains(['\r', '\n']),
            "Use consistent LF or CRLF lines in {name}"
        );
    }
    Ok(())
}

impl Input {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.dependencies.len() <= 12,
            "Attach up to 12 supporting files."
        );
        let names = self.dependencies.iter().map(|d| d.name.as_str());
        if self.tree {
            let paths = names.collect::<Vec<_>>();
            ensure!(
                project_path::layout(
                    &self.target,
                    &self.test_name,
                    self.regression.as_ref().map(|f| f.name.as_str()),
                    &paths
                ) && paths.windows(2).all(|pair| pair[0] < pair[1]),
                "Invalid or overlapping project paths"
            );
            if let Some(file) = &self.regression {
                check_text(&file.name, &file.text, 16 * 1024)?;
            }
            ensure!(
                ![&self.source, &self.test]
                    .into_iter()
                    .chain(self.replacement.as_ref())
                    .chain(
                        self.regression
                            .iter()
                            .chain(self.dependencies.iter())
                            .map(|d| &d.text)
                    )
                    .any(|text| project_path::sensitive(text)),
                "Project selection may contain credentials"
            );
        } else {
            ensure!(
                self.regression.is_none() && valid_layout(&self.target, &self.test_name, names),
                "Choose distinct TS or JS filenames without paths or spaces. check.ts is reserved."
            );
        }
        check_text(&self.target, &self.source, 96 * 1024)?;
        check_text(&self.test_name, &self.test, 16 * 1024)?;
        if let Some(replacement) = &self.replacement {
            check_text(&self.target, replacement, 96 * 1024)?;
            ensure!(
                replacement != &self.source,
                "The replacement matches the original source."
            );
            ensure!(
                replacement.ends_with('\n') == self.source.ends_with('\n')
                    // One unterminated line has no line ending style to compare.
                    // If a single-line original expands, default to LF.
                    && (!replacement.contains('\n') ||
                        replacement.contains("\r\n") == self.source.contains("\r\n")),
                "Preserve the original line endings and final newline."
            );
        }
        let mut bytes = 0;
        for file in &self.dependencies {
            check_text(&file.name, &file.text, 48 * 1024)?;
            bytes += file.text.len();
            ensure!(
                bytes <= 160 * 1024,
                "Supporting files exceed 160 KiB combined."
            );
        }
        Ok(())
    }
    pub fn digest(&self, goal: &str, parent: Option<&str>) -> Result<String> {
        self.validate()?;
        let bytes = match (parent, self.replacement.is_some()) {
            (None, false) if self.tree => serde_json::to_vec(&("project-tree-v1", goal, self))?,
            (Some(id), true) if self.tree => {
                serde_json::to_vec(&("manual-tree-v1", id, goal, self))?
            }
            (None, false) => serde_json::to_vec(&("local-files-v1", goal, self))?,
            (Some(id), true) => serde_json::to_vec(&("manual-files-v1", id, goal, self))?,
            _ => bail!("Inconsistent manual task snapshot"),
        };
        Ok(hash(bytes))
    }

    pub fn manual_patch(&self) -> Result<String> {
        self.validate()?;
        let replacement = self.replacement.as_deref().context("Missing replacement")?;
        self.exact_patch(replacement)
    }

    // Reconstruct a stored candidate at its recorded line, never at an
    // approximate match. Regeneration checks both hunk counts, the exact
    // context, paths, line endings and termination before accepting the bytes.
    pub(super) fn replay_patch(&self, patch: &str) -> Option<String> {
        if patch.len() > 65_536 {
            return None;
        }
        let (old, new) = fragments(patch, &self.target)?;
        let first = patch
            .lines()
            .nth(2)?
            .strip_prefix("@@ -")?
            .split_once(',')?
            .0
            .parse::<usize>()
            .ok()?;
        let at = std::iter::once(0)
            .chain(self.source.match_indices('\n').map(|(pos, _)| pos + 1))
            .nth(first.checked_sub(1)?)?;
        let tail = self.source[at..].strip_prefix(&old)?;
        let updated = [&self.source[..at], &new, tail].concat();
        (self.exact_patch(&updated).ok()? == patch).then_some(updated)
    }

    fn exact_patch(&self, replacement: &str) -> Result<String> {
        // User text is literal. It must never go through a model line resolver
        // or heuristic clipping, even when a line starts with an address.
        let proposal = patch::Proposal {
            label: "repair".into(),
            diagnosis: "User-supplied source".into(),
            search: self.source.replace("\r\n", "\n"),
            replacement: replacement.replace("\r\n", "\n"),
        };
        let (updated, diff) = render(
            &self.target,
            &proposal.search,
            &proposal,
            self.source.contains("\r\n"),
        )?;
        ensure!(
            updated == replacement,
            "Patch did not reproduce the submitted bytes"
        );
        Ok(diff)
    }
    pub fn job(&self) -> Value {
        self.make_job(&self.test_name, &self.test)
    }
    pub fn regression_job(&self) -> Option<Value> {
        self.regression
            .as_ref()
            .map(|d| self.make_job(&d.name, &d.text))
    }
    fn make_job(&self, name: &str, text: &str) -> Value {
        let mut job = json!({"file":self.target, "public":[true]});
        job["files"] = checks::files(&self.target, name, text);
        if self.tree {
            job["test_name"] = json!(name);
        }
        for file in &self.dependencies {
            job["files"][file.name.as_str()] = Value::String(file.text.clone());
        }
        job
    }
}

// Only our own single-hunk format is accepted. Re-render the origin and
// compare both its full patch and the tested candidate's byte digest. Never
// invoke a shell, a fuzzy matcher or an external patch parser.
pub(super) fn fragments(patch: &str, name: &str) -> Option<(String, String)> {
    let mut lines = patch
        .strip_prefix(&format!("--- a/{name}\n+++ b/{name}\n"))?
        .split_inclusive('\n')
        .peekable();
    if !lines.next()?.starts_with("@@ -") {
        return None;
    }
    let mut old = String::new();
    let mut new = String::new();
    while let Some(line) = lines.next() {
        let mut content = line.get(1..)?;
        if lines.peek() == Some(&"\\ No newline at end of file\n") {
            lines.next();
            content = content.strip_suffix('\n')?;
        }
        match line.as_bytes().first()? {
            b' ' => {
                old.push_str(content);
                new.push_str(content)
            }
            b'-' => old.push_str(content),
            b'+' => new.push_str(content),
            _ => return None,
        }
    }
    (!old.trim().is_empty() && old != new).then_some((old, new))
}

pub fn apply(
    name: &str,
    original: &str,
    excerpt: &str,
    proposal: patch::Proposal,
) -> Result<(String, String)> {
    ensure!(
        (valid_name(name) || project_path::valid(name)) && proposal.label == "repair",
        "Expected one scoped repair"
    );
    let crlf = original.contains("\r\n");
    let source = original.replace("\r\n", "\n");
    let normalized = excerpt.replace("\r\n", "\n");
    let span = patch::Span::bind(&source, &normalized)?;
    let resolved = span.resolve(proposal)?;
    render(name, &source, &resolved, crlf)
}

// Bind the diff implementation's single editable slot to this validated
// snapshot. Replace only the two headers, leaving hunk content untouched.
fn render(
    name: &str,
    source: &str,
    resolved: &patch::Proposal,
    crlf: bool,
) -> Result<(String, String)> {
    let (updated, mut diff) = patch::apply("invoice.ts", source, resolved)?;
    // The shared renderer compares lines without their terminators. When
    // extending or shortening an unterminated file at a whole-line boundary,
    // its last shared line changes termination. Keep the hunk counts and
    // preceding context, but emit that line on each side of the change.
    let (short, long) = if source.len() < updated.len() {
        (source, updated.as_str())
    } else {
        (updated.as_str(), source)
    };
    if !source.ends_with('\n')
        && !short.is_empty()
        && long
            .strip_prefix(short)
            .is_some_and(|suffix| suffix.starts_with('\n'))
    {
        let last_context = diff.rfind("\n ").context("Missing final context line")? + 1;
        diff.truncate(last_context);
        let from = short.rfind('\n').map_or(0, |i| i + 1);
        for (op, version) in [('-', source), ('+', updated.as_str())] {
            for line in version[from..].split_inclusive('\n') {
                diff.push(op);
                diff.push_str(line);
            }
            diff.push_str("\n\\ No newline at end of file\n");
        }
    }
    let body = diff
        .strip_prefix("--- a/invoice.ts\n+++ b/invoice.ts\n")
        .context("Unexpected patch headers")?;
    let mut output = format!("--- a/{name}\n+++ b/{name}\n");
    let mut lines = body.split_inclusive('\n').peekable();
    while let Some(line) = lines.next() {
        let unterminated = lines
            .peek()
            .is_some_and(|next| next.starts_with("\\ No newline"));
        if crlf && !unterminated && line.starts_with([' ', '+', '-']) {
            output.push_str(line.trim_end_matches('\n'));
            output.push_str("\r\n");
        } else {
            output.push_str(line);
        }
    }
    ensure!(output.len() <= 65536, "Patch exceeds size limit");
    Ok((
        if crlf {
            updated.replace('\n', "\r\n")
        } else {
            updated
        },
        output,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git_round_trip(original: &str, expected: &str) -> Result<()> {
        let input = Input {
            target: "file.ts".into(),
            source: original.to_owned(),
            test_name: "file.test.ts".into(),
            test: "fixture".into(),
            dependencies: Vec::new(),
            tree: false,
            regression: None,
            replacement: Some(expected.to_owned()),
        };
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("file.ts"), original)?;
        fs::write(dir.path().join("change.patch"), input.manual_patch()?)?;
        for (reverse, bytes) in [(false, expected), (true, original)] {
            let mut git = std::process::Command::new("git");
            git.current_dir(dir.path()).arg("apply");
            if reverse {
                git.arg("--reverse");
            }
            let applied = git.arg("change.patch").output()?;
            assert!(
                applied.status.success(),
                "{}",
                String::from_utf8_lossy(&applied.stderr)
            );
            assert_eq!(fs::read_to_string(dir.path().join("file.ts"))?, bytes);
        }
        Ok(())
    }

    #[test]
    fn manual_edits_round_trip_unterminated_prefixes_in_git() -> Result<()> {
        for eol in ["\n", "\r\n"] {
            let short = format!("a{eol}b{eol}c{eol}d{eol}tail");
            let long = format!("{short}{eol}another{eol}final");
            git_round_trip(&short, &long)?;
            git_round_trip(&long, &short)?;
        }
        Ok(())
    }

    #[test]
    fn manual_single_line_collapse_and_expansion_preserve_exact_bytes() -> Result<()> {
        for eol in ["\r\n", "\n"] {
            let multi = format!("first{eol}second");
            git_round_trip(&multi, "first")?;
            git_round_trip(&multi, "second")?;
            git_round_trip(&multi, "different")?;
        }
        git_round_trip("first", "first\nsecond")?;
        git_round_trip("second", "first\nsecond")?;
        git_round_trip("different", "first\nsecond")?;
        Ok(())
    }
    #[test]
    fn maps_only_the_diff_headers_and_preserves_endings() -> Result<()> {
        for (eol, ending) in [("\n", ""), ("\n", "\n"), ("\r\n", ""), ("\r\n", "\r\n")] {
            let text = format!("// --- a/invoice.ts{eol}export const answer = 2{ending}");
            let (fixed, diff) = apply(
                "answer.mts",
                &text,
                &text,
                patch::Proposal {
                    label: "repair".into(),
                    diagnosis: "wrong value".into(),
                    search: "@L2".into(),
                    replacement: "export const answer = 3".into(),
                },
            )?;
            assert_eq!(fixed, text.replace("= 2", "= 3"));
            assert!(diff.starts_with("--- a/answer.mts\n+++ b/answer.mts\n"));
            assert!(diff.contains(&format!(" // --- a/invoice.ts{eol}")));
            if ending.is_empty() {
                assert!(diff.contains("-export const answer = 2\n\\ No newline"));
                assert!(diff.contains("+export const answer = 3\n\\ No newline"));
            } else {
                assert!(diff.contains(&format!(
                    "-export const answer = 2{eol}+export const answer = 3{eol}"
                )));
            }
        }
        Ok(())
    }
}

/// Strip exactly one echoed address from a single-line model reply. The
/// authorized address, delimiter and number must agree; never infer a range.
pub fn strip_address(p: &mut patch::Proposal) -> Result<bool> {
    if !p.replacement.starts_with("@L") {
        return Ok(false);
    }
    let Some((head, body)) = p.replacement.split_once(" | ") else {
        return Ok(false);
    };
    ensure!(
        head == p.search
            && head.len() > 2
            && head[2..].bytes().all(|c| c.is_ascii_digit())
            && !body.trim().is_empty()
            && !body.trim_end_matches('\n').contains('\n')
            && !body.contains('\r'),
        "Inconsistent line prefix"
    );
    p.replacement = body.to_owned();
    Ok(true)
}

#[cfg(test)]
mod echo_tests {
    use super::*;
    #[test]
    fn remove_only_the_displayed_single_line_address() -> Result<()> {
        let mut p = patch::Proposal {
            label: "repair".into(),
            diagnosis: "operation".into(),
            search: "@L2".into(),
            replacement: "@L2 |   return n | 2".into(),
        };
        assert!(strip_address(&mut p)?);
        assert_eq!(p.replacement, "  return n | 2");
        assert!(!strip_address(&mut p)?);
        for bad in ["@L1 |   return n", "@L2 | a\n@L3 | b", "@L2 | "] {
            p.replacement = bad.into();
            assert!(strip_address(&mut p).is_err());
        }
        Ok(())
    }
}
