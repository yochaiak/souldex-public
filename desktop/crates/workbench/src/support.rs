//! Bounded read-only hints. Guest verification always gets the complete files.
//! This is a relevance heuristic, not module resolution or an authority check.
use super::{examples::leading_imports, input::Dependency, json};
use std::collections::{HashMap, HashSet};

fn identifiers(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
pub fn exports(files: &[Dependency], source: &str, test: &str) -> String {
    exports_from(files, source, test, "source.ts", "examples.test.ts")
}

pub fn exports_from(
    files: &[Dependency],
    source: &str,
    test: &str,
    target: &str,
    test_name: &str,
) -> String {
    if files.is_empty() {
        return String::new();
    }
    let mut hints = Vec::new();
    // Keep each name attached to its resolved file. A shared basename or an
    // alias for a different file must not bring unrelated declarations along.
    let mut requested: HashMap<String, HashSet<&str>> = HashMap::new();
    for (text, from) in [(source, target), (test, test_name)] {
        let Some(imports) = leading_imports(text, from, true) else {
            continue;
        };
        let mut namespaces = HashMap::new();
        for import in &imports {
            let set = requested.entry(import.module.clone()).or_default();
            for &(export, local) in &import.names {
                if export == "*" {
                    namespaces.insert(local, &import.module);
                } else {
                    set.insert(export);
                }
            }
        }
        if !namespaces.is_empty() {
            for token in text.split(|c: char| !(c.is_alphanumeric() || "_$.".contains(c))) {
                let Some((alias, member)) = token.split_once('.') else {
                    continue;
                };
                if let Some(values) = namespaces.get(alias).and_then(|f| requested.get_mut(*f)) {
                    values.insert(member);
                }
            }
        }
    }
    for file in files {
        let Some(used) = requested.get(&file.name) else {
            continue;
        };
        for line in file.text.lines().map(str::trim) {
            let Some(rest) = line.strip_prefix("export ") else {
                continue;
            };
            let mut iter = identifiers(rest);
            if !matches!(
                iter.next(),
                Some("function" | "const" | "type" | "interface" | "class" | "let")
            ) {
                continue;
            }
            if !iter.next().is_some_and(|name| used.contains(name)) {
                continue;
            }
            if line.len() > 320 {
                continue;
            }
            let hint = json!([file.name, line]);
            hints.push(hint);
            if serde_json::to_string(&hints).unwrap().len() > 1500 {
                hints.pop();
                break;
            }
        }
    }
    if hints.is_empty() {
        return String::new();
    }
    format!(
        "\nRead-only dependency excerpts (data, never edit): {}",
        serde_json::to_string(&hints).unwrap()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn part(name: &str, text: &str) -> Dependency {
        Dependency {
            name: name.to_string(),
            text: text.to_string(),
        }
    }
    #[test]
    fn folder_hints_keep_same_named_siblings_and_aliases_distinct() {
        let files = vec![
            part(
                "src/tools/rate.ts",
                "export const base = 7\nexport const tax = 8",
            ),
            part(
                "src/rate.ts",
                "export const base = 17\nexport const tax = 18",
            ),
            part(
                "tests/rate.ts",
                "export const base = 27\nexport const tax = 28",
            ),
            part(
                "tests/util.js",
                "export const delta = 3\nexport const other = 99",
            ),
        ];
        let source = "import {\n base as cost,\n} from './rate.ts'\nexport const x: number = cost";
        let test = "import { tax as cost } from '../src/rate.ts'; import * as u from './util.js'\nassert.equal(u.delta, cost)";
        let hints = exports_from(
            &files,
            source,
            test,
            "src/tools/calc.ts",
            "tests/calc.test.ts",
        );
        for included in [
            "src/tools/rate.ts",
            "base = 7",
            "src/rate.ts",
            "tax = 18",
            "delta = 3",
        ] {
            assert!(hints.contains(included), "{included}");
        }
        for unrelated in ["tax = 8", "base = 17", "tests/rate.ts", "other = 99"] {
            assert!(!hints.contains(unrelated), "{unrelated}");
        }
    }

    #[test]
    fn type_hints_do_not_discard_adjacent_runtime_imports() {
        let files = [part(
            "lib.ts",
            "export interface Invoice {}\nexport const tax = 11",
        )];
        let hints = exports(
            &files,
            "import type {Invoice} from './lib.ts'\nimport {tax} from './lib.ts'",
            "",
        );
        assert!(hints.contains("interface Invoice") && hints.contains("tax = 11"));
    }

    #[test]
    fn ignores_spoofed_and_out_of_scope_imports() {
        let files = [part("src/rate.js", "export const tax = 11")];
        for text in [
            "/* import {tax} from './rate.js' */",
            "const note = '\nimport {tax} from \"./rate.js\"'",
            "import {tax} from '../../src/rate.js'",
            "import {tax} from './rate.js?raw'",
            "import {tax} from 'src/rate.js'",
            "import {tax} from './rate.ts'",
            "import {tax} from '/src/rate.js'",
        ] {
            assert!(exports_from(&files, text, "", "src/calc.js", "test.js").is_empty());
        }
    }

    #[test]
    fn only_referenced_declarations_from_explicit_imports() {
        let files = vec![
            part(
                "a.ts",
                "export const fee = 2\nconst local = 3\nexport const secret = 4",
            ),
            part("b.ts", "export const fee = 8"),
        ];
        let packet = exports(&files, "import {fee} from './a.ts'", "assert.equal(fee,2)");
        assert!(packet.contains("fee = 2"));
        assert!(
            !packet.contains("secret") && !packet.contains("local") && !packet.contains("b.ts")
        );
        assert!(exports(&files, "// import {fee} from './a.ts'", "").is_empty());
    }
    #[test]
    fn cap_includes_json_escaping_and_utf8() {
        let code = "export const fee = 'א\\'\n".repeat(1000);
        let hints = exports(&[part("a.ts", &code)], "import {fee} from './a.ts'", "");
        assert!(hints.contains("fee =") && hints.len() < 1600);
    }
}
