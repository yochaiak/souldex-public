//! Full-source recognizer for a stable Set loop or a Set conversion.
//! Preserve the export, signature, original names and all untouched lines.
//! The only fragments inserted are typed identifiers and fixed operations.
use super::{HashSet, Rule};

struct Tokens<'a>(std::iter::Peekable<std::vec::IntoIter<(&'a str, usize, usize)>>);
impl<'a> Tokens<'a> {
    fn new(source: &'a str) -> Option<Self> {
        let mut items = vec![];
        let mut i = 0;
        let mut line = 1;
        while i < source.len() {
            let rest = &source[i..];
            let width = match rest.as_bytes()[0] {
                b' ' | b'\t' => {
                    i += 1;
                    continue;
                }
                b'\n' => {
                    i += 1;
                    line += 1;
                    continue;
                }
                b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'$' => rest
                    .bytes()
                    .take_while(|c| c.is_ascii_alphanumeric() || b"_$".contains(c))
                    .count(),
                _ if rest.starts_with("...") => 3,
                _ if rest.starts_with("=>") || rest.starts_with("||") => 2,
                c if b"{}()[]!<>=:;.".contains(&c) => 1,
                _ => return None,
            };
            items.push((&rest[..width], line, i));
            i += width;
        }
        Some(Self(items.into_iter().peekable()))
    }
    fn eat(&mut self, s: &str) -> bool {
        self.0.next_if(|t| t.0 == s).is_some()
    }
    fn want(&mut self, seq: &[&str]) -> Option<()> {
        seq.iter().all(|s| self.eat(s)).then_some(())
    }
    fn name(&mut self) -> Option<&'a str> {
        let name = self.0.next()?.0;
        (name.len() <= 128
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_$".contains(&b))
            && !matches!(
                name,
                "Array" | "Set" | "undefined" | "arguments" | "eval" | "this"
            ))
        .then_some(name)
    }
    fn kind(&mut self) -> Option<bool> {
        if !self.eat(":") {
            return Some(false);
        }
        self.eat("readonly");
        if self.eat("Array") {
            self.want(&["<", "string", ">"])?
        } else {
            self.want(&["string", "[", "]"])?
        }
        Some(true)
    }
    fn set(&mut self) -> Option<bool> {
        self.want(&["new", "Set"])?;
        let typed = self.eat("<");
        if typed {
            self.want(&["string", ">"])?
        }
        self.want(&["("])?;
        Some(typed)
    }
    fn mark(&mut self) -> Option<(usize, usize)> {
        self.0.peek().map(|t| (t.1, t.2))
    }
}

pub(super) struct Source<'a> {
    pub prior: Rule,
    source: &'a str,
    names: HashSet<&'a str>,
    arg: &'a str,
    from: usize,
    to: usize,
    style: Style<'a>,
}
enum Style<'a> {
    Loop {
        seen: &'a str,
        out: &'a str,
        raw: &'a str,
        value: Option<&'a str>,
    },
    Conversion {
        typed: bool,
        arrow: bool,
    },
}

impl<'a> Source<'a> {
    pub fn read(source: &'a str, export: &str) -> Option<Self> {
        let mut t = Tokens::new(source)?;
        t.want(&["export"])?;
        let arrow = t.eat("const");
        if !arrow {
            t.want(&["function"])?
        }
        let name = t.name()?;
        if name != export {
            return None;
        }
        if arrow {
            t.want(&["="])?
        }
        let parens = t.eat("(");
        if !arrow && !parens {
            return None;
        }
        let arg = t.name()?;
        let mut names = HashSet::from([arg, name]);
        if names.len() != 2 {
            return None;
        }
        let mut typed = false;
        if parens {
            typed = t.kind()?;
            t.want(&[")"])?;
            typed |= t.kind()?;
        }
        if arrow {
            t.want(&["=>"])?;
        }
        let block = t.eat("{");
        if !block && !arrow {
            return None;
        }
        let mut prior = Rule::default();
        let mut from = t.mark()?.1;
        let to;
        let style = if block && t.eat("const") {
            let seen = t.name()?;
            t.want(&["="])?;
            t.set()?;
            t.want(&[")"])?;
            t.eat(";");
            t.want(&["const"])?;
            let out = t.name()?;
            t.kind()?;
            t.want(&["=", "[", "]"])?;
            t.eat(";");
            t.want(&["for", "(", "const"])?;
            let raw = t.name()?;
            if ![raw, out, seen].into_iter().all(|id| names.insert(id)) {
                return None;
            }
            t.want(&["of", arg, ")", "{"])?;
            from = t.mark()?.1;
            let value = if t.eat("const") {
                let v = t.name()?;
                if !names.insert(v) {
                    return None;
                }
                t.want(&["=", raw, ".", "trim", "(", ")"])?;
                t.eat(";");
                prior.trim = true;
                Some(v)
            } else {
                None
            };
            let item = value.unwrap_or(raw);
            t.want(&["if", "("])?;
            if t.eat("!") {
                prior.skip_empty = true;
                t.want(&[item, "||"])?;
            }
            t.want(&[seen, ".", "has", "(", item, ")", ")"])?;
            let braced = t.eat("{");
            t.want(&["continue"])?;
            t.eat(";");
            if braced {
                t.want(&["}"])?;
            }
            t.want(&[seen, ".", "add", "(", item, ")"])?;
            t.eat(";");
            t.want(&[out, ".", "push", "(", item, ")"])?;
            t.eat(";");
            to = t.mark()?.1;
            t.want(&["}"])?;
            let row = t.mark()?.0;
            t.want(&["return"])?;
            if t.mark()?.0 != row {
                return None;
            }
            t.want(&[out])?;
            t.eat(";");
            Style::Loop {
                seen,
                out,
                raw,
                value,
            }
        } else {
            if block {
                let row = t.mark()?.0;
                t.want(&["return"])?;
                if t.mark()?.0 != row {
                    return None;
                }
            }
            let spread = t.eat("[");
            if spread {
                t.want(&["..."])?
            } else {
                t.want(&["Array", ".", "from", "("])?
            }
            typed |= t.set()?;
            t.want(&[arg, ")", if spread { "]" } else { ")" }])?;
            if block {
                t.eat(";");
            }
            to = t.mark().map_or(source.trim_end().len(), |m| m.1);
            Style::Conversion {
                typed,
                arrow: !block,
            }
        };
        if block {
            t.want(&["}"])?
        }
        t.eat(";");
        if t.0.next().is_some() {
            return None;
        }
        Some(Self {
            prior,
            source,
            names,
            arg,
            from,
            to,
            style,
        })
    }
    fn fresh(&self, prefix: &str) -> String {
        let mut id = prefix.to_owned();
        while self.names.contains(id.as_str()) {
            id.push('_')
        }
        id
    }
    pub fn render(&self, rule: Rule) -> (String, String) {
        let (from, to) = (self.from, self.source[..self.to].trim_end().len());
        let start = self.source[..from].rfind('\n').map_or(0, |p| p + 1);
        let end = to
            + self.source[to..]
                .find('\n')
                .unwrap_or(self.source.len() - to);
        let before = &self.source[start..from];
        let after = &self.source[to..end];
        let indent = &before[..before.len() - before.trim_start().len()];
        let indent_unit = if indent.contains('\t') { "\t" } else { "  " };
        let semi = if self.source[from..to].ends_with(';') {
            ";"
        } else {
            ""
        };
        let (seen, out, raw, value, wrapper) = match self.style {
            Style::Loop {
                seen,
                out,
                raw,
                value,
            } => (
                seen.into(),
                out.into(),
                raw.into(),
                value.map(String::from),
                None,
            ),
            Style::Conversion { typed, arrow } => (
                self.fresh("seen"),
                self.fresh("result"),
                self.fresh("raw"),
                None,
                Some((typed, arrow)),
            ),
        };
        let key = self.fresh("key");
        let item = if rule.trim {
            value.unwrap_or_else(|| self.fresh("item"))
        } else {
            raw.clone()
        };
        let mut body = vec![];
        if rule.trim {
            body.push(format!("const {item} = {raw}.trim(){semi}"));
        }
        let compare = if rule.nfc || rule.lower {
            let normal = if rule.nfc { ".normalize('NFC')" } else { "" };
            let case = if rule.lower { ".toLowerCase()" } else { "" };
            body.push(format!("const {key} = {item}{normal}{case}{semi}"));
            &key
        } else {
            &item
        };
        let skip = if rule.skip_empty {
            format!("!{item} || ")
        } else {
            String::new()
        };
        body.push(format!("if ({skip}{seen}.has({compare})) continue{semi}"));
        body.push(format!("{seen}.add({compare}){semi}"));
        body.push(format!("{out}.push({item}){semi}"));
        let rendered = if let Some((typed, arrow)) = wrapper {
            let arg = self.arg;
            let (set, arr) = if typed {
                ("<string>", ": string[]")
            } else {
                ("", "")
            };
            let mut lines = vec![
                format!("const {seen} = new Set{set}(){semi}"),
                format!("const {out}{arr} = []{semi}"),
                format!("for (const {raw} of {arg}) {{"),
            ];
            lines.extend(body.iter().map(|l| format!("{indent_unit}{l}")));
            lines.push("}".into());
            lines.push(format!("return {out}{semi}"));
            if arrow {
                let lead = format!("\n{indent}{indent_unit}");
                format!("{{{lead}{}\n{indent}}}", lines.join(&lead))
            } else {
                lines.join(&format!("\n{indent}"))
            }
        } else {
            body.join(&format!("\n{indent}"))
        };
        let first = 1 + self.source[..start].matches('\n').count();
        let last = first + self.source[start..end].matches('\n').count();
        (
            if first == last {
                format!("@L{first}")
            } else {
                format!("@L{first}-L{last}")
            },
            format!("{before}{rendered}{after}"),
        )
    }
}
