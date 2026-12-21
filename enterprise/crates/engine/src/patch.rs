// The provider's exact SEARCH/REPLACE pair has no path or command fields.
// The broker converts it to one standard unified diff against the immutable base.
use super::*;
#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub label: String,
    pub diagnosis: String,
    pub search: String,
    pub replacement: String,
}
pub fn apply(file: &str, src: &str, p: &Proposal) -> Result<(String, String)> {
    ensure!(
        matches!(file, "invoice.ts" | "server/dialogue.ts" | "case.ts"),
        "path not granted"
    );
    ensure!(
        p.diagnosis.len() <= 2048 && !p.diagnosis.trim().is_empty(),
        "missing diagnosis"
    );
    if p.label == "clean" {
        ensure!(
            p.search.is_empty() && p.replacement.is_empty(),
            "edited clean control"
        );
        return Ok((src.into(), String::new()));
    }
    ensure!(
        !p.search.trim().is_empty() && src.matches(&p.search).count() == 1,
        "search must identify one exact location"
    );
    ensure!(
        p.replacement != p.search && !p.replacement.contains(['\0', '\r']),
        "invalid edit"
    );
    let new = src.replacen(&p.search, &p.replacement, 1);
    ensure!(
        new.len() <= 131072 && new.ends_with('\n') == src.ends_with('\n'),
        "invalid file boundary"
    );
    let (a, b): (Vec<_>, Vec<_>) = (src.lines().collect(), new.lines().collect());
    let pre = a.iter().zip(&b).take_while(|(l, r)| l == r).count();
    let tail = a[pre..]
        .iter()
        .rev()
        .zip(b[pre..].iter().rev())
        .take_while(|(l, r)| l == r)
        .count();
    let start = pre.saturating_sub(3);
    let suffix = tail.min(3);
    let count_a = a.len() - tail + suffix - start;
    let count_b = b.len() - tail + suffix - start;
    let mut patch = format!(
        "--- a/{file}\n+++ b/{file}\n@@ -{},{} +{},{} @@\n",
        start + 1,
        count_a,
        start + 1,
        count_b
    );
    let mut emit = |op: char, lines: &[&str], from: usize, to: usize| {
        for i in from..to {
            patch.push(op);
            patch.push_str(lines[i]);
            patch.push('\n');
            if i + 1 == lines.len() && !src.ends_with('\n') {
                patch.push_str("\\ No newline at end of file\n")
            }
        }
    };
    emit(' ', &a, start, pre);
    emit('-', &a, pre, a.len() - tail);
    emit('+', &b, pre, b.len() - tail);
    emit(' ', &a, a.len() - tail, a.len() - tail + suffix);
    ensure!(patch.len() <= 65536, "patch limit");
    Ok((new, patch))
}

/// A compact, one-based location is bound to this immutable excerpt. Model
/// output cannot select a path, write beyond that excerpt or request fuzzy edits.
pub struct Span<'a> {
    source: &'a str,
    excerpt: &'a str,
    start: usize,
    lines: Vec<usize>,
}
impl<'a> Span<'a> {
    pub fn bind(source: &'a str, excerpt: &'a str) -> Result<Self> {
        ensure!(
            !excerpt.is_empty() && source.matches(excerpt).count() == 1,
            "ambiguous excerpt"
        );
        let start = source.find(excerpt).unwrap();
        ensure!(
            start == 0 || source.as_bytes()[start - 1] == b'\n',
            "partial first line"
        );
        ensure!(
            excerpt.ends_with('\n') || start + excerpt.len() == source.len(),
            "partial last line"
        );
        let mut lines = vec![0];
        for chunk in excerpt.split_inclusive('\n') {
            let end = lines.last().unwrap() + chunk.len();
            lines.push(end);
        }
        Ok(Self {
            source,
            excerpt,
            start,
            lines,
        })
    }
    pub fn numbered(&self) -> String {
        self.excerpt
            .lines()
            .enumerate()
            .map(|(i, s)| format!("@L{} | {s}", i + 1))
            .collect::<Vec<_>>()
            .join("\n")
    }
    pub fn resolve(&self, mut p: Proposal) -> Result<Proposal> {
        if p.label == "clean" {
            return Ok(p);
        }
        let location = p.search.trim();
        if !location.starts_with("@L") {
            ensure!(
                !location.is_empty() && self.excerpt.contains(&p.search),
                "edit outside the excerpt"
            );
            if self.excerpt.matches(&p.search).count() == 1 {
                let pos = self.excerpt.find(&p.search).unwrap();
                p.replacement =
                    crate::clip::clip(self.excerpt, pos, pos + p.search.len(), &p.replacement)
                        .to_owned();
            }
            return Ok(p);
        }
        let address = &location[2..];
        let (left, right) = address.split_once("-L").unwrap_or((address, address));
        let number = |s: &str| -> Result<usize> {
            ensure!(
                s.bytes().all(|b| b.is_ascii_digit()) && !s.starts_with('0'),
                "invalid line address"
            );
            Ok(s.parse()?)
        };
        let (i, j) = (number(left)?, number(right)?);
        ensure!(
            i > 0 && j >= i && j < self.lines.len(),
            "line range outside the excerpt"
        );
        let from = self.start + self.lines[i - 1];
        let to = self.start + self.lines[j];
        let prior = &self.source[from..to];
        p.replacement = crate::clip::clip(
            self.excerpt,
            from - self.start,
            to - self.start,
            &p.replacement,
        )
        .to_owned();
        if prior.ends_with('\n') && !p.replacement.is_empty() && !p.replacement.ends_with('\n') {
            p.replacement.push('\n');
        }
        // Resolve repeated statements using unmodified adjacent text. Retain
        // byte equality and uniqueness even for repeated single-line bodies.
        let (mut a, mut b) = (from, to);
        while self.source[a..b].trim().is_empty()
            || self.source.matches(&self.source[a..b]).count() != 1
        {
            ensure!(a > 0 || b < self.source.len(), "unable to bind context");
            a = a.saturating_sub(128);
            b = (b + 128).min(self.source.len());
            while !self.source.is_char_boundary(a) {
                a -= 1;
            }
            while !self.source.is_char_boundary(b) {
                b += 1;
            }
        }
        p.search = self.source[a..b].into();
        p.replacement = format!(
            "{}{}{}",
            &self.source[a..from],
            p.replacement,
            &self.source[to..b]
        );
        Ok(p)
    }
}
#[cfg(test)]
mod anchor_tests {
    use super::*;
    fn proposal(search: &str, replacement: &str) -> Proposal {
        Proposal {
            label: "repair".into(),
            diagnosis: "variable order".into(),
            search: search.into(),
            replacement: replacement.into(),
        }
    }
    #[test]
    fn range_handles_repeated_unicode_lines() -> Result<()> {
        let src = "const a = 'שלום';\ncall();\nnext();\ncall();\n";
        let span = Span::bind(src, "next();\ncall();\n")?;
        let p = span.resolve(proposal("@L2", "done();"))?;
        let (new, diff) = apply("invoice.ts", src, &p)?;
        assert_eq!(new, "const a = 'שלום';\ncall();\nnext();\ndone();\n");
        assert!(diff.contains("-call();\n+done();"));
        assert_eq!(span.numbered(), "@L1 | next();\n@L2 | call();");
        Ok(())
    }
    #[test]
    fn rejects_wrong_base_outside_scope_and_bad_ranges() -> Result<()> {
        let src = "header\nalpha\nbeta\n";
        let span = Span::bind(src, "alpha\nbeta\n")?;
        for location in [
            "@L0",
            "@L2-L1",
            "@L3",
            "@L1-L99",
            "@L-1",
            "@L1,2",
            "@L01",
            "header",
            "@L1-L2\nzzz",
        ] {
            assert!(span.resolve(proposal(location, "replacement")).is_err());
        }
        assert!(Span::bind(src, "alpha\nmissing\n").is_err());
        assert!(Span::bind("a\na\n", "a\n").is_err());
        let p = span.resolve(proposal("@L1-L2", "short"))?;
        assert_eq!(apply("invoice.ts", src, &p)?.0, "header\nshort\n");
        assert!(apply("invoice.ts", "header\nchanged\nbeta\n", &p).is_err());
        Ok(())
    }
    #[test]
    fn overlapping_edits_stay_inside_the_granted_bytes() -> Result<()> {
        let excerpt = "export function size(n: number) {\n  const a = n;\n  const b = a - 5;\n  return b;\n}\n";
        let source = format!("// immutable before\n{excerpt}// immutable after\n");
        let span = Span::bind(&source, excerpt)?;
        let replacement = excerpt.replace("a - 5", "a + 5");
        let pair = "  const a = n;\n  const b = a + 5;";
        for (target, edit) in [
            ("@L3", pair),
            ("@L3", &replacement),
            ("a - 5", &replacement),
        ] {
            let p = span.resolve(proposal(target, edit))?;
            assert_eq!(
                apply("invoice.ts", &source, &p)?.0,
                source.replace("a - 5", "a + 5")
            );
        }
        Ok(())
    }
    #[test]
    fn long_exact_copy_is_unnecessary() -> Result<()> {
        let mut shorter = 0;
        for n in 3..103 {
            let line =
                format!("  const value_{n} = calculate(amount, -discount, currency, reference);");
            let src = format!("start();\n{line}\nend();\n");
            let replacement = line.replace("-discount", "discount");
            let bound = Span::bind(&src, &src)?;
            let answered = proposal("@L2", &replacement);
            let exact = proposal(&line, &replacement);
            let a = apply("invoice.ts", &src, &bound.resolve(answered.clone())?)?;
            let b = apply("invoice.ts", &src, &exact)?;
            assert_eq!(a, b);
            shorter += exact.search.len() - answered.search.len();
        }
        assert!(shorter > 6000);
        Ok(())
    }
}
