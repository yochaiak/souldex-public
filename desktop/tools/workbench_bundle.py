"""Build and verify a private local Mac .app with the paired workbench binary."""
import base64
import csv
import ctypes
import email.parser
import hashlib
import json
import secrets
import os
import re
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import tempfile
import time
import tomllib

ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT / "apps/desktop/src-tauri"
ENGINE = ROOT / "crates/workbench"
RELEASES = ROOT / ".private/releases"
LINK = ROOT / "SOULDEX.app"
RESERVE = 20 * 1024**3
HEBREW_SHA = "11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db"


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def regular(path):
    meta = path.lstat()
    check(stat.S_ISREG(meta.st_mode) and path.resolve(strict=True) == path,
          "Unsafe Python runtime file")
    return meta


def package_name(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def wheel_files(directory, requirements):
    """Select exactly the installed pinned wheel payloads, without locks,
    caches, unrelated modules or symlinks from the live target directory."""
    check(directory.is_dir() and directory.resolve(strict=True) == directory,
          "Unsafe Python dependency directory")
    regular(requirements)
    pins = {}
    for line in requirements.read_text().splitlines():
        name, version = line.split("==")
        key = package_name(name)
        check(key not in pins, "Duplicate Python pin")
        pins[key] = version
    found, payload = set(), {}
    for info in sorted(directory.glob("*.dist-info")):
        metadata = info / "METADATA"
        regular(metadata)
        details = email.parser.BytesParser().parsebytes(metadata.read_bytes())
        name, version = package_name(details["Name"]), details["Version"]
        check(pins.get(name) == version and name not in found,
              "Unexpected installed Python dependency")
        found.add(name)
        record = info / "RECORD"
        regular(record)
        raw = record.read_bytes()
        record_seen = False
        for relative, encoded, size in csv.reader(raw.decode("utf-8").splitlines()):
            rel = Path(relative)
            check(not rel.is_absolute() and rel.parts and ".." not in rel.parts and rel not in payload,
                  "Unsafe or duplicate wheel RECORD path")
            source = directory / rel
            meta = regular(source)
            if encoded:
                scheme, value = encoded.split("=", 1)
                check(scheme == "sha256" and re.fullmatch(r"[A-Za-z0-9_-]{43}", value) is not None
                      and size.isdecimal() and int(size) == meta.st_size, "Invalid wheel RECORD digest or size")
                expected = base64.urlsafe_b64decode(value + "=").hex()
            else:
                check(source == record and not size and len(raw) == meta.st_size,
                      "Unverified Python dependency file")
                record_seen = True
                expected = hashlib.sha256(raw).hexdigest()
            payload[rel] = (source, meta.st_size, expected)
        check(record_seen and metadata.relative_to(directory) in payload, "Missing wheel metadata or RECORD self entry")
    check(found == set(pins), "A pinned Python dependency is missing")
    return payload


def copy_asset(source, target, size, expected):
    meta = regular(source)
    check(meta.st_size == size, "Python runtime source changed")
    target.parent.mkdir(parents=True, exist_ok=True)
    check(not target.exists(), "Duplicate runtime asset")
    # APFS clonefile produces a separate inode; unlike a hard link, updating
    # the checkout later cannot alter either a staged or previous release.
    clone = ctypes.CDLL(None, use_errno=True).clonefile
    clone.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int)
    clone.restype = ctypes.c_int
    if clone(os.fsencode(source), os.fsencode(target), 0) != 0:
        shutil.copyfile(source, target)
    target.chmod(0o700 if meta.st_mode & 0o111 else 0o600)
    copied = regular(target)
    check(copied.st_nlink == 1 and copied.st_size == size and digest(target) == expected,
          "Python runtime asset did not match its source pin")


def stage_data(resources, root=ROOT):
    scripts = root / "apps/desktop/scripts"
    ocr = root / "apps/desktop/src-tauri/resources/ocr"
    target = resources / "DataRuntime"
    files = {}
    for family in ("data", "office"):
        pins = scripts / (family + "-requirements.txt")
        subdir = Path(".private") / (family + "-1")
        for relative, info in wheel_files(root / subdir, pins).items():
            files[subdir / relative] = info
    sources = sorted(scripts.glob("data_*.py"))
    check({"data_worker.py", "data_citation.py", "data_ocr.py"} <= {p.name for p in sources},
          "Data worker sources missing")
    sources += [scripts / "data-requirements.txt", scripts / "office-requirements.txt",
                ocr / "LICENSE", ocr / "NOTICE"]
    if (ocr / "heb.traineddata").exists():
        sources.append(ocr / "heb.traineddata")
    for source in sources:
        size = regular(source).st_size
        expected = digest(source)
        if source.name == "heb.traineddata":
            check(expected == HEBREW_SHA, "Hebrew OCR model changed")
        files[source.relative_to(root)] = (source, size, expected)
    check(shutil.disk_usage(resources).free >= RESERVE + sum(size for _, size, _ in files.values()),
          "Keep 20 GiB free after Python runtime staging")
    target.mkdir()
    try:
        for relative, (source, size, expected) in files.items():
            copy_asset(source, target / relative, size, expected)
        check(shutil.disk_usage(resources).free >= RESERVE, "Keep 20 GiB free after Python runtime staging")
    except BaseException:
        shutil.rmtree(target)
        raise


def stage_runtime(resources, root=ROOT):
    """Stage the application's pinned model helpers and prepared code tools.

    This private builder uses the local lockfile and installed packages. A
    public distribution still needs its own authenticated dependency inputs.
    """
    names = ("adapters/workbench_observed.py", "adapters/workbench.py",
             "adapters/local.py", "evaluation/tokencheck.py")
    pin_path = root / "adapters/workbench.sha256"
    regular(pin_path)
    pins = pin_path.read_bytes()
    files = {}
    helpers = []
    for name in names:
        source = root / name
        size = regular(source).st_size
        check(size <= 1024**2, "Invalid runtime helper")
        expected = digest(source)
        helpers.append(f"{expected}  {name}\n")
        files[Path(name)] = (source, size, expected)
    check(pins == "".join(helpers).encode(), "Runtime helpers changed")
    files[Path("adapters/workbench.sha256")] = (pin_path, len(pins), digest(pin_path))

    # The Mac source kit substitutes authenticated npm archives for this
    # prepared module selection. Both paths use the host Node executable.
    modules = Path("apps/desktop/node_modules")
    lock = json.loads((root / "apps/desktop/package-lock.json").read_bytes())["packages"]
    for package in ("typescript", "@types/node", "undici-types", "playwright", "playwright-core"):
        source = root / modules / package
        check(source.is_dir() and source.resolve(strict=True) == source,
              "Prepared code tool missing or unsafe")
        info = source / "package.json"
        regular(info)
        check(json.loads(info.read_bytes())["version"] == lock[f"node_modules/{package}"]["version"],
              "Prepared code tool differs from the lockfile")
        for path in source.rglob("*"):
            check(not path.is_symlink(), "Unsafe prepared code tool")
            if path.is_dir():
                continue
            size = regular(path).st_size
            files[path.relative_to(root)] = (path, size, digest(path))
    target = resources / "Runtime"
    check(shutil.disk_usage(resources).free >= RESERVE + sum(size for _, size, _ in files.values()),
          "Keep 20 GiB free after runtime staging")
    target.mkdir()
    try:
        for relative, (source, size, expected) in files.items():
            copy_asset(source, target / relative, size, expected)
    except BaseException:
        shutil.rmtree(target)
        raise
    check(shutil.disk_usage(resources).free >= RESERVE, "Keep 20 GiB free after runtime staging")
    return pins


def codesign(*args):
    subprocess.run(["/usr/bin/codesign", *args], check=True)


def verify_startup(shell, engine, version):
    # Exercise the bundled webview, journal and model discovery before
    # activating the release. A failed probe leaves the old link in place.
    with tempfile.TemporaryDirectory(prefix="sdx-launch-probe-", dir="/private/tmp") as temporary:
        home = Path(temporary).resolve()
        nonce = secrets.token_hex(16)
        state = home / ".souldex"
        journal = state / ("Studio-" + nonce)
        # Give the two executables one disposable scope, even when run
        # outside the managed installer. No profile, token or binary override
        # passes through from the developer shell except the explicit Node path.
        scratch = home / "tmp"
        scratch.mkdir(mode=0o700)
        env = dict(HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(scratch) + "/",
                   LANG="en_US.UTF-8", LC_ALL="en_US.UTF-8",
                   PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                   SOULDEX_STUDIO_NAMESPACE=nonce, SOULDEX_RELEASE_PROBE=nonce, SOULDEX_LOCAL_ONLY="1")
        if "SOULDEX_NODE" in os.environ:
            env["SOULDEX_NODE"] = os.environ["SOULDEX_NODE"]
        result = subprocess.run([engine, "ipc"], cwd=engine.parent, env=env,
                                input=b'{"op":"list","view":{"focus":""}}\n',
                                capture_output=True, timeout=15, check=True)
        shown = json.loads(result.stdout)
        check(shown["runtime"]["host"]["version"] == version, "Bundled engine version mismatch")
        check(shown["ok"] is True and shown["focus"] == "" and shown["workspace"] == "local"
              and len(result.stdout) <= 8*1024*1024 and shown["recent_count"] == 0
              and shown["tasks"] == [], "Fresh bundled engine returned an invalid summary")
        check((state / ("Workbench-" + nonce) / "project.sqlite").is_file(),
              "Engine did not use the isolated home journal")
        subprocess.run([shell], cwd=shell.parent, env=env, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, timeout=60, check=True)
        check((journal / "ready").read_text() == nonce, "Renderer startup check failed")
        for command in ("--watch-status", "--watch-tick"):
            status = subprocess.run([shell, command], cwd=shell.parent, env=env, capture_output=True,
                                    timeout=10, check=True)
            watch = json.loads(status.stdout)
            check(watch["enabled"] is False and watch["tasks"] == 0 and watch["jobs"] == [],
                  "Private startup created background work")
        check(not any(os.path.lexists(state / name) for name in ("Studio", "Workbench")),
              "Startup escaped its isolated journal namespace")


def main():
    os.umask(0o077)
    check(shutil.disk_usage(ROOT).free >= 21 * 1024**3, "Keep 20 GiB free after staging")
    version = json.loads((NATIVE / "tauri.conf.json").read_bytes())["version"]
    for directory in (NATIVE, ENGINE):
        manifest = tomllib.loads((directory / "Cargo.toml").read_text())
        check(manifest["package"]["version"] == version, "Mismatched product versions")
        if directory == ENGINE:
            profile = manifest["profile"]["workbench"]
            check(profile["debug-assertions"] is True and profile["overflow-checks"] is True,
                  "Expected assertions and checked arithmetic for the bundled engine")
    check(not (ROOT / ".private").is_symlink() and not RELEASES.is_symlink(), "Unsafe release path")
    if LINK.is_symlink():
        check(LINK.resolve().is_relative_to(RELEASES) and LINK.resolve().name == "SOULDEX.app",
              "Existing link has another destination")
        # A private developer installation may have active legacy journals.
        # This builder does not migrate, adopt or overwrite them. The owner
        # must explicitly select the home-based profile before activation.
        legacy = [ROOT / ".private" / name for name in ("Studio", "Workbench")]
        if any(path.exists() or path.is_symlink() for path in legacy):
            check(os.environ.get("SOULDEX_ACTIVATE_HOME_PROFILE") == "1",
                  "Legacy checkout journals exist. Resolve migration or explicitly choose the home profile before activation.")
    else:
        check(not LINK.exists(), "Existing application left in place")
    dest = RELEASES / f"{version}-{time.time_ns()}"
    bundle = dest / "SOULDEX.app"
    mac = bundle / "Contents/MacOS"
    resources = bundle / "Contents/Resources"
    mac.mkdir(parents=True)
    resources.mkdir()
    stage_data(resources)
    pins = stage_runtime(resources)
    for notice in ("LICENSE", "NOTICE"):
        (resources / "OCR").mkdir(exist_ok=True)
        shutil.copy2(NATIVE / "resources/ocr" / notice, resources / "OCR" / notice)
    engine = mac / "souldex-workbench"
    shell = mac / "SOULDEX"
    watch = mac / "SOULDEX-Watch"
    subprocess.run(["/usr/bin/swiftc", "-O", "-framework", "AppKit",
                    NATIVE.parent / "scripts/Watch.swift", "-o", watch], check=True)
    sdk = subprocess.check_output(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"], text=True).strip()
    scan = mac / "SOULDEX-ScanTable"
    if int(sdk.split(".")[0]) >= 26:
        subprocess.run(["/usr/bin/swiftc", "-parse-as-library", "-O", "-target",
                        f"{os.uname().machine}-apple-macos13.0",
                        NATIVE.parent / "scripts/ScanTable.swift", "-o", scan], check=True)
        codesign("--force", "--sign", "-", "--timestamp=none", scan)
    shutil.copy2(ENGINE / "target/workbench/souldex-workbench", engine)
    shutil.copy2(NATIVE / "target/debug/souldex-desktop", shell)
    # Store the original 512 px PNG verbatim in its ICNS slot.
    icon = (NATIVE / "icons/icon.png").read_bytes()
    check(icon.startswith(b"\x89PNG") and struct.unpack(">II", icon[16:24]) == (512, 512),
          "Expected a 512 px application icon")
    (resources / "AppIcon.icns").write_bytes(
        struct.pack(">4sI4sI", b"icns", len(icon)+16, b"ic09", len(icon)+8) + icon)
    info = dict(CFBundleName="SOULDEX", CFBundleDisplayName="SOULDEX",
                CFBundleExecutable=shell.name, CFBundleIdentifier="ai.souldex.workspace.local",
                CFBundleVersion=version, CFBundleShortVersionString=version, CFBundlePackageType="APPL",
                CFBundleIconFile="AppIcon.icns", NSHighResolutionCapable=True,
                NSMicrophoneUsageDescription="SOULDEX records a short clip only when you choose Record microphone, for private transcription on this Mac.",
                LSMinimumSystemVersion="13.0", CFBundleLocalizations=["en", "he"])
    subprocess.run(["/usr/bin/plutil", "-convert", "xml1", "-o", str(bundle / "Contents/Info.plist"), "--", "-"],
                   input=json.dumps(info).encode(), check=True)
    codesign("--force", "--sign", "-", "--timestamp=none", engine)
    codesign("--force", "--sign", "-", "--timestamp=none", watch)
    codesign("--force", "--sign", "-", "--timestamp=none", bundle)
    codesign("--verify", "--deep", "--strict", bundle)
    (dest / "runtime-helpers.sha256").write_bytes(pins)
    manifest = {str(p.relative_to(dest)):digest(p)
                for p in sorted(bundle.rglob("*")) if p.is_file()}
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2)+"\n")
    verify_startup(shell, engine, version)
    check(shutil.disk_usage(ROOT).free >= RESERVE, "Keep 20 GiB free after staging")
    old = LINK.resolve() if LINK.is_symlink() else None
    if old:
        (dest / "previous.txt").write_text(str(old.relative_to(ROOT))+"\n")
    tmp = dest / "prepared-link"
    tmp.symlink_to(bundle.relative_to(ROOT))
    os.replace(tmp, LINK)
    try:
        check(LINK.resolve(strict=True) == bundle, "Installed path mismatch")
        codesign("--verify", "--deep", "--strict", LINK)
        for name, expected in manifest.items():
            check(digest(dest / name) == expected,
                  "Installed file verification failed")
    except BaseException:
        if old and LINK.is_symlink() and LINK.resolve() == bundle:
            tmp.symlink_to(old.relative_to(ROOT))
            os.replace(tmp, LINK)
        raise
    print(bundle)


if __name__=="__main__":
    # Keep tool staging in a separate home. The native probe uses a
    # second empty home for both packaged processes and their journals.
    with tempfile.TemporaryDirectory(prefix="temporary-home-") as scratch:
        home = str(Path(scratch).resolve())
        os.environ.update(HOME=home, CFFIXED_USER_HOME=home)
        main()
