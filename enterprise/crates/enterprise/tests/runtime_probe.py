"""Verify the local runtime operator diagnostic using a signed runtime and
negative path/layout controls. Does not start or configure a service.
"""
import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile


def check(value, label):
    if not value:
        raise AssertionError(label)


def probe(binary, path):
    proc = subprocess.run([str(binary), "verify-runtime", str(path)], stdin=subprocess.DEVNULL,
                          capture_output=True, timeout=210, check=False)
    check(len(proc.stdout) < 512 and str(path).encode() not in proc.stdout + proc.stderr,
          "bounded path-private result")
    return proc.returncode, json.loads(proc.stdout)


def run(binary, runtime):
    rc, ready = probe(binary, runtime)
    check(rc == 0 and ready["state"] == "ready", "signed runtime quality and finance smoke")
    check(set(ready) == {"state", "quality_runtime_sha256", "finance_runtime_sha256", "pdf_assets_pinned"},
          "closed ready report")
    a, b = (ready[key] for key in ("quality_runtime_sha256", "finance_runtime_sha256"))
    check(a != b and all(re.fullmatch("[a-f0-9]{64}", digest) for digest in (a, b)), "separate runtime pins")
    check(isinstance(ready["pdf_assets_pinned"], bool), "PDF assets status")
    with tempfile.TemporaryDirectory(prefix="souldex-runtime-diagnostic-control-") as temporary:
        root = Path(temporary).resolve()
        wrong_layout = root / "Different.app/Contents/Resources/DataRuntime"
        wrong_layout.mkdir(parents=True)
        missing_files = root / "SOULDEX.app/Contents/Resources/DataRuntime"
        missing_files.mkdir(parents=True)
        for path, stage in ((root / "nonexistent", "resolve_runtime"), (wrong_layout, "app_layout"),
                            (missing_files, "runtime_requirements")):
            rc, failed = probe(binary, path)
            check(rc != 0 and failed == {"state": "unavailable", "stage": stage, "reason": "unavailable"},
                  "negative compatibility diagnostic " + stage)
    return ready


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    parser.add_argument("--runtime", required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(run(args.binary.resolve(), args.runtime.resolve()), sort_keys=True))
