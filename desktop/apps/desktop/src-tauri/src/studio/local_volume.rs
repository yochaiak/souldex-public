//! Inspect macOS's cached mount table before opening a native selection.
//! A file URL can point to a network share. Avoid even opening the root
//! of an enrolled share when a different volume replaces a local disk.
use std::{
    ffi::OsStr,
    os::unix::ffi::OsStrExt,
    path::{Component, Path},
};

fn local<'a>(path: &Path, mounts: impl IntoIterator<Item = (&'a Path, bool)>) -> bool {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let mut rooted = false;
    let removable = path.starts_with("/Volumes");
    let mut mounted = false;
    for (mount, is_local) in mounts {
        // The Data volume also exposes firmlinked paths without this prefix.
        let alias = mount
            .strip_prefix("/System/Volumes/Data")
            .ok()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| Path::new("/").join(p));
        for root in std::iter::once(mount).chain(alias.as_deref()) {
            if !is_local && (path.starts_with(root) || root.starts_with(path)) {
                return false;
            }
            if is_local && path.starts_with(root) {
                rooted = true;
                mounted |= root.starts_with("/Volumes") && root.components().count() >= 3;
            }
        }
    }
    rooted && (!removable || mounted)
}

pub(super) fn permits(path: &Path) -> bool {
    // SAFETY: the first call requests only a count. The second call has
    // space for the entire snapshot and one extra entry to detect growth.
    let flags = libc::MNT_NOWAIT;
    let count = unsafe { libc::getfsstat(std::ptr::null_mut(), 0, flags) };
    if !(1..=4096).contains(&count) {
        return false;
    }
    let mut rows = Vec::<libc::statfs>::with_capacity(count as usize + 1);
    let bytes = (rows.capacity() * std::mem::size_of::<libc::statfs>()) as libc::c_int;
    // SAFETY: on success getfsstat initializes exactly the returned rows.
    unsafe {
        let n = libc::getfsstat(rows.as_mut_ptr(), bytes, flags);
        if n <= 0 || n > count {
            return false;
        }
        rows.set_len(n as usize);
    }
    local(
        path,
        rows.iter().map(|row| {
            let name = &row.f_mntonname;
            let n = name.iter().position(|&c| c == 0).unwrap_or(name.len());
            // SAFETY: c_char is one byte, and n is bounded by this row's array.
            let bytes = unsafe { std::slice::from_raw_parts(name.as_ptr().cast::<u8>(), n) };
            let mount = Path::new(OsStr::from_bytes(bytes));
            let local = row.f_flags & libc::MNT_LOCAL as u32 != 0
                && row.f_flags & libc::MNT_AUTOMOUNTED as u32 == 0;
            (mount, local)
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_mounts_nested_paths_and_missing_drives_are_ineligible() {
        let mounts = [
            (Path::new("/"), true),
            (Path::new("/Volumes/Local"), true),
            (Path::new("/Volumes/Share"), false),
            (
                Path::new("/System/Volumes/Data/Users/worker/Reports/share"),
                false,
            ),
        ];
        for p in [
            "/Users/worker/Reports",
            "/Users/worker/Reports/share/file",
            "/Volumes/Share",
            "/Volumes/Share/a",
            "/Volumes/Gone/a",
            "/Volumes/Local/../Share/file",
            "relative/path",
        ] {
            assert!(!local(Path::new(p), mounts), "{p}");
        }
        for p in [
            "/private/tmp/file",
            "/Users/worker/Reports2",
            "/Volumes/Local/Files",
        ] {
            assert!(local(Path::new(p), mounts), "{p}");
        }
        assert!(!local(Path::new("/private/tmp/file"), []));
    }
}
