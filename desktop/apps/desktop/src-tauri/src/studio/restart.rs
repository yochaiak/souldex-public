//! Only byte-checked, newly created data survives a supervised restart.
//! The desktop never opens a project's database or persists a replay token.
use super::{tree, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::Path,
};

const UNSAFE: &str = "runtime_data";
const FILE_LIMIT: usize = 2 * 1024 * 1024;
const TOTAL_LIMIT: usize = 2 * FILE_LIMIT;
const COUNT_LIMIT: usize = 32;

pub(super) struct Launch {
    pub files: tree::Files,
    pub identity: [u8; 32],
}

struct Data {
    name: String,
    bytes: Vec<u8>,
    hash: [u8; 32],
}

pub(super) struct Ticket {
    launch: [u8; 32],
    installed: bool,
    data: Vec<Data>,
}

fn read_plain(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK | libc::O_CLOEXEC | libc::O_NOCTTY)
        .open(path)
        .map_err(|_| UNSAFE)?;
    let meta = file.metadata().map_err(|_| UNSAFE)?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > limit as u64 {
        return Err(UNSAFE);
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(meta.len() + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNSAFE)?;
    if bytes.len() as u64 != meta.len() {
        return Err(UNSAFE);
    }
    Ok(bytes)
}

fn safe_component(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 96
        || !name.as_bytes()[0].is_ascii_alphanumeric()
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "node_modules"
            | "package-lock"
            | "package"
            | "index"
            | "vendor"
            | "build"
            | "dist"
            | "target"
            | "cache"
            | "bin"
            | "venv"
            | "env"
            | "manifest"
            | "tsconfig"
            | "jsconfig"
            | "composer"
            | "deno"
            | "babel"
            | "credentials"
            | "secrets"
            | "settings"
            | "config"
            | "configuration"
            | "importmap"
            | "webpack"
            | "keychain"
            | "launch"
            | "taskspec"
            | "lock"
            | "exports"
            | "constructor"
            | "prototype"
    ) && !lower.ends_with("config")
        && !lower.split(['-', '_']).any(|s| {
            matches!(
                s,
                "config"
                    | "settings"
                    | "secret"
                    | "token"
                    | "password"
                    | "credential"
                    | "key"
                    | "lock"
            )
        })
}

fn plain_json(value: &Value) -> bool {
    match value {
        Value::Array(entries) => entries.iter().all(plain_json),
        Value::Object(map) => map.iter().all(|(name, v)| {
            !matches!(name.as_str(), "__proto__" | "constructor" | "prototype") && plain_json(v)
        }),
        _ => true,
    }
}

fn closed_sqlite(data: &[u8]) -> bool {
    // Require an ordinary rollback-mode DB with a complete header and page
    // count. Never attempt recovery, SQL evaluation, WAL replay or migration.
    if data.len() < 512
        || !data.starts_with(b"SQLite format 3\0")
        || data[18..20] != [1, 1]
        || data[21..24] != [64, 32, 32]
        || data[24..28] != data[92..96]
        || !matches!(data[100], 5 | 13)
    {
        return false;
    }
    let size = match u16::from_be_bytes([data[16], data[17]]) {
        1 => 65536,
        n if n >= 512 && n.is_power_of_two() => n as usize,
        _ => return false,
    };
    let pages = u32::from_be_bytes(data[28..32].try_into().unwrap()) as usize;
    data.len().is_multiple_of(size) && data.len() / size == pages
}

impl Ticket {
    pub fn capture(root: &Path, launch: &Launch, installed: bool) -> Result<Self> {
        // The supervisor has reaped its worker. Do not trust a modified entry
        // script, an overwritten configuration or a link into a different tree.
        tree::dir(root)?;
        for (path, source) in &launch.files {
            if read_plain(&root.join(path), source.len())? != source.as_bytes() {
                return Err(UNSAFE);
            }
        }
        let mut data = Vec::new();
        let mut pending = vec![(String::new(), 0usize)];
        let mut remaining = TOTAL_LIMIT;
        let mut entries = 0;
        while let Some((prefix, depth)) = pending.pop() {
            let parent = root.join(&prefix);
            tree::dir(&parent)?;
            for row in fs::read_dir(&parent).map_err(|_| UNSAFE)? {
                entries += 1;
                if entries > 8192 {
                    return Err(UNSAFE);
                }
                let row = row.map_err(|_| UNSAFE)?;
                let kind = row.file_type().map_err(|_| UNSAFE)?;
                if !kind.is_dir() && !kind.is_file() {
                    return Err(UNSAFE);
                }
                let leaf = row.file_name().into_string().map_err(|_| UNSAFE)?;
                let name = format!("{prefix}{leaf}");
                if launch.files.contains_key(&name) || leaf.starts_with('.') {
                    continue;
                }
                if kind.is_dir() {
                    if depth < 6 && safe_component(&leaf) {
                        pending.push((format!("{name}/"), depth + 1))
                    }
                    continue;
                }
                let lower = leaf.to_ascii_lowercase();
                if ["-wal", "-shm", "-journal"]
                    .iter()
                    .any(|suffix| lower.ends_with(suffix))
                {
                    return Err(UNSAFE);
                }
                let Some((stem, ext)) = lower.rsplit_once('.') else {
                    continue;
                };
                if !safe_component(stem) || !matches!(ext, "json" | "db" | "sqlite" | "sqlite3") {
                    continue;
                }
                if data.len() >= COUNT_LIMIT || name.len() > 512 {
                    return Err(UNSAFE);
                }
                let bytes = read_plain(&row.path(), remaining.min(FILE_LIMIT))?;
                let valid = if ext == "json" {
                    serde_json::from_slice::<Value>(&bytes)
                        .is_ok_and(|v| (v.is_array() || v.is_object()) && plain_json(&v))
                } else {
                    closed_sqlite(&bytes)
                };
                if !valid {
                    return Err(UNSAFE);
                }
                remaining -= bytes.len();
                data.push(Data {
                    name,
                    hash: Sha256::digest(&bytes).into(),
                    bytes,
                });
            }
        }
        if data.is_empty() {
            return Err(UNSAFE);
        }
        Ok(Self {
            launch: launch.identity,
            installed,
            data,
        })
    }

    pub fn count(&self) -> usize {
        self.data.len()
    }

    pub fn permits(&self, action: &str, identity: [u8; 32], installed: bool) -> bool {
        match action {
            "install" => self.installed && !installed,
            "launch" => self.launch == identity && self.installed == installed,
            _ => false,
        }
    }

    pub fn restore(self, root: &Path) -> Result<()> {
        let base = tree::dir(root)?;
        for item in self.data {
            if <[u8; 32]>::from(Sha256::digest(&item.bytes)) != item.hash {
                return Err(UNSAFE);
            }
            let mut parent = root.to_owned();
            for part in item.name.split('/').take_while(|s| !s.contains('.')) {
                if !safe_component(part) {
                    return Err(UNSAFE);
                }
                parent.push(part);
                match DirBuilder::new().mode(0o700).create(&parent) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(_) => return Err(UNSAFE),
                }
                tree::dir(&parent)?;
            }
            tree::create(&base, &item.name)?
                .write_all(&item.bytes)
                .map_err(|_| UNSAFE)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn scratch() -> tree::Scratch {
        tree::Scratch::new(Path::new("/private/tmp")).unwrap()
    }

    fn original() -> (tree::Scratch, Launch) {
        let folder = scratch();
        let files = tree::Files::from([
            ("main.py".into(), "print(42)".into()),
            ("config.json".into(), "{}".into()),
        ]);
        tree::populate(&folder.0, &files, false).unwrap();
        let launch = Launch {
            files,
            identity: [7; 32],
        };
        (folder, launch)
    }

    #[test]
    fn excludes_programs_dependencies_metadata_and_hidden_data() {
        let (folder, launch) = original();
        for name in [
            "server.py",
            "loader.cjs",
            "package.json",
            "package-lock.json",
            "index.json",
            "tsconfig.json",
            "manifest.json",
            "config.dev.json",
            ".credentials.json",
            "user-key.json",
            "worker.node",
        ] {
            fs::write(folder.0.join(name), "{}").unwrap();
        }
        for dir in [
            ".souldex-deps",
            "node_modules",
            ".hidden",
            "vendor",
            "__pycache__",
        ] {
            fs::create_dir(folder.0.join(dir)).unwrap();
            fs::write(folder.0.join(dir).join("payload.json"), "[]").unwrap();
        }
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        fs::write(folder.0.join("books.json"), br#"["one",{"title":"two"}]"#).unwrap();
        let ticket = Ticket::capture(&folder.0, &launch, true).unwrap();
        assert_eq!(ticket.count(), 1);
        assert!(!ticket.permits("run", launch.identity, true));
        assert!(ticket.permits("install", [0; 32], false));
        assert!(!ticket.permits("install", [0; 32], true));
        assert!(!ticket.permits("launch", launch.identity, false));
        assert!(!ticket.permits("launch", [6; 32], true));
        assert!(ticket.permits("launch", launch.identity, true));
        let fresh = scratch();
        ticket.restore(&fresh.0).unwrap();
        assert_eq!(fs::read_dir(&fresh.0).unwrap().count(), 1);
        assert_eq!(
            fs::read(fresh.0.join("books.json")).unwrap(),
            br#"["one",{"title":"two"}]"#
        );
    }

    #[test]
    fn refuses_changed_source_links_and_overwrites() {
        let external = scratch();
        let marker = external.0.join("public.json");
        fs::write(&marker, b"[]").unwrap();
        let (folder, launch) = original();
        let copy = folder.0.join("data.json");
        symlink(&marker, &copy).unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        fs::remove_file(&copy).unwrap();
        fs::hard_link(&marker, &copy).unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        fs::remove_file(&copy).unwrap();
        fs::write(&copy, b"[1]").unwrap();
        symlink(&external.0, folder.0.join("store")).unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        fs::remove_file(folder.0.join("store")).unwrap();
        let ticket = Ticket::capture(&folder.0, &launch, false).unwrap();
        let fresh = scratch();
        let file = fresh.0.join("data.json");
        fs::write(&file, b"[2]").unwrap();
        assert!(ticket.restore(&fresh.0).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"[2]");
        fs::write(folder.0.join("config.json"), b"[]").unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        assert_eq!(fs::read(&marker).unwrap(), b"[]");
    }

    #[test]
    fn refuses_invalid_content_sidecars_or_changed_hashes() {
        let (folder, launch) = original();
        let input = folder.0.join("notes.json");
        for payload in [
            r#""single""#,
            "word",
            r#"{"nested":{"__proto__":{}}}"#,
            "[1,",
        ] {
            fs::write(&input, payload).unwrap();
            assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        }
        fs::write(&input, b"[]").unwrap();
        for name in [
            "notes.sqlite3",
            "notes.db-wal",
            "notes.db-shm",
            "notes.sqlite-journal",
        ] {
            fs::write(folder.0.join(name), b"[]").unwrap();
            assert!(Ticket::capture(&folder.0, &launch, false).is_err());
            fs::remove_file(folder.0.join(name)).unwrap();
        }
        let mut ticket = Ticket::capture(&folder.0, &launch, false).unwrap();
        ticket.data[0].bytes = b"[3]".to_vec();
        assert!(ticket.restore(&scratch().0).is_err());
    }

    #[test]
    fn rejects_size_count_and_total_limit_violations() {
        let (folder, launch) = original();
        let data = folder.0.join("sample.json");
        fs::write(&data, vec![b' '; FILE_LIMIT + 1]).unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        let payload = format!("[\"{}\"]", "a".repeat(FILE_LIMIT - 4));
        fs::write(&data, &payload).unwrap();
        fs::write(folder.0.join("second.json"), payload).unwrap();
        assert_eq!(
            Ticket::capture(&folder.0, &launch, false).unwrap().count(),
            2
        );
        fs::write(folder.0.join("third.json"), "[]").unwrap();
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
        let (folder, launch) = original();
        for i in 0..=COUNT_LIMIT {
            fs::write(folder.0.join(format!("item{i}.json")), "[]").unwrap();
        }
        assert!(Ticket::capture(&folder.0, &launch, false).is_err());
    }
}
