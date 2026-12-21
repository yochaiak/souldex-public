//! Local direct Node and fixed TypeScript package scripts. A package manifest is untrusted data;
//! it can select a supported argv, never a shell, registry or lifecycle hook.
use super::{tree, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

const UNSUPPORTED: &str = "runtime_package_unsupported";

pub(super) struct Script {
    pub name: String,
    pub command: Vec<String>,
    pub kind: &'static str,
}

fn script_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b':'))
}

fn node_source(path: &str, files: &tree::Files) -> bool {
    let path = path.strip_prefix("./").unwrap_or(path);
    path.rsplit_once('.')
        .is_some_and(|(_, ext)| matches!(ext, "js" | "mjs" | "cjs" | "ts" | "mts" | "cts"))
        && files.contains_key(path)
}

fn typescript_config(path: &str, files: &tree::Files) -> bool {
    let path = path.strip_prefix("./").unwrap_or(path);
    path.ends_with(".json") && files.contains_key(path)
}

pub(super) fn resolve(args: &Value, files: &tree::Files, action: &str) -> Result<Option<Script>> {
    if args[0] != "npm" {
        return Ok(None);
    }
    if action != "run" {
        return Err(UNSUPPORTED);
    }
    let words = args.as_array().ok_or(UNSUPPORTED)?;
    let name = match words.as_slice() {
        [_, alias] if alias == "test" => "test",
        [_, run, name] if run == "run" => name
            .as_str()
            .filter(|s| script_name(s))
            .ok_or(UNSUPPORTED)?,
        _ => return Err(UNSUPPORTED),
    };
    let manifest: Value = serde_json::from_str(files.get("package.json").ok_or(UNSUPPORTED)?)
        .map_err(|_| UNSUPPORTED)?;
    let scripts = manifest["scripts"].as_object().ok_or(UNSUPPORTED)?;
    if scripts.contains_key(&format!("pre{name}")) || scripts.contains_key(&format!("post{name}")) {
        return Err(UNSUPPORTED);
    }
    let script = scripts
        .get(name)
        .and_then(Value::as_str)
        .filter(|s| {
            s.len() <= 4096
                && !s.chars().any(|c| {
                    c.is_control()
                        || c.is_whitespace() && c != ' '
                        || matches!(
                            c,
                            '\'' | '"'
                                | '`'
                                | '$'
                                | ';'
                                | '|'
                                | '&'
                                | '<'
                                | '>'
                                | '\\'
                                | '*'
                                | '?'
                                | '['
                                | ']'
                                | '{'
                                | '}'
                        )
                })
        })
        .ok_or(UNSUPPORTED)?;
    let command: Vec<_> = script.split_ascii_whitespace().map(str::to_owned).collect();
    if command.is_empty() || command.len() > 32 || command.iter().any(|arg| arg.len() > 500) {
        return Err(UNSUPPORTED);
    }
    if command[0] == "tsc" {
        let config = match command.as_slice() {
            [_] => "tsconfig.json",
            [_, option, file] if option == "-p" || option == "--project" => file,
            _ => return Err(UNSUPPORTED),
        };
        if name != "build" || !typescript_config(config, files) {
            return Err(UNSUPPORTED);
        }
        return Ok(Some(Script {
            name: name.to_owned(),
            command,
            kind: "build",
        }));
    }
    if command[0] != "node" {
        return Err(UNSUPPORTED);
    }
    let mut args = &command[1..];
    if args
        .first()
        .is_some_and(|v| v == "--experimental-transform-types")
    {
        args = &args[1..];
    }
    let (entry, rest) = args.split_first().ok_or(UNSUPPORTED)?;
    let test = entry == "--test";
    let check = entry == "--check";
    let valid = if test {
        rest.iter().all(|arg| node_source(arg, files))
    } else if check {
        rest.len() == 1 && node_source(&rest[0], files)
    } else {
        node_source(entry, files)
    };
    if !valid || name == "test" && !test || name == "build" && (test || check) {
        return Err(UNSUPPORTED);
    }
    Ok(Some(Script {
        name: name.to_owned(),
        command,
        kind: if test {
            "test"
        } else if name == "build" {
            "build"
        } else {
            "command"
        },
    }))
}

impl Script {
    pub fn receipt(&self) -> Value {
        json!({"name":self.name, "command":self.command, "kind":self.kind})
    }
}

// The stage contains the approved source copy. Build and dist are excluded
// from imported sources, so observe only newly emitted files under these
// conventional directories after the supervisor reaped its only child.
// Digests are computed by the parent, never parsed from process output.
pub(super) fn build_artifacts(root: &Path) -> Option<Vec<Value>> {
    const MAX_ENTRIES: usize = 512;
    const MAX_BYTES: u64 = 64 * 1024 * 1024;
    let device = tree::dir(root).ok()?.metadata().ok()?.dev();
    let mut pending = Vec::new();
    for folder in ["dist", "build"] {
        let path = root.join(folder);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() && meta.dev() == device => {
                pending.push((folder.to_owned(), 1))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            _ => return None,
        }
    }
    let mut entries = MAX_ENTRIES;
    let mut total = 0u64;
    let mut output = Vec::new();
    while let Some((prefix, depth)) = pending.pop() {
        let parent = root.join(&prefix);
        if tree::dir(&parent).ok()?.metadata().ok()?.dev() != device || depth > 20 {
            return None;
        }
        for entry in fs::read_dir(parent).ok()? {
            entries = entries.checked_sub(1)?;
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            if meta.dev() != device {
                return None;
            }
            let leaf = entry.file_name().into_string().ok()?;
            if leaf.is_empty()
                || leaf.starts_with('.')
                || !leaf
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
            {
                return None;
            }
            let relative = format!("{prefix}/{leaf}");
            if relative.len() > 512 {
                return None;
            }
            if meta.is_dir() {
                pending.push((relative, depth + 1));
                continue;
            }
            if !meta.is_file() || meta.nlink() != 1 {
                return None;
            }
            total = total.checked_add(meta.len())?;
            if total > MAX_BYTES || output.len() >= 128 {
                return None;
            }
            let mut file = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(entry.path())
                .ok()?;
            let opened = file.metadata().ok()?;
            if !opened.is_file()
                || opened.nlink() != 1
                || opened.dev() != device
                || opened.ino() != meta.ino()
                || opened.len() != meta.len()
            {
                return None;
            }
            let mut sha = Sha256::new();
            let copied = std::io::copy(&mut file.by_ref().take(opened.len() + 1), &mut sha).ok()?;
            if copied != opened.len() {
                return None;
            }
            output.push(
                json!({"path":relative,"bytes":copied,"sha256":format!("{:x}",sha.finalize())}),
            );
        }
    }
    if !output
        .iter()
        .any(|file| file["bytes"].as_u64().is_some_and(|n| n > 0))
    {
        return None;
    }
    output.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_only_a_direct_manifest_script_and_exact_local_node_targets() {
        let mut files=tree::Files::from([
            ("package.json".into(),r#"{"scripts":{"test":"node --experimental-transform-types --test ./tests/a.test.ts"}}"#.into()),
            ("tests/a.test.ts".into(),"".into()),
        ]);
        let script = resolve(&json!(["npm", "test"]), &files, "run")
            .unwrap()
            .unwrap();
        assert_eq!(
            script.command,
            [
                "node",
                "--experimental-transform-types",
                "--test",
                "./tests/a.test.ts"
            ]
        );
        assert_eq!(script.kind, "test");
        assert!(resolve(&json!(["npm", "install"]), &files, "run").is_err());
        assert!(resolve(&json!(["npm", "test"]), &files, "launch").is_err());
        for body in [
            r#"{"scripts":{"test":"node --test","pretest":"node cleanup.cjs"}}"#,
            r#"{"scripts":{"test":"node --test && npm install"}}"#,
            r#"{"scripts":{"test":"node --test /tmp/example.js"}}"#,
            r#"{"scripts":{"test":"node --test tests/*.test.ts"}}"#,
            r#"{"scripts":{"test":"node --eval 'console.log(1)'"}}"#,
            r#"{"scripts":{"test":"vitest run"}}"#,
        ] {
            files.insert("package.json".into(), body.into());
            assert!(
                resolve(&json!(["npm", "test"]), &files, "run").is_err(),
                "{body}"
            );
        }
    }

    #[test]
    fn resolves_only_authored_single_project_typescript_build_scripts() {
        let mut files = tree::Files::from([
            ("tsconfig.json".into(), "{}".into()),
            ("config/build.json".into(), "{}".into()),
        ]);
        for source in [
            "tsc",
            "tsc -p config/build.json",
            "tsc --project ./config/build.json",
        ] {
            files.insert(
                "package.json".into(),
                json!({"scripts":{"build":source}}).to_string(),
            );
            let script = resolve(&json!(["npm", "run", "build"]), &files, "run")
                .unwrap()
                .unwrap();
            assert_eq!(script.command.join(" "), source);
            assert_eq!(script.kind, "build");
        }
        for source in [
            "tsc -b",
            "tsc --watch",
            "tsc --noEmit",
            "tsc -p /tmp/tsconfig.json",
            "tsc -p ../tsconfig.json",
            "tsc -p missing.json",
            "tsc -p config/build.json --outDir dist",
            "tsc && node scripts/build.js",
        ] {
            files.insert(
                "package.json".into(),
                json!({"scripts":{"build":source}}).to_string(),
            );
            assert!(
                resolve(&json!(["npm", "run", "build"]), &files, "run").is_err(),
                "{source}"
            );
        }
        files.insert(
            "package.json".into(),
            json!({"scripts":{"build":"tsc","prebuild":"node command.cjs"}}).to_string(),
        );
        assert!(resolve(&json!(["npm", "run", "build"]), &files, "run").is_err());
    }

    #[test]
    fn build_receipt_refuses_links_and_empty_only_outputs() {
        let root = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let dist = root.0.join("dist");
        tree::populate(
            &root.0,
            &tree::Files::from([("src.js".into(), "local".into())]),
            false,
        )
        .unwrap();
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&dist).unwrap();
        fs::write(dist.join("empty.js"), b"").unwrap();
        assert!(build_artifacts(&root.0).is_none());
        fs::write(dist.join("main.js"), b"generated").unwrap();
        let receipt = build_artifacts(&root.0).unwrap();
        assert_eq!(receipt.len(), 2);
        std::os::unix::fs::symlink("../src.js", dist.join("link.js")).unwrap();
        assert!(build_artifacts(&root.0).is_none());
        fs::remove_file(dist.join("link.js")).unwrap();
        fs::hard_link(root.0.join("src.js"), dist.join("hard.js")).unwrap();
        assert!(build_artifacts(&root.0).is_none());
    }
}
