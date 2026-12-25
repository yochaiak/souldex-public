"""One-shot native model inventory and opt-in local imports. No network client."""
from contextlib import contextmanager
import hashlib
import ctypes
import http.client
import json
import os
from pathlib import Path
import re
import resource
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
from typing import NamedTuple
import wave

MIB = 1 << 20
RESERVE = 20 << 30
# SHA-256 from https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin
VOICE_SHA = "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b"
VOICE = "ggml-small.bin"
# The corresponding Git LFS pointer pins both digest and length.
VOICE_BYTES = 487601967
GRANT = "whisper-location.json"
EXTERNAL_FOLDER = "SOULDEX Whisper"


class ChatPack(NamedTuple):
    """One chat model that people can download. The page names an entry and never supplies a value."""
    name: str
    title: str
    sha: str        # digest of the manifest, which pins every file
    bytes: int      # manifest, config and all referenced layers
    folder: str     # private folder of an unfinished download
    source: str     # address of this library on the fixed registry
    manifest: Path  # below the models folder
    memory: int     # bytes held while it works, measured
    seconds: int    # for a letter, measured on a Mac with an M4 Pro and 24 GB


# Small pack first. The native table in download.rs holds the same entries.
# A new digest needs a new download folder too: the old one keeps the record of the old digest.
CHAT_PACKS = {pack.name: pack for pack in (
    ChatPack("qwen3:4b-instruct", "Qwen3 4B",
             "0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0", 2497294662,
             ".qwen3-4b-instruct-download", "https://registry.ollama.ai/v2/library/qwen3/",
             Path("manifests/registry.ollama.ai/library/qwen3/4b-instruct"), 3_900_000_000, 7),
    ChatPack("gemma4:12b", "Gemma 4 12B",
             "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b", 8021620240,
             ".gemma4-12b-download", "https://registry.ollama.ai/v2/library/gemma4/",
             Path("manifests/registry.ollama.ai/library/gemma4/12b"), 9_000_000_000, 30),
)}
# Every pack that can be imported from a local folder.
PACK_BYTES = {**{pack.name: pack.bytes for pack in CHAT_PACKS.values()}, "qwen3:14b": 9276199424}
IMAGE_NAME = "x/flux2-klein:4b"
# Registry metadata, 2026-12-18. The exact manifest pins every tensor,
# tokenizer, configuration and Apache 2.0 license in this local pack.
IMAGE_SHA = "50a0c0ab15ac55078483105dc0aa5d0e3ba6a5103309f511adb85f3e3ab186e3"
IMAGE_BYTES = 5727122081
IMAGE_LAYERS = 1540
IMAGE_MANIFEST = Path("manifests/registry.ollama.ai/x/flux2-klein/4b")
IMAGE_RAM = 24 << 30
IMAGE_RECEIPT = "generation-receipt.json"
IMAGE_PROTOCOL = "mlx-0.30.10-png512-v1"
IMAGE_STAGED_PROTOCOL = "mlx-0.30.10-sequential-v1-png512-v1"
IMAGE_STAGED_RECEIPT = "generation-receipt-sequential-v1.json"
IMAGE_STREAM_PROTOCOL = "mlx-0.30.10-sequential-v2-png512-v1"
IMAGE_STREAM_RECEIPT = "generation-receipt-sequential-v2.json"
IMAGE_GATHER_PROTOCOL = "mlx-0.30.10-sequential-v3-png512-v1"
IMAGE_GATHER_RECEIPT = "generation-receipt-sequential-v3.json"
IMAGE_VAE_PROTOCOL = "mlx-0.30.10-sequential-v4-png512-v1"
IMAGE_VAE_RECEIPT = "generation-receipt-sequential-v4.json"
IMAGE_STAGES = {
    IMAGE_STAGED_PROTOCOL: (IMAGE_STAGED_RECEIPT, "sequential"),
    IMAGE_STREAM_PROTOCOL: (IMAGE_STREAM_RECEIPT, "streaming"),
    IMAGE_GATHER_PROTOCOL: (IMAGE_GATHER_RECEIPT, "streaming"),
    IMAGE_VAE_PROTOCOL: (IMAGE_VAE_RECEIPT, "streaming"),
}
IMAGE_RUNTIME = {
    "/opt/homebrew/Cellar/ollama/0.30.10/libexec/lib/ollama/mlx_metal_v3/libmlxc.dylib":
        ("/opt/homebrew/Cellar/mlx-c/0.6.0_2/lib/libmlxc.dylib", "c708807c8ad679d797f4db53f4da93e1ff471369fab322f69958572198458102"),
    "/opt/homebrew/opt/mlx/lib/libmlx.dylib":
        ("/opt/homebrew/Cellar/mlx/0.31.2/lib/libmlx.dylib", "12689b6551497e3e3a2e3c1425e350e1b678a48d58e30acc06d7fadc0ead25fb"),
    "/opt/homebrew/opt/mlx/lib/libjaccl.dylib":
        ("/opt/homebrew/Cellar/mlx/0.31.2/lib/libjaccl.dylib", "8c999fd5c1424ea8bbe795ba66895d54aa9c49effec32b581f6674e1cd87d763"),
    "/opt/homebrew/opt/mlx/lib/mlx.metallib":
        ("/opt/homebrew/Cellar/mlx/0.31.2/lib/mlx.metallib", "8c8bfcece8c0610745b68879771e5aa1b92b29fa5e17172e5508e4f5153d8d15"),
}
NO_LINKS = getattr(os, "O_NOFOLLOW_ANY", os.O_NOFOLLOW)


class Problem(Exception):
    def __init__(self, issue, stage=None, phase=None):
        super().__init__(issue)
        self.stage = stage
        self.phase = phase


def check(ok, issue="integrity"):
    if not ok:
        raise Problem(issue)


def capacity(path, size):
    check(shutil.disk_usage(path).free >= RESERVE + size + 2*MIB, "disk")


def selected_metadata(path):
    # A local file URL may still be a cloud placeholder. On macOS inspect
    # metadata without requesting data, then pin the same ordinary file.
    if hasattr(os, "O_EVTONLY"):
        fd = os.open(path, os.O_EVTONLY | os.O_NONBLOCK | NO_LINKS)
        try:
            expected = os.fstat(fd)
        finally:
            os.close(fd)
    else:
        expected = path.lstat()
    check(stat.S_ISREG(expected.st_mode) and not dataless(expected)
          and path.resolve(strict=True) == path)
    return expected


def safe_file(path):
    expected = selected_metadata(path)
    stream = os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | NO_LINKS), "rb")
    if not os.path.samestat(expected, os.fstat(stream.fileno())):
        stream.close()
        raise Problem("integrity")
    return stream


def dataless(meta):
    return bool(getattr(meta, "st_flags", 0) & getattr(stat, "SF_DATALESS", 0))


def hash_checked(path, expected="", size=None, out=None):
    with safe_file(path) as src:
        before = os.fstat(src.fileno())
        check(stat.S_ISREG(before.st_mode) and (size is None or before.st_size == size))
        sha = hashlib.sha256()
        while chunk := src.read(2*MIB):
            sha.update(chunk)
            if out is not None:
                capacity(out.fileno(), len(chunk))
                out.write(chunk)
        after = os.fstat(src.fileno())
        check((before.st_size, before.st_ctime_ns) == (after.st_size, after.st_ctime_ns)
              and os.path.samestat(after, path.lstat()))
    digest = sha.hexdigest()
    check(not expected or digest == expected)
    return digest


class VolumeInfo(ctypes.Structure):
    # Darwin struct statfs. Only the name of the file system is used.
    _fields_ = [("sizes", ctypes.c_uint8 * 72), ("kind", ctypes.c_char * 16), ("rest", ctypes.c_uint8 * 2080)]


def shares_blocks(folder, other):
    """Whether a checked file can appear in the other folder without a second copy on the disk."""
    try:
        if sys.platform != "darwin" or folder.stat().st_dev != other.stat().st_dev:
            return False
        info = VolumeInfo()
        return ctypes.CDLL(None).statfs(os.fsencode(folder), ctypes.byref(info)) == 0 and info.kind == b"apfs"
    except (OSError, AttributeError):
        return False


def clone(src, folder, name):
    # An APFS clone is a file of its own. It shares unchanged blocks with its
    # source, and a later change of one never reaches the other.
    with safe_file(src) as stream:
        try:
            return ctypes.CDLL(None).fclonefileat(stream.fileno(), folder, os.fsencode(name), 0) == 0
        except AttributeError:
            return False


def publish(src, target, digest, size, *, parent=None, share=False):
    """Verify while copying. Existing content is only ever read and checked."""
    if os.path.lexists(target):
        hash_checked(target, digest, size)
        return 0
    fd = os.open(target.parent, os.O_RDONLY | os.O_DIRECTORY | NO_LINKS)
    part = ".souldex-" + secrets.token_hex(16)
    try:
        check(parent is None or os.path.samestat(os.fstat(fd), parent), "external")
        shared = share and clone(src, fd, part)
        if not shared:
            capacity(target.parent, size)
            file = os.open(part, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd)
        try:
            if shared:
                # Read back the file that will be published, not its source.
                private(target.parent/part)
                hash_checked(target.parent/part, digest, size)
            else:
                with os.fdopen(file, "wb") as out:
                    hash_checked(src, digest, size, out)
                    out.flush()
                    os.fsync(out.fileno())
            os.link(part, target.name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
            os.fsync(fd)
        finally:
            os.unlink(part, dir_fd=fd)
    finally:
        os.close(fd)
    return size


def directory(path):
    if not os.path.lexists(path):
        directory(path.parent)
        path.mkdir(mode=0o700)
    check(path.resolve(strict=True) == path and path.is_dir())
    return path


def private(path, *, folder=False):
    meta = path.lstat()
    kind = stat.S_ISDIR if folder else stat.S_ISREG
    check(kind(meta.st_mode) and not dataless(meta) and not meta.st_mode & 0o077 and meta.st_uid == os.getuid()
          and (folder or meta.st_nlink == 1) and path.resolve(strict=True) == path, "storage")
    return meta


def volume_info(root):
    # Use only macOS system binaries. A network mount, disk image or internal
    # partition must not become persistent model storage.
    opts = dict(check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5)
    raw = subprocess.run(["/usr/sbin/diskutil", "info", "-plist", root],
                         stdin=subprocess.DEVNULL, **opts).stdout
    return json.loads(subprocess.run(["/usr/bin/plutil", "-convert", "json", "-o", "-", "-"],
                                     input=raw, **opts).stdout)


def external_volume(path):
    # Require a real subdirectory, never a volume root or a hidden location.
    parts = path.parts
    check(len(parts) >= 4 and parts[:2] == ("/", "Volumes") and
          all(not p.startswith(".") and p.isprintable() for p in parts[2:]), "external")
    root = Path(*parts[:3])
    try:
        info = volume_info(root)
    except (OSError, subprocess.SubprocessError, ValueError):
        raise Problem("external") from None
    volume = info.get("VolumeUUID")
    check(info.get("Internal") is False and info.get("MountPoint") == str(root)
          and info.get("FilesystemType") in ("apfs", "hfs")
          and info.get("GlobalPermissionsEnabled") is True
          and info.get("BusProtocol") in ("USB", "Thunderbolt", "PCI-Express", "SD")
          and isinstance(volume, str) and re.fullmatch(r"[0-9a-fA-F-]{36}", volume)
          and root.is_mount() and path.resolve(strict=True) == path and path.is_dir()
          and path.stat().st_dev == root.stat().st_dev, "external")
    return volume


def read_grant(folder):
    private(folder, folder=True)
    record = folder/GRANT
    meta = private(record)
    check(meta.st_size <= 8192, "storage")
    with safe_file(record) as src:
        check(os.path.samestat(os.fstat(src.fileno()), meta), "storage")
        data = json.loads(src.read(8193))
    check(isinstance(data, dict) and set(data) == {"path", "volume", "inode"}
          and isinstance(data["path"], str) and isinstance(data["volume"], str)
          and type(data["inode"]) is int
          and Path(data["path"]).name == EXTERNAL_FOLDER, "storage")
    return data


def external_model(data):
    dest = Path(data["path"])
    check(external_volume(dest.parent) == data["volume"], "external")
    meta = private(dest, folder=True)
    check(meta.st_ino == data["inode"] and meta.st_dev == dest.parent.stat().st_dev, "external")
    return dest/VOICE


def speech_model(folder):
    private(folder, folder=True)
    model = external_model(read_grant(folder)) if os.path.lexists(folder/GRANT) else folder/VOICE
    check(private(model).st_size == VOICE_BYTES)
    return model


def switch_external(folder, selected):
    # Copy and switch. The original is never deleted, including on disconnect.
    check(not os.path.lexists(folder/GRANT), "exists")
    source = speech_model(folder)
    hash_checked(source, VOICE_SHA, VOICE_BYTES)
    volume = external_volume(selected)
    identity = selected.stat()
    capacity(folder, 8192)
    dest = selected/EXTERNAL_FOLDER
    capacity(selected, 0 if os.path.lexists(dest) else VOICE_BYTES)
    fd = os.open(selected, os.O_RDONLY | os.O_DIRECTORY | NO_LINKS)
    try:
        check(os.path.samestat(identity, os.fstat(fd)), "external")
        try:
            os.mkdir(dest.name, 0o700, dir_fd=fd)
        except FileExistsError:
            pass  # A previous, intact private copy can be reused.
        stamp = os.stat(dest.name, dir_fd=fd, follow_symlinks=False)
    finally:
        os.close(fd)
    check(os.path.samestat(stamp, private(dest, folder=True)) and stamp.st_dev == identity.st_dev, "external")
    target = dest/VOICE
    if not os.path.lexists(target):
        publish(source, target, VOICE_SHA, VOICE_BYTES, parent=stamp)
    data = dict(path=str(dest), volume=volume, inode=stamp.st_ino)
    check(external_model(data) == target and private(target).st_size == VOICE_BYTES, "external")
    hash_checked(target, VOICE_SHA, VOICE_BYTES)
    # A private, exclusive grant is published only after read-back verification.
    # It never crosses the renderer boundary. Never replace an existing grant.
    private(folder, folder=True)
    with tempfile.NamedTemporaryFile(dir=folder) as temp:
        raw = json.dumps(data).encode()
        check(len(raw) <= 8192, "storage")
        temp.write(raw)
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, folder/GRANT, follow_symlinks=False)
    return dict(external=True)


def switch_internal(folder):
    # Switching back is possible even with the drive unplugged.
    read_grant(folder)
    private(folder/VOICE)
    hash_checked(folder/VOICE, VOICE_SHA, VOICE_BYTES)
    (folder/GRANT).unlink()
    return dict(external=False)


@contextmanager
def library(adapter, source):
    # The adapter module lives only in this single-use process.
    original = adapter.STORE
    try:
        adapter.STORE = source
        yield
    finally:
        adapter.STORE = original


def chat_pack(adapter, name, source=None, share=False):
    """Only independently pinned manifests can be imported."""
    destination = adapter.STORE
    install = source is not None
    if install:
        check(name in adapter.PINS, "not_approved")
    else:
        source = destination
    with library(adapter, source):
        # For imports verify the pin and inspect placeholders before the
        # adapter's GGUF header check can request any actual weight data.
        if install:
            expected = adapter.PINS[name]
        else:
            model = adapter.local_model(name)
            check(model and model.size > 0)
            expected = adapter.list_entry(name)[2]
        relative = Path("manifests/registry.ollama.ai") / (
            name if "/" in name else "library/" + name).replace(":", "/")
        manifest = source / relative
        with safe_file(manifest) as handle:
            raw = handle.read(65537)
        check(len(raw) <= 65536 and hashlib.sha256(raw).hexdigest() == expected)
        doc = json.loads(raw)
        files = [(Path("blobs")/item["digest"].replace(":", "-"), item["digest"][7:], item["size"])
                 for item in [doc["config"], *doc["layers"]]]
        if install:
            for rel, _, size in files:
                try:
                    check(selected_metadata(source/rel).st_size == size)
                except OSError:
                    raise Problem("integrity") from None
            model = adapter.local_model(name)
            check(model and model.digest == expected and model.size > 0)
            if name in PACK_BYTES:
                check(model.size == PACK_BYTES[name])
        # Manifests become discoverable only after all their blobs are ready.
        files.append((relative, expected, len(raw)))
    total = 0
    if install:
        check(not os.path.lexists(destination/relative), "exists")
        capacity(adapter.HOME, 0 if share else
                 sum(size for rel, _, size in files if not os.path.lexists(destination/rel)))
        # Catch damaged or incomplete packs before creating any files.
        for rel, sha, size in files:
            hash_checked(source/rel, sha, size)
            if os.path.lexists(destination/rel):
                hash_checked(destination/rel, sha, size)
    for rel, sha, size in files:
        if install:
            directory((destination/rel).parent)
            total += publish(source/rel, destination/rel, sha, size, share=share)
        else:
            hash_checked(source/rel, sha, size)
    current = adapter.local_model(name)
    check(current and current.digest == model.digest and (install or current == model))
    return dict(bytes=total, sha256=model.digest)


def whisper_cli():
    # No renderer path, PATH lookup, shell command, or downloaded executable.
    for prefix in (Path("/opt/homebrew"), Path("/usr/local")):
        try:
            path = (prefix/"bin/whisper-cli").resolve(strict=True)
            rel = path.relative_to(prefix/"Cellar")
            if (len(rel.parts) != 4 or rel.parts[0] not in ("whisper-cpp", "whisper.cpp")
                    or not re.fullmatch(r"[0-9][A-Za-z0-9._-]*", rel.parts[1])
                    or rel.parts[2:] != ("bin", "whisper-cli")):
                continue
            info = path.stat()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid not in (0, os.getuid())
                    or info.st_mode & 0o022 or not os.access(path, os.X_OK) or info.st_size > 100*MIB):
                continue
            signed = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", path],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, timeout=10)
            if signed.returncode == 0:
                return path, hash_checked(path)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, Problem):
            continue
    return None, None


def whisper_backends(cli):
    # Recent Homebrew builds discover signed CPU/BLAS plugins from ggml's
    # libexec directory. Grant only those exact immutable paths to the
    # offline speech sandbox. Older static CPU builds have no such directory.
    prefix = cli.parents[4]
    selected = prefix/"opt/ggml"
    if not os.path.lexists(selected):
        return None, []
    root = selected.resolve(strict=True)
    relative = root.relative_to(prefix/"Cellar")
    check(len(relative.parts) == 2 and relative.parts[0] == "ggml" and
          re.fullmatch(r"[0-9][A-Za-z0-9._-]*", relative.parts[1]), "runtime")
    directory = root/"libexec"
    if not os.path.lexists(directory):
        return None, []
    metadata = directory.lstat()
    check(stat.S_ISDIR(metadata.st_mode) and directory.resolve(strict=True) == directory and
          metadata.st_uid in (0, os.getuid()) and not metadata.st_mode & 0o022, "runtime")
    modules = []
    for path in sorted(directory.iterdir()):
        if not re.fullmatch(r"libggml-(?:cpu(?:-[A-Za-z0-9_-]+)?|blas)\.so", path.name):
            continue
        info = path.lstat()
        check(len(modules) < 16 and stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and
              not info.st_mode & 0o022 and 0 < info.st_size <= 64*MIB, "runtime")
        signed = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", path],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=10)
        check(signed.returncode == 0, "runtime")
        modules.append((path, hash_checked(path)))
    check(any(path.name.startswith("libggml-cpu") for path, _ in modules), "runtime")
    return directory, modules


def staged_runtime(staged, verify=False):
    """Read only the native-selected private pack and its compiled manifest pin."""
    check(isinstance(staged, dict) and set(staged) == {"root", "manifestSha256", "protocol"}
          and re.fullmatch(r"[a-f0-9]{64}", staged["manifestSha256"]), "runtime")
    protocol = image_protocol(staged)
    root = Path(staged["root"])
    private(root, folder=True)
    manifest = root/"manifest.json"
    meta = private(manifest)
    check(0 < meta.st_size <= 64*1024, "runtime")
    with safe_file(manifest) as stream:
        raw = stream.read(64*1024+1)
    check(len(raw) == meta.st_size and hashlib.sha256(raw).hexdigest() == staged["manifestSha256"], "runtime")
    spec = json.loads(raw)
    check(spec['protocol'] == protocol and spec['binary'] == 'bin/ollama', "runtime")
    expected = {'manifest.json', 'LICENSES.txt', 'bin/ollama', 'bin/lib/ollama/llama-server',
                'bin/lib/ollama/mlx_metal_v3/libmlxc.dylib'}
    seen = {'manifest.json'}
    stamps = [(staged["manifestSha256"], identity(meta))]
    for entry in spec['files']:
        name = entry['path']
        check(name in expected and name not in seen and type(entry['bytes']) is int and
              entry['bytes'] > 0 and re.fullmatch(r"[a-f0-9]{64}", entry['sha256']) and
              type(entry['executable']) is bool, "runtime")
        seen.add(name)
        path = root/name
        info = private(path)
        check(info.st_size == entry['bytes'] and bool(info.st_mode & stat.S_IXUSR) == entry['executable'], "runtime")
        if verify:
            hash_checked(path, entry['sha256'], entry['bytes'])
        stamps.append((entry['sha256'], identity(info)))
    check(seen == expected, "runtime")
    for path in root.rglob('*'):
        check(not path.is_symlink(), "runtime")
        if path.is_dir():
            private(path, folder=True)
            check(any((root/name).is_relative_to(path) for name in seen), "runtime")
        else:
            check(str(path.relative_to(root)) in seen, "runtime")
    external = {k:v for k,v in IMAGE_RUNTIME.items() if k.startswith('/opt/homebrew/opt/mlx/lib/')}
    paths = set()
    for entry in spec['external']:
        link = entry['path']
        check(link not in paths and (entry['target'],entry['sha256']) == external.get(link), "runtime")
        paths.add(link)
        path = Path(link).resolve(strict=True)
        check(path == Path(entry['target']), "runtime")
        info = selected_metadata(path)
        check(info.st_size == entry['bytes'], "runtime")
        if verify:
            hash_checked(path, entry['sha256'], entry['bytes'])
        stamps.append((entry['sha256'], identity(info)))
    check(paths == set(external), "runtime")
    return root/'bin/ollama', root, stamps


def image_protocol(staged):
    if staged is None:
        return IMAGE_PROTOCOL
    protocol = staged.get("protocol")
    check(protocol in IMAGE_STAGES, "runtime")
    return protocol


def image_receipt(store, staged):
    return store/(IMAGE_STAGES[image_protocol(staged)][0] if staged is not None else IMAGE_RECEIPT)


def image_runtime(adapter, staged=None):
    # Candidate runtime identity only. Metal execution needs a real probe.
    try:
        check(os.uname().machine == "arm64", "runtime")
        if staged is not None:
            staged_runtime(staged, verify=True)
            return True
        # Images need the MLX libraries that Homebrew installs next to its own Ollama.
        # The copy inside the app has none, so this stays with Homebrew's program.
        binary = adapter.HOMEBREW.resolve(strict=True)
        check(binary == Path("/opt/homebrew/Cellar/ollama/0.30.10/libexec/ollama"), "runtime")
        hash_checked(binary, adapter.BINARY)
        for link, (target, digest) in IMAGE_RUNTIME.items():
            path = Path(link).resolve(strict=True)
            check(path == Path(target), "runtime")
            hash_checked(path, digest)
        return True
    except (Problem, adapter.Failure, OSError, RuntimeError, ValueError, KeyError, TypeError):
        return False


def image_pack_files(store, installed=False):
    if installed:
        private(store, folder=True)
    manifest = store/IMAGE_MANIFEST
    with safe_file(manifest) as src:
        raw = src.read(512*1024+1)
    check(len(raw) <= 512*1024 and hashlib.sha256(raw).hexdigest() == IMAGE_SHA)
    doc = json.loads(raw)
    check(doc["schemaVersion"] == 2 and len(doc["layers"]) == IMAGE_LAYERS)
    files = []
    seen = set()
    for item in [doc["config"], *doc["layers"]]:
        digest, size = item["digest"], item["size"]
        check(re.fullmatch(r"sha256:[a-f0-9]{64}", digest) and digest not in seen
              and type(size) is int and size > 0)
        seen.add(digest)
        rel = Path("blobs")/digest.replace(":", "-")
        meta = private(store/rel) if installed else selected_metadata(store/rel)
        check(meta.st_size == size)
        files.append((rel, digest[7:], size))
    if installed:
        private(manifest)
    files.append((IMAGE_MANIFEST, IMAGE_SHA, len(raw)))
    check(sum(size for _, _, size in files) == IMAGE_BYTES)
    return files


def image_import(source, store, scratch):
    check(not os.path.lexists(store), "exists")
    private(store.parent, folder=True)
    private(scratch, folder=True)
    files = image_pack_files(source)
    capacity(store.parent, IMAGE_BYTES)
    stage = directory(scratch/"store")
    for rel, sha, size in files:
        directory((stage/rel).parent)
        publish(source/rel, stage/rel, sha, size)
    image_pack_files(stage, installed=True)
    capacity(store.parent, 0)
    # macOS exclusive rename prevents replacing even an empty existing store.
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(os.fsencode(stage), os.fsencode(store), 4):  # RENAME_EXCL
        raise Problem("exists" if os.path.lexists(store) else "storage")
    return dict(bytes=IMAGE_BYTES, sha256=IMAGE_SHA)


def image_inventory(adapter, store, staged=None):
    try:
        image_pack_files(store, installed=True)
        installed = True
    except (Problem, OSError, ValueError, KeyError, TypeError, RuntimeError):
        installed = False
    runtime = image_runtime(adapter, staged)
    info = dict(name=IMAGE_NAME, sha256=IMAGE_SHA, bytes=IMAGE_BYTES, installed=installed,
                runtime=runtime, ready=installed and runtime and image_ready(adapter, store, staged=staged), minimumRam=IMAGE_RAM)
    if runtime and staged is not None:
        info['plan'] = IMAGE_STAGES[image_protocol(staged)][1]
    return info


def image_device(adapter, store):
    device = adapter.Hardware.current()
    check(device.pressure == 1 and device.memory >= IMAGE_RAM, "pressure")
    capacity(store.parent, 64*MIB)
    return device


def identity(meta):
    return (meta.st_dev, meta.st_ino, meta.st_size, meta.st_ctime_ns, meta.st_mtime_ns)


def image_snapshot(store, files):
    return [identity(private(store/rel)) for rel, _, _ in files]


def image_runtime_snapshot(adapter, staged=None):
    # The successful probe hashes all runtime files. Later inventory only
    # checks the identities of those exact paths, including inode and ctime.
    check(os.uname().machine == "arm64", "runtime")
    if staged is not None:
        return staged_runtime(staged)[2]
    binary = adapter.HOMEBREW.resolve(strict=True)
    check(binary == Path("/opt/homebrew/Cellar/ollama/0.30.10/libexec/ollama"), "runtime")
    stamps = [(adapter.BINARY, identity(selected_metadata(binary)))]
    for link, (target, digest) in IMAGE_RUNTIME.items():
        path = Path(link).resolve(strict=True)
        check(path == Path(target), "runtime")
        stamps.append((digest, identity(selected_metadata(path))))
    return stamps


def image_fingerprint(pack, runtime, protocol=IMAGE_PROTOCOL):
    frame = [protocol, IMAGE_SHA, pack, runtime]
    return hashlib.sha256(json.dumps(frame, separators=(",", ":")).encode()).hexdigest()


def image_ready(adapter, store, fingerprint=None, staged=None):
    try:
        private(store, folder=True)
        path = image_receipt(store, staged)
        meta = private(path)
        check(0 < meta.st_size <= 1024)
        with safe_file(path) as src:
            check(os.path.samestat(os.fstat(src.fileno()), meta))
            raw = src.read(1025)
        check(len(raw) == meta.st_size)
        receipt = json.loads(raw)
        check(set(receipt) == {"protocol", "fingerprint", "sha256"} and receipt["protocol"] == image_protocol(staged)
              and re.fullmatch(r"[a-f0-9]{64}", receipt["sha256"]))
        if fingerprint is None:
            fingerprint = image_fingerprint(image_snapshot(store, image_pack_files(store, installed=True)),
                                            image_runtime_snapshot(adapter, staged), image_protocol(staged))
        return receipt["fingerprint"] == fingerprint
    except (Problem, OSError, ValueError, KeyError, TypeError, RuntimeError):
        return False


def image_status(adapter, store, staged=None):
    # Cheap discovery for a chat prompt. A complete pinned manifest and
    # candidate runtime paths are not evidence of successful generation.
    # Full binary and tensor hashes are checked by image_probe before load.
    status = dict(present=os.path.lexists(store), installed=False, runtimeCandidate=False, ready=False)
    if not status['present']:
        return status
    try:
        files = image_pack_files(store, installed=True)
        status['installed'] = True
        runtime = image_runtime_snapshot(adapter, staged)
        status['runtimeCandidate'] = True
        if staged is not None:
            status['plan']=IMAGE_STAGES[image_protocol(staged)][1]
        if os.path.lexists(image_receipt(store, staged)):
            fingerprint = image_fingerprint(image_snapshot(store, files), runtime, image_protocol(staged))
            status['ready'] = image_ready(adapter, store, fingerprint, staged)
    except (Problem, OSError, ValueError, KeyError, TypeError, RuntimeError):
        pass
    return status


class ImagePhases:
    """Retain only a contiguous sequence of fixed runtime markers.

    Process output can contain user prompts. Discard every other byte and
    never retain or forward a raw diagnostic line.
    """
    maximum = 138
    marker = re.compile(rb"time=[^ \r\n]+ level=INFO (?:source=[^ \r\n]+ )?msg=mlx-runner msg=SOULDEX_PHASE_([0-9]{3})")

    def __init__(self):
        self.value = 0
        self.line = b""
        self.overflow = False

    def feed(self, chunk):
        parts = chunk.split(b"\n")
        for i, part in enumerate(parts):
            if not self.overflow:
                if len(self.line) + len(part) <= 512:
                    self.line += part
                else:
                    self.line = b""
                    self.overflow = True
            if i < len(parts) - 1:
                match = self.marker.fullmatch(self.line) if not self.overflow else None
                if match:
                    phase = int(match[1])
                    if phase == self.value + 1 and phase <= self.maximum:
                        self.value = phase
                self.line = b""
                self.overflow = False

    def drain(self, stream):
        try:
            while chunk := stream.read1(4096):
                self.feed(chunk)
        except (OSError, ValueError):
            pass
        finally:
            self.line = b""


# Darwin /usr/include/sys/resource.h, RUSAGE_INFO_V0. MLX's unified
# allocations can be charged to the footprint without appearing in RSS.
class ImageUsage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (name, ctypes.c_uint64) for name in (
            "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
            "wired_size", "resident_size", "phys_footprint", "proc_start_abstime", "proc_exit_abstime")]


def group_usage(group):
    # Preserve the original group RSS check. Count the physical footprint
    # separately because many allocations appear in both measurements.
    check(group == os.getpid() == os.getpgrp(), "runtime")
    usage = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True).proc_pid_rusage
    usage.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_void_p)
    usage.restype = ctypes.c_int
    result = subprocess.run(["/bin/ps", "-axo", "pgid=,pid=,rss="], check=True,
                            capture_output=True, timeout=2)
    rss = footprint = 0
    leader = False
    for line in result.stdout.splitlines():
        pgid, pid, kib = map(int, line.split())
        if pgid != group:
            continue
        check(pid > 0 and kib >= 0, "probe")
        rss += kib * 1024
        info = ImageUsage()
        try:
            check(os.getpgid(pid) == group, "probe")
            ok = usage(pid, 0, ctypes.byref(info)) == 0
            check(os.getpgid(pid) == group, "probe")
        except ProcessLookupError:
            # ps itself normally disappears before the second measurement.
            # A living process with an unreadable counter is never skipped.
            check(pid != group, "probe")
            continue
        check(ok and info.phys_footprint > 0, "probe")
        footprint += info.phys_footprint
        leader |= pid == group
    check(leader and rss > 0 and footprint > 0, "probe")
    return rss, footprint


def image_sample(adapter, store, started, limit):
    image_device(adapter, store)
    try:
        rss, footprint = group_usage(os.getpgrp())
    except (AttributeError, OSError, ValueError, subprocess.SubprocessError):
        raise Problem("probe") from None
    check(0 < rss and 0 < footprint, "probe")
    check(rss <= limit and footprint <= limit, "pressure")
    check(time.monotonic() - started < 240, "timeout")
    return rss, footprint


def stop_image_server(proc, accepted):
    if proc.poll() is not None:
        return
    if accepted:
        proc.terminate()
        try:
            proc.wait(timeout=2)
            return
        except subprocess.TimeoutExpired:
            pass
    # On failure, skip the graceful server shutdown. Return the error to
    # the native owner immediately so its Group guard kills the MLX runner
    # and every other descendant in this dedicated group as well.
    proc.kill()
    try:
        proc.wait(timeout=.1)
    except subprocess.TimeoutExpired:
        pass


def image_probe(adapter, store, scratch, prompt, require_ready=False, staged=None):
    check(isinstance(prompt, str) and 0 < len(prompt.encode()) <= 2048, "integrity")
    if require_ready:
        check(image_ready(adapter, store, staged=staged), "image_unverified")
    device = image_device(adapter, store)
    try:
        runtime_snapshot = image_runtime_snapshot(adapter, staged)
    except (Problem, OSError, RuntimeError, ValueError, KeyError, TypeError):
        raise Problem("runtime") from None
    check(image_runtime(adapter, staged), "runtime")
    check(image_runtime_snapshot(adapter, staged) == runtime_snapshot, "runtime")
    files = image_pack_files(store, installed=True)
    snapshot = image_snapshot(store, files)
    for rel, sha, size in files:
        hash_checked(store/rel, sha, size)
    check(image_snapshot(store, files) == snapshot)
    protocol = image_protocol(staged)
    fingerprint = image_fingerprint(snapshot, runtime_snapshot, protocol)
    if require_ready:
        check(image_ready(adapter, store, fingerprint, staged), "image_unverified")
    device = image_device(adapter, store)
    # The Rust broker creates and owns the process group, including Ollama
    # and its MLX runner. The parent's cancellation kills that entire group.
    check(os.getpgrp() == os.getpid(), "runtime")
    job = adapter.Job("image-probe")
    stop = threading.Event()
    started = time.monotonic()
    max_rss = min(device.memory * 2 // 3, 16 << 30)
    # Refuse to launch if the host cannot measure the private process group.
    peak, peak_footprint = image_sample(adapter, store, started, max_rss)

    def monitor():
        nonlocal peak, peak_footprint
        while not stop.wait(.25):
            try:
                rss, footprint = image_sample(adapter, store, started, max_rss)
                peak = max(peak, rss)
                peak_footprint = max(peak_footprint, footprint)
            except Problem as failure:
                job.interrupt(str(failure))
                return
            except Exception:
                # A missing system counter or failed monitor cannot silently
                # leave an unguarded job running in the background.
                job.interrupt("probe")
                return

    def request(port, route, body=None, wait=5):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=wait)
        try:
            job.check()
            conn.connect()
            job.socket = conn.sock
            job.check()
            conn.request("GET" if body is None else "POST", route,
                         None if body is None else json.dumps(body), {"Content-Type":"application/json"})
            with conn.getresponse() as response:
                check(response.status == 200, "probe")
                raw = response.read(2*MIB+1)
            check(len(raw) <= 2*MIB, "probe")
            job.check()
            return json.loads(raw)
        finally:
            job.socket = None
            conn.close()

    private(scratch, folder=True)
    # The native scratch guard removes this directory even when cancelling
    # the complete process group before Python can run its cleanup.
    temp = str(scratch)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = dict(HOME=temp, TMPDIR=temp, PATH="/usr/bin:/bin:/opt/homebrew/bin",
               OLLAMA_MODELS=str(store), OLLAMA_HOST=f"127.0.0.1:{port}",
               OLLAMA_NO_CLOUD="1", OLLAMA_NOPRUNE="1", OLLAMA_NUM_PARALLEL="1", OLLAMA_MAX_LOADED_MODELS="1",
               OLLAMA_KEEP_ALIVE="0", OLLAMA_DEBUG="0")
    profile = adapter.PROFILE + '\n(allow file-read* file-write* (subpath (param "TEMP")))\n'
    options = ["/usr/bin/sandbox-exec", "-D", f"HOME={adapter.HOME}", "-D", f"STORE={store}", "-D", f"TEMP={temp}"]
    binary = adapter.HOMEBREW
    if staged is not None:
        binary, folder, _ = staged_runtime(staged)
        helper = folder/'bin/lib/ollama/llama-server'
        options += ["-D", f"IMAGERUNTIME={folder}", "-D", f"IMAGEBIN={binary}", "-D", f"IMAGEHELPER={helper}"]
        profile += '''(allow file-read* (subpath (param "IMAGERUNTIME")))
(allow file-map-executable (subpath (param "IMAGERUNTIME")))
(deny file-write* (subpath (param "IMAGERUNTIME")))
(allow process-exec (literal (param "IMAGEBIN")) (literal (param "IMAGEHELPER")))
'''
        env['OLLAMA_LLM_LIBRARY']='mlx_metal_v3'
    phases = ImagePhases() if protocol in (IMAGE_GATHER_PROTOCOL, IMAGE_VAE_PROTOCOL) else None
    proc = subprocess.Popen([*options,"-p",profile,str(binary),"serve"], cwd=temp, env=env,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.PIPE if phases else subprocess.DEVNULL)
    reader = threading.Thread(target=phases.drain, args=(proc.stderr,), daemon=True) if phases else None
    watcher = threading.Thread(target=monitor, daemon=True)
    accepted = False
    stage = "startup"
    try:
        if reader:
            reader.start()
        watcher.start()
        for _ in range(100):
            job.check()
            check(proc.poll() is None, "runtime")
            try:
                # The listening socket opens before GPU discovery completes.
                # Ollama bounds hardware discovery to 30 seconds. Keep the
                # group monitor active while allowing the HTTP server to start.
                info = request(port, "/api/version", wait=35)
                break
            except ConnectionRefusedError:
                time.sleep(.05)
        else:
            raise Problem("runtime")
        check(info.get("version") == "0.30.10" and proc.poll() is None, "runtime")
        stage = "inventory"
        tags = request(port, "/api/tags")["models"]
        check(any(m.get("name") == IMAGE_NAME and m.get("digest") == IMAGE_SHA for m in tags), "integrity")
        model = request(port, "/api/show", {"model":IMAGE_NAME})
        check("image" in model.get("capabilities", []) and not model.get("remote_host")
              and not model.get("remote_model"), "integrity")
        stage = "generation"
        reply = request(port, "/api/generate", dict(model=IMAGE_NAME, prompt=prompt, stream=False,
                        width=512, height=512, steps=4, keep_alive=0, options={"seed":42}), wait=240)
        stage = "verification"
        check(reply.get("done") is True and reply.get("model") == IMAGE_NAME and not reply.get("error")
              and isinstance(reply.get("image"), str) and 0 < len(reply["image"]) <= 2*MIB, "probe")
        check(proc.poll() is None, "probe")
        job.check()
        image_device(adapter, store)
        check(image_snapshot(store, files) == snapshot)
        check(image_runtime_snapshot(adapter, staged) == runtime_snapshot, "runtime")
        # Resolve any in-flight failure before publishing a successful probe.
        stop.set()
        watcher.join(timeout=3)
        check(not watcher.is_alive(), "probe")
        job.check()
        rss, footprint = image_sample(adapter, store, started, max_rss)
        peak = max(peak, rss)
        peak_footprint = max(peak_footprint, footprint)
        accepted = True
        result = dict(png=reply["image"], elapsedMs=round(1000*(time.monotonic()-started)),
                      peakRss=peak, peakFootprint=peak_footprint, fingerprint=fingerprint, protocol=protocol)
        if phases:
            result["phaseProgress"] = phases.value
        return result
    except Problem as failure:
        raise Problem(job.failure or str(failure), stage, phases.value if phases else None) from None
    except TimeoutError:
        raise Problem(job.failure or "timeout", stage, phases.value if phases else None) from None
    except (adapter.Failure, OSError, ValueError, http.client.HTTPException):
        raise Problem(job.failure or "probe", stage, phases.value if phases else None) from None
    finally:
        stop.set()
        stop_image_server(proc, accepted)
        if reader and reader.is_alive():
            reader.join(timeout=.2)


def existing_parent(path):
    while not os.path.lexists(path):
        path = path.parent
    return path


# The two names of a file in a download folder: checked, and still arriving.
STAGED = re.compile(r"sha256-([a-f0-9]{64})|\.sha256-([a-f0-9]{64})\.download")


def unfinished(folder):
    """Bytes that a new approval can continue with. Metadata only, one count for one file."""
    files = {}
    try:
        private(folder, folder=True)
        for entry in os.scandir(folder/"blobs"):
            meta = entry.stat(follow_symlinks=False)
            if STAGED.fullmatch(entry.name) and stat.S_ISREG(meta.st_mode):
                files[meta.st_dev, meta.st_ino] = meta.st_size
    except (OSError, Problem):
        return 0
    return sum(files.values())


def offer(adapter, pack, storage, memory, hebrew):
    """What the page may say about one download, for this Mac and this language."""
    here = min(unfinished(storage/pack.folder), pack.bytes)
    copies = 1 if shares_blocks(existing_parent(storage), existing_parent(adapter.STORE)) else 2
    return dict(title=pack.title, memory=pack.memory, seconds=pack.seconds, started=here,
                space=copies*pack.bytes-here, minimum=adapter.LARGE_PACK_MEMORY if pack.name == adapter.LARGE_PACK else 0,
                available=adapter.unprompted(pack.name, memory), large=pack.name == adapter.LARGE_PACK,
                suggested=pack.name == adapter.suggested_pack(memory, hebrew))


def inventory(adapter, folder, staged=None, hebrew=False):
    device = adapter.Hardware.current()
    manager = adapter.OllamaAdapter()
    profiles = manager.discover(for_probe=True, hebrew=hebrew)
    try:
        manager.trust_runtime()
        runtime = True
    except (adapter.Failure, OSError, RuntimeError):
        runtime = False
    for item in profiles:
        model = manager.resolve(item["name"])
        item.update(sha256=model.digest, quant=model.quant)
    packs = []
    for name, sha in adapter.PINS.items():
        item = adapter.local_model(name)
        pack = CHAT_PACKS.get(name)
        packs.append(dict(name=name, sha256=sha, installed=bool(item),
                          bytes=item.size if item else PACK_BYTES.get(name),
                          offer=offer(adapter, pack, folder.parent, device.memory, hebrew) if pack else None))
    _, cli_sha = whisper_cli()
    external = os.path.lexists(folder/GRANT)
    try:
        speech_model(folder)
        present = True
    except (Problem, OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        present = False
    packs.append(dict(name=VOICE, sha256=VOICE_SHA, installed=present,
                      bytes=VOICE_BYTES, external=external))
    return dict(profiles=profiles, packs=packs, missing=sum(not pack["installed"] for pack in packs),
                ram=device.memory, pressure=device.pressure, cores=device.cores, ollama=runtime,
                cliSha256=cli_sha, free=shutil.disk_usage(adapter.HOME).free, reserve=RESERVE,
                image=image_inventory(adapter, folder.parent/"image-models", staged))


# macOS checks the root directory at process startup. A literal grant
# applies to that directory alone, never its children or a source folder.
SPEECH_PROFILE = """(version 1)
(deny default)
(allow process-exec (literal (param "CLI")))
(allow file-read-data (literal "/"))
(allow file-read* (literal (param "CLI")) (literal (param "MODEL"))
    (literal "/dev/null") (literal "/dev/urandom") (subpath "/usr/lib")
    (subpath "/System/Library") (regex #"^/(opt/homebrew|usr/local)/Cellar/[^/]+/[^/]+/lib/"))
(allow file-read-metadata)
(allow file-read* file-write* (subpath (param "TEMP")))
(allow sysctl-read)
(allow process-info* (target self))
"""


def speech_cues(path, text, frames):
    """Accept engine times only when the entire sidecar matches the transcript."""
    if not text:
        return []
    try:
        with safe_file(path) as src:
            info = os.fstat(src.fileno())
            if info.st_nlink != 1 or not 0 < info.st_size <= 256*1024:
                return []
            raw = src.read(256*1024 + 1)
        if len(raw) != info.st_size:
            return []
        data = raw.decode("utf-8-sig").replace("\r\n", "\n").strip()
    except (OSError, Problem, UnicodeError, ValueError):
        return []

    def milliseconds(stamp):
        return (int(stamp[3:5])*60+int(stamp[6:8]))*1000 + int(stamp[9:])

    clock = r"(00:[0-5][0-9]:[0-5][0-9],[0-9]{3})"
    interval = re.compile(clock+" --> "+clock)
    cues = []
    previous = 0
    for index, block in enumerate(data.split("\n\n"), 1):
        lines = block.split("\n", 2)
        if index > 1024 or len(lines) != 3 or lines[0] != str(index):
            return []
        match = interval.fullmatch(lines[1])
        body = lines[2].strip()
        if (not match or not body or len(body) > 4096 or
                re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", body)):
            return []
        start, end = map(milliseconds, match.groups())
        if not previous <= start < end or end*16 > frames:
            return []
        cues.append(dict(startMs=start, endMs=end, text=body))
        previous = end
    if " ".join(cue["text"] for cue in cues).split() != text.split():
        return []
    return cues


def speech(folder, expected, selected=None, scratch=None):
    cli, cli_sha = whisper_cli()
    check(cli and cli_sha == expected, "runtime")
    model = speech_model(folder)
    hash_checked(model, VOICE_SHA, VOICE_BYTES)
    backends = whisper_backends(cli)
    profile = SPEECH_PROFILE
    parameters = []
    if backends[0] is not None:
        parameters.extend(["-D", f"BACKENDS={backends[0]}"])
        profile += '\n(allow file-read-data (literal (param "BACKENDS")))'
    for index, (path, _) in enumerate(backends[1]):
        key = f"BACKEND{index}"
        parameters.extend(["-D", f"{key}={path}"])
        profile += f'\n(allow file-read* (literal (param "{key}")))'
    # Bound audio, output growth, threads and wall time independently.
    capacity(folder, 66*MIB)
    with tempfile.TemporaryDirectory(dir=scratch or folder) as temp:
        work = Path(temp)
        wav = work/"input.wav"
        if selected:
            check(selected.suffix.lower() == ".wav", "audio")
            with safe_file(selected) as stream:
                info = os.fstat(stream.fileno())
                check(stat.S_ISREG(info.st_mode) and info.st_size <= 64*MIB, "audio")
                with wave.open(stream, "rb") as audio:
                    frames = audio.getnframes()
                    check(audio.getframerate() == 16000 and audio.getnchannels() == 1
                          and audio.getsampwidth() == 2 and 0 < frames <= 16000*900, "audio")
                    pcm = audio.readframes(frames)
                    check(len(pcm) == frames*2, "audio")
        else:
            # The probe runs a real load and decode, without reading user data.
            pcm = bytes(32000*2)
        with wave.open(str(wav), "wb") as audio:
            audio.setparams((1, 2, 16000, 0, "NONE", ""))
            audio.writeframes(pcm)
        resource.setrlimit(resource.RLIMIT_FSIZE, (2*MIB, 2*MIB))
        result = subprocess.run([
            "/usr/bin/sandbox-exec", "-D", f"CLI={cli}", "-D", f"MODEL={model}",
            "-D", f"TEMP={work}", *parameters, "-p", profile, cli, "-m", model, "-f", wav,
            "-l", "auto", "-ng", "-t", "2", "-otxt", "-osrt", "-of", work/"result"],
            cwd=work, env={"HOME":temp, "TMPDIR":temp, "LANG":"en_US.UTF-8"},
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=240)
        if result.returncode or not (work/"result.txt").is_file():
            raise Problem("probe")
        hash_checked(cli, cli_sha)
        check(whisper_backends(cli) == backends, "runtime")
        check(speech_model(folder) == model)
        hash_checked(model, VOICE_SHA, VOICE_BYTES)
        with safe_file(work/"result.txt") as src:
            text = src.read(131073)
        check(len(text) <= 131072, "audio")
        payload = dict(probed=True, text=text.decode("utf-8").strip() if selected else "")
        if selected:
            cues = speech_cues(work/"result.srt", payload["text"], frames)
            if cues:
                payload["cues"] = cues
        return payload


def manage(adapter, folder, q, selected=None, scratch=None, staged=None):
    action = q["action"]
    name = q.get("name")
    if action == "inventory":
        return inventory(adapter, folder, staged, q.get("locale") == "he")
    if action == "image_import" and selected and scratch:
        return image_import(selected, folder.parent/"image-models", scratch)
    if action == "image_status" and selected is None:
        return image_status(adapter, folder.parent/"image-models", staged)
    if action in ("image_probe", "image_generate") and selected is None and scratch:
        return image_probe(adapter, folder.parent/"image-models", scratch, q.get("prompt"),
                           require_ready=action == "image_generate", staged=staged)
    if action == "verify":
        check(adapter.Hardware.current().pressure < 4, "pressure")
        return chat_pack(adapter, name)
    if action == "import" and selected:
        if name == VOICE:
            info = selected.lstat()
            check(selected.name == VOICE and stat.S_ISREG(info.st_mode) and not dataless(info)
                  and info.st_size == VOICE_BYTES)
            check(not os.path.lexists(folder/GRANT), "exists")
            private(directory(folder), folder=True)
            target = folder/VOICE
            if os.path.lexists(target):
                # An existing pack must not conceal a bad selection, or
                # turn an unprotected destination into a successful import.
                private(target)
                hash_checked(selected, VOICE_SHA, VOICE_BYTES)
            copied = publish(selected, target, VOICE_SHA, VOICE_BYTES)
            private(target)
            if copied:
                hash_checked(target, VOICE_SHA, VOICE_BYTES)
            return dict(bytes=copied)
        return chat_pack(adapter, name, selected)
    if action == "speech_external" and selected:
        return switch_external(folder, selected)
    if action == "speech_internal" and selected is None:
        return switch_internal(folder)
    check(action in ("speech_probe", "transcribe") and bool(selected) == (action == "transcribe"))
    check(adapter.Hardware.current().pressure < 4, "pressure")
    return speech(folder, q.get("fingerprint"), selected, scratch)


if __name__ == "__main__":
    os.umask(0o077)
    # This process receives the same compile-time assistant source as the
    # chat broker, entirely from Rust. The renderer cannot supply source.
    data = json.loads(sys.stdin.buffer.read(512*1024))
    adapter = types.ModuleType("local_adapter")
    sys.modules[adapter.__name__] = adapter
    exec(compile(data["adapter"], "<local_adapter>", "exec"), adapter.__dict__)
    try:
        path = Path(data["selected"]) if data["selected"] else None
        scratch = Path(data["scratch"]) if data.get("scratch") else None
        response = manage(adapter, Path(data["folder"]), data["request"], path, scratch, data.get("stagedImage"))
    except Problem as exc:
        response = dict(error=str(exc))
        if exc.stage:
            response["errorStage"] = exc.stage
        if exc.phase is not None:
            response["phaseProgress"] = exc.phase
    except (EOFError, wave.Error):
        response = dict(error="audio")
    except (adapter.Failure, OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError):
        response = dict(error="unavailable")
    print(json.dumps(response))
