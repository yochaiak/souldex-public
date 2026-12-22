"""Exercise the shipped restore tools with ordinary synthetic grants and cold copies."""
from hashlib import sha256
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import time


def require(condition, label):
    if not condition:
        raise RuntimeError(label)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def inventory(root):
    files = {}
    for path in root.rglob("*"):
        require(not path.is_symlink(), "unexpected link in cold copy")
        if path.is_dir():
            continue
        require(path.is_file(), "unexpected cold-copy entry")
        files[path.relative_to(root).as_posix()] = (path.stat().st_mode, digest(path))
    require("enterprise.sqlite" in files and "gateway.lock" in files, "incomplete stopped store")
    return files


def verify(source_tree, binary, work):
    sys.path.insert(0, str(source_tree / "crates/enterprise/tests"))
    # Use the release's fixture only to create ephemeral credentials and call declared APIs.
    from gateway_http import ISSUER, command, encoded, issuer, request, server

    os.umask(0o077)
    config, sign = issuer(work)
    current = work / "current"
    earlier = work / "earlier"
    staged = work / "staged"
    checkpoint = work / "current-checkpoint.json"
    scope = dict(tenant="source-qualification", workspace="synthetic-documents")
    content = b"synthetic reference\n"
    content_hash = sha256(content).hexdigest()
    record = dict(id="reference", version=content_hash, acl_revision=1)

    def admin(operation, **fields):
        return json.loads(command(binary, "admin", current, data=encoded(dict(operation=operation, **fields))))

    def actor(name):
        account = admin("account", tenant=scope["tenant"], issuer=ISSUER, subject=name, enabled=True)
        member = dict(scope, actor=account["actor"])
        admin("role", scope=member, role="member", enabled=True)
        return member

    retained = actor("retained")
    revoked = actor("revoked")
    object_file = current / "objects" / content_hash
    object_file.write_bytes(content)
    object_file.chmod(0o400)
    admin("source", **scope, source=record, valid_until=int(time.time()) + 600)
    for member in (retained, revoked):
        admin("grant", scope=member, source=record, read=True, analyze=True, export=False)

    def submission(name):
        return dict(scope, source=record, job_id=name, idempotency_key=name)

    with server(binary, current, config) as port:
        before = request(port, "verify-source", submission("allowed-before"), sign("revoked"))
        require(before["verified_sha256"] == content_hash, "initial source hash differs")
    old_files = inventory(current)
    shutil.copytree(current, earlier)
    require(old_files == inventory(earlier), "earlier cold copy mismatch")
    previous = admin("policy_audit", tenant=scope["tenant"], after=0, limit=30)["events"]
    admin("grant", scope=revoked, source=record, read=False, analyze=False, export=False)
    later = admin("policy_audit", tenant=scope["tenant"], after=0, limit=30)["events"]
    require(later[:-1] == previous and later[-1]["revision"] == previous[-1]["revision"] + 1
            and later[-1]["mutation"]["kind"] == "source_access_revoked"
            and later[-1]["mutation"]["actor"] == revoked["actor"], "unexpected current authority transition")
    current_files = inventory(current)
    shutil.copytree(current, staged)
    require(inventory(staged) == current_files, "current cold copy mismatch")

    def tool(script, *parameters):
        return [sys.executable, "-IBS", source_tree / "tools" / script, *parameters]

    captured = command(*tool("restore_preflight.py", "capture", "--binary", binary,
                            "--binary-sha256", digest(binary), "--state", current,
                            "--identity", config, "--identity-sha256", digest(config),
                            "--tenant", scope["tenant"], "--checkpoint", checkpoint))
    approved = digest(checkpoint)
    snapshot = json.loads(checkpoint.read_bytes())
    require(json.loads(captured)["checkpoint_sha256"] == approved and
            snapshot["tenants"][scope["tenant"]]["revision"] == later[-1]["revision"]
            and snapshot["identity_key_state"]["active"] and not snapshot["identity_key_state"]["dynamic"],
            "checkpoint does not match independently checked synthetic controls")
    # This acceptance oracle approves only the synthetic checkpoint verified above.
    # Real recovery requires the separate operator approval channel in RESTORE-RECONNECT.md.
    def launch(state):
        return tool("serve_restored.py", "--binary", binary, "--state", state,
                    "--identity", config, "--checkpoint", checkpoint,
                    "--approved-checkpoint-sha256", approved, "--mode", "integrity", "--port", "0")

    rejected = subprocess.run(launch(earlier), stdin=subprocess.DEVNULL, capture_output=True, timeout=20)
    require(rejected.returncode == 1 and not rejected.stdout and
            b"policy differs from the approved current checkpoint" in rejected.stderr,
            "earlier authorized snapshot did not stop before listener startup")
    require(inventory(earlier) == old_files, "the refused stopped snapshot changed")
    with subprocess.Popen(launch(staged), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as process:
        try:
            require(bool(select.select([process.stdout], [], [], 20)[0]), "restored listener was not ready")
            address = process.stdout.readline(128).strip()
            host, separator, port = address.partition(b":")
            require(host == b"127.0.0.1" and separator and port.isdigit(), "unexpected restored address")
            require(bool(select.select([process.stderr], [], [], 5)[0]), "missing guarded restore receipt")
            report = json.loads(process.stderr.readline(8192))
            require(report["state"] == "current_authorization_checkpoint_matched"
                    and report["checkpoint_sha256"] == approved, "guarded restart evidence differs")
            recovered = request(int(port), "verify-source", submission("current-retained"), sign("retained"))
            require(recovered["verified_sha256"] == content_hash, "restored source hash differs")
            request(int(port), "verify-source", submission("current-revoked"), sign("revoked"), status=403)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
    require(inventory(current) == current_files and inventory(earlier) == old_files,
            "restored activity modified the original or refused snapshot")
    return dict(current_restart=200, revoked_actor_after_restart=403,
                old_policy_refused_before_listener=True, stopped_inventory_preserved=True)


if __name__ == "__main__":
    source, binary = [Path(arg).resolve(strict=True) for arg in sys.argv[1:]]
    with tempfile.TemporaryDirectory(prefix="souldex-source-restore-") as temporary:
        print(json.dumps(verify(source, binary, Path(temporary).resolve()), sort_keys=True))
