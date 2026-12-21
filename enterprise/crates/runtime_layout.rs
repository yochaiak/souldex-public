//! Installation assets and private user journals are separate roots.
use std::{
    env, fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
};

fn owner_directory(path: &Path) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    let meta = fs::symlink_metadata(path)?;
    // SAFETY: geteuid only reads the effective UID of this process.
    if !meta.is_dir()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.permissions().mode() & 0o077 != 0
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub fn private() -> io::Result<PathBuf> {
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or(io::ErrorKind::NotFound)?;
    let base = home.canonicalize()?.join(".souldex");
    owner_directory(&base)?;
    Ok(base)
}

pub fn assets(development: &str) -> PathBuf {
    // Resolve the running binary, never the update symlink or current directory.
    let Some(exe) = env::current_exe().ok().and_then(|e| e.canonicalize().ok()) else {
        return PathBuf::from("/nonexistent/souldex");
    };
    if let Some(dir) = exe.parent().filter(|d| d.ends_with("Contents/MacOS")) {
        return dir.parent().unwrap().join("Resources/Runtime");
    }
    if exe
        .ancestors()
        .any(|p| p.extension().is_some_and(|e| e == "app"))
    {
        return PathBuf::from("/nonexistent/souldex");
    }
    Path::new(development)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from("/nonexistent/souldex"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_directory_rejects_shared_permissions_and_links() {
        let p = env::temp_dir().join(format!("sdx-mode-{}", std::process::id()));
        fs::create_dir(&p).unwrap();
        let root = p.join("state");
        owner_directory(&root).unwrap();
        owner_directory(&root).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(owner_directory(&root).is_err());
        let link = p.join("link");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        assert!(owner_directory(&link).is_err());
        fs::remove_dir_all(p).unwrap();
    }
}
