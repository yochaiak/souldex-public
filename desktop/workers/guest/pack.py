"""Build a sealed, reproducible guest cpio without launching any third-party code."""
import io
import os
from pathlib import Path, PurePosixPath
import stat
import subprocess
import tarfile

root = Path(".local")
cache = root / "download"
seen = set()
f = (root / "boot.cpio.tmp").open("wb")


def align():
    f.write(b"\x00" * ((-f.tell()) % 4))


def add(path, content=b"", mode=0o444, major=0, minor=0):
    assert path not in seen, path
    seen.add(path)
    name = path.encode() + b"\0"
    assert len(name) < 512 and ".." not in path.split("/") and not path.startswith("/")
    if not stat.S_IFMT(mode):
        mode |= stat.S_IFREG
    fields = (
        len(seen),
        mode,
        0,
        0,
        1,
        0,
        len(content),
        0,
        0,
        major,
        minor,
        len(name),
        0,
    )
    f.write(b"070701" + "".join("%08x" % val for val in fields).encode() + name)
    align()
    f.write(content)
    align()


def regular(path, content, mode=0o444):
    for parent in reversed(PurePosixPath(path).parents):
        if parent.as_posix() != "." and parent.as_posix() not in seen:
            add(str(parent), mode=stat.S_IFDIR | 0o755)
    add(path, content, mode)


for dirname in ["tmp", "proc", "dev", "sys", "sys/fs", "sys/fs/cgroup", "work"]:
    add(dirname, mode=stat.S_IFDIR | 0o755)
for name, major, minor, perm in [
    ("console", 5, 1, 0o600),
    ("null", 1, 3, 0o666),
    ("urandom", 1, 9, 0o444),
    ("random", 1, 8, 0o444),
    ("zero", 1, 5, 0o444),
]:
    add("dev/" + name, mode=stat.S_IFCHR | perm, major=major, minor=minor)
regular("init", (root / "init").read_bytes(), 0o500)
regular("work/package.json", b'{"type":"module","private":true}')
regular("etc/passwd", b"nobody:x:65534:65534:nobody:/tmp:/nonexistent\n")
with tarfile.open(cache / "node-v22.19.0-linux-arm64.tar.xz", mode="r:xz") as a:
    regular(
        "bin/node", a.extractfile("node-v22.19.0-linux-arm64/bin/node").read(), 0o555
    )
for pack in ("tsx", "esbuild", "linux-arm64"):
    with tarfile.open(cache / (pack + ".tgz"), mode="r:gz") as a:
        module = "@esbuild/" + pack if pack == "linux-arm64" else pack
        for m in a:
            if not m.isfile():
                continue
            assert m.name.startswith("package/")
            name = m.name[len("package/") :]
            regular(
                "node_modules/" + module + "/" + name,
                a.extractfile(m).read(),
                0o555 if name.startswith("bin/") else 0o444,
            )
for pack in ("libc6", "libgcc-s1", "libstdc++6"):
    payload = subprocess.check_output(
        ["/usr/bin/tar", "-xOf", cache / (pack + ".deb"), "data.tar.xz"]
    )
    with tarfile.open(fileobj=io.BytesIO(payload), mode="r:xz") as a:
        for m in a:
            name = PurePosixPath(m.name).name
            if not m.isfile():
                continue
            if name == "libstdc++.so.6.0.30":
                name = "libstdc++.so.6"
            if name in (
                "ld-linux-aarch64.so.1",
                "libc.so.6",
                "libm.so.6",
                "libgcc_s.so.1",
                "libstdc++.so.6",
                "libdl.so.2",
                "libpthread.so.0",
                "librt.so.1",
            ):
                dest = "lib/" if name.startswith("ld-") else "lib/aarch64-linux-gnu/"
                regular(dest + name, a.extractfile(m).read(), 0o555)
add("TRAILER!!!")
f.write(b"\0" * ((-f.tell()) % 512))
f.close()
os.replace(f.name, root / "boot.cpio")

# Alpine's signed package contains a gzip-compressed raw ARM64 image
# wrapped in an EFI zboot header. Apple's boot loader expects the raw image.
import struct
import zlib

efi = subprocess.check_output(
    ["/usr/bin/tar", "-xOf", cache / "kernel-virt.apk", "boot/vmlinuz-virt"]
)
assert efi[4:8] == b"zimg" and efi[24:28] == b"gzip"
offset, size = struct.unpack_from("<II", efi, 8)
kernel = zlib.decompress(efi[offset : offset + size], 31)
assert kernel[56:60] == b"ARMd"
(root / "vmlinux.tmp").write_bytes(kernel)
os.replace(root / "vmlinux.tmp", root / "vmlinux")
