//! Infer a word transformation from strict string assertions. For each
//! projection and casing, the lengths of a multi-word input's transformed
//! parts and its answer determine the only possible separator length.
//! Confirm every byte and abstain if two different programs still fit.
use super::{
    text::{space, Decision, Question},
    Return,
};
use crate::{
    examples::text_lists::{merge_guard, scalar_rows, scalar_suite, Scalar},
    Input,
};
mod filename;
pub(crate) use filename::Hint as FilenameHint;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Part {
    Whole,
    First,
    Last,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Case {
    Keep,
    Upper,
    Lower,
}

impl Case {
    fn apply(self, s: &str) -> String {
        match self {
            Self::Keep => s.to_owned(),
            Self::Upper => s.to_uppercase(),
            Self::Lower => s.to_lowercase(),
        }
    }
    fn js(self) -> &'static str {
        match self {
            Self::Keep => "",
            Self::Upper => ".toUpperCase()",
            Self::Lower => ".toLowerCase()",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Map {
    part: Part,
    case: Case,
}

impl Map {
    fn all() -> impl Iterator<Item = Self> {
        [Part::Whole, Part::First, Part::Last]
            .into_iter()
            .flat_map(|part| [Case::Keep, Case::Upper, Case::Lower].map(|case| Self { part, case }))
    }

    fn project(self, word: &str) -> String {
        // The splitter has removed empty words. Match JS Unicode iteration,
        // including supplementary characters and length-changing case maps.
        let piece = match self.part {
            Part::Whole => word,
            Part::First => &word[..word.chars().next().unwrap().len_utf8()],
            Part::Last => &word[word.char_indices().next_back().unwrap().0..],
        };
        self.case.apply(piece)
    }

    fn fit(self, rows: &[Scalar]) -> Option<&str> {
        let mut separator = None;
        for row in rows {
            let pieces: Vec<_> = row
                .input
                .split(space)
                .filter(|s| !s.is_empty())
                .map(|s| self.project(s))
                .collect();
            if pieces.len() > 1 && separator.is_none() {
                let content: usize = pieces.iter().map(String::len).sum();
                let gap = row.expected.len().checked_sub(content)?;
                let count = pieces.len() - 1;
                if gap % count != 0 || gap / count > 8 {
                    return None;
                }
                let start = pieces[0].len();
                let candidate = row.expected.get(start..start + gap / count)?;
                // Only short punctuation separators. A string from a test
                // is never interpreted as JavaScript or as an identifier.
                if !candidate.bytes().all(|c| b" -_./:|,+".contains(&c)) {
                    return None;
                }
                separator = Some(candidate);
            }
            if pieces.join(separator.unwrap_or("")) != row.expected {
                return None;
            }
        }
        separator
    }

    fn render(self, arg: &str, join: &str) -> String {
        let tokens = format!(r"({arg}.match(/\S+/gu) ?? [])");
        let item = if arg == "word" { "part" } else { "word" };
        let piece = match self.part {
            Part::Whole => item.to_owned(),
            Part::First => format!("([...{item}].at(0) ?? '')"),
            Part::Last => format!("([...{item}].at(-1) ?? '')"),
        };
        let mapped = if self.part == Part::Whole && self.case == Case::Keep {
            tokens
        } else {
            format!("{tokens}.map({item} => {piece}{})", self.case.js())
        };
        format!("{mapped}.join({})", serde_json::Value::from(join))
    }

    fn explain(self, count: usize, separator: &str, he: bool) -> String {
        let join = serde_json::Value::from(separator);
        if he {
            let part = match self.part {
                Part::Whole => "המילה כולה",
                Part::First => "התו הראשון",
                Part::Last => "התו האחרון",
            };
            let case = match self.case {
                Case::Upper => "המרה לאותיות גדולות",
                Case::Lower => "המרה לאותיות קטנות",
                Case::Keep => "שמירת הכתיב",
            };
            format!("כלל יחיד התאים לכל {count} הדוגמאות. מכל מילה נלקח {part}. {case}. המפריד הוא {join}.")
        } else {
            let part = match self.part {
                Part::Whole => "each whole word",
                Part::First => "the first character of each word",
                Part::Last => "the last character of each word",
            };
            let case = match self.case {
                Case::Upper => "convert to uppercase",
                Case::Lower => "convert to lowercase",
                Case::Keep => "preserve case",
            };
            format!("One rule fits all {count} examples. Take {part}, {case} and join with {join}.")
        }
    }
}

// Only pure operations with a known result on string arguments qualify.
// A baseline that disagrees with the reported first failure blocks inference.
struct Prior {
    trim: bool,
    first: bool,
    case: Case,
}
impl Prior {
    fn read(expr: &str, arg: &str) -> Option<Self> {
        let mut rest = expr.strip_prefix(arg)?;
        let trim = rest.starts_with(".trim()");
        if trim {
            rest = rest.strip_prefix(".trim()")?;
        }
        let first = [".charAt(0)", ".slice(0, 1)", ".slice(0,1)"]
            .into_iter()
            .find_map(|s| rest.strip_prefix(s));
        let case = match first.unwrap_or(rest) {
            "" => Case::Keep,
            ".toUpperCase()" => Case::Upper,
            ".toLowerCase()" => Case::Lower,
            _ => return None,
        };
        Some(Self {
            trim,
            first: first.is_some(),
            case,
        })
    }
    fn explains(&self, row: &Scalar) -> bool {
        let mut s = row.input.as_str();
        if self.trim {
            s = s.trim_matches(space);
        }
        if self.first && !s.is_empty() {
            let first = s.chars().next().unwrap();
            // charAt(0) yields one unpaired surrogate for a non-BMP scalar.
            // Our literal parser accepts only valid scalar sequences.
            if first.len_utf16() != 1 {
                return false;
            }
            s = &s[..first.len_utf8()];
        }
        self.case.apply(s) == row.expected
    }
}

pub(crate) struct Evidence {
    rows: Vec<Scalar>,
    total: usize,
    line: usize,
}

impl Evidence {
    pub(crate) fn read(i: &Input, line: usize) -> Option<Self> {
        if i.replacement.is_some() {
            return None;
        }
        let (rows, total) = scalar_rows(&i.test, &i.target, &i.test_name, line)?;
        if rows.len() < 3
            || rows
                .iter()
                .filter(|r| !r.input.trim_matches(space).is_empty())
                .count()
                < 2
        {
            return None;
        }
        Some(Self { rows, total, line })
    }
    pub(crate) fn function(&self) -> &str {
        &self.rows[0].function
    }
    pub(crate) fn propose(
        self,
        input: &Input,
        source: &str,
        he: bool,
        assertion_line: Option<usize>,
    ) -> Option<Decision> {
        let mode = (assertion_line == Some(self.line)).then_some(filename::Mode::Repair);
        self.decide(input, source, he, mode)
    }
    fn decide(
        mut self,
        input: &Input,
        source: &str,
        he: bool,
        filename: Option<filename::Mode>,
    ) -> Option<Decision> {
        let body = Return::typed(source, self.function(), "string")?;
        let [arg] = body.names.as_slice() else {
            return None;
        };
        let Some(prior) = Prior::read(body.expr, arg) else {
            // Filename repairs require a precise live guest frame and a
            // different source expression. They never resolve a word tie.
            return filename::decide(self, input, source, &body, he, filename?);
        };
        let index = self.rows.iter().position(|r| !prior.explains(r))?;
        if !(self.rows[index].line..=self.rows[index].end_line).contains(&self.line) {
            return None;
        }
        let opaque = if let Some(guard) = &input.regression {
            !merge_guard(
                &mut self.rows,
                scalar_suite(&guard.text, &input.target, &guard.name),
                |row| prior.explains(row),
            )?
        } else {
            false
        };
        let mut rules = Map::all().filter_map(|m| Some((m, m.fit(&self.rows)?)));
        let (rule, join) = rules.next()?;
        let count = 1 + rules.count();
        if count > 1 {
            // "blue ROAD" separates every pair. Its first and last pairs
            // have different letters, each mixing lower and upper case.
            // Separators contain no letters. No answer leaves the solver.
            let failure = &self.rows[index];
            return (!opaque && self.total < 64 && self.rows.len() < 64).then(|| {
                Decision::Ask(Question {
                    kind: "words",
                    probe: "blue ROAD",
                    rules: count,
                    examples: self.rows.len(),
                    function: failure.function.clone(),
                    callee: failure.callee.clone(),
                    assertion: failure.assertion.clone(),
                    primary_line: failure.line,
                    extra: vec![],
                    answers: vec![],
                })
            });
        }
        Some(Decision::Edit(body.replace(
            &rule.render(arg, join),
            rule.explain(self.rows.len(), join, he),
        )))
    }
}

pub(crate) fn replay(input: &Input, line: usize, he: bool) -> Option<Decision> {
    let examples = Evidence::read(input, line)?;
    let block = crate::declaration::select(&input.source, examples.function())?;
    examples.decide(
        input,
        &block.replace("\r\n", "\n"),
        he,
        Some(filename::Mode::Replay),
    )
}

#[cfg(test)]
mod tests;
