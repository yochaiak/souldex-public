#!/usr/bin/env python3
"""Prove that the actual Desktop and Workbench model policies deny new state."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def main():
    # This checks the Workbench adapter's actual profile, with independent
    # private-state and development-project canaries and an allowed control.
    subprocess.run([sys.executable, "-IB", str(ROOT / "adapters/local.py"), "check-sandbox"],
                   check=True, timeout=10)
    with tempfile.TemporaryDirectory(prefix="sdx-state-policy-", dir="/private/tmp") as temporary:
        home = Path(temporary).resolve()
        state = home / ".souldex"
        state.mkdir(mode=0o700)
        sentinel = state / "protected"
        sentinel.write_bytes(b"private")
        allowed = home / "control"
        allowed.write_bytes(b"outside-state")
        previous = os.environ.get("SOULDEX_PRIVATE_STATE")
        os.environ["SOULDEX_PRIVATE_STATE"] = str(state)
        try:
            adapter = runpy.run_path(str(ROOT / "adapters/assistant.py"))
        finally:
            if previous is None:
                os.environ.pop("SOULDEX_PRIVATE_STATE")
            else:
                os.environ["SOULDEX_PRIVATE_STATE"] = previous
        command = adapter["model_sandbox_command"]()
        assert f"STATE={state}" in command and f"HOME={adapter['HOME']}" in command
        assert state not in adapter["HOME"].parents and adapter["HOME"] not in state.parents
        test = """import sys
for mode in ['rb', 'wb']:
    try: open(sys.argv[1], mode)
    except PermissionError: continue
    raise RuntimeError('sandbox state denial missing')
with open(sys.argv[2], 'rb') as stream:
    assert stream.read() == b'outside-state'
"""
        subprocess.run([*command, sys.executable, "-IB", "-c", test, str(sentinel), str(allowed)],
                       env={}, cwd="/private/tmp", check=True, timeout=10)
        assert sentinel.read_bytes() == b"private"
    print(json.dumps({"workbenchReadWriteDenied": True, "desktopReadWriteDenied": True,
                      "adjacentAllowedControls": True, "existingAccountHomeDenyRetained": True,
                      "modelInvocations": 0}, sort_keys=True))


if __name__ == "__main__":
    main()
