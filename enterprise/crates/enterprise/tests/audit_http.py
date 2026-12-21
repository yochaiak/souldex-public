"""Offline workspace audit acceptance with a real loopback gateway and ephemeral RSA tokens.

Usage: python3 -IBS crates/enterprise/tests/audit_http.py [path/to/souldex-enterprise]
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, command, encoded, issuer, request, server


def exercise(binary, directory):
    root = directory / "service"
    config, sign = issuer(directory)
    sensitive = [ISSUER.encode(), str(root).encode(), b"private-cell-marker", b"Bearer "]

    def admin(operation, **fields):
        row = json.loads(command(binary, "admin", root, data=encoded(dict(operation=operation, **fields))))
        check(operation in ("account", "audit") or row == {"ok": True}, operation)
        return row

    def provision(tenant, subject, role):
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        sensitive.extend((subject.encode(), token.encode()))
        return scope, token

    def source(scope, marker):
        content = b"private-cell-marker:" + marker
        digest = hashlib.sha256(content).hexdigest()
        (root / "objects" / digest).write_bytes(content)
        item = dict(id="same-source", version=digest, acl_revision=1)
        admin("source", tenant=scope["tenant"], workspace=scope["workspace"],
              source=item, valid_until=int(time.time())+600)
        return dict(tenant=scope["tenant"], workspace=scope["workspace"],
                    source=item, job_id="same-job", idempotency_key="same-key")

    def trusted(scope):
        page = admin("audit", scope=scope, after=0, limit=1000)
        check(page["head"]["count"] == len(page["events"]), "incomplete trusted audit")
        raw = encoded(page)
        check(all(secret not in raw for secret in sensitive), "sensitive data in persisted audit")
        return page["events"]

    def events(token, query, status=200):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
        try:
            headers = {"Content-Type": "application/json"}
            if token:
                headers["Authorization"] = "Bearer " + token
            client.request("POST", "/v1/audit/events", encoded(query), headers)
            response = client.getresponse()
            raw = response.read(65537)
            check(response.status == status, f"audit expected HTTP {status}, got {response.status}")
            check(len(raw) <= 65536 and all(secret not in raw for secret in sensitive), "sensitive audit data")
            page = json.loads(raw)
            if status == 200:
                check(set(page) == {"events", "through", "next"}, "unexpected audit shape")
            else:
                errors = {400: "invalid_request", 401: "authentication_required", 403: "authorization_denied"}
                check(page == {"error": errors[status]}, "audit denial leaked details")
            return page
        finally:
            client.close()

    def snapshot(token, query, scopes, interleave=None):
        # Independent, complete per-actor chains from the trusted local operator.
        expected = sorted((r for scope in scopes for r in trusted(scope)), key=lambda r: r["sequence"])
        check(len(expected) > query["limit"], "fixture must cross page boundaries")
        ceiling = expected[-1]["sequence"]
        page = events(token, query)
        if interleave:
            interleave()
        offset = 0
        while True:
            batch = expected[offset:offset+query["limit"]]
            check(page["through"] == ceiling and page["events"] == batch, "audit rows or boundary drifted")
            offset += len(batch)
            if offset == len(expected):
                check(page["next"] is None, "snapshot did not terminate")
                return expected, ceiling
            check(page["next"] == batch[-1]["sequence"], "incorrect continuation cursor")
            page = events(token, dict(query, after=page["next"], through=ceiling))

    shared = "directory-shared-member"
    member, user = provision("alpha", shared, "member")
    peer, other = provision("alpha", "directory-peer-member", "member")
    twin, twin_user = provision("beta", shared, "member")
    auditor, reader = provision("alpha", "directory-alpha-reviewer", "auditor")
    _, beta_reader = provision("beta", "directory-beta-reviewer", "auditor")
    check(member["actor"] == twin["actor"] != peer["actor"], "shared actor fixture")
    elsewhere = dict(peer, workspace="other-workspace")
    admin("role", scope=elsewhere, role="member", enabled=True)
    a, b, c = source(member, b"alpha"), source(twin, b"beta"), source(elsewhere, b"elsewhere")
    jobs = [(member, user, a), (peer, other, a), (twin, twin_user, b), (elsewhere, other, c)]
    for scope, _, job in jobs:
        admin("grant", scope=scope, source=job["source"], read=True, analyze=True, export=False)

    with server(binary, root, config) as port:
        for _, token, job in jobs:
            verified = request(port, "verify-source", job, token)
            check(verified["verified_sha256"] == job["source"]["version"], "source job fixture")
        # An auditor can inspect events without acquiring source rights.
        request(port, "verify-source", a, reader, 403, "authorization_denied")
        q = dict(tenant="alpha", workspace=WORKSPACE, after=0, limit=2)
        beta = dict(q, tenant="beta")
        events(None, q, 401)
        header, payload, _ = reader.split(".")
        events(".".join((header, payload, user.split(".")[2])), q, 401)
        events(user, q, 403)
        forged = sign(shared, tenant="alpha", actor=auditor["actor"], roles=["auditor"])
        sensitive.append(forged.encode())
        events(forged, dict(q, actor=auditor["actor"]), 403)
        events(reader, beta, 403)
        events(reader, dict(q, workspace=elsewhere["workspace"]), 403)

        def late_job():
            late = dict(a, job_id="late", idempotency_key="late")
            check(request(port, "verify-source", late, other)["state"] == "completed", "interleaved job")

        original, through = snapshot(reader, q, [member, peer, auditor], late_job)
        check(not any(r["resource"] == "late" for r in original), "late job in previous snapshot")
        check(sum(r["kind"] == "completed" for r in original) == 2, "scope contamination")
        filtered, _ = snapshot(reader, dict(q, actor=peer["actor"]), [peer])
        check(any(r["resource"] == "late" and r["kind"] == "completed" and r["sequence"] > through
                  for r in filtered), "new snapshot missed late job")
        snapshot(reader, dict(q, actor=member["actor"]), [member])
        snapshot(beta_reader, dict(beta, actor=twin["actor"]), [twin])
        check(events(reader, dict(q, actor="f"*64)) == {"events": [], "through": 0, "next": None},
              "empty actor filter leaked another scope's high water mark")
        events(reader, dict(q, through=10**12), 400)
        events(reader, dict(q, after=through+1, through=through), 400)
        events(reader, dict(q, actor="private-cell-marker@example.invalid"), 400)
        events(reader, dict(q, limit=0), 400)
        events(reader, dict(q, limit=1001), 400)
        before = trusted(auditor)
        check(any(r["operation"] == "inspect_audit" and r["outcome"] == "allowed" for r in before),
              "successful audit read was not logged")
        admin("role", scope=auditor, role="auditor", enabled=False)
        events(reader, dict(q, after=original[1]["sequence"], through=through), 403)
        events(reader, q, 403)
        # The same operational role in another tenant remains independent.
        snapshot(beta_reader, dict(beta, actor=twin["actor"]), [twin])
        after = trusted(auditor)[len(before):]
        check([(r["operation"], r["outcome"]) for r in after] == [("inspect_audit", "denied")]*2,
              "missing audit of revoked reads")
    print("Passed audit HTTP role separation, tenant and workspace isolation, stable pagination, "
          "actor filters, access logging and live revocation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path, nargs="?", default=DEFAULT)
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-audit-") as tmp:
        exercise(args.binary.resolve(strict=True), Path(tmp))
