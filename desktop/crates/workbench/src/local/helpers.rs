//! Detect drift in the selected loose-development or packaged runtime root.
//! Only the manifest compiled into this engine may authorize a helper.
use super::*;

const MANIFEST: &str = include_str!("../../../../adapters/workbench.sha256");
const NAMES: [&str; 4] = [
    "adapters/workbench_observed.py",
    "adapters/workbench.py",
    "adapters/local.py",
    "evaluation/tokencheck.py",
];

fn matches(root: &Path, name: &str, digest: &str) -> std::io::Result<bool> {
    let path = root.join(name);
    if path.parent().is_none_or(Path::is_symlink) || !path.symlink_metadata()?.is_file() {
        return Ok(false);
    }
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    const LIMIT: u64 = 1 << 20;
    let mut data = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut data)?;
    Ok(data.len() <= LIMIT as usize && hash(data) == digest)
}

pub(super) fn verify() -> Result<()> {
    let layout = souldex::runtime_layout::Layout::current(Path::new(ROOT))?;
    let root = layout.assets()?;
    let mut lines = MANIFEST.lines();
    let valid = NAMES.iter().all(|&name| {
        lines
            .next()
            .and_then(|l| l.split_once("  "))
            .is_some_and(|(digest, file)| {
                file == name && layout.asset_file(Path::new(name)).is_ok()
                    && matches(&root, name, digest).unwrap_or(false)
            })
    });
    ensure!(
        valid && lines.next().is_none(),
        "Local model helpers do not match this build."
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_pinned_regular_helpers_before_launch() -> Result<()> {
        verify()?;
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("sample.py");
        fs::write(&source, "original")?;
        let digest = hash("original");
        assert!(matches(dir.path(), "sample.py", &digest)?);
        std::os::unix::fs::symlink(&source, dir.path().join("link.py"))?;
        assert!(!matches(dir.path(), "link.py", &digest)?);
        fs::write(source, "different")?;
        assert!(!matches(dir.path(), "sample.py", &digest)?);
        Ok(())
    }
}
