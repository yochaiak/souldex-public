//! Shared by the native folder picker and the local workbench. Validation
//! never grants host access. Only a picker-held directory can supply bytes.
use std::collections::HashSet;

fn safe_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= 128
        && part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

fn private_name(part: &str) -> bool {
    let lower = part.to_ascii_lowercase();
    let folded = lower.replace(['-', '_'], "");
    lower.contains("node_modules")
        || matches!(
            folded.as_str(),
            "secret"
                | "secrets"
                | "credential"
                | "credentials"
                | "apikey"
                | "apikeys"
                | "privkey"
                | "privatekey"
                | "authkey"
                | "accesskey"
                | "password"
                | "passwords"
                | "keychain"
                | "keystore"
                | "idrsa"
                | "ided25519"
                | "ssh"
                | "vault"
                | "env"
                | "dotenv"
                | "authsecret"
                | "accesstoken"
                | "refreshtoken"
        )
}

pub fn directory(part: &str) -> bool {
    safe_part(part)
        && !private_name(part)
        && !matches!(
            part.to_ascii_lowercase().as_str(),
            "target"
                | "vendor"
                | "dist"
                | "out"
                | "build"
                | "coverage"
                | "generated"
                | "cache"
                | "tmp"
                | "node_modules"
                | "bower_components"
                | "__pycache__"
                | "__generated__"
                | "pods"
                | "deriveddata"
        )
}

pub fn valid(path: &str) -> bool {
    if path.is_empty() || path.len() > 180 {
        return false;
    }
    let mut segments = path.rsplit('/');
    let leaf = segments.next().unwrap();
    if leaf.len() > 128
        || leaf.eq_ignore_ascii_case("check.ts")
        || !matches!(
            leaf.rsplit_once('.'),
            Some((_, "ts" | "js" | "mts" | "mjs"))
        )
        || !leaf
            .split('.')
            .all(|part| safe_part(part) && !private_name(part))
    {
        return false;
    }
    segments
        .enumerate()
        .all(|(i, dir)| i < 12 && directory(dir))
}

// Refuse obvious key material before bytes cross from the native picker into
// the webview. A heuristic cannot recognize every secret. Preview is required.
pub fn sensitive(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("-----begin ") && lower.contains("private key-----") {
        return true;
    }
    for prefix in [
        "ghp_",
        "github_pat_",
        "gho_",
        "xoxb-",
        "xoxp-",
        "sk-live-",
        "sk_live_",
        "sk-proj-",
        "aiza",
        "akia",
        "asia",
        "sk-",
    ] {
        if lower.match_indices(prefix).any(|(i, _)| {
            lower[i + prefix.len()..]
                .bytes()
                .take(16)
                .take_while(|b| b.is_ascii_alphanumeric() || b"-_".contains(b))
                .count()
                == 16
        }) {
            return true;
        }
    }
    for line in lower.lines() {
        let mut offset = 0;
        for (pos, _) in line.match_indices(['=', ':']) {
            let field = line[offset..pos].trim_end_matches([' ', '\t', '\'', '"']);
            offset = pos + 1;
            let key = field
                .rsplit(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .next()
                .unwrap_or_default()
                .replace(['-', '_'], "");
            if [
                "secret",
                "password",
                "passwd",
                "apikey",
                "privatekey",
                "token",
                "accesskey",
                "authorization",
                "credential",
            ]
            .iter()
            .any(|k| key.ends_with(k))
            {
                let tail = line[offset..].trim_start();
                if let Some(quote) = tail
                    .chars()
                    .next()
                    .filter(|c| matches!(c, '\'' | '"' | '`'))
                {
                    let literal = tail[1..].split(quote).next().unwrap_or_default().trim();
                    if !literal.is_empty() {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub fn layout(target: &str, test: &str, regression: Option<&str>, deps: &[&str]) -> bool {
    let mut names = HashSet::new();
    let mut folders = std::collections::HashMap::new();
    deps.len() <= 12
        && [target, test]
            .into_iter()
            .chain(regression)
            .chain(deps.iter().copied())
            .all(|p| {
                if !valid(p) || !names.insert(p.to_ascii_lowercase()) {
                    return false;
                }
                // Case aliases can describe different guest paths for a single Mac directory.
                for (i, _) in p.match_indices('/') {
                    let parent = &p[..i];
                    if folders
                        .insert(parent.to_ascii_lowercase(), parent)
                        .is_some_and(|v| v != parent)
                    {
                        return false;
                    }
                }
                true
            })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_relative_tree_only() {
        for bad in [
            "../a.ts",
            "/a.js",
            "src//a.ts",
            "src/../a.ts",
            "src\\a.ts",
            "lib/e%2fs.ts",
            "a/.git/t.ts",
            "a/node_modules/x.ts",
            "x/Secrets.ts",
            "build/b.js",
            "a/auth.token.env.ts",
            "v/Check.ts",
            "a/.npmrc",
            "private-key.ts",
            "__generated__/a.ts",
            "a/.key.ts",
            "a..b.js",
            "data.json",
            "a/x:y.ts",
        ] {
            assert!(!valid(bad), "{bad}");
        }
        assert!(!valid(&format!("{}a.js", "a/".repeat(13))));
        assert!(valid("src-v1/tool_2/a.test.mts"));
        assert!(layout(
            "src/x.ts",
            "tests/x.test.ts",
            Some("tests/extra.ts"),
            &["shared/x.ts"]
        ));
        assert!(!layout(
            "src/x.ts",
            "tests/x.test.ts",
            Some("tests/X.test.ts"),
            &[]
        ));
        assert!(!layout("src/x.ts", "SRC/test.ts", None, &[]));
    }
    #[test]
    fn flags_credential_literals_but_permits_variable_references() {
        assert!(sensitive("const apiKey = 'fixture';"));
        assert!(sensitive("const obj={ 'client_secret': \"value\" }"));
        assert!(sensitive("-----BEGIN OPENSSH PRIVATE KEY-----"));
        assert!(sensitive(&format!(
            "export const example='ghp_{}'",
            "a".repeat(20)
        )));
        assert!(!sensitive(
            "const token = process.env.API_TOKEN; const password = '';"
        ));
    }
}
