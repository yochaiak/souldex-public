//! Compare verified list policies by behavior on the current examples.
//! Only after full compatibility may a policy answer the displayed axes.
use super::*;
use crate::synthesis::text::PriorRepair;
mod choices;

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Excluded {
    role: &'static str,
    line: usize,
}

pub(crate) struct ListHint {
    pub probes: Vec<&'static str>,
    rows: Vec<Sample>,
    primary: usize,
    failure: usize,
    rules: Vec<Rule>,
}

pub(crate) struct ListRevision {
    pub line: usize,
    pub previous: usize,
    pub codes: Vec<usize>,
}

fn strict<'a>(i: &Input, source: &'a str, line: usize) -> Option<Analysis<'a>> {
    if !i.dependencies.is_empty() {
        return None;
    }
    let fitted = analyze(i, source, line)?;
    (fitted.single_export && !fitted.opaque).then_some(fitted)
}

impl ListHint {
    fn ambiguous(input: &Input, line: usize) -> Option<(Self, Question)> {
        let name = tested_export(input, line)?;
        let block = crate::declaration::select(&input.source, &name)?.replace("\r\n", "\n");
        let fitted = strict(input, &block, line)?;
        let q = fitted.question(input)?;
        let hint = Self {
            probes: std::iter::once(q.probe)
                .chain(q.extra.iter().copied())
                .collect(),
            primary: fitted.primary_count,
            rows: fitted.rows,
            failure: fitted.failure,
            rules: fitted.rules,
        };
        Some((hint, q))
    }

    pub fn pending(input: &Input, line: usize, confirmed: &serde_json::Value) -> Option<Self> {
        let (mut hint, mut q) = Self::ambiguous(input, line)?;
        // Respect a legacy receipt that committed only the first question.
        if confirmed.get("extra").is_none() {
            q.extra.clear();
            hint.probes.truncate(1);
        }
        if &serde_json::to_value(&q).ok()? != confirmed {
            return None;
        }
        Some(hint)
    }

    fn compare(&self, rule: Rule) -> Result<Vec<bool>, Excluded> {
        for (i, row) in self.rows.iter().enumerate() {
            if !rule.explains(row) {
                return Err(Excluded {
                    role: if i < self.primary {
                        "test"
                    } else {
                        "regression"
                    },
                    line: row.line,
                });
            }
        }
        Ok(self
            .probes
            .iter()
            .map(|axis| match *axis {
                "empty" => rule.skip_empty,
                "trim" => rule.trim,
                "case" => rule.lower,
                "nfc" => rule.nfc,
                _ => unreachable!("only internally generated axes"),
            })
            .collect())
    }

    pub fn reconstruct(
        &self,
        input: &Input,
        line: usize,
    ) -> Option<PriorRepair<Result<Vec<bool>, Excluded>>> {
        Self::reconstruct_as(input, line, |rule| Some(self.compare(rule)))
    }

    fn reconstruct_as<A>(
        input: &Input,
        line: usize,
        classify: impl FnOnce(Rule) -> Option<A>,
    ) -> Option<PriorRepair<A>> {
        let function = tested_export(input, line)?;
        let original = crate::declaration::select(&input.source, &function)?;
        let block = original.replace("\r\n", "\n");
        let fitted = strict(input, &block, line)?;
        let [rule] = fitted.rules.as_slice() else {
            return None;
        };
        let examples = fitted.rows.len();
        let edit = repair(&fitted.shape, *rule, examples, false);
        let (source, patch) =
            crate::input::apply(&input.target, &input.source, original, edit).ok()?;
        Some(PriorRepair {
            function,
            examples,
            answer: classify(*rule)?,
            source,
            patch,
        })
    }
}
