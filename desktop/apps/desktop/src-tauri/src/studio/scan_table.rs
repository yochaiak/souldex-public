//! Optional signed local document-layout helper on macOS 26+. Its candidate
//! grid and re-encoded crop are review material, never verified calculations.
use super::{capabilities, data, intake, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{
    ffi::CStr,
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Instant,
};

const MIB: usize = 1024 * 1024;
const INVALID: &str = "studio_scan_table";
// Apple Vision document layout uses the listed system frameworks, graphics
// services and Metal's own generated cache. No network operation or access to
// user document contents is granted. The only input is the selected raster.
const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-exec (literal (param "EXEC")))
(allow file-read* (literal "/") (literal (param "EXEC"))
 (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
 (subpath "/usr/lib") (subpath "/System/Library") (subpath "/usr/share/icu") (subpath "/usr/share/langid")
 (subpath "/private/var/db/timezone") (literal "/System/Volumes/Preboot/Cryptexes/OS")
 (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library") (subpath (param "METAL")))
(allow file-write* (subpath (param "METAL")))
(allow file-read-data (literal (param "EXEC_DIR")))
(allow file-read-data (literal (param "BUNDLE")) (literal (param "CONTENTS")) (literal (param "PLIST")))
(allow file-read-metadata)
(allow sysctl-read)
(allow process-info* (target self))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")
 (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.cfprefsd.agent")
 (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.system.notification_center")
 (global-name "com.apple.DiskArbitration.diskarbitrationd") (global-name "com.apple.MTLCompilerService")
 (xpc-service-name "com.apple.MTLCompilerService") (global-name "com.apple.bsd.dirhelper")
 (global-name "com.apple.tccd.system") (global-name "com.apple.windowserver.active")
 (global-name "com.apple.CoreServices.coreservicesd") (global-name "com.apple.appleneuralengine")
 (global-name "com.apple.logd"))
(allow iokit-open (iokit-user-client-class "IOSurfaceRootUserClient")
 (iokit-user-client-class "IOSurfaceAcceleratorClient") (iokit-user-client-class "AGXDeviceUserClient")
 (iokit-user-client-class "H1xANELoadBalancerDirectPathClient"))
(allow ipc-posix-shm-read-data (ipc-posix-name "apple.cfprefs.daemonv1")
 (ipc-posix-name (param "CFUSER")) (ipc-posix-name "apple.shm.notification_center"))
(allow user-preference-read (preference-domain "kCFPreferencesAnyApplication"))
"#;

pub(super) struct ScanPage {
    pub tables: Vec<Value>,
    pub limited: bool,
}

fn owned_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        meta.is_file()
            && meta.len() <= 2 * MIB as u64
            && meta.len() > 0
            && meta.uid() == unsafe { libc::geteuid() }
            && meta.permissions().mode() & 0o022 == 0
            && meta.permissions().mode() & 0o111 != 0
    })
}

pub(super) fn helper() -> Option<PathBuf> {
    #[cfg(test)]
    if let Some(path) = std::env::var_os("SOULDEX_TABLE_TEST_HELPER").map(PathBuf::from) {
        if owned_file(&path) && fs::canonicalize(&path).ok().as_ref() == Some(&path) {
            return Some(path);
        }
    }
    let running = std::env::current_exe().ok()?.canonicalize().ok()?;
    if running.file_name()?.to_str()? != "SOULDEX" {
        return None;
    }
    let path = running.with_file_name("SOULDEX-ScanTable");
    (owned_file(&path) && fs::canonicalize(&path).ok().as_ref() == Some(&path)).then_some(path)
}

fn cache() -> Result<PathBuf> {
    let mut bytes = [0i8; 4096];
    // SAFETY: confstr fills only the supplied storage and reports its length.
    let count = unsafe {
        libc::confstr(
            libc::_CS_DARWIN_USER_CACHE_DIR,
            bytes.as_mut_ptr(),
            bytes.len(),
        )
    };
    if count == 0 || count > bytes.len() {
        return Err(INVALID);
    }
    let root = fs::canonicalize(
        unsafe { CStr::from_ptr(bytes.as_ptr()) }
            .to_str()
            .map_err(|_| INVALID)?,
    )
    .map_err(|_| INVALID)?;
    if !root.starts_with("/private/var/folders")
        || root.file_name().and_then(|s| s.to_str()) != Some("C")
    {
        return Err(INVALID);
    }
    let meta = root.symlink_metadata().map_err(|_| INVALID)?;
    if !meta.is_dir()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.permissions().mode() & 0o022 != 0
    {
        return Err(INVALID);
    }
    let path = root.join("com.apple.metal");
    if !path.exists() {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| INVALID)?;
    }
    let info = path.symlink_metadata().map_err(|_| INVALID)?;
    if !info.is_dir()
        || info.uid() != unsafe { libc::geteuid() }
        || info.permissions().mode() & 0o022 != 0
        || fs::canonicalize(&path).map_err(|_| INVALID)? != path
    {
        return Err(INVALID);
    }
    Ok(path)
}

fn valid_table(table: &Value) -> bool {
    let Some(o) = table.as_object() else {
        return false;
    };
    if o.len() != 3
        || !o.contains_key("rows")
        || !o.contains_key("bounds")
        || !o.contains_key("preview")
    {
        return false;
    }
    let Some(rows) = table["rows"]
        .as_array()
        .filter(|r| (2..=60).contains(&r.len()))
    else {
        return false;
    };
    let Some(width) = rows[0]
        .as_array()
        .map(Vec::len)
        .filter(|w| (2..=12).contains(w) && w * rows.len() <= 400)
    else {
        return false;
    };
    let mut text_bytes = 0;
    for row in rows {
        let Some(cells) = row.as_array().filter(|r| r.len() == width) else {
            return false;
        };
        for cell in cells {
            let Some(text) = cell.as_str().filter(|s| {
                s.len() <= 1024
                    && !s.chars().any(|c| {
                        (c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
                            || matches!(c, '\u{fffe}' | '\u{ffff}')
                    })
            }) else {
                return false;
            };
            text_bytes += text.len();
            if text_bytes > 32 * 1024 {
                return false;
            }
        }
    }
    let Some(bounds) = table["bounds"].as_array().filter(|a| a.len() == 4) else {
        return false;
    };
    let Some(bounds): Option<Vec<_>> = bounds
        .iter()
        .map(|n| {
            n.as_f64()
                .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
        })
        .collect()
    else {
        return false;
    };
    if bounds[2] <= 0.0
        || bounds[3] <= 0.0
        || bounds[0] + bounds[2] > 1.000001
        || bounds[1] + bounds[3] > 1.000001
    {
        return false;
    }
    table["preview"]
        .as_str()
        .filter(|s| s.len() <= 256 * 1024)
        .and_then(|s| STANDARD.decode(s).ok())
        .is_some_and(|data| {
            data.len() <= 192 * 1024
                && data.starts_with(b"\xff\xd8\xff")
                && data.ends_with(b"\xff\xd9")
        })
}

pub(super) fn recognize(helper: &Path, raster: &[u8], deadline: Instant) -> Option<ScanPage> {
    if capabilities::hardware()["memoryPressure"] != "normal"
        || raster.len() > 8 * MIB
        || !raster.starts_with(b"\x89PNG\r\n\x1a\n")
    {
        return None;
    }
    let _compute = crate::harness::reserve_analysis().ok()?;
    if !owned_file(helper)
        || !Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict"])
            .arg(helper)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()?
            .success()
    {
        return None;
    }
    let cache = cache().ok()?;
    // The system Metal library cache can already contain hundreds of MiB.
    // Its append offsets need headroom while a separate disk reserve remains.
    if data::available_space(&cache).ok()? < (22u64 << 30) {
        return None;
    }
    // A bundled Vision executable discovers the host application's metadata.
    // Permit only those two directory entries and the signed Info.plist.
    let exec_dir = helper.parent()?;
    let contents = exec_dir.parent()?;
    let bundle = contents.parent()?;
    let in_bundle = exec_dir.file_name()?.to_str()? == "MacOS"
        && contents.file_name()?.to_str()? == "Contents"
        && bundle.extension().and_then(|s| s.to_str()) == Some("app");
    let plist = contents.join("Info.plist");
    let (bundle, contents, plist) = if in_bundle {
        (bundle, contents, plist.as_path())
    } else {
        (helper, helper, helper)
    };
    let parameters = vec![
        "-D".into(),
        format!("EXEC_DIR={}", exec_dir.to_str()?),
        "-D".into(),
        format!("BUNDLE={}", bundle.to_str()?),
        "-D".into(),
        format!("CONTENTS={}", contents.to_str()?),
        "-D".into(),
        format!("PLIST={}", plist.to_str()?),
        "-D".into(),
        format!("METAL={}", cache.to_str()?),
        "-D".into(),
        format!("CFUSER=apple.cfprefs.{}v1", unsafe { libc::geteuid() }),
    ];
    let bytes = intake::run_reader(
        helper,
        &[],
        raster,
        deadline,
        PROFILE,
        &parameters,
        intake::ReaderLimits {
            cpu_seconds: 10,
            file_size: 512 * MIB as u64,
            resident_bytes: 768 * MIB as u64,
            output_bytes: MIB,
            normal_pressure: true,
        },
        false,
    )
    .ok()?;
    let result: Value = serde_json::from_slice(&bytes).ok()?;
    if result.as_object()?.len() != 3 || result["completed"] != true {
        return None;
    }
    let limited = result["limited"].as_bool()?;
    let tables = result["tables"].as_array()?.clone();
    if tables.len() > 3 || !tables.iter().all(valid_table) {
        return None;
    }
    Some(ScanPage { tables, limited })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn table_candidates_require_explicit_rectangular_cells_and_bounded_crop() {
        let table = json!({"rows":[["Item","Amount"],["A","0012.50"]],
            "bounds":[0.1,0.1,0.8,0.8], "preview":STANDARD.encode(b"\xff\xd8\xff\xff\xd9")});
        assert!(valid_table(&table));
        let mut invalid = table.clone();
        invalid["rows"][1] = json!(["A"]);
        assert!(!valid_table(&invalid));
        invalid = table.clone();
        invalid["bounds"] = json!([0.2, 0.1, 0.9, 0.8]);
        assert!(!valid_table(&invalid));
        invalid = table.clone();
        invalid["preview"] = json!(STANDARD.encode(b"not an image"));
        assert!(!valid_table(&invalid));
        invalid = table;
        invalid["sourcePath"] = json!("/external");
        assert!(!valid_table(&invalid));
    }
}
