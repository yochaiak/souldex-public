//! Fixed installation and journal roots. Never resolve a packaged request
//! through the source checkout or the process's current working directory.
use std::{
    env, fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone)]
pub enum Layout {
    Development(PathBuf),
    Packaged(PathBuf), // canonical Contents/MacOS of the running app
}

#[derive(Debug, Clone, Copy)]
pub enum Journal {
    Studio,
    Workbench,
    Sandbox,
}

fn rejected() -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, "unsafe runtime location")
}

// SAFETY: geteuid has no preconditions and reads only the effective UID.
fn owner() -> u32 {
    unsafe { libc::geteuid() }
}

#[cfg(target_os = "macos")]
pub fn executable() -> io::Result<PathBuf> {
    use std::{ffi::CStr, os::unix::ffi::OsStrExt};
    let mut data = [0_u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the kernel writes within this initialized buffer for our PID.
    // Resolve the running vnode, not a launcher symlink that can be updated.
    let size =
        unsafe { libc::proc_pidpath(libc::getpid(), data.as_mut_ptr().cast(), data.len() as u32) };
    if size <= 0 || size as usize >= data.len() {
        return Err(rejected());
    }
    let name = CStr::from_bytes_until_nul(&data).map_err(|_| rejected())?;
    Path::new(std::ffi::OsStr::from_bytes(name.to_bytes())).canonicalize()
}

#[cfg(not(target_os = "macos"))]
pub fn executable() -> io::Result<PathBuf> {
    env::current_exe().and_then(fs::canonicalize)
}

impl Layout {
    pub fn current(development: &Path) -> io::Result<Self> {
        Self::from_executable(&executable()?, development)
    }

    pub fn from_executable(exe: &Path, development: &Path) -> io::Result<Self> {
        if !exe.is_absolute() || exe.components().any(|p| p == Component::ParentDir) {
            return Err(rejected());
        }
        if exe
            .ancestors()
            .any(|p| p.extension().is_some_and(|x| x == "app"))
        {
            let mac = exe
                .parent()
                .filter(|p| p.file_name().is_some_and(|n| n == "MacOS"))
                .ok_or_else(rejected)?;
            let contents = mac
                .parent()
                .filter(|p| p.file_name().is_some_and(|n| n == "Contents"))
                .ok_or_else(rejected)?;
            if contents
                .parent()
                .is_none_or(|p| p.extension().is_none_or(|n| n != "app"))
                || exe
                    .file_name()
                    .is_none_or(|n| n != "SOULDEX" && n != "souldex-workbench" && n != "souldex")
            {
                return Err(rejected());
            }
            return Ok(Self::Packaged(mac.to_owned()));
        }
        // A renamed or detached Desktop app binary is not a loose dev run.
        if exe.file_name().is_some_and(|n| n == "SOULDEX") {
            return Err(rejected());
        }
        if !development.is_absolute() {
            return Err(rejected());
        }
        Ok(Self::Development(development.to_owned()))
    }

    pub fn bundle_executables(&self) -> Option<&Path> {
        match self {
            Self::Packaged(mac) => Some(mac),
            Self::Development(_) => None,
        }
    }

    // The fixed root is useful even when no optional code tools were staged.
    // Access to an actual asset goes through assets() or asset_file().
    pub fn resource_root(&self) -> PathBuf {
        match self {
            Self::Packaged(mac) => mac.parent().unwrap().join("Resources/Runtime"),
            Self::Development(root) => root.clone(),
        }
    }

    pub fn assets(&self) -> io::Result<PathBuf> {
        match self {
            Self::Development(root) => root.canonicalize(),
            Self::Packaged(_) => {
                let path = self.resource_root();
                for folder in path.ancestors().take(4) {
                    checked_asset(folder, true)?;
                }
                Ok(path)
            }
        }
    }

    pub fn asset_file(&self, relative: &Path) -> io::Result<PathBuf> {
        let mut path = self.assets()?;
        let mut parts = relative.components().peekable();
        if parts.peek().is_none() {
            return Err(rejected());
        }
        while let Some(part) = parts.next() {
            let Component::Normal(name) = part else {
                return Err(rejected());
            };
            path.push(name);
            if matches!(self, Self::Packaged(_)) {
                checked_asset(&path, parts.peek().is_some())?;
            }
        }
        if !path.symlink_metadata()?.is_file() {
            return Err(rejected());
        }
        Ok(path)
    }

    pub fn private_at(&self, home: Option<&Path>) -> io::Result<PathBuf> {
        let root = match self {
            Self::Development(root) => root.canonicalize()?.join(".private"),
            Self::Packaged(_) => {
                let home = home.filter(|p| p.is_absolute()).ok_or_else(rejected)?;
                let metadata = fs::symlink_metadata(home)?;
                if !metadata.is_dir()
                    || metadata.uid() != owner()
                    || metadata.permissions().mode() & 0o022 != 0
                    || home.canonicalize()? != home
                {
                    return Err(rejected());
                }
                home.join(".souldex")
            }
        };
        owner_directory(&root)?;
        Ok(root)
    }

    pub fn journal_at(
        &self,
        home: Option<&Path>,
        kind: Journal,
        namespace: Option<&std::ffi::OsStr>,
    ) -> io::Result<PathBuf> {
        let leaf = match kind {
            Journal::Studio => "Studio",
            Journal::Workbench => "Workbench",
            Journal::Sandbox => "Sandbox",
        };
        let name = match namespace {
            None => leaf.to_owned(),
            Some(value) => {
                let value = value
                    .to_str()
                    .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                    .ok_or_else(|| {
                        io::Error::new(io::ErrorKind::InvalidInput, "invalid journal namespace")
                    })?;
                format!("{leaf}-{value}")
            }
        };
        let path = self.private_at(home)?.join(name);
        owner_directory(&path)?;
        Ok(path)
    }

    pub fn private(&self) -> io::Result<PathBuf> {
        let home = env::var_os("HOME").map(PathBuf::from);
        self.private_at(home.as_deref())
    }

    pub fn journal(&self, kind: Journal) -> io::Result<PathBuf> {
        let home = env::var_os("HOME").map(PathBuf::from);
        let namespace = env::var_os("SOULDEX_STUDIO_NAMESPACE");
        self.journal_at(home.as_deref(), kind, namespace.as_deref())
    }
}

fn checked_asset(path: &Path, directory: bool) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if (if directory {
        !metadata.is_dir()
    } else {
        !metadata.is_file()
    }) || metadata.permissions().mode() & 0o022 != 0
        || path.canonicalize()? != path
    {
        return Err(rejected());
    }
    Ok(())
}

pub fn check_owner_directory(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.uid() != owner() || metadata.permissions().mode() & 0o077 != 0
    {
        return Err(rejected());
    }
    Ok(())
}

pub fn owner_directory(path: &Path) -> io::Result<()> {
    // The parent has already been resolved. Refuse nested creation and
    // traversal through a link; no user-selected path is accepted here.
    let parent = path.parent().ok_or_else(rejected)?;
    if parent.canonicalize()? != parent || !path.is_absolute() {
        return Err(rejected());
    }
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    check_owner_directory(path)?;
    if path.canonicalize()? != path {
        return Err(rejected());
    }
    Ok(())
}

/// Reject aliased SQLite files and sidecars before opening a private journal.
pub fn check_database(directory: &Path, name: &str) -> io::Result<()> {
    let mut parts = Path::new(name).components();
    if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
        return Err(rejected());
    }
    for suffix in ["", "-wal", "-shm", "-journal"] {
        match fs::symlink_metadata(directory.join(format!("{name}{suffix}"))) {
            Ok(m)
                if !m.is_file()
                    || m.nlink() != 1
                    || m.uid() != owner()
                    || m.permissions().mode() & 0o022 != 0 =>
            {
                return Err(rejected())
            }
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    // Both consuming crates exercise the same layout code. The fixture uses
    // a real private directory but no installed app, user's home or guest.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let id = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let base = env::temp_dir().canonicalize().unwrap();
            let path = base.join(format!("sdx-layout-{}-{id}", std::process::id()));
            owner_directory(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn moved_pair_shares_only_the_home_namespace_without_a_build_checkout() {
        let scratch = Scratch::new();
        let home = scratch.0.join("home");
        owner_directory(&home).unwrap();
        let gone = scratch.0.join("absent-checkout");
        let mac = scratch.0.join("Original.app/Contents/MacOS");
        fs::create_dir_all(&mac).unwrap();
        fs::write(mac.join("SOULDEX"), "fixture").unwrap();
        fs::write(mac.join("souldex-workbench"), "fixture").unwrap();
        let original = scratch.0.join("Original.app");
        let moved = scratch.0.join("Moved.app");
        fs::rename(original, &moved).unwrap();
        let mac = moved.join("Contents/MacOS");
        let desktop = Layout::from_executable(&mac.join("SOULDEX"), &gone).unwrap();
        let workbench = Layout::from_executable(&mac.join("souldex-workbench"), &gone).unwrap();
        assert_eq!(desktop.bundle_executables(), Some(mac.as_path()));
        assert_eq!(desktop.resource_root(), workbench.resource_root());
        assert!(desktop.assets().is_err()); // optional runtime has not been staged
        let nonce = std::ffi::OsStr::new("0123456789abcdef0123456789abcdef");
        let studio = desktop
            .journal_at(Some(&home), Journal::Studio, Some(nonce))
            .unwrap();
        let work = workbench
            .journal_at(Some(&home), Journal::Workbench, Some(nonce))
            .unwrap();
        assert_eq!(studio.parent(), work.parent());
        assert_eq!(
            studio,
            home.join(".souldex/Studio-0123456789abcdef0123456789abcdef")
        );
        assert_eq!(
            work,
            home.join(".souldex/Workbench-0123456789abcdef0123456789abcdef")
        );
        assert!(
            !home.join(".souldex/Studio").exists() && !home.join(".souldex/Workbench").exists()
        );
        assert!(!gone.exists());
        let assets = desktop.resource_root();
        fs::create_dir_all(assets.join("adapters")).unwrap();
        let adapter = assets.join("adapters/local.py");
        fs::write(&adapter, "fixture").unwrap();
        assert_eq!(
            workbench
                .asset_file(Path::new("adapters/local.py"))
                .unwrap(),
            adapter
        );
        assert!(workbench.asset_file(Path::new("../outside")).is_err());
        fs::remove_file(&adapter).unwrap();
        symlink(studio.as_path(), &adapter).unwrap();
        assert!(workbench
            .asset_file(Path::new("adapters/local.py"))
            .is_err());
    }

    #[test]
    fn loose_development_keeps_existing_journal_and_refuses_unsafe_locations() {
        let scratch = Scratch::new();
        let checkout = scratch.0.join("source");
        owner_directory(&checkout).unwrap();
        let old = checkout.join(".private");
        owner_directory(&old).unwrap();
        let studio = old.join("Studio");
        owner_directory(&studio).unwrap();
        fs::write(studio.join("existing"), "leave alone").unwrap();
        let loose =
            Layout::from_executable(&checkout.join("target/debug/souldex-desktop"), &checkout)
                .unwrap();
        assert_eq!(
            loose.journal_at(None, Journal::Studio, None).unwrap(),
            studio
        );
        assert_eq!(
            fs::read_to_string(studio.join("existing")).unwrap(),
            "leave alone"
        );
        assert!(Layout::from_executable(&scratch.0.join("SOULDEX"), &checkout).is_err());
        assert!(Layout::from_executable(&scratch.0.join("Invalid.app/helper"), &checkout).is_err());
        fs::set_permissions(&studio, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(loose.journal_at(None, Journal::Studio, None).is_err());
        fs::set_permissions(&studio, fs::Permissions::from_mode(0o700)).unwrap();
        symlink(&studio, old.join("Workbench")).unwrap();
        assert!(loose.journal_at(None, Journal::Workbench, None).is_err());
        assert!(loose
            .journal_at(
                None,
                Journal::Sandbox,
                Some(std::ffi::OsStr::new("../outside"))
            )
            .is_err());
    }

    #[test]
    fn packaged_journal_rejects_aliased_home_and_shared_or_linked_state() {
        let scratch = Scratch::new();
        let home = scratch.0.join("home");
        owner_directory(&home).unwrap();
        let packaged = Layout::from_executable(
            &scratch.0.join("Product.app/Contents/MacOS/SOULDEX"),
            &scratch.0,
        )
        .unwrap();
        let alias = scratch.0.join("alias");
        symlink(&home, &alias).unwrap();
        assert!(packaged.private_at(Some(&alias)).is_err());
        assert!(packaged.private_at(None).is_err());
        let state = home.join(".souldex");
        symlink(&scratch.0, &state).unwrap();
        assert!(packaged.private_at(Some(&home)).is_err());
        fs::remove_file(&state).unwrap();
        owner_directory(&state).unwrap();
        fs::set_permissions(&state, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(packaged.private_at(Some(&home)).is_err());
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(packaged.private_at(Some(&home)).unwrap(), state);
        let journal = packaged
            .journal_at(Some(&home), Journal::Studio, None)
            .unwrap();
        let sentinel = scratch.0.join("sentinel");
        fs::write(&sentinel, "leave alone").unwrap();
        assert!(check_database(&journal, "conversations.sqlite").is_ok());
        let sidecar = journal.join("conversations.sqlite-journal");
        symlink(&sentinel, &sidecar).unwrap();
        assert!(check_database(&journal, "conversations.sqlite").is_err());
        fs::remove_file(sidecar).unwrap();
        let database = journal.join("conversations.sqlite");
        fs::hard_link(&sentinel, &database).unwrap();
        assert!(check_database(&journal, "conversations.sqlite").is_err());
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "leave alone");
    }
}
