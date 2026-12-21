"""Offline gateway smoke test. Run with Python 3 and OpenSSL after cargo build.

Usage: python3 crates/enterprise/tests/gateway_http.py [path/to/souldex-enterprise]
Only synthetic identities, temporary source objects and loopback HTTP are used.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import http.client
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile
import time
import uuid


ISSUER = "https://identity.example.invalid"
AUDIENCE = "local-gateway-test"
KID = "ephemeral-test-key"
WORKSPACE = "same-workspace"
DEFAULT = Path(__file__).resolve().parents[3] / "target/debug/souldex-enterprise"


def check(condition, label):
    if not condition:
        raise AssertionError(label)


def encoded(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


def b64(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def command(*args, data=b""):
    return subprocess.run(args, input=data, capture_output=True, check=True, timeout=15).stdout


def issuer(directory):
    openssl = shutil.which("openssl")
    if not openssl:
        raise RuntimeError("OpenSSL is required to sign the synthetic access tokens")
    key = directory / "private.pem"
    command(openssl, "genrsa", "-out", key, "2048")
    output = command(openssl, "rsa", "-in", key, "-modulus", "-noout")
    modulus = bytes.fromhex(output.decode("ascii").split("=", 1)[1])
    check(len(modulus) == 256, "unexpected ephemeral key size")
    jwk = dict(kty="RSA", use="sig", alg="RS256", kid=KID, n=b64(modulus), e="AQAB")
    config = directory / "identity.json"
    config.write_bytes(encoded(dict(issuer=ISSUER, audience=AUDIENCE,
        max_token_lifetime_seconds=600, keys_valid_until=int(time.time()) + 900, jwks={"keys": [jwk]})))

    def sign(subject, *, typ="at+jwt", kid=KID, **changes):
        now = int(time.time())
        header = dict(alg="RS256", kid=kid, typ=typ)
        claims = dict(iss=ISSUER, sub=subject, aud=AUDIENCE, iat=now, exp=now + 300,
                      jti=uuid.uuid4().hex, client_id="test-app")
        claims.update(changes)
        message = b64(encoded(header)) + "." + b64(encoded(claims))
        signature = command(openssl, "dgst", "-sha256", "-sign", key, data=message.encode())
        return message + "." + b64(signature)

    return config, sign


@contextlib.contextmanager
def server(binary, root, config):
    args = [binary, "serve", root, config, "0"]
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as child:
        try:
            check(select.select([child.stdout], [], [], 10)[0], "gateway startup timed out")
            host, sep, port = child.stdout.readline(128).strip().partition(b":")
            check(host == b"127.0.0.1" and sep and 0 < int(port) <= 65535, "no loopback listener")
            yield int(port)
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=3)


def request(port, route, body=None, token=None, status=200, error=None):
    headers = {"Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = "Bearer " + token
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    try:
        if body is None:
            connection.request("GET", "/health")
        else:
            connection.request("POST", "/v1/jobs/" + route, encoded(body), headers)
        reply = connection.getresponse()
        expected = status if isinstance(status, tuple) else (status,)
        check(reply.status in expected, f"{route} expected HTTP {status}, received {reply.status}")
        result = json.loads(reply.read(8192))
        if error:
            check(result == {"error": error}, f"{route} unexpected error body")
        return result
    finally:
        connection.close()


def exercise(binary, directory):
    root = directory / "service"
    config, sign = issuer(directory)

    def admin(operation, **fields):
        row = json.loads(command(binary, "admin", root, data=encoded(dict(operation=operation, **fields))))
        check(operation in ("audit", "account", "policy_audit") or row == {"ok": True}, operation)
        return row

    def account(tenant, subject, enabled):
        return admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=enabled)["actor"]

    def provision(tenant, subject, content, source_id="same-note"):
        actor = account(tenant, subject, True)
        scope = dict(tenant=tenant, actor=actor, workspace=WORKSPACE)
        admin("role", scope=scope, role="member", enabled=True)
        if content is None:
            # A short window to interrupt a real streaming hash. Only the
            # file length is set, with no payload blocks written.
            chunk = bytes(1024 * 1024)
            sha = hashlib.sha256()
            for _ in range(512):
                sha.update(chunk)
            digest = sha.hexdigest()
            with (root / "objects" / digest).open("xb") as sparse:
                sparse.truncate(512 * len(chunk))
        else:
            digest = hashlib.sha256(content).hexdigest()
            (root / "objects" / digest).write_bytes(content)
        source = dict(id=source_id, version=digest, acl_revision=1)
        admin("source", tenant=tenant, workspace=WORKSPACE, source=source, valid_until=int(time.time()) + 600)
        admin("grant", scope=scope, source=source, read=True, analyze=True, export=False)
        lookup = dict(tenant=tenant, workspace=WORKSPACE, job_id="same-job", source=source)
        return scope, lookup

    # Both objects cross the streaming reader's 128 KiB boundary.
    alice_data = b"alpha-private-fixture\n" * 8192
    alice_scope, a = provision("alpha", "alice", alice_data)
    peer_scope, _ = provision("alpha", "peer", alice_data)
    bob_scope, b = provision("beta", "bob", b"beta-private-fixture\n" * 8192)
    worker_scope, large = provision("gamma", "gamma-owner", None, "sparse")
    alice, bob, peer = sign("alice"), sign("bob"), sign("peer")
    check(alice_scope["actor"] != bob_scope["actor"], "distinct actors expected")
    submit_a = dict(a, idempotency_key="same-request")
    submit_b = dict(b, idempotency_key="same-request")
    denied = (403, "authorization_denied")

    def interrupt(port, operation):
        token = sign("gamma-owner")
        query = dict(large, job_id=operation)
        submission = dict(query, idempotency_key=operation)
        expected = (409, "job_conflict") if operation == "cancel" else denied
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(request, port, "verify-source", submission, token, *expected)
            deadline = time.monotonic() + 3
            while True:
                check(time.monotonic() < deadline, "did not observe the worker running")
                # The status request can race the initial durable submit.
                view = request(port, "status", query, token, (200, 403))
                if view.get("state") == "running":
                    break
                check(view == {"error": "authorization_denied"} or view.get("state") == "queued",
                      "worker finished before interruption")
                check(not pending.done(), "worker exited before status observation")
                time.sleep(0.005)
            check(view["verified_sha256"] is None, "running worker published a digest")
            if operation == "cancel":
                request(port, "verify-source", dict(submit_b, job_id="busy", idempotency_key="busy"),
                        bob, 503, "service_unavailable")
                cancelled = request(port, "cancel", query, token)
                check(cancelled["state"] == "cancelled" and cancelled["verified_sha256"] is None,
                      "cancellation did not fence the worker")
            else:
                admin("revoke", tenant="gamma", workspace=WORKSPACE, id=query["source"]["id"])
            pending.result(timeout=4)
        if operation == "cancel":
            check(request(port, "status", query, token) == cancelled, "cancelled state overwritten")
        else:
            request(port, "status", query, token, *denied)
        # A previously unseen job must execute, not replay a prior receipt.
        key = "after-" + operation
        fresh = request(port, "verify-source", dict(submit_b, job_id=key, idempotency_key=key), bob)
        check(fresh["state"] == "completed" and fresh["verified_sha256"] == b["source"]["version"],
              "worker slot unavailable after interruption")

    with server(binary, root, config) as port:
        check(request(port, "health") == {"ready": True, "mode": "source_integrity_pilot"}, "health")
        second = subprocess.run([binary, "serve", root, config, "0"], input=b"", capture_output=True, timeout=5)
        check(second.returncode != 0 and not second.stdout, "second worker pool on same root")
        # Change the subject without resigning the token. Other negative
        # controls are correctly signed with the locally trusted key.
        header, _, signature = bob.split(".")
        forged = ".".join([header, sign("alice").split(".")[1], signature])
        now = int(time.time())
        invalid = [None, forged, sign("alice", aud="other"), sign("alice", iss="https://other.invalid"),
                   sign("alice", typ="JWT"), sign("alice", kid="missing"),
                   sign("alice", iat=now-300, exp=now-1), sign("alice", nbf=now+90)]
        for token in invalid:
            request(port, "verify-source", submit_a, token, 401, "authentication_required")
        intruder = sign("bob", tenant="alpha", roles=["member", "policy_admin"], actor=alice_scope["actor"])
        request(port, "verify-source", submit_a, intruder, *denied)
        request(port, "verify-source", submit_b, alice, *denied)
        request(port, "status", dict(a, workspace="elsewhere"), alice, *denied)
        verified = request(port, "verify-source", submit_a, alice)
        other = request(port, "verify-source", submit_b, bob)
        for view, query in [(verified, a), (other, b)]:
            check(view["state"] == "completed" and view["job_id"] == query["job_id"], "job completion")
            check(view["verified_sha256"] == query["source"]["version"], "source hash mismatch")
        check(request(port, "verify-source", submit_a, alice) == verified, "duplicate changed state")
        request(port, "verify-source", dict(submit_a, idempotency_key="new"), alice, 409, "job_conflict")
        request(port, "cancel", a, alice, 409, "job_conflict")
        request(port, "status", dict(a, job_id="wrong-job"), alice, *denied)
        # A different workspace member has the same source grant but no job ownership.
        request(port, "status", a, peer, *denied)
        request(port, "cancel", a, peer, *denied)
        request(port, "status", a, bob, *denied)
        request(port, "cancel", b, alice, *denied)
        interrupt(port, "cancel")
        interrupt(port, "revoke")

    with server(binary, root, config) as port:
        check(request(port, "status", a, alice) == verified, "lost receipt after restart")
        check(request(port, "verify-source", submit_a, alice) == verified, "re-executed saved request")
        obj = root / "objects" / a["source"]["version"]
        obj.write_bytes(alice_data[:-1] + b"!")
        broken = dict(a, job_id="changed")
        request(port, "verify-source", dict(broken, idempotency_key="changed"), alice, 409, "source_unverified")
        failed = request(port, "status", broken, alice)
        check(failed["state"] == "failed" and failed["verified_sha256"] is None, "unverified bytes escaped")
        obj.write_bytes(alice_data)
        restored = request(port, "verify-source", dict(submit_a, job_id="restored", idempotency_key="restored"), alice)
        check(restored["verified_sha256"] == a["source"]["version"], "restored bytes failed")
        admin("revoke", tenant="alpha", workspace=WORKSPACE, id=a["source"]["id"])
        request(port, "status", a, alice, *denied)
        request(port, "verify-source", submit_a, alice, *denied)
        check(request(port, "status", b, bob) == other, "sibling tenant disturbed")
        account("beta", "bob", False)
        request(port, "status", b, bob, *denied)
        account("beta", "bob", True)
        request(port, "status", b, bob, *denied)

    def audit(scope, denial="source_permission_denied"):
        rows = admin("audit", scope=scope, after=0, limit=1000)
        events = rows["events"]
        check(events and all(row["scope"] == scope for row in events), "audit scope")
        check(rows["head"]["count"] == len(events) and rows["head"]["hash"] == events[-1]["hash"], "audit chain")
        check(any(row["kind"] == "access" and row["outcome"] == "denied"
                  and row["reason"] == denial for row in events), f"missing {denial}")
        check(all(value not in encoded(rows) for value in
                  (b"alpha-private-fixture", b"beta-private-fixture", alice.encode(), bob.encode(), peer.encode())),
              "sensitive audit")
        return events

    events = audit(alice_scope)
    check(any(row["resource"] == "wrong-job" and row["operation"] == "inspect_job"
              and row["reason"] == "job_access_denied" and row["outcome"] == "denied"
              for row in events), "wrong job did not record a final denial")
    bob_events = audit(bob_scope)
    check(not any(r["resource"] == "busy" and r["kind"] == "submitted" for r in bob_events),
          "busy gateway created a durable job")
    worker_events = audit(worker_scope)
    for key in ("cancel", "revoke"):
        kinds = [r["kind"] for r in worker_events if r["resource"] == key]
        check(kinds.count("claimed") == 1 and "completed" not in kinds, "interrupted job receipt")
        if key == "cancel":
            check(kinds.count("cancelled") == 1, "missing cancellation audit")
    peer_events = audit(peer_scope, "job_access_denied")
    check(any(row["reason"] == "source_permission_granted" for row in peer_events), "peer lacks source grant")
    check({row["operation"] for row in peer_events if row["outcome"] == "denied"}
          == {"inspect_job", "cancel_job"}, "job ownership denial not attributed")
    foreign = audit(dict(alice_scope, actor=bob_scope["actor"]))
    check(all(row["outcome"] == "denied" for row in foreign), "foreign identity succeeded")
    for kind in ("submitted", "claimed", "completed"):
        check(sum(row["kind"] == kind and row["resource"] == a["job_id"] for row in events) == 1,
              f"duplicate {kind}")
    bootstrap = ["account_enabled", "role_added", "source_refreshed", "source_grant_changed"]
    for tenant, expected in [("alpha", bootstrap * 2 + ["source_revoked"]),
                             ("beta", bootstrap + ["account_disabled", "account_enabled"])]:
        rows = admin("policy_audit", tenant=tenant, after=0, limit=1000)["events"]
        check([r["mutation"]["kind"] for r in rows] == expected, "unexpected policy events")
        check(all(r["tenant"] == tenant and r["operator_uid"] == os.getuid() and
                  r["operator_euid"] == os.geteuid() for r in rows), "policy event attribution")
        check(all(y["revision"] == x["revision"] + 1 for x, y in zip(rows, rows[1:])), "policy revision gap")
        check(admin("policy_audit", tenant=tenant, after=rows[-2]["sequence"], limit=1)["events"] == rows[-1:],
              "policy event pagination")
        check(not any(s in encoded(rows) for s in (b'"alice"', b'"bob"', b'"peer"', ISSUER.encode())),
              "directory identity leaked")
    print(f"Passed {len(invalid)} authentication controls, 3 tenants, SHA-256 verification, "
          "idempotency, restart, changed source, mid-flight cancellation and revocation, "
          "worker release, disabled token and scoped audit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, nargs="?", default=DEFAULT)
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-gateway-") as temporary:
        exercise(args.binary.resolve(strict=True), Path(temporary))
