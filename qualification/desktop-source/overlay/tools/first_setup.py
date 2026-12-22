"""Check and prepare the verified source tree before the existing offline build."""

from pathlib import Path
import os
import shutil
import subprocess
import sys


def readiness(root):
    problems = []
    if sys.platform != "darwin" or os.uname().machine != "arm64":
        problems.append("Use an Apple silicon Mac.")
    for name in ("cargo", "rustc", "node", "npm", "uv", "codesign", "xcrun", "clang", "swift", "openssl"):
        if not shutil.which(name):
            problems.append(f"Missing {name}. See MAC.md for the supported toolchain.")
    for suffix in ("python3.11", "python3.14", "python3"):
        path = Path("/opt/homebrew/bin") / suffix
        if not path.is_file() or not os.access(path, os.X_OK):
            problems.append(f"Missing {path}. Install the corresponding Homebrew Python.")
    sdk = None
    if sys.platform == "darwin" and shutil.which("xcrun"):
        found = subprocess.run(["/usr/bin/xcrun", "--sdk", "macosx", "--show-sdk-version"],
                               capture_output=True, text=True, check=False)
        sdk = found.stdout.strip()
        major = sdk.split(".", 1)[0]
        if found.returncode or not major.isdecimal() or int(major) < 26:
            problems.append("Install Apple developer tools with the macOS 26 SDK or newer.")
    GiB = 1024**3
    available = shutil.disk_usage(root).free
    if available < 24 * GiB:
        problems.append(f"Free at least 24 GiB before building. Available now: {available / GiB:.1f} GiB.")
    return problems, sdk


def describe(root):
    problems, sdk = readiness(root)
    if problems:
        raise ValueError("Mac setup is incomplete.\n  - " + "\n  - ".join(problems))
    print(f"Tool paths, macOS {sdk} SDK and build space are ready.", flush=True)


def prepare_dependencies(root, offline_env, run):
    """Use the same pinned inputs as the documented manual preparation."""
    describe(root)
    online = dict(offline_env, CARGO_NET_OFFLINE="false", UV_OFFLINE="0",
                  npm_config_offline="false", UV_PYTHON_DOWNLOADS="never")
    print("Preparing locked Rust dependencies, npm packages and local runtime wheels.", flush=True)
    for name in ("Cargo.toml", "crates/workbench/Cargo.toml", "apps/desktop/src-tauri/Cargo.toml"):
        run("cargo", "fetch", "--locked", "--target", "aarch64-apple-darwin",
            "--manifest-path", name, cwd=root, env=online)
    run("npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund", cwd=root / "apps/desktop", env=online)
    for action in ("prepare-data", "prepare-office"):
        run("tools/" + action, cwd=root, env=online)
    print("Dependencies ready. Building and checking the local app offline.", flush=True)
