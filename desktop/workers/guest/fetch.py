"""Build-time downloads only. Pin every permitted public artifact before use."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import base64
import hashlib
import json
import os
import subprocess
import tempfile


def provision(item):
    name, (url, expected) = item
    dst = Path(".local/download") / name

    def verify(path):
        data = path.read_bytes()
        got = (
            "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
            if expected.startswith("sha512-")
            else hashlib.sha256(data).hexdigest()
        )
        if got != expected:
            raise SystemExit(f"Checksum mismatch for {name}")

    if not dst.exists():
        if os.environ.get("OFFLINE") == "1":
            raise SystemExit(f"Missing offline dependency {name}")
        with tempfile.NamedTemporaryFile(dir=dst.parent) as f:
            subprocess.run(
                [
                    "/usr/bin/curl",
                    "-q",
                    "--proto",
                    "=https",
                    "--max-time",
                    "150",
                    "--retry",
                    "2",
                    "-sSf",
                    url,
                ],
                stdout=f,
                check=True,
                cwd=dst.parent,
            )
            f.flush()
            verify(Path(f.name))
            dst.write_bytes(Path(f.name).read_bytes())
    verify(dst)
    print("Verified", name)


if __name__ == "__main__":
    Path(".local/download").mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(provision, json.loads(Path("assets.json").read_text()).items()))
