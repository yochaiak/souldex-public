//! User-controlled directory boundaries shared by native data and project intake.
//! Only test whether a marker exists. Never read or follow the marker.
use std::{
    collections::{BTreeSet, HashSet},
    fs::{File, OpenOptions},
    io,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

pub(crate) fn marked(dir: &File) -> io::Result<bool> {
    for name in [c"SOULDEX-EXCLUDE", c".souldex-exclude"] {
        let mut out = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: dir is live, the leaf is a fixed C string, and out has
        // space for a stat. A dangling link is an exclusion too.
        let rc = unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                name.as_ptr(),
                out.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc == 0 {
            return Ok(true);
        }
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::NotFound {
            return Err(err);
        }
    }
    Ok(false)
}

// A file selected below a boundary cannot bypass it via a direct grant.
// Stop at the first marker, without looking inside that subtree.
pub(crate) fn ancestor_marked(path: &Path) -> io::Result<bool> {
    let parents: Vec<_> = path.ancestors().skip(1).collect();
    for parent in parents.into_iter().rev() {
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
            .open(parent)?;
        if marked(&dir)? {
            return Ok(true);
        }
    }
    Ok(false)
}

// If the grant contains an excluded branch, granting the entire root to the
// worker would bypass the filtered manifest. Give it only intact branches or
// individual leaves, keeping all excluded names out of the profile.
#[derive(Default)]
pub(crate) struct Boundaries(HashSet<PathBuf>);

impl Boundaries {
    pub(crate) fn split(&mut self, parent: &Path, depth: usize) {
        for part in parent.ancestors().take(depth + 1) {
            if !self.0.insert(part.to_owned()) {
                break;
            }
        }
    }

    pub(crate) fn worker_roots(
        &self,
        selected: &Path,
        files: &[PathBuf],
        roots: &mut Vec<PathBuf>,
    ) -> bool {
        if !self.0.contains(selected) {
            roots.push(selected.to_path_buf());
            return true;
        }
        let mut allowed = BTreeSet::new();
        for file in files {
            let Some(root) = file
                .ancestors()
                .find(|p| p.parent().is_some_and(|d| self.0.contains(d)))
            else {
                return false;
            };
            allowed.insert(root);
            // Never relax access to fit an oversized sandbox policy.
            if roots.len() + allowed.len() > 1024 {
                return false;
            }
        }
        roots.extend(allowed.into_iter().map(Path::to_path_buf));
        true
    }
}
