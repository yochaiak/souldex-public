#!/usr/bin/env python3
"""Rebuild the source-only Mac kit using a pinned public archive and reviewed edits."""

import argparse
import hashlib
import io
from pathlib import Path, PurePosixPath
import stat
from urllib.request import urlopen
import zipfile


VERSION = "0.73.0"
BASE_NAME = f"SOULDEX-Desktop-{VERSION}-macos-source"
BASE_SHA = "3da935e6fe2afc6d9c58b150f6a11f065902702fa8bda63ad0c32b399e40d79a"
BASE_URL = ("https://github.com/yochaiak/souldex-public/releases/download/"
            f"desktop-v{VERSION}/{BASE_NAME}.zip")
CANDIDATE = BASE_NAME + "-setup.1"
OVERLAY = Path(__file__).resolve().parent / "overlay"


def sha(content):
    return hashlib.sha256(content).hexdigest()


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def load_base(path):
    if path is None:
        with urlopen(BASE_URL, timeout=60) as response:
            raw = response.read()
    else:
        raw = path.read_bytes()
    require(sha(raw) == BASE_SHA, "Original Mac source kit does not match the published SHA-256")
    files = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for entry in archive.infolist():
            name = PurePosixPath(entry.filename)
            mode = entry.external_attr >> 16
            require(not entry.is_dir() and stat.S_ISREG(mode) and not name.is_absolute()
                    and name.parts[0] == BASE_NAME and ".." not in name.parts and "\\" not in entry.filename
                    and len(name.parts) > 1, f"Unexpected source archive member {entry.filename}")
            relative = str(PurePosixPath(*name.parts[1:]))
            require(relative not in files, f"Duplicate kit entry {relative}")
            files[relative] = (archive.read(entry), mode & 0o777)
    recorded, _ = files.pop("SHA256SUMS")
    require(recorded == manifest(files), "Original kit manifest differs")
    return files


def manifest(files):
    return "".join(f"{sha(body)}  {name}\n" for name, (body, _) in sorted(files.items())).encode()


def replace_once(text, before, after):
    require(text.count(before) == 1, "The expected launcher source changed")
    return text.replace(before, after, 1)


def apply_edits(files):
    for p in sorted(OVERLAY.rglob("*")):
        if p.is_file():
            name = p.relative_to(OVERLAY).as_posix()
            files[name] = (p.read_bytes(), 0o755 if name == "SOULDEX.command" else 0o644)
    assemble = files["tools/assemble.py"][0].decode()
    assemble = replace_once(assemble, "import re\n", "import re\nimport runpy\n")
    assemble = replace_once(assemble, "def build(root, prepare=True):", "def build(root, prepare=True, *, online=False):")
    assemble = replace_once(assemble, "    if prepare:\n        run('npm','ci','--offline'",
        "    if online:\n        setup = runpy.run_path(str(KIT/'tools/first_setup.py'))\n"
        "        setup['prepare_dependencies'](root, env, run)\n"
        "    elif prepare:\n        run('npm','ci','--offline'")
    assemble = replace_once(assemble,
        '"""SOULDEX Desktop 0.73.0 local assembly adapter. No redistribution, signing identity or registry access."""',
        '"""SOULDEX Desktop 0.73.0 local assembly adapter with optional dependency preparation."""')
    files["tools/assemble.py"] = (assemble.encode(), files["tools/assemble.py"][1])

    desktop = files["tools/desktop.py"][0].decode()
    desktop = replace_once(desktop, "'example','install','open'", "'example','ready','setup','install','open'")
    desktop = replace_once(desktop, "    if args.action in ('sample','check','models-check'):",
        "    if args.action in ('ready','setup'):\n"
        "        first = runpy.run_path(str(HERE/'first_setup.py'))\n"
        "        first['describe'](Path.home())\n"
        "        if args.action == 'ready':\n"
        "            with tempfile.TemporaryDirectory() as temp:\n"
        "                SOURCE['unpack'](Path(temp).resolve())\n"
        "            print('Verified the bundled source archive. Use setup to prepare build dependencies and install.')\n"
        "            return\n"
        "    if args.action in ('sample','check','models-check'):")
    desktop = replace_once(desktop, "if args.action=='install':", "if args.action in ('install','setup'):")
    desktop = replace_once(desktop, "setup.deploy(SOURCE['build'](src))",
                           "setup.deploy(SOURCE['build'](src, online=args.action=='setup'))")
    files["tools/desktop.py"] = (desktop.encode(), files["tools/desktop.py"][1])


def write(files, output):
    output.mkdir(parents=True, exist_ok=True)
    package = output / f"{CANDIDATE}.zip"
    sums = output / f"{CANDIDATE}-SHA256SUMS.txt"
    require(not package.exists() and not sums.exists(), "Output files already exist")
    files["SHA256SUMS"] = (manifest(files), 0o644)
    with zipfile.ZipFile(package, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, (content, mode) in sorted(files.items()):
            info = zipfile.ZipInfo(f"{CANDIDATE}/{name}", (2026, 12, 22, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | mode) << 16
            archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with sums.open("x") as stream:
        stream.write(f"{sha(package.read_bytes())}  {package.name}\n")
    print(package)
    print(sums)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--base", type=Path, help="Use a local copy of the pinned public archive")
    args = parser.parse_args()
    files = load_base(args.base)
    apply_edits(files)
    write(files, args.output.resolve())


if __name__ == "__main__":
    main()
