// A wider reply may carry a byte-identical copy of its surroundings. Only
// allow this if it can be expressed by editing exactly the granted bytes.
// No fuzzy matches, indentation rewrites, changed signatures or new targets.
pub fn clip<'a>(base: &str, from: usize, to: usize, replacement: &'a str) -> &'a str {
    let Some(head) = base.get(..from) else {
        return replacement;
    };
    let Some(tail) = base.get(to..) else {
        return replacement;
    };
    if to <= from || replacement.len() > 65536 || replacement.contains(['\0', '\r']) {
        return replacement;
    }
    let stripped = replacement.strip_suffix('\n').unwrap_or(replacement);
    let signature = base.lines().next().unwrap_or("");
    if head.contains('\n')
        && signature.starts_with("export function ")
        && signature.ends_with('{')
        && !tail.trim().is_empty()
        && stripped.lines().next() == Some(signature)
        && stripped.ends_with('}')
    {
        let outer = tail.strip_suffix('\n').unwrap_or(tail);
        if let Some(inner) = stripped
            .strip_prefix(head)
            .and_then(|s| s.strip_suffix(outer))
        {
            if !inner.trim().is_empty() {
                return inner;
            }
        }
    }
    // Only a duplicated adjacent immutable declaration in the same block.
    // Repeated side effects and non-declaration lines must never be stripped.
    if head.ends_with('\n')
        && base
            .get(from..to)
            .is_some_and(|s| s.trim_start().starts_with("const "))
    {
        if let Some(previous) = head.split_inclusive('\n').next_back() {
            let variable = previous
                .trim_start()
                .strip_prefix("const ")
                .and_then(|s| s.split_once(" = "))
                .map(|x| x.0);
            if variable.is_some_and(|s| {
                !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
            }) && previous.ends_with(";\n")
            {
                if let Some(next) = replacement.strip_prefix(previous) {
                    if next.trim_start().starts_with("const ") {
                        return next;
                    }
                }
            }
        }
    }
    replacement
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: &str =
        "export function f(n: number) {\n  const a = n;\n  const b = a + 1;\n  return b;\n}\n";
    #[test]
    fn exact_scope() {
        let key = "const b = a + 1;";
        let n = BASE.find(key).unwrap();
        let fixed = BASE.replace("+ 1", "+ 2");
        assert_eq!(clip(BASE, n, n + key.len(), &fixed), "const b = a + 2;");
        let wider = fixed.replace("return b", "return 99");
        assert_eq!(clip(BASE, n, n + key.len(), &wider), wider);
        let renamed = fixed.replace("function f", "function g");
        assert_eq!(clip(BASE, n, n + key.len(), &renamed), renamed);
    }
    #[test]
    fn preserve_actions_and_newlines() {
        let key = "  const b = a + 1;\n";
        let n = BASE.find(key).unwrap();
        let pair = "  const a = n;\n  const b = a + 2;\n";
        assert_eq!(clip(BASE, n, n + key.len(), pair), "  const b = a + 2;\n");
        let logging = "  log(n);\n  const b = a + 2;\n";
        let other = BASE.replace("const a = n;", "log(n);");
        let m = other.find(key).unwrap();
        assert_eq!(clip(&other, m, m + key.len(), logging), logging);
    }
}
