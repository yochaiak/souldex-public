//! The optional image-only runner is independently pinned. The stock chat
//! executable and its trust policy are never changed by this pack.
use super::{Result, Value};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Read},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::Path,
};

pub(super) const PROTOCOL: &str = "mlx-0.30.10-sequential-v1-png512-v1";
pub(super) const STREAM_PROTOCOL: &str = "mlx-0.30.10-sequential-v2-png512-v1";
pub(super) const GATHER_PROTOCOL: &str = "mlx-0.30.10-sequential-v3-png512-v1";
pub(super) const VAE_PROTOCOL: &str = "mlx-0.30.10-sequential-v4-png512-v1";
const MANIFEST: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../adapters/flux_staged_manifest.json"
));

const STREAM_MANIFEST: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../adapters/flux_stream_manifest.json"
));

const GATHER_MANIFEST: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../adapters/flux_gather_manifest.json"
));

const VAE_MANIFEST: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../adapters/flux_vae_manifest.json"
));

pub(super) fn descriptor(home: &Path) -> Result<Option<Value>> {
    let parent = home.join("image-runtime");
    for (name, protocol, manifest) in [
        ("staged-v4", VAE_PROTOCOL, VAE_MANIFEST),
        ("staged-v3", GATHER_PROTOCOL, GATHER_MANIFEST),
        ("staged-v2", STREAM_PROTOCOL, STREAM_MANIFEST),
        ("staged-v1", PROTOCOL, MANIFEST),
    ] {
        if let Some(candidate) = read_pack(&parent, name, protocol, manifest)? {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

fn read_pack(parent: &Path, name: &str, protocol: &str, manifest: &[u8]) -> Result<Option<Value>> {
    let root = parent.join(name);
    match fs::symlink_metadata(&root) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("runtime"),
        Ok(meta) if !meta.is_dir() => return Err("runtime"),
        Ok(_) => {}
    }
    super::super::tree::dir(parent).map_err(|_| "runtime")?;
    super::super::tree::dir(&root).map_err(|_| "runtime")?;
    let path = root.join("manifest.json");
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(&path)
        .map_err(|_| "runtime")?;
    let meta = file.metadata().map_err(|_| "runtime")?;
    if !meta.is_file()
        || meta.permissions().mode() & 0o077 != 0
        || meta.len() != manifest.len() as u64
    {
        return Err("runtime");
    }
    let mut bytes = Vec::new();
    file.take((manifest.len() + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "runtime")?;
    if bytes != manifest {
        return Err("runtime");
    }
    let hash = format!("{:x}", Sha256::digest(manifest));
    Ok(Some(
        json!({"root":root,"manifestSha256":hash,"protocol":protocol}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::DirBuilderExt;
    #[test]
    fn stage_selection_has_no_arbitrary_binary_or_manifest() {
        let scratch = super::super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        assert_eq!(descriptor(&scratch.0).unwrap(), None);
        let parent = scratch.0.join("image-runtime");
        let root = parent.join("staged-v1");
        for p in [&parent, &root] {
            fs::DirBuilder::new().mode(0o700).create(p).unwrap()
        }
        assert!(descriptor(&scratch.0).is_err());
        let manifest = root.join("manifest.json");
        fs::write(&manifest, b"{}\n").unwrap();
        fs::set_permissions(&manifest, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(descriptor(&scratch.0).is_err());
        fs::write(&manifest, MANIFEST).unwrap();
        assert_eq!(
            descriptor(&scratch.0).unwrap().unwrap()["manifestSha256"],
            format!("{:x}", Sha256::digest(MANIFEST))
        );
        let manifest_contents = serde_json::from_slice::<Value>(MANIFEST).unwrap();
        assert_eq!(manifest_contents["protocol"], PROTOCOL);
        let stream = parent.join("staged-v2");
        fs::DirBuilder::new().mode(0o700).create(&stream).unwrap();
        // A present but invalid preferred pack may never silently fall back.
        assert!(descriptor(&scratch.0).is_err());
        let stream_manifest = stream.join("manifest.json");
        fs::write(&stream_manifest, STREAM_MANIFEST).unwrap();
        fs::set_permissions(&stream_manifest, fs::Permissions::from_mode(0o600)).unwrap();
        let streamed = descriptor(&scratch.0).unwrap().unwrap();
        assert_eq!(streamed["protocol"], STREAM_PROTOCOL);
        assert_eq!(
            streamed["manifestSha256"],
            format!("{:x}", Sha256::digest(STREAM_MANIFEST))
        );
        let gather = parent.join("staged-v3");
        fs::DirBuilder::new().mode(0o700).create(&gather).unwrap();
        assert!(descriptor(&scratch.0).is_err());
        let gather_manifest = gather.join("manifest.json");
        fs::write(&gather_manifest, GATHER_MANIFEST).unwrap();
        fs::set_permissions(&gather_manifest, fs::Permissions::from_mode(0o600)).unwrap();
        let selected = descriptor(&scratch.0).unwrap().unwrap();
        assert_eq!(selected["protocol"], GATHER_PROTOCOL);
        assert_eq!(
            selected["manifestSha256"],
            format!("{:x}", Sha256::digest(GATHER_MANIFEST))
        );
        let vae = parent.join("staged-v4");
        fs::DirBuilder::new().mode(0o700).create(&vae).unwrap();
        assert!(descriptor(&scratch.0).is_err());
        let vae_manifest = vae.join("manifest.json");
        fs::write(&vae_manifest, VAE_MANIFEST).unwrap();
        fs::set_permissions(&vae_manifest, fs::Permissions::from_mode(0o600)).unwrap();
        let selected = descriptor(&scratch.0).unwrap().unwrap();
        assert_eq!(selected["protocol"], VAE_PROTOCOL);
        assert_eq!(
            selected["manifestSha256"],
            format!("{:x}", Sha256::digest(VAE_MANIFEST))
        );
    }
}
