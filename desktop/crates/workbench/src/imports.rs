//! Literal ES module headers shared by the native preview and the solver.
//! Resolves only relative imports in the approved snapshot. No filesystem I/O.
use crate::project_path;
use std::collections::HashSet;

// Resolve the literal specifier against the importing file in the approved
// snapshot. Never consult the filesystem or try alternative extensions.
pub(super) fn relative(from: &str, module: &str) -> Option<String> {
    if !module.starts_with("./") && !module.starts_with("../") {
        return None;
    }
    let (dirs, leaf) = module.rsplit_once('/')?;
    let mut parts: Vec<_> = from.split('/').collect();
    parts.pop()?;
    for part in dirs.split('/') {
        match part {
            "." => {}
            ".." => {
                parts.pop()?;
            }
            _ if project_path::directory(part) => parts.push(part),
            _ => return None,
        }
    }
    parts.push(leaf);
    let resolved = parts.join("/");
    project_path::valid(&resolved).then_some(resolved)
}

pub(crate) struct Import<'a> {
    pub module: String,
    pub names: Vec<(&'a str, &'a str)>, // exported name, local alias
}

pub(super) struct Tokens<'a>(pub(super) std::iter::Peekable<std::vec::IntoIter<(&'a str, usize)>>);

pub(super) fn lex(mut s: &str, header_only: bool) -> Option<Tokens<'_>> {
    let limit = if header_only { 96 } else { 16 };
    if s.len() > limit * 1024
        || s.contains(['\0', '\u{2028}', '\u{2029}'])
        || s.match_indices('\r')
            .any(|(i, _)| !s[i..].starts_with("\r\n"))
    {
        return None;
    }
    s = s.trim_start_matches('\u{feff}');
    let mut items = Vec::new();
    let mut line = 1;
    let mut between_imports = true;
    while let Some(&first) = s.as_bytes().first() {
        let (len, skip) = match first {
            b' ' | b'\t' | b'\n' => (1, true),
            b'\r' if s.starts_with("\r\n") => (2, true),
            b'/' if s.starts_with("//") => (s.find(['\r', '\n']).unwrap_or(s.len()), true),
            b'/' if s.starts_with("/*") => (s[2..].find("*/")? + 4, true),
            // Hint and boundary extraction need only the leading imports.
            // In particular, never scan a later template or comment for one.
            _ if header_only && between_imports && first != b';' && !s.starts_with("import") => {
                break
            }
            b'\'' | b'"' => {
                let mut bytes = s.bytes().enumerate().skip(1);
                loop {
                    match bytes.next()? {
                        (n, c) if c == first => break (n + 1, false),
                        (_, b'\n' | b'\r') => return None,
                        (_, b'\\') if !b"\\'\"/bfnrtv".contains(&bytes.next()?.1) => return None,
                        _ => {}
                    }
                }
            }
            b'{' | b'}' | b'(' | b')' | b',' | b'.' | b';' | b'*' => (1, false),
            b'-' | b'0'..=b'9' => (
                1 + s[1..].bytes().take_while(u8::is_ascii_digit).count(),
                false,
            ),
            b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'$' => (
                s.bytes()
                    .take_while(|c| c.is_ascii_alphanumeric() || b"_$".contains(c))
                    .count(),
                false,
            ),
            _ => return None,
        };
        let (text, rest) = s.split_at(len);
        if skip {
            line += text.matches('\n').count();
        } else {
            items.push((text, line));
            between_imports = matches!(first, b';' | b'\'' | b'"');
        }
        s = rest;
    }
    Some(Tokens(items.into_iter().peekable()))
}

pub(super) fn string(token: &str) -> Option<&str> {
    token
        .starts_with(['\'', '"'])
        .then(|| &token[1..token.len() - 1])
}

impl<'a> Tokens<'a> {
    pub(super) fn eat(&mut self, text: &str) -> bool {
        self.0.next_if(|&(t, _)| t == text).is_some()
    }

    pub(super) fn want(&mut self, text: &str) -> Option<usize> {
        self.0.next_if(|&(t, _)| t == text).map(|(_, line)| line)
    }

    pub(super) fn name(&mut self) -> Option<&'a str> {
        let t = self.0.next()?.0;
        // Bound expansion when a long export is called through a short alias.
        (t.len() <= 128 && (t.as_bytes()[0].is_ascii_alphabetic() || t.starts_with(['_', '$'])))
            .then_some(t)
    }

    fn import(&mut self, from: &str, type_only: bool) -> Option<Import<'a>> {
        let mut names = Vec::new();
        // A default binding may precede exactly one named or namespace
        // clause. Keep all bindings on their single resolved module.
        let clause = if matches!(self.0.peek()?.0, "{" | "*") {
            true
        } else {
            names.push(("default", self.name()?));
            // TypeScript's "import type" cannot combine the two forms.
            !type_only && self.eat(",")
        };
        if clause && self.eat("{") {
            loop {
                let export = self.name()?;
                let local = if self.eat("as") { self.name()? } else { export };
                names.push((export, local));
                if !self.eat(",") || self.0.peek()?.0 == "}" {
                    break;
                }
            }
            self.want("}")?;
        } else if clause {
            self.want("*")?;
            self.want("as")?;
            names.push(("*", self.name()?));
        }
        self.want("from")?;
        let (module, end) = self.0.next()?;
        let module = match string(module)? {
            "node:assert" | "node:assert/strict" => "node:assert".to_string(),
            literal => relative(from, literal)?,
        };
        if self
            .0
            .peek()
            .is_some_and(|&(next, line)| next != ";" && line == end)
        {
            return None;
        }
        Some(Import { module, names })
    }

    pub(super) fn imports(&mut self, from: &str, include_types: bool) -> Option<Vec<Import<'a>>> {
        if !project_path::valid(from) {
            return None;
        }
        let mut imports = Vec::new();
        let mut locals = HashSet::new();
        loop {
            if self.eat(";") {
                continue;
            }
            if !self.eat("import") {
                return Some(imports);
            }
            let type_only = self.eat("type");
            let import = self.import(from, type_only)?;
            if import.names.iter().any(|&(_, local)| !locals.insert(local)) {
                return None;
            }
            // A TypeScript type can supply context, never a runtime binding.
            if !type_only || include_types {
                imports.push(import);
            }
        }
    }
}

pub(crate) fn leading_imports<'a>(
    text: &'a str,
    from: &str,
    include_types: bool,
) -> Option<Vec<Import<'a>>> {
    lex(text, true)?.imports(from, include_types)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_provider_per_mixed_clause_in_source_order() {
        let text =
            "import main, /* named */ {\r\n  tax as fee,\r\n  rate,\r\n} from '../src/rates.ts'; \
                    import defaults, * as currency from './rates.ts'\r\n\
                    export const total = main(fee, currency.unit)";
        let rows = leading_imports(text, "tests/app.ts", false).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].module, "src/rates.ts");
        assert_eq!(
            rows[0].names,
            [("default", "main"), ("tax", "fee"), ("rate", "rate")]
        );
        assert_eq!(rows[1].module, "tests/rates.ts");
        assert_eq!(rows[1].names, [("default", "defaults"), ("*", "currency")]);
    }

    #[test]
    fn mixed_clauses_do_not_turn_types_into_runtime_bindings() {
        let text = "import type Shape from './types.ts'\n\
                    import type { Fee as Price } from './defs.ts'\n\
                    import base, { amount as cost } from './rules.ts'";
        let runtime = leading_imports(text, "app.ts", false).unwrap();
        assert_eq!(runtime.len(), 1);
        assert_eq!(runtime[0].names, [("default", "base"), ("amount", "cost")]);
        assert_eq!(leading_imports(text, "app.ts", true).unwrap().len(), 3);
        for bad in [
            "import type Shape, { Fee } from './types.ts'",
            "import type Shape, * as defs from './types.ts'",
            "import type { cost } from './types.ts'; import base, { fee as cost } from './rules.ts'",
        ] {
            assert!(leading_imports(bad,"app.ts",false).is_none(),"{bad}");
        }
    }

    #[test]
    fn rejects_broken_clauses_duplicate_locals_and_unapproved_paths() {
        for clause in [
            "base,",
            "base { fee }",
            "base, fee",
            "base,,{fee}",
            "base, {fee as}",
            "base, { fee, , }",
            "base, {fee}, * as all",
            "base, *",
            "base, * all",
            "base, * as all, {fee}",
            "base, * as base",
            "base, {base}",
            "base, {tax as base}",
            "base, {tax as x, fee as x}",
            "base, {fee as a",
            "base, {type Value}",
        ] {
            let text = format!("import {clause} from './rules.ts'");
            assert!(
                leading_imports(&text, "app.ts", false).is_none(),
                "{clause}"
            );
        }
        for source in [
            "../bad.ts",
            "./bad.js?raw",
            "./.env.ts",
            "/tmp/rules.ts",
            "rules.ts",
        ] {
            let text = format!("import base, * as ns from '{source}'");
            assert!(
                leading_imports(&text, "app.ts", false).is_none(),
                "{source}"
            );
        }
        for text in [
            "import base, * as ns from './a.ts'; import ns from './b.ts'".to_string(),
            format!("import {}, {{fee}} from './a.ts'", "b".repeat(129)),
            format!("import base, * as {} from './a.ts'", "b".repeat(129)),
            format!(
                "import base, {{fee}} from './a.ts'{}",
                " ".repeat(96 * 1024)
            ),
        ] {
            assert!(leading_imports(&text, "app.ts", false).is_none());
        }
    }
}
