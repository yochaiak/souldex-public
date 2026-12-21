//! Aggregate evidence about a fresh private scratch after its supervisor
//! has reaped the worker. Never use this on a restored or running tree.
//! No file is opened. Extensions indicate shape, never contents or intent.
use super::tree;
use std::{fs, os::unix::fs::MetadataExt, path::Path};

const ENTRY_LIMIT: usize = 4096;

#[derive(Default, serde::Serialize)]
pub(super) struct Counts {
    files: usize,
    sources: usize,
    data: usize,
    empty: usize,
}

fn excluded(leaf: &str) -> bool {
    leaf.starts_with('.')
        || matches!(
            leaf,
            "node_modules"
                | "vendor"
                | "__pycache__"
                | "__macosx"
                | "venv"
                | "env"
                | "cache"
                | "package-lock.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
                | "npm-shrinkwrap.json"
        )
        || [
            ".pyc",
            ".pyo",
            ".dist-info",
            ".egg-info",
            "-wal",
            "-journal",
            "-shm",
        ]
        .iter()
        .any(|s| leaf.ends_with(s))
}

// None means incomplete or ambiguous, not zero. Call only after a clean
// stop of the sole writer. Like restart capture, require private directories
// with no symlinks in any component. Do not open regular files or devices.
pub(super) fn observe(root: &Path, files: &tree::Files) -> Option<Counts> {
    if files.is_empty() || files.len() > ENTRY_LIMIT {
        return None;
    }
    let mut counts = Counts::default();
    let mut pending = vec![(String::new(), 0usize)];
    let mut device = None;
    let mut remaining = ENTRY_LIMIT;
    let mut originals = 0;
    while let Some((prefix, depth)) = pending.pop() {
        let parent = root.join(&prefix);
        let dir = tree::dir(&parent).ok()?;
        let dev = dir.metadata().ok()?.dev();
        if dev != *device.get_or_insert(dev) {
            return None;
        }
        for entry in fs::read_dir(parent).ok()? {
            remaining = remaining.checked_sub(1)?;
            let entry = entry.ok()?;
            // DirEntry::metadata does not follow symbolic links.
            let meta = entry.metadata().ok()?;
            if meta.dev() != dev || !(meta.is_dir() || meta.is_file() && meta.nlink() == 1) {
                return None;
            }
            let leaf = entry.file_name().into_string().ok()?;
            let path = format!("{prefix}{leaf}");
            if path.len() > 512 || depth >= 20 {
                return None;
            }
            if files.contains_key(&path) {
                if !meta.is_file() {
                    return None;
                }
                originals += 1;
                continue;
            }
            let lower = leaf.to_ascii_lowercase();
            if excluded(&lower) {
                continue;
            }
            if meta.is_dir() {
                pending.push((format!("{path}/"), depth + 1));
            } else if meta.len() == 0 {
                counts.empty += 1;
            } else {
                counts.files += 1;
                match lower.rsplit_once('.').map(|(_, ext)| ext) {
                    Some("json" | "db" | "sqlite" | "sqlite3") => counts.data += 1,
                    Some(
                        "py" | "js" | "mjs" | "cjs" | "ts" | "tsx" | "jsx" | "html" | "css" | "rs"
                        | "go" | "java" | "swift" | "c" | "h" | "cpp" | "rb" | "php" | "sh" | "sql",
                    ) => counts.sources += 1,
                    _ => {}
                }
            }
        }
    }
    (originals == files.len()).then_some(counts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn aggregate_has_no_paths_and_excludes_sources_and_cache() {
        let root = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let original = tree::Files::from([("entry.py".into(), "pass".into())]);
        tree::populate(&root.0, &original, false).unwrap();
        for name in [
            "out.js",
            "session.json",
            "snapshot.db",
            "done.md",
            "cache.pyc",
            ".env",
            "package-lock.json",
        ] {
            fs::write(root.0.join(name), b"private").unwrap();
        }
        fs::write(root.0.join("empty.html"), b"").unwrap();
        assert_eq!(
            serde_json::to_value(observe(&root.0, &original)).unwrap(),
            json!({"files":4,"sources":1,"data":2,"empty":1})
        );
        fs::remove_file(root.0.join("entry.py")).unwrap();
        assert!(observe(&root.0, &original).is_none());
    }

    #[test]
    fn uncertain_trees_are_not_reported_as_empty() {
        let root = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let files = tree::Files::from([("entry.py".into(), "pass".into())]);
        tree::populate(&root.0, &files, false).unwrap();
        assert_eq!(
            serde_json::to_value(observe(&root.0, &files)).unwrap(),
            json!({"files":0,"sources":0,"data":0,"empty":0})
        );
        let path = root.0.join("duplicate");
        std::os::unix::fs::symlink("entry.py", &path).unwrap();
        assert!(observe(&root.0, &files).is_none());
        fs::remove_file(&path).unwrap();
        fs::hard_link(root.0.join("entry.py"), path).unwrap();
        assert!(observe(&root.0, &files).is_none());
    }
}
