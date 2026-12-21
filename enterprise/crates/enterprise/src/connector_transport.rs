//! Local connector trust material and bounded HTTPS transport.
use std::{
    fs::OpenOptions,
    io::{self, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    time::Duration,
};

/// A credential must be private to the service's OS identity. An explicit
/// trust anchor can additionally be root-owned, with no peer write access.
pub(crate) fn read_protected_file(path: &Path, limit: u64, secret: bool) -> io::Result<Vec<u8>> {
    let denied = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "protected connector file required",
        )
    };
    if !path.is_absolute() {
        return Err(denied());
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    // SAFETY: geteuid takes no arguments and does not dereference memory.
    let uid = unsafe { libc::geteuid() };
    let owner_ok = metadata.uid() == uid || (!secret && metadata.uid() == 0);
    let forbidden_permissions = if secret { 0o077 } else { 0o022 };
    if !metadata.is_file()
        || !owner_ok
        || metadata.mode() & forbidden_permissions != 0
        || metadata.len() > limit
    {
        return Err(denied());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() as u64 > limit {
        return Err(denied());
    }
    Ok(bytes)
}

/// No ambient proxy, public CA, redirect or automatic retry can change the
/// endpoint's authority. Connector-specific callers pin all requested URLs.
pub(crate) fn private_https_client(ca: &Path) -> Option<reqwest::Client> {
    let bytes = read_protected_file(ca, 128 * 1024, false).ok()?;
    let certificate = reqwest::Certificate::from_pem(&bytes).ok()?;
    reqwest::Client::builder()
        .tls_built_in_root_certs(false)
        .add_root_certificate(certificate)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .https_only(true)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .ok()
}

pub(crate) fn private_bearer(path: &Path) -> Option<reqwest::header::HeaderValue> {
    let bytes = read_protected_file(path, 8193, true).ok()?;
    let token = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
    // RFC 6750 b64token: ordinary OAuth bearer alphabet and trailing padding.
    let prefix_len = token
        .iter()
        .position(|&byte| byte == b'=')
        .unwrap_or(token.len());
    if prefix_len == 0
        || token.len() > 8192
        || !token[..prefix_len]
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~+/".contains(byte))
        || !token[prefix_len..].iter().all(|&byte| byte == b'=')
    {
        return None;
    }
    let mut value = b"Bearer ".to_vec();
    value.extend_from_slice(token);
    let mut header = reqwest::header::HeaderValue::from_bytes(&value).ok()?;
    header.set_sensitive(true);
    Some(header)
}
