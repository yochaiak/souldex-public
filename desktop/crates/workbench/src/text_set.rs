//! Synthesize one stable string-list transformation. Only whole, flat suites
//! and a recognized, side-effect-free Set implementation qualify. User JS
//! never runs on the host. Normalization here is a hypothesis, not a verdict.
use crate::{
    examples::text_lists::{extract, focused_rows, merge_guard, suite, Sample},
    patch::Proposal,
    synthesis::text::{space, Decision, Question},
    Input,
};
use icu_normalizer::ComposingNormalizerBorrowed;
use std::collections::HashSet;
mod hint;
mod shape;
pub(super) use hint::ListHint;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct Rule {
    trim: bool,
    skip_empty: bool,
    nfc: bool,
    lower: bool,
}

impl Rule {
    const TRIM: usize = 1;
    const SKIP: usize = 2;
    const NFC: usize = 4;
    const LOWER: usize = 8;

    fn all() -> impl Iterator<Item = Self> {
        (0..16).map(|n| Self {
            trim: n & Self::TRIM != 0,
            skip_empty: n & Self::SKIP != 0,
            nfc: n & Self::NFC != 0,
            lower: n & Self::LOWER != 0,
        })
    }
    fn index(self) -> usize {
        self.trim as usize * Self::TRIM
            + self.skip_empty as usize * Self::SKIP
            + self.nfc as usize * Self::NFC
            + self.lower as usize * Self::LOWER
    }
    fn key(self, value: &str) -> String {
        let text = if self.nfc {
            ComposingNormalizerBorrowed::new_nfc().normalize(value)
        } else {
            value.into()
        };
        if self.lower {
            text.to_lowercase()
        } else {
            text.into_owned()
        }
    }
    fn value(self, raw: &str) -> &str {
        if self.trim {
            raw.trim_matches(space)
        } else {
            raw
        }
    }
    fn run(self, input: &[String]) -> Vec<&str> {
        let mut seen = HashSet::new();
        input
            .iter()
            .filter_map(|raw| {
                let value = self.value(raw);
                if self.skip_empty && value.is_empty() {
                    return None;
                }
                seen.insert(self.key(value)).then_some(value)
            })
            .collect()
    }
    fn explains(self, s: &Sample) -> bool {
        self.run(&s.input) == s.expected
    }

    fn diagnosis(self, n: usize, he: bool) -> String {
        let key = match (self.nfc, self.lower) {
            (true, true) => "NFC + toLowerCase()",
            (true, false) => "NFC",
            (false, true) => "toLowerCase()",
            (false, false) => "===",
        };
        if he {
            format!("רק כלל אחד מתוך 16 התאים לכל {n} הדוגמאות. ההשוואה לפי {key}. {}. {}. נשמרים סדר ההופעה והכתיב הראשון.",
            if self.trim{"הסרת רווחים בקצוות"}else{"שמירת רווחים בקצוות"},
            if self.skip_empty{"דילוג על ערכים ריקים"}else{"שמירת ערך ריק"})
        } else {
            format!("One of 16 rules fits all {n} examples. {}. {}. Compare using {key}. Keep first spelling and order.",
            if self.trim{"Trim both ends"}else{"Keep surrounding spaces"},
            if self.skip_empty{"Skip empty values"}else{"Keep an empty value"})
        }
    }
}

// Project only this input's inert choices out of the cache key. A later
// example may separate any two rules, so keep their identities and order.
fn relevant(input: &[String]) -> usize {
    let trim = Rule {
        trim: true,
        ..Rule::default()
    };
    let mut mask = Rule::LOWER;
    for raw in input {
        let value = trim.value(raw);
        if value.len() != raw.len() {
            mask |= Rule::TRIM;
        }
        if value.is_empty() {
            mask |= Rule::SKIP;
        }
        if !raw.is_ascii() {
            mask |= Rule::NFC;
        }
        if mask == 15 {
            break;
        }
    }
    mask
}

fn fit(rows: &[Sample]) -> Vec<Rule> {
    let mut rules: Vec<_> = Rule::all().collect();
    for row in rows {
        match rules.as_slice() {
            [] => break,
            [only] => {
                if !only.explains(row) {
                    rules.clear();
                    break;
                }
            }
            _ => {
                let mask = relevant(&row.input);
                let mut results = [None; 16];
                rules.retain(|r| *results[r.index() & mask].get_or_insert_with(|| r.explains(row)));
            }
        }
    }
    rules
}

// Only valid for rules already proved to fit every row. Normalizing and
// lowercasing a nonempty key cannot erase it. Losing a nonempty value
// therefore witnesses a collision regardless of how empty values are handled.
fn observed_collision(rows: &[Sample], rule: Rule) -> bool {
    rows.iter().any(|s| {
        s.input.iter().filter(|v| !rule.value(v).is_empty()).count()
            > s.expected.iter().filter(|v| !v.is_empty()).count()
    })
}

// These isolated, fixed probes differ along only one axis. Pick the one
// separating the most remaining pairs. No predicted answer leaves here.
fn question(rules: &[Rule], failed: &Sample, examples: usize, capacity: usize) -> Option<Question> {
    let probes = [
        (vec![String::new()], "empty"),
        (vec![" A ".into()], "trim"),
        (vec!["A".into(), "a".into()], "case"),
        (vec!["é".into(), "e\u{301}".into()], "nfc"),
    ];
    let mut best = (0, "");
    let mut varying = Vec::new();
    for (input, axis) in &probes {
        let first = rules.first()?.run(input);
        let n = rules.iter().filter(|r| r.run(input) == first).count();
        let split = n * (rules.len() - n);
        if split != 0 {
            varying.push(*axis);
        }
        if split > best.0 {
            best = (split, *axis);
        }
    }
    // Each fixed probe reads exactly one different bit. The survivors
    // cover the entire Cartesian product iff all 2^k combinations remain.
    // Otherwise asking all the questions could invite contradictory answers.
    let extra = if rules.len() == 1 << varying.len() && varying.len() <= capacity {
        varying.into_iter().filter(|&axis| axis != best.1).collect()
    } else {
        Vec::new()
    };
    (best.0 > 0).then(|| Question {
        kind: "text_set",
        function: failed.function.clone(),
        callee: failed.callee.clone(),
        assertion: failed.assertion.clone(),
        primary_line: failed.line,
        examples,
        rules: rules.len(),
        probe: best.1,
        extra,
        answers: vec![],
    })
}

pub(super) fn tested_export(i: &Input, line: usize) -> Option<String> {
    if !i.test.contains('[') {
        return None;
    }
    Some(
        extract(&i.test, &i.target, &i.test_name, line)?
            .first()?
            .function
            .clone(),
    )
}

pub(super) fn replay(i: &Input, line: usize, he: bool) -> Option<Decision> {
    let name = tested_export(i, line)?;
    let block = crate::declaration::select(&i.source, &name).unwrap_or(&i.source);
    infer(i, &block.replace("\r\n", "\n"), line, he)
}

struct Analysis<'a> {
    rows: Vec<Sample>,
    primary_count: usize,
    single_export: bool,
    failure: usize,
    opaque: bool,
    shape: shape::Source<'a>,
    rules: Vec<Rule>,
}

fn analyze<'a>(i: &Input, source: &'a str, line: usize) -> Option<Analysis<'a>> {
    if i.replacement.is_some() || source.len() > 8192 || !i.test.contains('[') {
        return None;
    }
    let (mut rows, primary_count) = focused_rows(&i.test, &i.target, &i.test_name, line)?;
    let single_export = rows.len() == primary_count;
    if i.source.replace("\r\n", "\n") != source {
        let block = crate::declaration::select(&i.source, &rows.first()?.function)?;
        if block.replace("\r\n", "\n") != source {
            return None;
        }
    }
    let shape = shape::Source::read(source, &rows[0].function)?;
    let failure = rows.iter().position(|s| !shape.prior.explains(s))?;
    if !(rows[failure].line..=rows[failure].end_line).contains(&line) {
        return None;
    }
    // A compatible passing regression suite can resolve a tie. Never
    // assume that opaque checks are evidence for a particular policy.
    let opaque = if let Some(other) = &i.regression {
        !merge_guard(&mut rows, suite(&other.text, &i.target, &other.name), |s| {
            shape.prior.explains(s)
        })?
    } else {
        false
    };
    if rows.len() < 3 || !rows.iter().any(|s| s.expected.len() > 1) {
        return None;
    }
    let rules = fit(&rows);
    // No extrapolation from tests of trimming alone. Observe an actual
    // collision of two nonempty keys for every surviving rule.
    if !rules.iter().all(|&rule| observed_collision(&rows, rule)) {
        return None;
    }
    Some(Analysis {
        rows,
        primary_count,
        single_export,
        failure,
        opaque,
        shape,
        rules,
    })
}

impl Analysis<'_> {
    fn question(&self, i: &Input) -> Option<Question> {
        if self.opaque || self.rules.len() < 2 {
            return None;
        }
        // A follow-up assertion has to fit the primary parser as well.
        if self.primary_count >= 64 {
            return None;
        }
        let failed = &self.rows[self.failure];
        // Reserve the longest literal pair with CRLF and room for an
        // initial line break. Single answers keep their exact preview check.
        let line_bytes = failed.callee.len() + failed.assertion.len() + 48;
        let room = (16 * 1024usize).saturating_sub(i.test.len() + 2) / line_bytes;
        let capacity = room.min(64 - self.primary_count);
        question(&self.rules, failed, self.rows.len(), capacity)
    }
}

pub(super) fn infer(i: &Input, source: &str, line: usize, he: bool) -> Option<Decision> {
    let fitted = analyze(i, source, line)?;
    let [rule] = fitted.rules.as_slice() else {
        return fitted.question(i).map(Decision::Ask);
    };
    Some(Decision::Edit(repair(
        &fitted.shape,
        *rule,
        fitted.rows.len(),
        he,
    )))
}

fn repair(shape: &shape::Source, rule: Rule, count: usize, he: bool) -> Proposal {
    let (search, replacement) = shape.render(rule);
    Proposal {
        search,
        replacement,
        label: "repair".into(),
        diagnosis: rule.diagnosis(count, he),
    }
}

#[cfg(test)]
mod tests;
