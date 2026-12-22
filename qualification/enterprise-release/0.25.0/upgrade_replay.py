"""Verify the native 0.24.0 to 0.25.0 upgrade using stopped synthetic store copies."""
import argparse
from contextlib import contextmanager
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


TENANTS = ("upgrade-team-a", "upgrade-team-b")
WORKSPACE = "upgrade-documents"
VERSIONS = ("0.24.0", "0.25.0")


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    with path.open("rb") as stream:
        from hashlib import file_digest
        return file_digest(stream, "sha256").hexdigest()


def inventory(root):
    items = {}
    for path in sorted(root.rglob("*")):
        check(not path.is_symlink(), "linked input in stopped store")
        key = path.relative_to(root).as_posix()
        if path.is_dir():
            items[key] = (path.stat().st_mode, None)
            continue
        check(path.is_file(), "unexpected input in stopped store")
        items[key] = (path.stat().st_mode, digest(path))
    check({"enterprise.sqlite", "gateway.lock", "objects", "receipts"} <= items.keys(),
          "incomplete stopped Enterprise store")
    return items


def cold_copy(source, destination, expected):
    shutil.copytree(source, destination)
    check(inventory(source) == inventory(destination) == expected, "stopped copy differs from sealed inputs")
    return destination


def run(args, *, data=None):
    return subprocess.run(args, input=data, capture_output=True, check=False, timeout=25)


def reply(args, *, data=None):
    result = run(args, data=data)
    check(result.returncode == 0, f"expected successful {Path(args[0]).name} process: "
          + result.stderr.decode(errors="replace")[:500])
    return json.loads(result.stdout)


def command(kit, script, binary, state, identity, checkpoint):
    return [sys.executable, "-IBS", kit / "tools" / script, "--binary", binary,
            "--state", state, "--identity", identity, "--checkpoint", checkpoint]


def capture(kit, binary, binary_pin, state, identity, checkpoint):
    arguments = command(kit, "restore_preflight.py", binary, state, identity, checkpoint)
    for tenant in TENANTS:
        arguments.extend(("--tenant", tenant))
    result = reply([*arguments[:3], "capture", *arguments[3:], "--binary-sha256", binary_pin,
                    "--identity-sha256", digest(identity)])
    check(result == dict(state="checkpoint_awaits_independent_approval",
                         checkpoint_sha256=digest(checkpoint), tenants=len(TENANTS)),
          "capture receipt does not describe both synthetic tenants")
    return json.loads(checkpoint.read_bytes())


def launch(kit, binary, state, identity, checkpoint, approval):
    return [*command(kit, "serve_restored.py", binary, state, identity, checkpoint),
            "--approved-checkpoint-sha256", approval, "--mode", "integrity", "--port", "0"]


def refused(arguments, expected_reason, state, expected_files):
    result = run(arguments)
    check(result.returncode == 1 and result.stdout == b"" and expected_reason in result.stderr,
          "unexpected restore refusal: " + result.stderr.decode(errors="replace")[:500])
    check(inventory(state) == expected_files, "refused restore changed stopped inputs")


@contextmanager
def running(arguments, approval, binary_pin):
    with subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as process:
        try:
            check(bool(select.select([process.stdout], [], [], 20)[0]), "guarded gateway did not start")
            address = process.stdout.readline(128).strip()
            host, separator, port = address.partition(b":")
            if not (host == b"127.0.0.1" and separator and port.isdigit() and 0 < int(port) <= 65535):
                reason = process.stderr.readline(4096).decode(errors="replace").strip() if select.select(
                    [process.stderr], [], [], 2
                )[0] else "missing guarded startup response"
                raise RuntimeError(f"guarded gateway did not bind loopback: {reason}")
            check(bool(select.select([process.stderr], [], [], 5)[0]), "missing guarded startup receipt")
            receipt = json.loads(process.stderr.readline(8192))
            check(receipt["state"] == "current_authorization_checkpoint_matched"
                  and receipt["checkpoint_sha256"] == approval
                  and receipt["gateway_sha256"] == binary_pin and receipt["tenants"] == len(TENANTS),
                  "startup receipt does not describe the independently approved checkpoint")
            yield int(port)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)


def policy_pin(events, encoded):
    data = b"".join(encoded(event) + b"\n" for event in events)
    return dict(events=len(events), revision=events[-1]["revision"], last_sequence=events[-1]["sequence"],
                history_sha256=sha256(data).hexdigest())


def verify(old_kit, old_binary, old_pin, new_kit, new_binary, new_pin, work):
    for binary, pin, version in ((old_binary, old_pin, VERSIONS[0]), (new_binary, new_pin, VERSIONS[1])):
        check(digest(binary) == pin, f"gateway executable differs from the qualifying {version} build")
        check(subprocess.check_output([binary, "--version"], timeout=8).decode().strip() == version,
              f"expected Enterprise {version}")

    sys.path.insert(0, str(old_kit / "crates/enterprise/tests"))
    from gateway_http import ISSUER, encoded, issuer, request, server

    config, sign = issuer(work)
    original = work / "original-024"
    earlier = work / "stale-policy-024"
    current = work / "approval-authority-copy"
    upgraded = work / "upgrade-copy-025"
    rollback = work / "rollback-copy-024"
    old_checkpoint = work / "approved-024.json"
    new_checkpoint = work / "approved-025.json"

    def admin(binary, state, operation, **fields):
        return reply([binary, "admin", state], data=encoded(dict(operation=operation, **fields)))

    def provision(tenant, subject, content):
        account = admin(old_binary, original, "account", tenant=tenant, issuer=ISSUER,
                        subject=subject, enabled=True)
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=account["actor"])
        admin(old_binary, original, "role", scope=scope, role="member", enabled=True)
        source = dict(id="reference", version=sha256(content).hexdigest(), acl_revision=1)
        obj = original / "objects" / source["version"]
        obj.write_bytes(content)
        obj.chmod(0o400)
        admin(old_binary, original, "source", tenant=tenant, workspace=WORKSPACE, source=source,
              valid_until=int(time.time()) + 600)
        admin(old_binary, original, "grant", scope=scope, source=source, read=True, analyze=True, export=False)
        return scope, source

    retained, reference_a = provision(TENANTS[0], "retained", b"synthetic migration source a\n")
    other, reference_b = provision(TENANTS[1], "other-tenant", b"synthetic migration source b\n")
    peer = admin(old_binary, original, "account", tenant=TENANTS[0], issuer=ISSUER,
                 subject="revoked", enabled=True)
    revoked = dict(retained, actor=peer["actor"])
    admin(old_binary, original, "role", scope=revoked, role="member", enabled=True)
    admin(old_binary, original, "grant", scope=revoked, source=reference_a, read=True, analyze=True, export=False)

    def lookup(tenant, source, key):
        return dict(tenant=tenant, workspace=WORKSPACE, source=source, job_id=key)

    def submit(port, tenant, source, key, subject, status=200):
        return request(port, "verify-source", dict(lookup(tenant, source, key), idempotency_key=key),
                       sign(subject), status, "authorization_denied" if status == 403 else None)

    def audit(binary, state, scope):
        result = admin(binary, state, "audit", scope=scope, after=0, limit=1000)
        events = result["events"]
        check(events and result["head"]["count"] == len(events) and result["head"]["hash"] == events[-1]["hash"]
              and all(event["scope"] == scope for event in events), "runtime audit chain changed scope")
        return events

    def policies(binary, state):
        return {tenant: admin(binary, state, "policy_audit", tenant=tenant, after=0, limit=100)["events"]
                for tenant in TENANTS}

    with server(old_binary, original, config) as port:
        specs = ((TENANTS[0], reference_a, "retained-024", "retained"),
                 (TENANTS[1], reference_b, "other-024", "other-tenant"),
                 (TENANTS[0], reference_a, "peer-024", "revoked"))
        before_receipts = [submit(port, *spec) for spec in specs]
        for receipt, (_, source, key, _) in zip(before_receipts, specs):
            check(receipt["state"] == "completed" and receipt["job_id"] == key
                  and receipt["verified_sha256"] == source["version"], "baseline did not verify source bytes")

    # Hold an old-policy stopped store for the authorization refusal control.
    earlier_policy = policies(old_binary, original)
    earlier_files = inventory(original)
    cold_copy(original, earlier, earlier_files)
    admin(old_binary, original, "grant", scope=revoked, source=reference_a,
          read=False, analyze=False, export=False)
    reviewed_policy = policies(old_binary, original)
    expected = reviewed_policy[TENANTS[0]][-1]
    check(reviewed_policy[TENANTS[0]][:-1] == earlier_policy[TENANTS[0]]
          and expected["revision"] == earlier_policy[TENANTS[0]][-1]["revision"] + 1
          and expected["mutation"]["kind"] == "source_access_revoked"
          and expected["mutation"]["actor"] == revoked["actor"]
          and reviewed_policy[TENANTS[1]] == earlier_policy[TENANTS[1]], "unexpected authority transition")
    reviewed_pins = {tenant: policy_pin(events, encoded) for tenant, events in reviewed_policy.items()}
    reviewed_audits = [audit(old_binary, original, scope) for scope in (retained, other)]
    origin_files = inventory(original)
    cold_copy(original, current, origin_files)
    cold_copy(original, upgraded, origin_files)

    previous = capture(old_kit, old_binary, old_pin, current, config, old_checkpoint)
    recaptured = capture(new_kit, new_binary, new_pin, current, config, new_checkpoint)
    check(previous["gateway_version"] == VERSIONS[0] and previous["gateway_sha256"] == old_pin
          and previous["tenants"] == reviewed_pins and previous["identity_config_sha256"] == digest(config)
          and previous["identity_key_state"]["active"] and not previous["identity_key_state"]["dynamic"],
          "pre-upgrade checkpoint does not match independent synthetic policy and binary pins")
    check(recaptured == dict(previous, gateway_version=VERSIONS[1], gateway_sha256=new_pin),
          "recaptured checkpoint disagrees with the approved pre-upgrade identity or policy")
    # Only the fixture acts as reviewer. A production operator supplies the
    # digest through a separate approval channel after checking current policy.
    current_approval = digest(new_checkpoint)
    previous_approval = digest(old_checkpoint)

    refused(launch(new_kit, new_binary, upgraded, config, old_checkpoint, previous_approval),
            b"invalid checkpoint schema", upgraded, origin_files)
    refused(launch(new_kit, new_binary, earlier, config, new_checkpoint, current_approval),
            b"policy differs from the approved current checkpoint", earlier, earlier_files)
    refused(launch(old_kit, old_binary, current, config, new_checkpoint, current_approval),
            b"invalid checkpoint schema", current, origin_files)

    def existing_receipts(port):
        tenant, source, key, subject = specs[1]
        previous = before_receipts[1]
        check(request(port, "status", lookup(tenant, source, key), sign(subject)) == previous,
              "unchanged tenant's integrity receipt changed during reopen")
        check(submit(port, tenant, source, key, subject) == previous,
              "unchanged tenant's integrity idempotency key produced a new receipt")
        for stale_tenant, stale_source, stale_key, stale_actor in (specs[0], specs[2]):
            request(port, "status", lookup(stale_tenant, stale_source, stale_key), sign(stale_actor),
                    403, "authorization_denied")
        request(port, "status", lookup(TENANTS[1], reference_b, "other-024"), sign("retained"),
                403, "authorization_denied")

    new_job = (TENANTS[0], reference_a, "retained-025", "retained")
    guarded = launch(new_kit, new_binary, upgraded, config, new_checkpoint, current_approval)
    with running(guarded, current_approval, new_pin) as port:
        existing_receipts(port)
        submit(port, TENANTS[0], reference_a, "closed-grant-025", "revoked", 403)
        fresh = submit(port, *new_job)
        check(fresh["state"] == "completed" and fresh["verified_sha256"] == reference_a["version"],
              "new authorized integrity request did not verify the original source")
    # A successful start records a new native observation even for the same
    # static keyset. A second guarded start therefore needs a fresh review.
    upgraded_files = inventory(upgraded)
    refused(guarded, b"restore has a different identity key observation", upgraded, upgraded_files)
    restarted_authority = cold_copy(upgraded, work / "restart-approval-copy", upgraded_files)
    restart_checkpoint = work / "approved-025-restart.json"
    restart = capture(new_kit, new_binary, new_pin, restarted_authority, config, restart_checkpoint)
    previous_keys, current_keys = recaptured["identity_key_state"], restart["identity_key_state"]
    unchanged_key_fields = ("trust_sha256", "keyset_sha256", "dynamic", "valid_until", "keys", "active")
    check(restart == dict(recaptured, identity_key_state=current_keys)
          and all(current_keys[key] == previous_keys[key] for key in unchanged_key_fields)
          and current_keys["generation"] == previous_keys["generation"] + 1
          and current_keys["observed_at"] >= previous_keys["observed_at"]
          and current_keys["retained"] == current_keys["keys"]
          and current_keys["added"] == current_keys["removed"] == 0,
          "restart checkpoint changed reviewed identity trust or tenant policy")
    restart_approval = digest(restart_checkpoint)
    with running(launch(new_kit, new_binary, upgraded, config, restart_checkpoint, restart_approval),
                 restart_approval, new_pin) as port:
        check(submit(port, *new_job) == fresh, "new receipt was not durable and idempotent")
    check(inventory(restarted_authority) == upgraded_files, "guarded restart changed its approval input")

    check(policies(new_binary, upgraded) == reviewed_policy, "upgrade modified tenant authorization history")
    for scope, prefix, historical in zip((retained, other), reviewed_audits, specs):
        post = audit(new_binary, upgraded, scope)
        check(post[:len(prefix)] == prefix, "upgrade lost integrity audit continuity")
        keys = (historical[2], new_job[2]) if scope == retained else (historical[2],)
        for key in keys:
            jobs = [event["kind"] for event in post if event["resource"] == key]
            check(all(jobs.count(kind) == 1 for kind in ("submitted", "claimed", "completed")),
                  "reopening an idempotency key duplicated its durable integrity operation")
    check(inventory(original) == origin_files and inventory(current) == origin_files,
          "upgrade changed the sealed 0.24.0 original or its approval copy")
    cold_copy(original, rollback, origin_files)
    with running(launch(old_kit, old_binary, rollback, config, old_checkpoint, previous_approval),
                 previous_approval, old_pin) as port:
        existing_receipts(port)
        request(port, "status", lookup(*new_job[:3]), sign("retained"), 403, "authorization_denied")
    check(policies(old_binary, rollback) == reviewed_policy, "rollback changed authorization history")
    check(inventory(original) == origin_files and inventory(current) == origin_files
          and inventory(earlier) == earlier_files, "a preserved or refused input changed after both launches")

    return {
        "baseline_edition": VERSIONS[0],
        "upgraded_edition": VERSIONS[1],
        "baseline_gateway_sha256": old_pin,
        "upgraded_gateway_sha256": new_pin,
        "synthetic_tenants": len(TENANTS),
        "checkpoint_history_event_counts": [reviewed_pins[tenant]["events"] for tenant in TENANTS],
        "checkpoint_recaptured_against_independent_current_policy": True,
        "previous_edition_checkpoint_refused_before_listener": True,
        "stale_authorization_snapshot_refused_before_listener": True,
        "upgraded_checkpoint_refused_on_previous_edition": True,
        "unchanged_tenant_pre_upgrade_receipts_reopened": 1,
        "changed_tenant_pre_upgrade_receipts_refused": 2,
        "new_durable_receipts": 1,
        "stale_static_identity_observation_refused_before_restart": True,
        "new_static_observation_approved_for_guarded_restart": True,
        "integrity_audit_chain_preserved": True,
        "current_revocation_and_tenant_isolation_preserved": True,
        "guarded_upgraded_loopback_start": 200,
        "guarded_rollback_loopback_start": 200,
        "rollback_used_only_preserved_previous_store": True,
        "original_approval_and_refused_store_inventories_preserved": True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("old-kit", "old-binary", "new-kit", "new-binary"):
        parser.add_argument(f"--{flag}", required=True, type=Path)
    for flag in ("old-pin", "new-pin"):
        parser.add_argument(f"--{flag}", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-upgrade-") as scratch:
        outcome = verify(args.old_kit.resolve(strict=True), args.old_binary.resolve(strict=True), args.old_pin,
                         args.new_kit.resolve(strict=True), args.new_binary.resolve(strict=True), args.new_pin,
                         Path(scratch).resolve())
    print(json.dumps(outcome, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
