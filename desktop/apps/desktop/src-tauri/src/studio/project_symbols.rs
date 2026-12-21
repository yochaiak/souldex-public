//! Native TypeScript language-service navigation of one independently verified
//! local snapshot. Compiler spans are checked against the exact source bytes.
use super::{checks, key, patch, tree, Reply, Result};
use serde_json::Value;
use std::{collections::BTreeSet, path::Path};

const INVALID: &str = "project_symbols_invalid";
const STALE: &str = "project_stale";

fn supported(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs"
        )
    })
}

fn position(v: Option<&Value>) -> Result<Option<usize>> {
    v.map(|n| {
        n.as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .filter(|n| (1..=524_288).contains(n))
            .ok_or(INVALID)
    })
    .transpose()
}

// TypeScript reports UTF-16 offsets. Preserve original BOMs, surrogate pairs
// and CRLFs when independently mapping them to the saved UTF-8 source.
fn span(text: &str, start: usize, length: usize) -> Option<(&str, usize, usize)> {
    let end = start.checked_add(length)?;
    let (mut left, mut right, mut units) = (None, None, 0usize);
    for (byte, ch) in text
        .char_indices()
        .chain(std::iter::once((text.len(), '\0')))
    {
        if units == start {
            left = Some(byte);
        }
        if units == end {
            right = Some(byte);
            break;
        }
        if units > end {
            break;
        }
        units += ch.len_utf16();
    }
    let (left, right) = (left?, right?);
    let (mut line, mut column, mut cr) = (1usize, 1usize, false);
    for ch in text[..left].chars() {
        match ch {
            '\r' => {
                line += 1;
                column = 1;
                cr = true;
            }
            '\n' => {
                if !cr {
                    line += 1;
                }
                column = 1;
                cr = false;
            }
            '\u{2028}' | '\u{2029}' => {
                line += 1;
                column = 1;
                cr = false;
            }
            _ => {
                column += ch.len_utf16();
                cr = false;
            }
        }
    }
    Some((&text[left..right], line, column))
}
fn location<'a>(files: &'a tree::Files, row: &Value) -> Result<(&'a str, usize, usize)> {
    if row.as_object().is_none_or(|o| o.len() != 10)
        || !row["definition"].is_boolean()
        || !row["write"].is_boolean()
    {
        return Err(INVALID);
    }
    let path = row["path"]
        .as_str()
        .filter(|path| supported(path))
        .ok_or(INVALID)?;
    let (path, text) = files.get_key_value(path).ok_or(INVALID)?;
    let offset = row["offset"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or(INVALID)?;
    let length = row["length"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| (1..=240).contains(n))
        .ok_or(INVALID)?;
    let (name, line, column) = span(text, offset, length).ok_or(INVALID)?;
    let context_offset = row["contextOffset"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or(INVALID)?;
    let context_length = row["contextLength"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| (1..=524_288).contains(n))
        .ok_or(INVALID)?;
    if context_offset > offset
        || context_offset
            .checked_add(context_length)
            .is_none_or(|end| end < offset + length)
        || span(text, context_offset, context_length).is_none()
    {
        return Err(INVALID);
    }
    if row["name"] != name
        || row["line"].as_u64() != Some(line as u64)
        || row["column"].as_u64() != Some(column as u64)
    {
        return Err(INVALID);
    }
    Ok((path, offset, length))
}
fn validate(
    files: &tree::Files,
    receipt: &Value,
    path: &str,
    symbol: &str,
    kind: &str,
    line: Option<usize>,
    column: Option<usize>,
) -> Result<()> {
    if receipt["compiler"] != "6.0.3" {
        return Err("project_symbols_unavailable");
    }
    let status = receipt["status"].as_str().ok_or(INVALID)?;
    if !matches!(
        status,
        "ok" | "ambiguous" | "anchor_missing" | "unresolved" | "unsupported"
    ) {
        return Err(INVALID);
    }
    let supported_files = files.keys().filter(|path| supported(path)).count() as u64;
    let count = receipt["files"]
        .as_u64()
        .filter(|n| *n <= supported_files)
        .ok_or(INVALID)?;
    let total = receipt["total"]
        .as_u64()
        .filter(|n| *n <= 8 * 1024 * 1024)
        .ok_or(INVALID)?;
    let rows = receipt["rows"]
        .as_array()
        .filter(|r| r.len() <= 60 && r.len() as u64 == total.min(60))
        .ok_or(INVALID)?;
    let anchored = |row: &Value| -> Result<()> {
        let (actual, _, _) = location(files, row)?;
        if actual != path
            || row["name"] != symbol
            || line.is_some_and(|n| row["line"].as_u64() != Some(n as u64))
            || column.is_some_and(|n| row["column"].as_u64() != Some(n as u64))
        {
            return Err(INVALID);
        }
        Ok(())
    };
    let reason = receipt["reason"].as_str().ok_or(INVALID)?;
    match status {
        "ok" if count > 0 && total > 0 && reason.is_empty() => anchored(&receipt["anchor"])?,
        "ambiguous"
            if count > 0 && total > 1 && reason == "anchor" && receipt.get("anchor").is_none() =>
        {
            for row in rows {
                anchored(row)?;
            }
        }
        "unresolved" if total == 0 && count > 0 && reason == "binding" => {
            anchored(&receipt["anchor"])?
        }
        "anchor_missing"
            if total == 0 && count > 0 && reason == "anchor" && receipt.get("anchor").is_none() =>
        {
            ()
        }
        "unsupported"
            if total == 0
                && matches!(reason, "language" | "configuration" | "outside" | "limits")
                && receipt.get("anchor").is_none() =>
        {
            ()
        }
        _ => return Err(INVALID),
    }
    let mut unique = BTreeSet::new();
    for row in rows {
        if !unique.insert(location(files, row)?)
            || status == "ok" && kind == "definitions" && row["definition"] != true
        {
            return Err(INVALID);
        }
    }
    Ok(())
}

pub(super) fn handle(home: &Path, q: &Value) -> Reply {
    if q.as_object().is_none_or(|o| {
        o.keys().any(|k| {
            !matches!(
                k.as_str(),
                "op" | "owner"
                    | "version"
                    | "hash"
                    | "path"
                    | "symbol"
                    | "kind"
                    | "line"
                    | "column"
            )
        })
    }) {
        return Err(INVALID);
    }
    let owner = key(&q["owner"])?;
    let version = key(&q["version"])?;
    let kind = q["kind"]
        .as_str()
        .filter(|k| matches!(*k, "references" | "definitions"))
        .ok_or(INVALID)?;
    let path = q["path"]
        .as_str()
        .filter(|p| !p.is_empty() && p.len() <= 512)
        .ok_or(INVALID)?;
    let symbol = q["symbol"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.chars().count() <= 120
                && !s.chars().any(|ch| ch.is_control() || ch.is_whitespace())
        })
        .ok_or(INVALID)?;
    let line = position(q.get("line"))?;
    let column = position(q.get("column"))?;
    if column.is_some() && line.is_none() {
        return Err(INVALID);
    }
    let files =
        patch::checked_snapshot(home, owner, version, &q["hash"], true).map_err(|_| STALE)?;
    if !files.contains_key(path) {
        return Err(INVALID);
    }
    let line_arg = line.unwrap_or(0).to_string();
    let column_arg = column.unwrap_or(0).to_string();
    let result = checks::symbols(&files, &[kind, path, symbol, &line_arg, &column_arg]);
    // Recheck ownership, selection and exact content even when the compiler
    // cannot complete. A stale source must never fall back to old text.
    patch::checked_snapshot(home, owner, version, &q["hash"], true).map_err(|_| STALE)?;
    let receipt = result.map_err(|_| "project_symbols_unavailable")?;
    validate(&files, &receipt, path, symbol, kind, line, column)?;
    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::{journal, project};
    use serde_json::json;
    use std::io::{BufRead, Read, Write};

    #[test]
    fn native_language_service_resolves_aliases_and_exact_selected_sources() {
        let _serial = crate::studio::tests::ISOLATION_TEST.lock().unwrap();
        let scratch = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let home = &scratch.0;
        let owner = tree::nonce();
        let version = tree::nonce();
        let files = json!({
            "tsconfig.json":"{\"compilerOptions\":{\"target\":\"ES2022\",\"module\":\"ESNext\",\"moduleResolution\":\"Bundler\",\"allowJs\":true,\"types\":[],\"paths\":{\"@local/*\":[\"./src/*\"]}}}",
            "src/core.ts":"// 🧪\r\nexport function parse(v:number){return v*2}\r\n",
            "src/alias.ts":"export {parse as decode} from '@local/core'\n",
            "src/app.js":"import {decode as convert} from './alias'\nconst result=convert(2)\n// parse convert\nconst text='parse convert'\nfunction demo(){const parse=1; return parse}\nthrow Error('source must never execute')\n",
            "src/other.ts":"export function parse(v:string){return v.toUpperCase()}\nparse('x')\n",
            "src/ambiguous.ts":"function one(){const value=1;return value}\nfunction two(){const value=2;return value}\n",
            "README.md":"parse appears here as text."
        });
        let tree = tree::files(&files).unwrap();
        let hash = tree::digest(&tree).map(|b| format!("{b:02x}")).concat();
        project(
            home,
            &json!({"op":"commit","id":owner,"version":version,"files":files}),
        )
        .unwrap();
        journal(home,&json!({"op":"save","id":owner,"rev":0,"chat":{"id":owner,"title":"Fixture","messages":[],"selected":version,"versions":[{"id":version,"owner":owner,"files":files,"hash":hash}]}})).unwrap();
        let mut request = json!({"op":"project_symbols","owner":owner,"version":version,"hash":hash,"path":"src/core.ts","symbol":"parse","kind":"references"});
        let result = handle(home, &request).unwrap();
        assert_eq!(result["status"], "ok", "{result}");
        assert_eq!(result["files"], 5);
        assert_eq!(result["anchor"]["line"], 2);
        let positions: Vec<_> = result["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                (
                    r["path"].as_str().unwrap(),
                    r["line"].as_u64().unwrap(),
                    r["name"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            positions,
            vec![
                ("src/alias.ts", 1, "parse"),
                ("src/alias.ts", 1, "decode"),
                ("src/app.js", 1, "decode"),
                ("src/app.js", 1, "convert"),
                ("src/app.js", 2, "convert"),
                ("src/core.ts", 2, "parse")
            ]
        );
        let call = result["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["path"] == "src/app.js" && r["line"] == 2)
            .unwrap();
        let context = span(
            &tree["src/app.js"],
            call["contextOffset"].as_u64().unwrap() as usize,
            call["contextLength"].as_u64().unwrap() as usize,
        )
        .unwrap()
        .0;
        assert_eq!(context, "const result=convert(2)");
        let mut altered = result.clone();
        altered["rows"][0]["column"] = json!(99);
        assert!(validate(
            &tree,
            &altered,
            "src/core.ts",
            "parse",
            "references",
            None,
            None
        )
        .is_err());
        request["path"] = json!("src/app.js");
        request["symbol"] = json!("convert");
        request["kind"] = json!("definitions");
        request["line"] = json!(2);
        let defined = handle(home, &request).unwrap();
        assert_eq!(defined["status"], "ok", "{defined}");
        assert_eq!(defined["total"], 1);
        assert_eq!(defined["rows"][0]["path"], "src/core.ts");
        request["path"] = json!("src/ambiguous.ts");
        request["symbol"] = json!("value");
        request["kind"] = json!("references");
        request.as_object_mut().unwrap().remove("line");
        let ambiguous = handle(home, &request).unwrap();
        assert_eq!(ambiguous["status"], "ambiguous", "{ambiguous}");
        assert_eq!(ambiguous["total"], 2);
        request["line"] = json!(2);
        request["column"] = json!(22);
        let exact = handle(home, &request).unwrap();
        assert_eq!(exact["status"], "ok", "{exact}");
        assert_eq!(exact["total"], 2);
        assert!(exact["rows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["line"] == 2));
        request["owner"] = json!(tree::nonce());
        assert_eq!(handle(home, &request), Err(STALE));
        request["owner"] = json!(owner);
        request["hash"] = json!("0".repeat(64));
        assert_eq!(handle(home, &request), Err(STALE));
        request["hash"] = json!(hash);
        assert_eq!(
            patch::checked_snapshot(home, &owner, &version, &request["hash"], true).unwrap(),
            tree
        );
        let mut chat = journal(home, &json!({"op":"list"})).unwrap()[0].clone();
        chat["selected"] = json!(tree::nonce());
        journal(home, &json!({"op":"save","id":owner,"rev":1,"chat":chat})).unwrap();
        assert_eq!(handle(home, &request), Err(STALE));
        chat["selected"] = json!(version);
        journal(home, &json!({"op":"save","id":owner,"rev":2,"chat":chat})).unwrap();
        std::fs::write(
            home.join("projects")
                .join(owner)
                .join(version)
                .join("src/core.ts"),
            "export const parse=0\n",
        )
        .unwrap();
        assert_eq!(handle(home, &request), Err(STALE));
    }

    #[test]
    fn language_service_supports_unconfigured_javascript_and_utf16_spans() {
        let _serial = crate::studio::tests::ISOLATION_TEST.lock().unwrap();
        let files = tree::files(&json!({
            "core.js":"\u{feff}const mark='🧪'; export function double(n){return n*2}\n",
            "consumer.js":"import {double as timesTwo} from './core.js'\nconst v=timesTwo(3)\n",
            "decoy.js":"function double(n){return n}\ndouble(4)\n"
        }))
        .unwrap();
        let result =
            checks::symbols(&files, &["references", "core.js", "double", "0", "0"]).unwrap();
        validate(
            &files,
            &result,
            "core.js",
            "double",
            "references",
            None,
            None,
        )
        .unwrap();
        assert_eq!(result["status"], "ok", "{result}");
        assert_eq!(result["total"], 4);
        let text = &files["core.js"];
        let offset = text[..text.find("double").unwrap()].encode_utf16().count();
        assert_eq!(result["anchor"]["offset"], offset);
        assert_eq!(result["anchor"]["column"], offset + 1);
        assert!(result["rows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["path"] != "decoy.js"));
        let mut invalid = files.clone();
        invalid.insert(
            "tsconfig.json".into(),
            "{\"extends\":\"/outside/config.json\"}".into(),
        );
        let unsupported =
            checks::symbols(&invalid, &["references", "core.js", "double", "0", "0"]).unwrap();
        validate(
            &invalid,
            &unsupported,
            "core.js",
            "double",
            "references",
            None,
            None,
        )
        .unwrap();
        assert_eq!(unsupported["status"], "unsupported");
        assert_eq!(unsupported["reason"], "configuration");
    }

    #[test]
    #[ignore = "Opt-in native language service renderer fixture"]
    fn offline_project_symbols_bridge() {
        let scratch = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let home = &scratch.0;
        let mut input = std::io::stdin().lock();
        let mut line = Vec::new();
        loop {
            line.clear();
            if (&mut input)
                .take(20 * 1024 * 1024 + 1)
                .read_until(b'\n', &mut line)
                .unwrap()
                == 0
            {
                break;
            }
            assert!(line.len() <= 20 * 1024 * 1024 && line.last() == Some(&b'\n'));
            let q: Value = serde_json::from_slice(&line).unwrap();
            let result = match q["op"].as_str() {
                Some("commit" | "verify") => project(home, &q),
                Some("save" | "list") => journal(home, &q),
                Some("project_symbols") => handle(home, &q),
                Some("check") => checks::check(&q),
                Some("probe") => crate::studio::probe::call(&q),
                _ => panic!("Unsupported semantic navigation fixture operation"),
            };
            let response = match result {
                Ok(reply) => json!({"reply":reply}),
                Err(error) => json!({"error":error}),
            };
            println!("\nPROJECT_SYMBOLS_RESULT={response}");
            std::io::stdout().flush().unwrap();
        }
    }
}
