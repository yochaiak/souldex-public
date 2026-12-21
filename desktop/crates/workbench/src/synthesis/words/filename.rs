//! String-only filename rules. No filesystem, path resolution, or code from
//! examples. A proposal requires one surviving rule and a fresh guest check.
use super::{merge_guard, scalar_suite, space, Case, Decision, Evidence, Input, Question, Return};
use crate::patch::Proposal;
use crate::synthesis::text::PriorRepair;

pub(super) enum Mode {
    Repair,
    Replay,
}

// A question is useful only if each possible answer leads to a supported
// return statement. Replay checks layout without constructing any edit.
fn layout<'a>(body: &Return<'a>) -> Option<(&'a str, &'a str, &'a str)> {
    let line = body.original;
    let header = line[..body.offset]
        .trim_end()
        .strip_suffix("return")?
        .trim_end();
    let tail = line[body.offset + body.expr.len()..].trim();
    let (semi, close) = match tail.strip_prefix(';') {
        Some(rest) => (";", rest.trim()),
        None => ("", tail),
    };
    (header.is_empty() && close.is_empty() || header.ends_with('{') && matches!(close, "}" | "};"))
        .then_some((header, semi, close))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Rule {
    trim: bool,
    backslash: bool,
    strip: bool,
    underscore: bool,
    dash: bool,
    case: Case,
}

impl Rule {
    fn all() -> impl Iterator<Item = Self> {
        (0..32).flat_map(|bits| {
            [Case::Keep, Case::Upper, Case::Lower].map(|case| Self {
                trim: bits & 1 != 0,
                backslash: bits & 2 != 0,
                strip: bits & 4 != 0,
                underscore: bits & 8 != 0,
                dash: bits & 16 != 0,
                case,
            })
        })
    }

    fn apply(self, text: &str) -> String {
        let path = if self.trim {
            text.trim_matches(space)
        } else {
            text
        };
        let mut file = path
            .rsplit(|c| c == '/' || self.backslash && c == '\\')
            .next()
            .unwrap();
        // Leading dots alone are never an extension boundary. Keep a final
        // empty suffix, and remove at most one nonempty suffix.
        if self.strip {
            if let Some((stem, ext)) = file.rsplit_once('.') {
                if !ext.is_empty() && !stem.trim_matches('.').is_empty() {
                    file = stem;
                }
            }
        }
        let mut name = file.to_owned();
        if self.underscore {
            name = name.replace('_', " ");
        }
        if self.dash {
            name = name.replace('-', " ");
        }
        self.case.apply(&name)
    }

    fn render(
        self,
        source: &str,
        arg: &str,
        body: &Return,
        count: usize,
        he: bool,
    ) -> Option<Proposal> {
        let line = body.original;
        let (header, semi, close) = layout(body)?;
        let outer = &line[..line.len() - line.trim_start().len()];
        let mut lines = Vec::new();
        let mut indent = outer.to_owned();
        if !header.is_empty() {
            lines.push(header.to_owned());
            indent.push_str(if outer.contains('\t') { "\t" } else { "  " });
        }
        // Avoid shadowing the argument or another named export.
        let identifiers: std::collections::HashSet<_> = source
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '$')
            .collect();
        let fresh = |name: &str| {
            let mut id = name.to_owned();
            while identifiers.contains(id.as_str()) {
                id.push('_');
            }
            id
        };
        let file = fresh("file");
        let trim = if self.trim { ".trim()" } else { "" };
        let windows = if self.backslash {
            r".replaceAll('\\', '/')"
        } else {
            ""
        };
        lines.push(format!(
            "{indent}const {file} = {arg}{trim}{windows}.split('/').pop() ?? ''{semi}"
        ));
        let mut value = file.clone();
        if self.strip {
            let dot = fresh("dot");
            let prefix = fresh("prefix");
            value = fresh("stem");
            lines.push(format!(
                "{indent}const {dot} = {file}.lastIndexOf('.'){semi}"
            ));
            lines.push(format!(
                "{indent}const {prefix} = {file}.slice(0, {dot}){semi}"
            ));
            lines.push(format!("{indent}const {value} = {dot} > 0 && {dot} < {file}.length - 1 && {prefix}.replaceAll('.', '') !== '' ? {prefix} : {file}{semi}"));
        }
        if self.underscore {
            value.push_str(".replaceAll('_', ' ')");
        }
        if self.dash {
            value.push_str(".replaceAll('-', ' ')");
        }
        lines.push(format!("{indent}return {value}{}{semi}", self.case.js()));
        if !header.is_empty() {
            lines.push(format!("{outer}{close}"));
        }
        let diagnosis = if he {
            format!("רק כלל אחד לטיפול בשם הקובץ התאים לכל {count} הדוגמאות. הפעולות מתבצעות על מחרוזות בלבד.")
        } else {
            format!("One filename rule fits all {count} examples. It transforms the input string without accessing files.")
        };
        Some(Proposal {
            label: "repair".into(),
            diagnosis,
            search: format!("@L{}", body.line),
            replacement: lines.join("\n"),
        })
    }
}

fn question(e: &Evidence, failed: usize, rules: &[Rule]) -> Option<Question> {
    const PROBES: [&str; 6] = [
        "Report_Q2.pdf",
        "Plan-B.txt",
        "ReadMe.txt",
        r"Dept\Report.pdf",
        "  File  ",
        r"Dept\Q2_Final-v1.Pdf",
    ];
    if !(2..=6).contains(&rules.len()) || e.rows.len() >= 64 {
        return None;
    }
    // Every output must identify exactly one survivor. The original list
    // order breaks length ties. Never use a supplied example as the probe.
    let (probe, answers) = PROBES
        .into_iter()
        .filter(|&x| !e.rows.iter().any(|row| row.input == x))
        .filter_map(|x| {
            let mut outputs = rules.iter().map(|r| r.apply(x)).collect::<Vec<_>>();
            outputs.sort_unstable();
            outputs.dedup();
            (outputs.len() == rules.len()).then_some((x, outputs))
        })
        .min_by_key(|(x, _)| x.len())?;
    let row = &e.rows[failed];
    Some(Question {
        kind: "filename",
        function: row.function.clone(),
        callee: row.callee.clone(),
        assertion: row.assertion.clone(),
        primary_line: row.line,
        examples: e.rows.len(),
        rules: rules.len(),
        probe,
        extra: vec![],
        answers,
    })
}

fn fit(e: &mut Evidence, input: &Input, source: &str, body: &Return) -> Option<(usize, Vec<Rule>)> {
    // Only the pure, single-return basename idiom can enter this family.
    // split on a literal separator always returns at least one string.
    let &[arg] = body.names.as_slice() else {
        return None;
    };
    let rest = body.expr.strip_prefix(arg)?;
    let fallback = rest
        .strip_prefix(".split('/').pop()")
        .or_else(|| rest.strip_prefix(".split(\"/\").pop()"))?;
    if !matches!(fallback.trim(), "" | "?? ''" | "?? \"\"")
        || !input.dependencies.is_empty()
        || e.total != e.rows.len()
        || body.declaration != (0..=source.lines().count().checked_sub(1)?)
        || !e.rows.iter().any(|r| r.input.contains('/'))
    {
        return None;
    }
    let prior = |r: &super::Scalar| r.input.rsplit('/').next() == Some(r.expected.as_str());
    let index = e.rows.iter().position(|r| !prior(r))?;
    if !(e.rows[index].line..=e.rows[index].end_line).contains(&e.line) {
        return None;
    }
    if let Some(guard) = &input.regression {
        let rows = scalar_suite(&guard.text, &input.target, &guard.name);
        if !merge_guard(&mut e.rows, rows, prior)? {
            return None;
        }
    }
    let fits = Rule::all()
        .filter(|rule| {
            e.rows
                .iter()
                .all(|row| rule.apply(&row.input) == row.expected)
        })
        .take(7)
        .collect::<Vec<_>>();
    Some((index, fits))
}

pub(super) fn decide(
    mut e: Evidence,
    input: &Input,
    source: &str,
    body: &Return,
    he: bool,
    mode: Mode,
) -> Option<Decision> {
    let (index, fits) = fit(&mut e, input, source, body)?;
    if let [rule] = fits.as_slice() {
        return match mode {
            Mode::Repair => rule
                .render(&input.source, body.names[0], body, e.rows.len(), he)
                .map(Decision::Edit),
            Mode::Replay => None,
        };
    }
    layout(body)?;
    let q = question(&e, index, &fits)?;
    q.fits(&input.test).then_some(Decision::Ask(q))
}

/// Reconstruct only the choices bound to an authenticated pending question.
/// Two rules may agree on the probe while disagreeing on other examples.
/// Keep rule identities so the full current evidence constrains every hint.
pub(crate) struct Hint {
    pub probe: &'static str,
    fits: Vec<Rule>,
}

impl Hint {
    pub fn pending(input: &Input, line: usize, confirmed: &serde_json::Value) -> Option<Self> {
        let mut e = Evidence::read(input, line)?;
        let block = crate::declaration::select(&input.source, e.function())?.replace("\r\n", "\n");
        let body = Return::typed(&block, e.function(), "string")?;
        let (index, fits) = fit(&mut e, input, &block, &body)?;
        let q = question(&e, index, &fits)?;
        if serde_json::to_value(&q).ok()?.ne(confirmed) {
            return None;
        }
        Some(Self {
            probe: q.probe,
            fits,
        })
    }

    /// This renders an old repair against its own immutable input, never
    /// against the pending task. Neither the repaired bytes nor its diff
    /// should leave the store.
    pub fn reconstruct(&self, input: &Input, line: usize) -> Option<PriorRepair<String>> {
        let mut e = Evidence::read(input, line)?;
        let original = crate::declaration::select(&input.source, e.function())?;
        let block = original.replace("\r\n", "\n");
        let body = Return::typed(&block, e.function(), "string")?;
        let (_, rules) = fit(&mut e, input, &block, &body)?;
        let [rule] = rules.as_slice() else {
            return None;
        };
        if !self.fits.contains(rule) {
            return None;
        }
        let examples = e.rows.len();
        let edit = rule.render(&input.source, body.names[0], &body, examples, false)?;
        let (source, patch) =
            crate::input::apply(&input.target, &input.source, original, edit).ok()?;
        Some(PriorRepair {
            function: e.function().to_owned(),
            examples,
            answer: rule.apply(self.probe),
            source,
            patch,
        })
    }
}

#[cfg(test)]
mod tests;
