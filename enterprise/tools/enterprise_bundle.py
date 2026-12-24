#!/opt/homebrew/bin/python3
"""Build, sign and install Enterprise from an archived private source snapshot."""
from pathlib import Path
import ctypes
import gzip
import hashlib
import io
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
RESERVE = 20 * 1024**3
BUILD_RESERVE = 22 * 1024**3
SOURCE_ROOTS = tuple((ROOT / "releases/enterprise-files.txt").read_text().splitlines())
EXCLUDED = {".git", ".private", ".local", "target", "node_modules", "dist",
            "__pycache__", ".DS_Store", ".test-output", ".build", "gen",
            "seals", "runs", "vault"}
BUILD = [
    "cargo", "build", "--locked", "--offline", "-p", "souldex-enterprise",
    "--config", "profile.dev.package.souldex-enterprise.opt-level=2",
    "--config", 'profile.dev.package."sha2@0.10.9".opt-level=2',
    "--message-format=json-render-diagnostics",
]
BUILD_ENV = {"CARGO_BUILD_JOBS": "2", "CARGO_INCREMENTAL": "0", "CARGO_PROFILE_DEV_DEBUG": "0"}


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def excluded(name):
    return (name in EXCLUDED or name.startswith(".env") or
            name.endswith((".pem", ".p12", ".key", ".log")) or ".sqlite" in name)


def source_paths(root):
    """Enumerate the exact local Cargo workspace and package-script closure.

    Source snapshots exclude generated files, private records and dependencies
    in the offline Cargo cache. The lockfile pins registry package contents.
    """
    def walk(path):
        check(path.resolve(strict=True) == path, f"Unexpected source symlink: {path.relative_to(root)}")
        if path.is_dir():
            for child in sorted(path.iterdir()):
                if not excluded(child.name):
                    yield from walk(child)
        else:
            check(path.is_file(), f"Missing or invalid source: {path.relative_to(root)}")
            yield path
    for relative in SOURCE_ROOTS:
        yield from walk(root / relative)
    # Include portable project Cargo configuration and toolchain pins if present.
    for relative in (".cargo/config", ".cargo/config.toml", "rust-toolchain", "rust-toolchain.toml"):
        path = root / relative
        if path.exists():
            check(path.resolve(strict=True) == path, f"Unsafe source configuration: {relative}")
            yield from walk(path)


def capture(root):
    return [
        {"path": str(path.relative_to(root)), "sha256": file_digest(path),
         "size": path.stat().st_size, "mode": stat.S_IMODE(path.stat().st_mode)}
        for path in sorted(source_paths(root))
    ]


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def git_context(root):
    try:
        found = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=root,
                                        stderr=subprocess.DEVNULL, text=True).strip()
        if Path(found).resolve() != root:
            return {"commit": None, "sourceDirty": None}
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
        state = subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=normal", "--",
                                         *SOURCE_ROOTS, ".cargo", "rust-toolchain", "rust-toolchain.toml"],
                                        cwd=root, text=True)
        return {"commit": commit, "sourceDirty": bool(state)}
    except (FileNotFoundError, subprocess.CalledProcessError):
        return {"commit": None, "sourceDirty": None}


def snapshot_source(root, frozen, archive):
    """Copy and archive the actual files that Cargo will compile.

    Cargo runs against the frozen directory rather than the live checkout.
    The same source manifest is verified before and after compilation.
    """
    files = capture(root)
    manifest = {"schema": "souldex-enterprise-source-v1", "git": git_context(root),
                "sourceTreeSHA256": digest(canonical(files)), "files": files}
    frozen.mkdir(mode=0o700)
    for item in files:
        original = root / item["path"]
        data = original.read_bytes()
        check(len(data) == item["size"] and digest(data) == item["sha256"],
              f"Source changed during capture: {item['path']}")
        dst = frozen / item["path"]
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        dst.chmod(item["mode"])
    verify_source(frozen, manifest)
    check(capture(root) == files, "Live source changed during capture")
    manifest_bytes = json.dumps(manifest, indent=2, ensure_ascii=False).encode() + b"\n"
    (frozen / "source-manifest.json").write_bytes(manifest_bytes)
    with archive.open("xb") as raw:
        with gzip.GzipFile(fileobj=raw, filename="", mode="wb", mtime=0) as gz:
            with tarfile.open(fileobj=gz, mode="w", format=tarfile.PAX_FORMAT) as tar:
                for item in files:
                    data = (frozen / item["path"]).read_bytes()
                    check(digest(data) == item["sha256"], f"Captured source changed: {item['path']}")
                    member = tarfile.TarInfo(item["path"])
                    member.size, member.mode = len(data), item["mode"]
                    tar.addfile(member, io.BytesIO(data))
                member = tarfile.TarInfo("source-manifest.json")
                member.size, member.mode = len(manifest_bytes), 0o600
                tar.addfile(member, io.BytesIO(manifest_bytes))
    verify_archive(archive, manifest)
    return manifest


def verify_source(root, manifest):
    check(digest(canonical(manifest["files"])) == manifest["sourceTreeSHA256"], "Source tree digest mismatch")
    check(capture(root) == manifest["files"], "Captured Enterprise source changed")


def verify_archive(archive, manifest):
    expected = {item["path"]: item for item in manifest["files"]}
    check(digest(canonical(manifest["files"])) == manifest["sourceTreeSHA256"], "Source tree digest mismatch")
    seen = set()
    with tarfile.open(archive, "r:gz") as tar:
        for member in tar:
            check(member.isfile() and member.name not in seen, "Invalid source archive entry")
            seen.add(member.name)
            stream = tar.extractfile(member)
            check(stream is not None, "Unreadable source archive entry")
            data = stream.read()
            if member.name == "source-manifest.json":
                check(json.loads(data) == manifest, "Source archive manifest mismatch")
            else:
                item = expected.get(member.name)
                check(item is not None and len(data) == item["size"] and member.mode == item["mode"]
                      and digest(data) == item["sha256"], f"Source archive mismatch: {member.name}")
    check(seen == set(expected) | {"source-manifest.json"}, "Incomplete source archive")


def version(binary):
    value = subprocess.check_output([binary, "--version"], text=True).strip()
    check(re.fullmatch(r"\d+\.\d+\.\d+", value), "Invalid Enterprise executable version")
    return value


def codesign_verify(binary):
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", binary], check=True)


def private_dir(directory):
    directory.mkdir(mode=0o700, exist_ok=True)
    check(directory.is_dir() and not directory.is_symlink() and not stat.S_IMODE(directory.stat().st_mode) & 0o077,
          "Private Enterprise release directory required")


def build_inputs(frozen, env):
    def tool(*args):
        return subprocess.check_output(args, cwd=frozen, env=env, text=True).strip()
    tracked_environment = ("RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "RUSTC", "RUSTC_WRAPPER",
                           "RUSTUP_TOOLCHAIN", "MACOSX_DEPLOYMENT_TARGET", "SDKROOT",
                           "CARGO_PROFILE_DEV_OPT_LEVEL", "CARGO_PROFILE_DEV_OVERFLOW_CHECKS")
    external = {}
    home = Path(env.get("CARGO_HOME", Path.home() / ".cargo"))
    # Build configuration outside the captured project can influence Cargo.
    # Record digests only; never archive account or registry credentials.
    directories = [parent / ".cargo" for parent in (frozen, *frozen.parents)] + [home]
    for directory in directories:
        for name in ("config", "config.toml"):
            cfg = directory / name
            if cfg.is_file() and not cfg.is_relative_to(frozen):
                external[str(cfg)] = file_digest(cfg)
    return {"command": BUILD, "environment": BUILD_ENV,
            "additionalBuildEnvironment": {k: env[k] for k in tracked_environment if k in env},
            "rustc": tool("rustc", "-Vv"), "cargo": tool("cargo", "-Vv"),
            "architecture": platform.machine(),
            "macOSSDK": tool("/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"),
            "externalCargoConfigSHA256": external,
            "cargoLockSHA256": file_digest(frozen / "Cargo.lock"),
            "targetCache": "isolated private target seeded by a copy-on-write clone when available",
            "offlineDependencies": "Cargo.lock and local Cargo cache"}



def isolated_target(cache, destination):
    """Use independent copy-on-write filesystem entries, never hard links or
    a shared mutable build-output path. A clone failure does not copy the
    potentially multi-gigabyte directory or consume the disk reserve."""
    if not cache.exists():
        destination.mkdir(mode=0o700)
        return "empty"
    check(cache.is_dir() and cache.resolve(strict=True) == cache, "Invalid Cargo target cache")
    libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    clone = libc.clonefile
    clone.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]
    clone.restype = ctypes.c_int
    if clone(os.fsencode(cache), os.fsencode(destination), 0) != 0:
        raise OSError(ctypes.get_errno(), "Cannot isolate the existing Cargo cache by copy-on-write clone")
    check(shutil.disk_usage(ROOT).free >= RESERVE, "Keep 20 GiB free after cloning the Cargo cache")
    stale = destination / "debug/souldex-enterprise"
    if stale.exists():
        check(stale.is_file() and stale.resolve(strict=True) == stale, "Unsafe cloned executable")
        stale.unlink()
    return "copy-on-write-clone"


def compile_enterprise(frozen, env, target):
    artifact = None
    with subprocess.Popen(BUILD, cwd=frozen, env=env, stdout=subprocess.PIPE, text=True) as proc:
        for line in proc.stdout:
            event = json.loads(line)
            if event.get("reason") == "compiler-message":
                message = event["message"].get("rendered")
                if message:
                    sys.stderr.write(message)
            if (event.get("reason") == "compiler-artifact" and
                event.get("target", {}).get("name") == "souldex-enterprise" and event.get("executable")):
                built = target / "debug/souldex-enterprise"
                check(Path(event["executable"]).resolve() == built.resolve(), "Unexpected Enterprise executable path")
                check(Path(event["manifest_path"]).resolve() == frozen / "crates/enterprise/Cargo.toml",
                      "Enterprise artifact was not compiled from the captured manifest")
                check(event["fresh"] is False, "Enterprise package must be compiled from the captured source")
                artifact = {"manifest": "crates/enterprise/Cargo.toml", "target": event["target"]["name"],
                            "profile": event["profile"], "fresh": event["fresh"],
                            "executable": "target/debug/souldex-enterprise"}
        check(proc.wait() == 0, "Enterprise cargo build failed")
    check(artifact is not None, "Cargo did not report the captured Enterprise artifact")
    return artifact


def main():
    os.umask(0o077)
    check(platform.system() == "Darwin", "Enterprise packaging requires macOS")
    check(not (ROOT / "crates/enterprise/edition").exists(),
          "This is the development repository. Export the edition with tools/enterprise_release.py and package that folder")
    check(shutil.disk_usage(ROOT).free >= BUILD_RESERVE, "Free at least 22 GiB before packaging the enterprise service")
    private = ROOT / ".private"
    releases = private / "enterprise-releases"
    for directory in (private, releases):
        private_dir(directory)
    current = private / "enterprise-current"
    previous = None
    if current.is_symlink():
        previous = current.resolve(strict=True)
        check(previous.is_relative_to(releases), "Unexpected enterprise release link")
    else:
        check(not current.exists(), "Existing local enterprise service left in place")

    with tempfile.TemporaryDirectory(prefix=".enterprise-source-", dir=private) as area:
        temp = Path(area).resolve()
        frozen = temp / "source"
        archive = temp / "source.tar.gz"
        manifest = snapshot_source(ROOT, frozen, archive)
        target = temp / "target"
        cache_seed = isolated_target(ROOT / "target", target)
        env = {**os.environ, **BUILD_ENV, "CARGO_TARGET_DIR": str(target)}
        check(not env.get("CARGO_BUILD_TARGET"), "Package Enterprise for the native host target")
        inputs = build_inputs(frozen, env)
        artifact = compile_enterprise(frozen, env, target)
        verify_source(frozen, manifest)
        verify_archive(archive, manifest)
        check(build_inputs(frozen, env) == inputs, "Enterprise build inputs changed during compilation")
        built = target / "debug/souldex-enterprise"
        installed_version = version(built)
        dest = releases / f"{installed_version}-{time.time_ns()}"
        dest.mkdir(mode=0o700)
        binary = dest / built.name
        shutil.copy2(built, binary)
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", binary], check=True)
        codesign_verify(binary)
        check(version(binary) == installed_version, "Installed executable version mismatch")
        shutil.copy2(archive, dest / "source.tar.gz")
        shutil.copy2(frozen / "source-manifest.json", dest / "source-manifest.json")
        verify_archive(dest / "source.tar.gz", manifest)
        record = {"version": installed_version, "sha256": file_digest(binary),
                  "source": {"archive": "source.tar.gz", "archiveSHA256": file_digest(dest / "source.tar.gz"),
                             "manifest": "source-manifest.json",
                             "manifestSHA256": file_digest(dest / "source-manifest.json"),
                             "treeSHA256": manifest["sourceTreeSHA256"], "git": manifest["git"]},
                  "build": {**inputs, "cacheSeed": cache_seed, "artifact": artifact}}
        (dest / "manifest.json").write_text(json.dumps(record, indent=2) + "\n")
        if previous:
            (dest / "previous.txt").write_text(str(previous.relative_to(private)) + "\n")
        check(shutil.disk_usage(ROOT).free >= RESERVE, "Keep 20 GiB free after staging")
        link = dest / "prepared-link"
        link.symlink_to(dest.relative_to(private))
        os.replace(link, current)
        try:
            check(current.resolve(strict=True) == dest, "Enterprise release link mismatch")
            codesign_verify(current / binary.name)
            check(file_digest(current / binary.name) == record["sha256"] and
                  file_digest(current / "source.tar.gz") == record["source"]["archiveSHA256"] and
                  file_digest(current / "source-manifest.json") == record["source"]["manifestSHA256"],
                  "Installed Enterprise release verification failed")
        except BaseException:
            if previous:
                link.symlink_to(previous.relative_to(private))
                os.replace(link, current)
            elif current.is_symlink() and current.resolve(strict=True) == dest:
                current.unlink()
            raise
        print(current / binary.name)


if __name__ == "__main__":
    main()
