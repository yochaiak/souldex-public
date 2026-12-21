//! Shared record for a text proposal or a question about public examples.
//! This wire shape must remain stable for replaying earlier task receipts.
use super::Proposal;

pub(crate) fn space(c: char) -> bool {
    // ECMAScript includes the byte-order mark but excludes NEXT LINE.
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

pub(crate) enum Decision {
    Edit(Proposal),
    Ask(Question),
}

/// The exact old repair to verify against its own snapshot. The replacement
/// and patch are never sent with a project hint.
pub(crate) struct PriorRepair<A> {
    pub function: String,
    pub examples: usize,
    pub answer: A,
    pub source: String,
    pub patch: String,
}

#[derive(Debug, serde::Serialize)]
pub(crate) struct Question {
    pub(crate) kind: &'static str,
    pub(crate) function: String,
    pub(crate) callee: String,
    pub(crate) assertion: String,
    pub(crate) primary_line: usize,
    pub(crate) examples: usize,
    pub(crate) rules: usize,
    pub(crate) probe: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) extra: Vec<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) answers: Vec<String>,
}

impl Question {
    // Reserve space for any allowed answer, including final line breaks.
    pub(crate) fn fits(&self, test: &str) -> bool {
        let eol = if test.contains("\r\n") { "\r\n" } else { "\n" };
        let mut bytes = test.len() + if test.ends_with('\n') { 0 } else { eol.len() };
        if self.kind == "filename" {
            let probe = serde_json::Value::from(self.probe);
            return self.answers.len() == self.rules
                && (2..=6).contains(&self.rules)
                && self.answers.iter().all(|answer| {
                    let encoded = serde_json::Value::from(answer.as_str());
                    let line = format!(
                        "{}({}({probe}), {encoded}){eol}",
                        self.assertion, self.callee
                    );
                    bytes + line.len() <= 16 * 1024
                });
        }
        if self.kind == "words" {
            let longest = "A".repeat(24);
            let line = format!(
                r#"{}({}("{}"), "{longest}"){eol}"#,
                self.assertion, self.callee, self.probe
            );
            return bytes + line.len() <= 16 * 1024;
        }
        for probe in std::iter::once(&self.probe).chain(&self.extra) {
            let longest = match *probe {
                "empty" => r#"[""]"#,
                "trim" => r#"[" A "]"#,
                "case" => r#"["A","a"]"#,
                "nfc" => r#"["é","e\u0301"]"#,
                _ => return false,
            };
            bytes += format!(
                "{}({}({longest}), {longest}){eol}",
                self.assertion, self.callee
            )
            .len();
        }
        bytes <= 16 * 1024
    }
}
