"""Exercise complete source ACL synchronization through the real admin and gateway.

Only disposable identities and local source objects are used. No managed DataRuntime
is required. The active integrity worker provides a real cancellation/revocation test.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, encoded, issuer, request, server


def exercise(binary, directory):
    home = directory / "service"
    config, sign = issuer(directory)
    scope = dict(tenant="alpha", workspace=WORKSPACE)
    sensitive = [str(home).encode(), b"private-source-marker", b"temporary-user-"]

    def admin(operation, reject=False, **fields):
        process = subprocess.run([binary, "admin", home], input=encoded(dict(operation=operation, **fields)),
                                 capture_output=True, timeout=15)
        check(all(value not in process.stdout + process.stderr for value in sensitive), "private admin value")
        if reject:
            check(process.returncode != 0 and not process.stdout.strip(), f"{operation} unexpectedly accepted")
            return None
        check(process.returncode == 0, f"{operation} failed: {process.stderr.decode(errors='replace')}")
        return json.loads(process.stdout)

    def account(name, tenant="alpha"):
        subject = f"temporary-user-{name}"
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        admin("role", scope=dict(tenant=tenant, workspace=WORKSPACE, actor=actor), role="member", enabled=True)
        token = sign(subject)
        sensitive.append(token.encode())
        return actor, token

    owner, owner_token = account("owner")
    reader, reader_token = account("reader")
    added, added_token = account("added")
    outsider, outsider_token = account("outsider", "beta")

    def source(name, data, tenant="alpha"):
        version = hashlib.sha256(data).hexdigest()
        path = home / "objects" / version
        if not path.exists():
            path.write_bytes(data)
        ref = dict(id=name, version=version, acl_revision=1)
        admin("source", tenant=tenant, workspace=WORKSPACE, source=ref, valid_until=int(time.time()) + 600)
        return ref

    def grant(actor, analyze=True, export=False):
        return dict(actor=actor, read=True, analyze=analyze, export=export)

    def manual(ref, actor, tenant="alpha", **access):
        admin("grant", scope=dict(tenant=tenant, workspace=WORKSPACE, actor=actor), source=ref,
              **{key: value for key, value in grant(actor, **access).items() if key != "actor"})

    original = source("ledger", b"id,amount\nprivate-source-marker,3\n")
    manual(original, owner, export=True)
    manual(original, reader, export=True)
    twin = source("ledger", b"id,amount\nprivate-source-marker,3\n", "beta")
    manual(twin, outsider, "beta")
    unrelated = source("other", b"id,amount\n2,5\n")
    manual(unrelated, owner)

    # A sparse 512 MiB immutable object supplies a real streaming worker window.
    block = bytes(1024 * 1024)
    sha = hashlib.sha256()
    for _ in range(512):
        sha.update(block)
    large = dict(id="large-ledger", version=sha.hexdigest(), acl_revision=1)
    path = home / "objects" / large["version"]
    with path.open("xb") as handle:
        handle.truncate(512 * len(block))
    check(path.stat().st_blocks * 512 < len(block), "sparse source allocated payload blocks")
    admin("source", **scope, source=large, valid_until=int(time.time()) + 600)
    manual(large, owner)

    def status(name="ledger", tenant="alpha"):
        return admin("source_acl_status", tenant=tenant, workspace=WORKSPACE, source_id=name)

    def observation(current, grants, **changes):
        now = int(time.time())
        return dict(expected_source=current["source"], expected_policy_revision=current["policy_revision"],
                    observed_at=now, valid_until=now+400, complete=True, grants=grants) | changes

    def sync(snapshot, reject=False, tenant="alpha"):
        return admin("source_acl_snapshot", tenant=tenant, workspace=WORKSPACE, snapshot=snapshot, reject=reject)

    def post(port, route, body, token, expected=200):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
        try:
            connection.request("POST", "/v1/" + route, encoded(body),
                               {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            response = connection.getresponse()
            raw = response.read(256 * 1024 + 1)
            check(response.status == expected and len(raw) <= 256 * 1024 and
                  all(value not in raw for value in sensitive), f"{route}: scoped response")
            return json.loads(raw)
        finally:
            connection.close()

    def sources(port, token, tenant="alpha", expected_revision=None, expected=200):
        if expected_revision is None:
            memberships = post(port, "session/workspaces", {"limit": 10}, token)["memberships"]
            expected_revision = next(m["policy_revision"] for m in memberships if m["tenant"] == tenant)
        return post(port, "session/sources", dict(tenant=tenant, workspace=WORKSPACE, limit=10,
                    expected_revision=expected_revision), token, expected)

    def submission(ref, job, tenant="alpha"):
        return dict(tenant=tenant, workspace=WORKSPACE, source=ref, job_id=job, idempotency_key=job)

    before = status()
    twin_before = status(tenant="beta")
    check(before["grants"] == 2 and before["last_observed_at"] is None, "legacy source status")
    snapshot = observation(before, [grant(added), grant(reader, False)])

    with server(binary, home, config) as port:
        initial = request(port, "verify-source", submission(original, "before"), owner_token)
        check(initial["verified_sha256"] == original["version"], "original integrity result")

        # Failed observations cannot modify any current grant, deadline, revision or audit state.
        invalid = [dict(snapshot, complete=False), dict(snapshot, grants=[grant(added), grant(added)]),
                   dict(snapshot, grants=[grant(outsider)]), dict(snapshot, grants=[dict(grant(added), read=False)]),
                   dict(snapshot, expected_policy_revision=before["policy_revision"]-1),
                   dict(snapshot, expected_source=dict(original, acl_revision=2)),
                   dict(snapshot, expected_source=dict(original, version=unrelated["version"])),
                   dict(snapshot, observed_at=int(time.time())+60),
                   dict(snapshot, observed_at=1, valid_until=2)]
        for rejected in invalid:
            sync(rejected, reject=True)
            check(status() == before, "rejected snapshot changed status")

        applied = sync(snapshot)
        current = applied["status"]
        updated = current["source"]
        check((applied["added"], applied["removed"], applied["changed"], applied["replayed"]) == (1, 1, 1, False),
              "grant reconciliation counts")
        check(updated == dict(original, acl_revision=2) and current["policy_revision"] == before["policy_revision"]+1
              and current["grants"] == 2 and current["last_snapshot_sha256"] == applied["snapshot_sha256"],
              "atomic ACL and policy revisions")
        check(status(tenant="beta") == twin_before, "same source in other tenant changed")
        reversed_snapshot = dict(snapshot, grants=list(reversed(snapshot["grants"])))
        replay = sync(reversed_snapshot)
        check(replay == dict(applied, added=0, removed=0, changed=0, replayed=True), "canonical idempotent replay")
        sync(dict(snapshot, valid_until=snapshot["valid_until"]+1), reject=True)

        # Previous browser scope is stale; the same workspace membership stays
        # visible. The removed source and old/new ACL references are denied.
        stale = sources(port, owner_token, expected_revision=before["policy_revision"], expected=409)
        check(stale == {"error": "policy_stale"}, "old browser scope still usable")
        check([entry["source"]["id"] for entry in sources(port, owner_token)["sources"]] ==
              ["large-ledger", "other"], "removed source remained discoverable")
        reader_sources = sources(port, reader_token)["sources"]
        check(len(reader_sources) == 1 and reader_sources[0]["source"] == updated and
              reader_sources[0]["actions"] == ["read"] and int(time.time()) < reader_sources[0]["valid_until"] <=
              current["valid_until"], "reader permission downgrade")
        check(sources(port, added_token)["sources"][0]["source"] == updated, "new grant not discoverable")
        check(sources(port, outsider_token, "beta")["sources"][0]["source"] == twin, "tenant isolation")
        for ref in (original, updated):
            request(port, "verify-source", submission(ref, "owner-denied"), owner_token, status=403)
        request(port, "verify-source", submission(updated, "reader-denied"), reader_token, status=403)
        request(port, "verify-source", submission(original, "old-revision"), added_token, status=403)
        request(port, "status", {k: v for k, v in submission(original, "before").items() if k != "idempotency_key"},
                owner_token, status=403)
        answer = request(port, "verify-source", submission(updated, "added-success"), added_token)
        check(answer["verified_sha256"] == updated["version"], "new grant could not verify source")

        renewal = observation(current, snapshot["grants"], valid_until=current["valid_until"]+10)
        renewed = sync(renewal)
        check(renewed["status"]["source"] == updated and renewed["status"]["policy_revision"] == current["policy_revision"]+1
              and renewed["status"]["valid_until"] == renewal["valid_until"] and not renewed["replayed"]
              and renewed["added"] == renewed["changed"] == renewed["removed"] == 0, "unchanged ACL renewal")
        sync(snapshot, reject=True)
        stale_observation = observation(renewed["status"], snapshot["grants"],
                                        observed_at=renewal["observed_at"]-1)
        sync(stale_observation, reject=True)

        # Revocation races a real streaming worker. The policy epoch and exact
        # source grant change together before the worker can publish evidence.
        revoke = observation(status("large-ledger"), [])
        running = submission(large, "live-revocation")
        lookup = {key: value for key, value in running.items() if key != "idempotency_key"}
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(request, port, "verify-source", running, owner_token, (403, 409))
            deadline = time.monotonic()+4
            while True:
                check(not future.done() and time.monotonic() < deadline, "did not observe live integrity worker")
                view = request(port, "status", lookup, owner_token, (200, 403))
                if view.get("state") == "running":
                    break
                time.sleep(0.005)
            revoked = sync(revoke)
            check(revoked["removed"] == 1 and revoked["status"]["grants"] == 0, "empty ACL replacement")
            future.result(timeout=10)
        request(port, "status", lookup, owner_token, status=403)
        check(status("large-ledger")["source"]["acl_revision"] == 2, "revoked ACL revision")

    with server(binary, home, config) as port:
        check(sources(port, added_token)["sources"][0]["source"] == updated, "snapshot lost on restart")
        request(port, "verify-source", submission(updated, "after-restart"), added_token)
        request(port, "verify-source", submission(updated, "still-revoked"), owner_token, status=403)
        request(port, "verify-source", submission(twin, "other-tenant", "beta"), outsider_token)

    events = admin("policy_audit", tenant="alpha", after=0, limit=1000)["events"]
    observed = [event for event in events if event["mutation"]["kind"] == "source_acl_snapshot_applied"]
    check(len(observed) == 3 and [event["mutation"]["removed"] for event in observed] == [1, 0, 1],
          "snapshot audit/replay count")
    check(observed[0]["mutation"]["snapshot_sha256"] == applied["snapshot_sha256"] and
          observed[0]["mutation"]["source"] == updated, "audited exact snapshot binding")
    print("Passed authoritative source ACL synchronization: exact CAS, scoped grant changes, rollback, replay, renewal, discovery, live worker revocation, audit and restart.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-source-acl-") as temporary:
        exercise(args.binary.resolve(), Path(temporary))
