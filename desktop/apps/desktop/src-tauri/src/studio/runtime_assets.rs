//! Resolve sealed resources relative to this executable. The journal and
//! grant-owned work directories are still resolved by the normal broker.
use std::{
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

// Installed host dependencies undergo the same restricted compatibility
// probe as the developer-selected Node, with a separate candidate policy.
#[allow(dead_code)]
#[path = "../../build_node.rs"]
mod node_probe;

const UNAVAILABLE: &str = "runtime_assets_unavailable";
const HEBREW_OCR_MODEL: &str = "apps/desktop/src-tauri/resources/ocr/heb.traineddata";
type Result<T> = std::result::Result<T, &'static str>;

struct Assets {
    root: PathBuf,
    tools: PathBuf,
    installed: bool,
}

fn resolve(exe: &Path, dev: PathBuf) -> Result<Assets> {
    let layout = crate::runtime_layout::Layout::from_executable(exe, &dev).map_err(|_| UNAVAILABLE)?;
    if let Some(mac) = layout.bundle_executables() {
        if exe.file_name().is_none_or(|n| n != "SOULDEX") {
            return Err(UNAVAILABLE);
        }
        Ok(Assets {
            root: mac.parent().ok_or(UNAVAILABLE)?.join("Resources/DataRuntime"),
            tools: layout.resource_root(),
            installed: true,
        })
    } else {
        Ok(Assets {
            tools: dev.clone(),
            root: dev,
            installed: false,
        })
    }
}

fn checked(path: PathBuf, directory: bool, installed: bool) -> Result<PathBuf> {
    let meta = fs::symlink_metadata(&path).map_err(|_| UNAVAILABLE)?;
    if path.canonicalize().as_ref().ok() != Some(&path)
        || !(if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        })
        || installed && meta.permissions().mode() & 0o022 != 0
    {
        return Err(UNAVAILABLE);
    }
    Ok(path)
}

fn assets() -> Result<&'static Assets> {
    static ASSETS: OnceLock<Result<Assets>> = OnceLock::new();
    ASSETS
        .get_or_init(|| resolve(&crate::runtime_layout::executable().map_err(|_| UNAVAILABLE)?, crate::harness::root()))
        .as_ref()
        .map_err(|e| *e)
}

impl Assets {
    fn check_data_root(&self) -> Result<()> {
        if self.installed {
            for folder in self.root.ancestors().take(4) {
                checked(folder.to_owned(), true, true)?;
            }
        }
        Ok(())
    }

    fn directory(&self, path: &str) -> Result<PathBuf> {
        self.check_data_root()?;
        checked(self.root.join(path), true, self.installed)
    }

    fn data(&self) -> Result<[PathBuf; 3]> {
        Ok([
            self.directory(".private/data-1")?,
            self.directory(".private/office-1")?,
            self.directory("apps/desktop/scripts")?,
        ])
    }

    fn hebrew(&self) -> Result<Option<PathBuf>> {
        if !self.installed {
            return Ok(checked(self.root.join(HEBREW_OCR_MODEL), false, false).ok());
        }

        // The distribution can omit Hebrew OCR weights. Check each staged
        // ancestor before interpreting NotFound as a legitimate omission.
        self.check_data_root()?;
        let mut path = self.root.clone();
        let mut components = Path::new(HEBREW_OCR_MODEL).components().peekable();
        while let Some(component) = components.next() {
            path.push(component.as_os_str());
            match fs::symlink_metadata(&path) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(UNAVAILABLE),
                Ok(_) => path = checked(path, components.peek().is_some(), true)?,
            }
        }
        Ok(Some(path))
    }

    // The installed tool tree is optional and independent of the data
    // runtime. Check each component inside its fixed root before returning a
    // path. No installed request may consult the developer's tool tree.
    fn tool_path(&self, relative: &str, directory: bool) -> Result<PathBuf> {
        if self.installed {
            // The bundle, Contents and Resources are part of the same
            // trusted hierarchy; a mutable shared intermediate directory
            // could otherwise replace the entire checked tool subtree.
            for parent in self.tools.ancestors().skip(1).take(3) {
                checked(parent.to_owned(), true, true)?;
            }
        }
        let mut path = checked(self.tools.clone(), true, self.installed)?;
        let mut components = Path::new(relative).components().peekable();
        while let Some(component) = components.next() {
            let std::path::Component::Normal(name) = component else {
                return Err(UNAVAILABLE);
            };
            path.push(name);
            path = checked(
                path,
                directory || components.peek().is_some(),
                self.installed,
            )?;
        }
        Ok(path)
    }

    fn packaged_node(&self) -> Result<Option<PathBuf>> {
        // A distribution may deliberately leave Node as a host dependency.
        // Only genuine absence permits that route; malformed staged assets
        // and links escaping the bundle must fail closed.
        for folder in self.tools.ancestors().skip(1).take(3) {
            checked(folder.to_owned(), true, true)?;
        }
        for (path, directory) in [
            (self.tools.clone(), true),
            (self.tools.join("bin"), true),
            (self.tools.join("bin/node"), false),
        ] {
            match fs::symlink_metadata(&path) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(UNAVAILABLE),
                Ok(_) => {
                    checked(path, directory, true)?;
                }
            }
        }
        self.tool_path("bin/node", false).map(Some)
    }

    fn node(&self, development: &Path, host: impl FnOnce() -> Result<PathBuf>) -> Result<PathBuf> {
        let node = if self.installed {
            match self.packaged_node()? {
                Some(node) => node,
                None => host()?,
            }
        } else {
            development.to_owned()
        };
        executable_node(node)
    }

    fn package(&self, package: &str, entry: &str) -> Result<PathBuf> {
        let relative = format!("apps/desktop/node_modules/{package}");
        let directory = self.tool_path(&relative, true)?;
        self.tool_path(&format!("{relative}/{entry}"), false)?;
        Ok(directory)
    }

    fn compiler_libraries(&self) -> Result<[PathBuf; 3]> {
        Ok([
            self.package("typescript", "lib/typescript.js")?,
            self.package("@types/node", "index.d.ts")?,
            self.package("undici-types", "index.d.ts")?,
        ])
    }

    // The setup kit puts the app's own Ollama here. The workers check every
    // file of it, and a developer's build has none.
    fn ollama(&self) -> Option<PathBuf> {
        self.installed.then(|| self.tools.join("ollama"))
    }

    fn browser_directory(&self) -> Result<PathBuf> {
        self.package("playwright", "index.js")?;
        self.package("playwright-core", "index.js")?;
        self.tool_path("apps/desktop", true)
    }
}

fn executable_node(node: PathBuf) -> Result<PathBuf> {
    let node = checked(node, false, true)?;
    if fs::metadata(&node)
        .map_err(|_| UNAVAILABLE)?
        .permissions()
        .mode()
        & 0o111
        == 0
        || node
            .to_str()
            .is_none_or(|name| name.chars().any(char::is_control))
    {
        return Err(UNAVAILABLE);
    }
    Ok(node)
}

fn host_node() -> Result<PathBuf> {
    // Coalesce discovery and work requests. Retry an unavailable runtime
    // after a short interval; recheck a verified file's identity and mode.
    type Identity = (u64, u64, u64, i64, i64);
    type Verified = Result<(PathBuf, Identity)>;
    fn identity(path: &Path) -> Result<Identity> {
        let m = fs::metadata(path).map_err(|_| UNAVAILABLE)?;
        Ok((m.dev(), m.ino(), m.len(), m.mtime(), m.mtime_nsec()))
    }
    static HOST: Mutex<Option<(Instant, Verified)>> = Mutex::new(None);
    let mut state = HOST.lock().map_err(|_| UNAVAILABLE)?;
    if let Some((at, result)) = &*state {
        match result {
            Ok((path, prior))
                if executable_node(path.clone()).is_ok()
                    && identity(path).as_ref() == Ok(prior) =>
            {
                return Ok(path.clone())
            }
            Err(_) if at.elapsed() < Duration::from_secs(30) => return Err(UNAVAILABLE),
            _ => (),
        }
    }
    let result = node_probe::select_host()
        .map_err(|_| UNAVAILABLE)
        .and_then(executable_node)
        .and_then(|path| Ok((path.clone(), identity(&path)?)));
    let response = result
        .as_ref()
        .map(|(path, _)| path.clone())
        .map_err(|_| UNAVAILABLE);
    *state = Some((Instant::now(), result.clone()));
    response
}

pub(super) fn data() -> Result<[PathBuf; 3]> {
    assets()?.data()
}

pub(super) fn office() -> Result<PathBuf> {
    assets()?.directory(".private/office-1")
}

pub(super) fn hebrew() -> Result<Option<PathBuf>> {
    let staged = assets()?.hebrew()?;
    Ok(staged.filter(|_| cfg!(feature = "hebrew-ocr")))
}

pub(crate) fn node() -> Result<PathBuf> {
    assets()?.node(Path::new(env!("SOULDEX_NODE")), host_node)
}

pub(super) fn compiler_libraries() -> Result<[PathBuf; 3]> {
    assets()?.compiler_libraries()
}

pub(crate) fn browser_directory() -> Result<PathBuf> {
    assets()?.browser_directory()
}

/// The one argument of a worker that can start a chat model.
pub(crate) fn ollama() -> Option<PathBuf> {
    assets().ok()?.ollama()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn installed_resources_never_fall_back_to_the_checkout() {
        let scratch = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let dev = scratch.0.join("checkout");
        let mac = scratch.0.join("Release.app/Contents/MacOS");
        let exe = mac.join("SOULDEX");
        let installed = resolve(&exe, dev.clone()).unwrap();
        assert!(installed.installed);
        assert!(installed.data().is_err());
        let libs = [
            ".private/data-1",
            ".private/office-1",
            "apps/desktop/scripts",
        ];
        for lib in libs {
            fs::create_dir_all(installed.root.join(lib)).unwrap();
            fs::create_dir_all(dev.join(lib)).unwrap();
        }
        assert_eq!(
            installed.data().unwrap(),
            libs.map(|p| installed.root.join(p))
        );
        assert_eq!(installed.hebrew(), Ok(None));
        let office = installed.root.join(libs[1]);
        fs::remove_dir(&office).unwrap();
        symlink(dev.join(libs[1]), &office).unwrap();
        assert!(installed.data().is_err());
        assert!(resolve(&scratch.0.join("SOULDEX"), dev.clone()).is_err());
        assert!(resolve(&mac.join("renamed"), dev.clone()).is_err());
        let developer = resolve(&scratch.0.join("souldex-desktop"), dev.clone()).unwrap();
        assert_eq!(developer.data().unwrap(), libs.map(|p| dev.join(p)));
        assert!(developer.hebrew().unwrap().is_none());
    }

    #[test]
    fn installed_hebrew_weights_are_optional_with_a_checked_path_when_present() {
        let scratch = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let dev = scratch.0.join("checkout");
        let dev_model = dev.join(HEBREW_OCR_MODEL);
        fs::create_dir_all(dev_model.parent().unwrap()).unwrap();
        fs::write(&dev_model, "checkout weights").unwrap();
        let installed = resolve(
            &scratch.0.join("Moved.app/Contents/MacOS/SOULDEX"),
            dev,
        )
        .unwrap();
        let model = installed.root.join(HEBREW_OCR_MODEL);
        let ocr = model.parent().unwrap();

        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::create_dir_all(&installed.root).unwrap();
        assert_eq!(installed.hebrew(), Ok(None));
        fs::create_dir_all(ocr.parent().unwrap()).unwrap();
        symlink(scratch.0.join("missing"), ocr).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_file(ocr).unwrap();
        symlink(dev_model.parent().unwrap(), ocr).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_file(ocr).unwrap();
        fs::write(ocr, "wrong ancestor kind").unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_file(ocr).unwrap();
        fs::create_dir(ocr).unwrap();
        assert_eq!(installed.hebrew(), Ok(None));

        symlink(scratch.0.join("missing"), &model).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_file(&model).unwrap();
        symlink(&dev_model, &model).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_file(&model).unwrap();
        fs::create_dir(&model).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::remove_dir(&model).unwrap();
        fs::write(&model, "staged weights fixture").unwrap();
        fs::set_permissions(&model, fs::Permissions::from_mode(0o662)).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::set_permissions(&model, fs::Permissions::from_mode(0o644)).unwrap();
        fs::set_permissions(ocr, fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(installed.hebrew(), Err(UNAVAILABLE));
        fs::set_permissions(ocr, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(installed.hebrew(), Ok(Some(model)));
    }

    #[test]
    fn only_the_installed_app_names_its_own_ollama() {
        let dev = PathBuf::from("/private/tmp/checkout");
        let app = resolve(Path::new("/private/tmp/Moved.app/Contents/MacOS/SOULDEX"), dev.clone()).unwrap();
        assert_eq!(
            app.ollama().unwrap(),
            Path::new("/private/tmp/Moved.app/Contents/Resources/Runtime/ollama")
        );
        let developer = resolve(Path::new("/private/tmp/souldex-desktop"), dev).unwrap();
        assert_eq!(developer.ollama(), None);
    }

    #[test]
    fn relocated_code_tools_are_optional_atomic_and_never_use_the_build_checkout() {
        let scratch = super::super::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let dev = scratch.0.join("checkout");
        let installed = resolve(
            &scratch.0.join("Moved.app/Contents/MacOS/SOULDEX"),
            dev.clone(),
        )
        .unwrap();
        let developer = resolve(&scratch.0.join("souldex-desktop"), dev.clone()).unwrap();
        let development_node = dev.join("node");
        fs::create_dir_all(&dev).unwrap();
        fs::write(&development_node, "development").unwrap();
        fs::set_permissions(&development_node, fs::Permissions::from_mode(0o700)).unwrap();
        let entries = [
            "typescript/lib/typescript.js",
            "@types/node/index.d.ts",
            "undici-types/index.d.ts",
            "playwright/index.js",
            "playwright-core/index.js",
        ];
        for root in [&dev, &installed.tools] {
            for entry in entries {
                let file = root.join("apps/desktop/node_modules").join(entry);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, "fixture").unwrap();
            }
        }
        let unavailable = || Err(UNAVAILABLE);
        let host_node = scratch.0.join("host-node");
        fs::write(&host_node, "verified host fixture").unwrap();
        fs::set_permissions(&host_node, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(installed.node(&development_node, unavailable).is_err());
        assert_eq!(
            installed
                .node(&development_node, || Ok(host_node.clone()))
                .unwrap(),
            host_node
        );
        assert_eq!(
            developer.node(&development_node, unavailable).unwrap(),
            development_node
        );
        fs::create_dir(installed.tools.join("bin")).unwrap();
        let packaged_node = installed.tools.join("bin/node");
        symlink(&development_node, &packaged_node).unwrap();
        assert!(installed
            .node(&development_node, || Ok(host_node.clone()))
            .is_err());
        fs::remove_file(&packaged_node).unwrap();
        fs::write(&packaged_node, "fixture").unwrap();
        assert!(installed
            .node(&development_node, || Ok(host_node.clone()))
            .is_err());
        fs::set_permissions(&packaged_node, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            installed
                .node(&development_node, || Ok(host_node.clone()))
                .unwrap(),
            packaged_node
        );
        let libraries = installed.compiler_libraries().unwrap();
        assert!(libraries.iter().all(|p| p.starts_with(&installed.tools)));
        assert_eq!(
            installed.browser_directory().unwrap(),
            installed.tools.join("apps/desktop")
        );
        let compiler = libraries[0].join("lib/typescript.js");
        fs::remove_file(&compiler).unwrap();
        assert!(installed.compiler_libraries().is_err());
        assert!(developer.compiler_libraries().is_ok());
        symlink(
            dev.join("apps/desktop/node_modules/typescript/lib/typescript.js"),
            &compiler,
        )
        .unwrap();
        assert!(installed.compiler_libraries().is_err());
        fs::set_permissions(
            installed.tools.join("bin"),
            fs::Permissions::from_mode(0o777),
        )
        .unwrap();
        assert!(installed
            .node(&development_node, || Ok(host_node.clone()))
            .is_err());
    }

    #[test]
    #[ignore = "requires a compatible current-host standalone Node runtime"]
    fn current_host_node_passes_restricted_probe() {
        let node = host_node().unwrap();
        assert_eq!(host_node().unwrap(), node);
        assert!(node.is_absolute());
    }
}
