"""Verify the private build, and launch with no host environment or credentials."""
import hashlib
import json
import os
from pathlib import Path
import sys

INPUTS = (
    "VM.swift",
    "assets.json",
    "build",
    "fetch.py",
    "identity",
    "init.go",
    "pack.py",
    "run",
    "seal.py",
    "vz.entitlements",
    ".local/vmlinux",
    ".local/boot.cpio",
    ".local/vm",
)
MANIFEST = Path(".local/identity.json")


def digest(name):
    path = Path(name)
    if not path.is_file() or path.is_symlink():
        raise ValueError("invalid artifact")
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def main(action):
    if Path(".local").is_symlink() or MANIFEST.is_symlink():
        raise ValueError("untrusted location")
    raw = (
        json.dumps(
            {name: digest(name) for name in INPUTS}, sort_keys=True, indent=2
        ).encode()
        + b"\n"
    )
    build_id = hashlib.sha256(raw).hexdigest()
    if action == "build":
        MANIFEST.write_bytes(raw)
    if raw != MANIFEST.read_bytes():
        raise ValueError("modified guest")
    if action == "run":
        pin = os.getenv("SDX_GUEST_DIGEST")
        if pin is not None and pin != build_id:
            raise ValueError("unexpected guest version")
        os.execve(".local/vm", ["vm"], {"PATH": "/usr/bin:/bin", "LANG": "C"})
    elif action in ("identity", "build"):
        print(build_id)
    else:
        raise ValueError("invalid command")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except (OSError, ValueError) as err:
        print(
            json.dumps({"error": "guest not qualified: " + str(err)}), file=sys.stderr
        )
        sys.exit(2)
