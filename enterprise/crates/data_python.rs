//! Resolve the supported Homebrew Python via its active opt symlink.
//! Every accepted path stays inside the corresponding sandbox allow-list.
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};
pub fn interpreter() -> Option<PathBuf> {
    let cellar = Path::new("/opt/homebrew/Cellar/python@3.11");
    let root = Path::new("/opt/homebrew/opt/python@3.11")
        .canonicalize()
        .ok()?;
    if root.parent() != Some(cellar) || !root.file_name()?.to_str()?.starts_with("3.11.") {
        return None;
    }
    let binary = root
        .join(
            "Frameworks/Python.framework/Versions/3.11/Resources/Python.app/Contents/MacOS/Python",
        )
        .canonicalize()
        .ok()?;
    let m = fs::symlink_metadata(&binary).ok()?;
    if !binary.starts_with(&root)
        || !m.is_file()
        || m.permissions().mode() & 0o111 == 0
        || m.permissions().mode() & 0o002 != 0
    {
        return None;
    }
    Some(binary)
}
