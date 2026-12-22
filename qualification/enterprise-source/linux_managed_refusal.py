"""Check that configured managed modes refuse native Linux before serving."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from restore_replay import inventory, require


def verify(source, binary, fixture):
    sys.path.insert(0, str(source / "crates/enterprise/tests"))
    from gateway_http import issuer, server

    os.umask(0o077)
    config, _sign = issuer(fixture)
    state = fixture / "service"
    runtime = fixture / "managed-runtime"
    runtime.mkdir(mode=0o700)
    manifest_digest = "0" * 64

    # Prove the same protected store and synthetic identity config can
    # start the native integrity gateway before checking either managed mode.
    with server(binary, state, config):
        pass
    before = inventory(state)
    for args in (["verify-runtime", runtime],
                 ["verify-standalone-runtime", runtime, manifest_digest]):
        result = subprocess.run([binary, *args], capture_output=True, stdin=subprocess.DEVNULL, timeout=15)
        require(result.returncode == 1 and json.loads(result.stdout) == {
            "state": "unavailable", "stage": "platform", "reason": "managed_runtime_unsupported",
        }, "managed runtime probe did not refuse at platform stage")
    for args in (["serve", state, config, "0", runtime],
                 ["serve-standalone", state, config, "0", runtime, manifest_digest]):
        result = subprocess.run([binary, *args], capture_output=True, stdin=subprocess.DEVNULL, timeout=15)
        require(result.returncode == 1 and not result.stdout and b"gateway startup failed" in result.stderr,
                "configured managed startup did not refuse before announcing a listener")
        require(inventory(state) == before, "managed refusal changed the stopped store")
    return dict(app_probe_stage="platform", standalone_probe_stage="platform",
                app_refused_before_listener=True, standalone_refused_before_listener=True,
                stopped_inventory_preserved=True)


if __name__ == "__main__":
    source, binary = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    with tempfile.TemporaryDirectory(prefix="souldex-linux-managed-refusal-") as temporary:
        print(json.dumps(verify(source, binary, Path(temporary)), sort_keys=True))
