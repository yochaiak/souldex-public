#!/usr/bin/env python3
"""Exercise the paired native commands from a renamed private fixture bundle.

Pass freshly compiled candidate executable paths. Never runs the installed
app, creates a launch service, invokes a model or touches the user's journal.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import stat
import subprocess
import tempfile


def invoke(binary, home, namespace, request=None, expect_ok=True):
    env = dict(os.environ, HOME=str(home), CFFIXED_USER_HOME=str(home),
               SOULDEX_STUDIO_NAMESPACE=namespace, SOULDEX_LOCAL_ONLY="1")
    action = [request] if isinstance(request, str) else ["ipc"]
    inp = json.dumps(request) if isinstance(request, dict) else ""
    reply = subprocess.run([str(binary), *action], input=inp, text=True, capture_output=True,
                           cwd=home, env=env, timeout=15)
    assert (reply.returncode == 0) == expect_ok, (binary.name, reply.returncode, reply.stderr)
    if not expect_ok:
        return
    return json.loads(reply.stdout)


def owner_only(path):
    meta = path.lstat()
    assert meta.st_uid == os.geteuid() and not (stat.S_IMODE(meta.st_mode) & 0o077), str(path)
    assert path.resolve(strict=True) == path and not path.is_symlink(), str(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_pair(desktop, engine, home, namespace):
    for action in ("--watch-status", "--watch-tick"):
        state = invoke(desktop, home, namespace, action)
        assert state["enabled"] is False and state["tasks"] == 0 and state["jobs"] == []
    result = invoke(engine, home, namespace, {"op": "list", "view": {"focus": ""}})
    assert result["ok"] and result["tasks"] == [] and result["memory"] == []
    assert result["runtime"]["guest"] is False and result["runtime"]["available"] is False
    state = home / ".souldex"
    studio = state / ("Studio-" + namespace)
    workbench = state / ("Workbench-" + namespace)
    for path in (state, studio, workbench, studio / "conversations.sqlite", workbench / "project.sqlite"):
        owner_only(path)
    return studio, workbench


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--desktop", type=Path, required=True)
    parser.add_argument("--workbench", type=Path, required=True)
    args = parser.parse_args()
    inputs = [p.resolve(strict=True) for p in (args.desktop, args.workbench)]
    assert all(".app" not in {p.suffix for p in binary.parents} for binary in inputs), \
        "Supply loose candidate build artifacts"
    with tempfile.TemporaryDirectory(prefix="sdx-state-pair-", dir="/private/tmp") as temporary:
        root = Path(temporary).resolve()
        mac = root / "Original.app/Contents/MacOS"
        mac.mkdir(parents=True)
        for source, name in zip(inputs, ("SOULDEX", "souldex-workbench")):
            shutil.copy2(source, mac / name)
        moved = root / "Renamed.app"
        (root / "Original.app").rename(moved)
        desktop = moved / "Contents/MacOS/SOULDEX"
        engine = moved / "Contents/MacOS/souldex-workbench"
        home = root / "home"
        home.mkdir(mode=0o700)
        ns1, ns2 = secrets.token_hex(16), secrets.token_hex(16)
        studio1, work1 = check_pair(desktop, engine, home, ns1)
        created = invoke(engine, home, ns1, {"op": "new_project", "name": "Relocation fixture"})
        project = created["created_id"]
        note = {"op": "remember", "workspace": project, "text": "paired relocation canary"}
        result = invoke(engine, home, ns1, note)
        assert result["ok"] and len(result["memory"]) == 1
        resumed = invoke(engine, home, ns1, {"op": "list", "workspace": project})
        assert resumed["memory"] == result["memory"]
        studio2, work2 = check_pair(desktop, engine, home, ns2)
        assert invoke(engine, home, ns2, {"op": "projects"})["projects"] == []
        invoke(engine, home, ns2, {"op": "list", "workspace": project}, expect_ok=False)
        assert studio1 != studio2 and work1 != work2
        state = home / ".souldex"
        assert not (state / "Studio").exists() and not (state / "Workbench").exists()
        assert not (moved / "Contents/Resources/Runtime").exists()

        # Reject both paths even when a symlink points at a writable owner
        # directory. No unscoped writes, successful migration or registration.
        attack = root / "unsafe-home"
        attack.mkdir(mode=0o700)
        decoy = root / "decoy"
        decoy.mkdir(mode=0o700)
        sentinel = decoy / "canary"
        sentinel.write_text("external")
        (attack / ".souldex").symlink_to(decoy)
        for request, binary in (("--watch-status", desktop), ({"op": "list"}, engine)):
            invoke(binary, attack, ns1, request, expect_ok=False)
        (attack / ".souldex").unlink()
        (attack / ".souldex").mkdir(mode=0o755)
        (attack / ".souldex").chmod(0o755)
        for request, binary in (("--watch-status", desktop), ({"op": "list"}, engine)):
            invoke(binary, attack, ns1, request, expect_ok=False)
            invoke(binary, home, "../outside", request, expect_ok=False)
        assert list(decoy.iterdir()) == [sentinel] and sentinel.read_text() == "external"

        # A database symlink sidecar is also rejected before SQLite opens it.
        for binary, request, folder, name in ((desktop, "--watch-status", studio1, "conversations.sqlite"),
                                               (engine, {"op": "list"}, work1, "project.sqlite")):
            sidecar = folder / (name + "-journal")
            assert not sidecar.exists()
            sidecar.symlink_to(sentinel)
            invoke(binary, home, ns1, request, expect_ok=False)
            sidecar.unlink()
            assert sentinel.read_text() == "external"
        print(json.dumps({"desktopSHA256": digest(desktop), "workbenchSHA256": digest(engine),
                          "watchStatus": "disabled", "watchTick": "empty", "persistedNamedProject": True,
                          "isolatedNamespaces": 2, "privateFileModesChecked": True,
                          "missingGuestAndModelAssetsUnavailable": True, "linkedStateRejected": True,
                          "sharedStateRejected": True, "invalidNamespaceRejected": True,
                          "linkedDatabaseSidecarsRejected": True, "sentinelUnmodified": True},
                         sort_keys=True))


if __name__ == "__main__":
    main()
