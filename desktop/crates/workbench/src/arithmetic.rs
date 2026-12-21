//! A small grammar for one numeric operator. Never execute selected code on
//! the host. Three distinct input/output examples must select exactly one
//! operator. Only a fresh guest can verify a proposed edit.
use crate::synthesis::{integer, Evidence};
use souldex::patch::Proposal;

fn calculate(left: i64, op: &str, right: i64) -> Option<i64> {
    match op {
        "+" => Some(left + right),
        "-" => Some(left - right),
        "*" => Some(left * right),
        "/" if right != 0 && left % right == 0 => Some(left / right),
        "%" if right != 0 => Some(left % right),
        _ => None,
    }
}

fn candidate(header: &str, body: &str, evidence: &Evidence, line: usize) -> Option<Proposal> {
    let (name, sig) = header
        .trim()
        .strip_prefix("export function ")?
        .split_once('(')?;
    let (parameter, ret) = sig.split_once(')')?;
    if !matches!(ret.trim(), "{" | ": number {" | ":number {") {
        return None;
    }
    let arg = match parameter.split_once(':') {
        Some((arg, ty)) if ty.trim() == "number" => arg.trim(),
        Some(_) => return None,
        None => parameter.trim(),
    };
    if [name, arg]
        .iter()
        .any(|s| s.is_empty() || !s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
    {
        return None;
    }
    let expr = body
        .trim()
        .strip_prefix("return ")?
        .trim_end_matches(';')
        .trim();
    let mut tokens = expr.split_ascii_whitespace();
    let (a, op, b) = (tokens.next()?, tokens.next()?, tokens.next()?);
    const OPS: [&str; 5] = ["+", "-", "*", "/", "%"];
    if tokens.next().is_some() || !OPS.contains(&op) || (a == arg) == (b == arg) {
        return None;
    }
    let literal = integer(if a == arg { b } else { a }.trim())?;
    if evidence.name != name || evidence.failed.len() != 1 || evidence.points.len() < 3 {
        return None;
    }
    let points = &evidence.points;
    let at = |x, operator: &str| {
        let (l, r) = if a == arg { (x, literal) } else { (literal, x) };
        calculate(l, operator, r)
    };
    let matches = |operator: &str| points.iter().all(|(x, &y)| at(x[0], operator) == Some(y));
    if at(evidence.failed[0], op) == Some(points[&evidence.failed]) {
        return None;
    }
    let mut solutions = OPS.into_iter().filter(|other| matches(other));
    let new_op = solutions.next()?;
    if solutions.next().is_some() {
        return None;
    }
    // Bind the operator by token position, including when the literal is negative.
    let from = body.find(expr)? + a.len();
    let offset = from + body[from..].find(op)?;
    let mut replacement = body.to_owned();
    replacement.replace_range(offset..offset + 1, new_op);
    Some(Proposal {
        label: "repair".into(),
        search: format!("@L{line}"),
        replacement,
        diagnosis: format!(
            "Only {new_op} fits all {} distinct inputs for {name}.",
            points.len()
        ),
    })
}

pub fn propose(source: &str, evidence: &Evidence) -> Option<Proposal> {
    if source.contains('`')
        || source.contains("/*")
        || source.contains("*/")
        || source.lines().any(|s| s.ends_with('\\'))
    {
        return None;
    }
    let lines = source.lines().collect::<Vec<_>>();
    let mut possible = lines.windows(3).enumerate().filter_map(|(n, lines)| {
        if !matches!(lines[2].trim(), "}" | "};") {
            return None;
        }
        candidate(lines[0], lines[1], evidence, n + 2)
    });
    let first = possible.next()?;
    possible.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    const FN: &str = "export function quote(x: number): number {\n  return x + 2;\n}\n";
    fn propose(source: &str, test: &str) -> Option<Proposal> {
        let test = format!(
            "import assert from 'node:assert/strict'\nimport {{quote}} from './quote.ts'\n{test}"
        );
        let data = Evidence::read(&test, "quote.ts", Some(3))?;
        super::propose(source, &data)
    }

    #[test]
    fn respects_the_export_behind_a_local_alias() {
        let test="import assert from 'node:assert/strict'\nimport {display as quote} from './quote.ts'\nassert.equal(quote(1),2)\nassert.equal(quote(2),4)\nassert.equal(quote(3),6)";
        let e = Evidence::read(test, "quote.ts", Some(3)).unwrap();
        assert!(super::propose(FN, &e).is_none());
        let actual = FN.replace("quote", "display");
        assert_eq!(
            super::propose(&actual, &e).unwrap().replacement,
            "  return x * 2;"
        );
    }

    fn examples(op: &str) -> String {
        [-12, 4, 8, 10]
            .into_iter()
            .map(|x| {
                format!(
                    "assert.equal(quote({x}), {})\n",
                    calculate(x, op, 2).unwrap()
                )
            })
            .collect()
    }
    #[test]
    fn picks_a_unique_operation_preserving_source_layout() {
        for op in ["-", "*", "/", "%"] {
            let p = propose(FN, &examples(op)).unwrap();
            assert_eq!(p.replacement, format!("  return x {op} 2;"));
            assert_eq!(p.search, "@L2");
        }
        let reversed = FN.replace("x + 2", "-2 + x");
        let test =
            "assert.equal(quote(1), -3)\nassert.equal(quote(5), -7)\nassert.equal(quote(-3), 1)";
        assert_eq!(
            propose(&reversed, test).unwrap().replacement,
            "  return -2 - x;"
        );
    }
    #[test]
    fn refuses_uncertain_evidence_or_unsupported_expressions() {
        let test = examples("*");
        for bad in [
            examples("+"),
            "assert.equal(quote(1), 2)\n".repeat(3),
            format!("{test}assert.equal(quote(4), 10)"),
            format!("/*\n{test}*/"),
            test.replace("quote", "other"),
        ] {
            assert!(propose(FN, &bad).is_none());
        }
        for body in [
            "x + y",
            "x + 1 + 1",
            "f(x) + 2",
            "x + 9007199254740993",
            "x + 02",
            "x + 2 // note",
        ] {
            assert!(propose(&FN.replace("x + 2", body), &test).is_none());
        }
        // Multiplication and division by one both fit. Do not choose.
        let same =
            "assert.equal(quote(-1), -1)\nassert.equal(quote(0), 0)\nassert.equal(quote(2), 2)";
        assert!(propose(&FN.replace("+ 2", "+ 1"), same).is_none());
    }
}
