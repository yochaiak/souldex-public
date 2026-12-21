"""Offline directory lifecycle acceptance on a disposable enterprise gateway.

Use python3.14 -IBS directory_http.py --binary GATEWAY [--scale].
The optional import exercises 100,000 synthetic directory members with one
group each and only one provisioned account. No external identities, live
service state or managed analytics runtime are required.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes as c
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, encoded, issuer, request, server
from quality_http import Observe, Rusage

A, B = "alpha", "beta"
DIRECTORY = "local-sync"
STAFF, REVIEW = "private-group-ops", "private-group-review"
OWNER, PEER, DISABLED, CLAIM, UNKNOWN = ("synthetic-subject-" + suffix for suffix in
                                        ("owner", "peer", "disabled", "claims", "unknown"))
DENIED = (403, "authorization_denied")
SCALE = 100_000
MARKERS = (b"synthetic-subject-", b"private-group-", b"synthetic-scale-", b"private-cell-",
           b"Bearer ", ISSUER.encode())
GIB = 1024**3


def emit(**data):
    print(json.dumps(data, sort_keys=True), flush=True)


def digest(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value)


def actor(subject):
    return hashlib.sha256(len(ISSUER.encode()).to_bytes(8, "big") + ISSUER.encode() + subject.encode()).hexdigest()


def guards(observer, directory):
    check(observer.pressure() == 1, "normal memory pressure required")
    check(shutil.disk_usage(directory).free >= 20*GIB + 512*1024**2, "disk reserve")


def no_secrets(data, extra=()):
    check(not any(marker in data for marker in (*MARKERS, *extra)), "sensitive identity or source data exposed")


def storage_check(home):
    # Include any SQLite journal or WAL pages still present after shutdown.
    checked = 0
    for path in home.glob("enterprise.sqlite*"):
        check(path.is_file() and not path.is_symlink(), "unexpected storage object")
        checked += 1
        with path.open("rb") as db:
            tail = b""
            for block in iter(lambda: db.read(1024*1024), b""):
                raw = tail + block
                no_secrets(raw)
                tail = raw[-64:]
    check(checked, "missing policy database")


def administer(binary, home, operation, *, reject=False, **fields):
    p = subprocess.run([binary, "admin", home], input=encoded(dict(operation=operation, **fields)),
                       capture_output=True, timeout=10)
    no_secrets(p.stdout + p.stderr)
    if reject:
        check(p.returncode > 0 and not p.stdout.strip(), f"unexpected {operation} acceptance")
        return
    check(p.returncode == 0 and len(p.stdout) <= 512*1024, f"{operation} failed")
    reply = json.loads(p.stdout)
    if operation in ("role", "source", "grant"):
        check(reply == {"ok": True}, operation)
    return reply


def discovery(port, token, route="workspaces", body=None, status=200, error=None):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    try:
        client.request("POST", "/v1/session/" + route, encoded(body if body is not None else {"limit": 10}),
                       {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = client.getresponse()
        raw = response.read(131073)
        check(len(raw) <= 131072, "unbounded discovery response")
        no_secrets(raw, (token.encode(),))
        check(response.status == status, f"{route} expected {status}, got {response.status}")
        page = json.loads(raw)
        if error is not None:
            check(page == {"error": error}, "unexpected discovery error")
        return page
    finally:
        client.close()


def memberships(port, token, subject=OWNER):
    page = discovery(port, token)
    check(page["actor"] == actor(subject) and page["next"] is None, "principal or page binding")
    rows = page["memberships"]
    check(all(row["workspace"] == WORKSPACE and row["valid_until"] > int(time.time()) for row in rows),
          "workspace freshness")
    grouped = {row["tenant"]: row for row in rows}
    check(len(rows) == len(grouped), "duplicate workspace")
    return grouped


def sources(port, token, membership, status=200, error=None):
    query = dict(tenant=membership["tenant"], workspace=WORKSPACE,
                 expected_revision=membership["policy_revision"], limit=10)
    page = discovery(port, token, "sources", query, status, error)
    if status == 200:
        check(page["tenant"] == membership["tenant"] and page["workspace"] == WORKSPACE
              and page["policy_revision"] == membership["policy_revision"] and page["next"] is None
              and page["valid_until"] <= membership["valid_until"], "source scope or expiry")
        check(all(row["valid_until"] <= membership["valid_until"] for row in page["sources"]),
              "source action outlives its role")
    return page


def configure(enabled=True):
    return dict(directory_id=DIRECTORY, issuer=ISSUER, enabled=enabled)


def mapping(group=STAFF, role="member", enabled=True):
    return dict(directory_id=DIRECTORY, group_id=group, workspace=WORKSPACE, role=role, enabled=enabled)


def snapshot(generation, members, *, observed_at=None, ttl=120):
    now = int(time.time())
    return dict(directory_id=DIRECTORY, issuer=ISSUER, generation=generation,
                observed_at=now if observed_at is None else observed_at, valid_until=now+ttl,
                complete=True, members=[dict(subject=subject, groups=groups) for subject, groups in members])


def applied(result, statement, tenant=A, *, added, removed):
    directory = result["directory"]
    count = sum(len(m["groups"]) for m in statement["members"])
    check(result["replayed"] is False and result["added"] == added and result["removed"] == removed,
          "snapshot delta")
    check(directory["tenant"] == tenant and directory["active"] is True
          and directory["directory_id"] == DIRECTORY and directory["enabled"]
          and all(directory[key] == statement[key] for key in ("generation", "observed_at", "valid_until"))
          and directory["subjects"] == len(statement["members"]) and directory["memberships"] == count
          and digest(directory["issuer_sha256"]) and digest(directory["snapshot_sha256"]), "directory status")
    return directory


def policy_events(binary, home, tenant):
    events = administer(binary, home, "policy_audit", tenant=tenant, after=0, limit=1000)["events"]
    check(events and all(event["tenant"] == tenant and event["operator_uid"] == os.getuid()
                         and event["operator_euid"] == os.geteuid() for event in events), "policy attribution")
    return [event["mutation"] for event in events if event["mutation"]["kind"].startswith("directory_")]


def wait_until(deadline):
    check(0 <= deadline - time.time() <= 5, "unexpected expiry delay")
    time.sleep(max(0, deadline - time.time()) + .04)


def exercise(binary, temp):
    identity, sign = issuer(temp)
    home = temp / "service"
    obs = Observe()
    guards(obs, temp)

    def admin(operation, **fields):
        return administer(binary, home, operation, **fields)

    def status(tenant=A):
        return admin("directory_status", tenant=tenant, directory_id=DIRECTORY)

    def sync(statement, tenant=A, reject=False):
        return admin("directory_snapshot", tenant=tenant, snapshot=statement, reject=reject)

    def scope(tenant, subject=OWNER):
        return dict(tenant=tenant, workspace=WORKSPACE, actor=actor(subject))

    def submit(port, token, item, job, tenant=A, denied=False):
        lookup = dict(tenant=tenant, workspace=WORKSPACE, source=item, job_id=job)
        result = request(port, "verify-source", dict(lookup, idempotency_key=job), token,
                         *(DENIED if denied else (200,)))
        if not denied:
            check(result["state"] == "completed" and result["verified_sha256"] == item["version"], "wrong receipt")
        return lookup

    body = b"Item,Quantity\nprivate-cell-marker,7\n"
    source = dict(id="table", version=hashlib.sha256(body).hexdigest(), acl_revision=1)
    tokens = {subject: sign(subject, groups=[STAFF, REVIEW], roles=["member", "policy_admin", "auditor"])
              for subject in (OWNER, PEER, DISABLED, CLAIM, UNKNOWN)}
    token = tokens[OWNER]
    mapping_hashes = []
    for tenant in (A, B):
        for subject in ((OWNER, PEER, DISABLED, CLAIM) if tenant == A else (OWNER,)):
            created = admin("account", tenant=tenant, subject=subject, issuer=ISSUER, enabled=subject != DISABLED)
            check(created == {"actor": actor(subject)}, "incorrect identity hash")
        created = admin("directory_configure", tenant=tenant, config=configure())
        check(not created["active"] and created["generation"] == 0 and created["snapshot_sha256"] is None,
              "configuration alone published roles")
        check(admin("directory_configure", tenant=tenant, config=configure()) == created, "non-idempotent config")
        role = admin("directory_role_mapping", tenant=tenant, mapping=mapping())
        check(role["changed"] and digest(role["group_sha256"]), "missing group hash")
        check(admin("directory_role_mapping", tenant=tenant, mapping=mapping()) == dict(role, changed=False),
              "non-idempotent mapping")
        mapping_hashes.append(role["group_sha256"])
        if tenant == A:
            admin("directory_role_mapping", tenant=A, mapping=mapping(REVIEW, "metric_reviewer"))
            (home / "objects" / source["version"]).write_bytes(body)
        admin("source", tenant=tenant, workspace=WORKSPACE, source=source, valid_until=int(time.time())+600)
        for subject in ((OWNER, CLAIM, DISABLED) if tenant == A else (OWNER,)):
            admin("grant", scope=scope(tenant, subject), source=source, read=True, analyze=True, export=False)
    check(mapping_hashes[0] != mapping_hashes[1], "group hashes must be tenant-bound")

    with server(binary, home, identity) as port:
        check(not memberships(port, token), "JWT group claims granted membership")
        submit(port, token, source, "before", denied=True)
        members = [(OWNER, [STAFF, REVIEW]), (PEER, [STAFF]), (DISABLED, [STAFF]), (UNKNOWN, [STAFF])]
        first = snapshot(1, members)
        initial = applied(sync(first), first, added=5, removed=0)
        check(status() == initial, "snapshot did not persist")
        twin = snapshot(1, [(OWNER, [STAFF])])
        independent = applied(sync(twin, B), twin, B, added=1, removed=0)
        check(status(B) == independent, "sibling tenant status")
        original = memberships(port, token)
        check(set(original) == {A, B} and original[A]["roles"] == ["member", "metric_reviewer"]
              and original[B]["roles"] == ["member"] and original[A]["workspace_actions"] == [],
              "tenant role mapping or untrusted claims")
        check(original[A]["valid_until"] == first["valid_until"], "workspace deadline")
        page = discovery(port, token, body={"limit": 1})
        check(page["memberships"] == [original[A]] and page["next"] == dict(tenant=A, workspace=WORKSPACE),
              "pagination tenant binding")
        check(discovery(port, token, body={"after": page["next"], "limit": 1})["memberships"] == [original[B]],
              "cursor discovery")
        discovery(port, token, body={"limit": 101}, status=400, error="invalid_request")
        check(sources(port, token, original[A])["sources"] == [dict(source=source, valid_until=first["valid_until"],
              actions=["read", "analyze", "submit_job", "approve_metric"])], "role-derived actions")
        check(sources(port, token, original[B])["sources"][0]["actions"] == ["read", "analyze", "submit_job"],
              "cross-tenant action leakage")
        for subject in (DISABLED, CLAIM, UNKNOWN):
            check(not memberships(port, tokens[subject], subject), "disabled, forged, or unprovisioned identity")
            submit(port, tokens[subject], source, "hidden", denied=True)
        peer = memberships(port, tokens[PEER], PEER)
        check(peer[A]["roles"] == ["member"] and sources(port, tokens[PEER], peer[A])["sources"] == [],
              "directory role bypassed source ACL")
        submit(port, tokens[PEER], source, "ungranted", denied=True)
        allowed = submit(port, token, source, "permitted")
        sibling = submit(port, token, source, "permitted", B)

        canonical = dict(first, members=[dict(m, groups=list(reversed(m["groups"]))) for m in reversed(first["members"])])
        check(sync(canonical) == dict(directory=initial, added=0, removed=0, replayed=True), "canonical replay")
        new = dict(first, generation=2)
        for rejected in (dict(first, members=[]), dict(new, complete=False), dict(new, issuer="https://else.invalid"),
                         dict(new, members=new["members"] + [new["members"][0]]),
                         dict(new, members=[dict(subject=OWNER, groups=[STAFF, STAFF])]),
                         dict(new, observed_at=first["observed_at"]-1),
                         dict(new, observed_at=int(time.time())+60), dict(new, valid_until=int(time.time())),
                         dict(new, valid_until=first["observed_at"]+3601)):
            sync(rejected, reject=True)
        check(status() == initial and memberships(port, token) == original, "rejection partially changed roles")

        # A manual grant of the same role survives replacement of all synced memberships.
        admin("role", scope=scope(A), role="member", enabled=True)
        sources(port, token, original[A], 409, "policy_stale")
        empty = snapshot(2, [])
        applied(sync(empty), empty, added=0, removed=5)
        sync(first, reject=True)
        manual = memberships(port, token)[A]
        check(manual["roles"] == ["member"] and manual["valid_until"] > initial["valid_until"],
              "manual role was removed or shortened")
        submit(port, token, source, "manual")
        admin("role", scope=scope(A), role="member", enabled=False)
        check(memberships(port, token) == {B: original[B]}, "manual withdrawal ignored")
        request(port, "status", allowed, token, *DENIED)
        request(port, "status", sibling, token)

        restored = snapshot(3, members)
        applied(sync(restored), restored, added=5, removed=0)
        # Disabling the directory cannot be undone by replaying a still-valid snapshot.
        admin("directory_configure", tenant=A, config=configure(False))
        check(not status()["active"] and A not in memberships(port, token), "directory disable")
        sync(snapshot(4, members), reject=True)
        admin("directory_configure", tenant=A, config=configure())
        sync(restored, reject=True)
        check(not status()["active"] and A not in memberships(port, token), "directory replay after reenable")
        refreshed = snapshot(4, members)
        applied(sync(refreshed), refreshed, added=0, removed=0)
        check(A in memberships(port, token), "fresh generation did not restore roles")
        admin("directory_role_mapping", tenant=A, mapping=mapping(REVIEW, "metric_reviewer", False))
        check(memberships(port, token)[A]["roles"] == ["member"], "mapping removal ignored")
        admin("directory_role_mapping", tenant=A, mapping=mapping(REVIEW, "metric_reviewer"))
        current = status()

    with server(binary, home, identity) as port:
        check(status() == current and memberships(port, token)[A]["roles"] == ["member", "metric_reviewer"],
              "directory state lost across restart")
        # An actual streaming hash is revoked while its durable lease is running.
        guards(obs, temp)
        chunk = bytes(1024**2)
        sha = hashlib.sha256()
        for _ in range(512):
            sha.update(chunk)
        large = dict(id="sparse", version=sha.hexdigest(), acl_revision=1)
        with (home / "objects" / large["version"]).open("xb") as sparse:
            sparse.truncate(512 * len(chunk))
        admin("source", tenant=A, workspace=WORKSPACE, source=large, valid_until=int(time.time())+600)
        admin("grant", scope=scope(A), source=large, read=True, analyze=True, export=False)
        lookup = dict(tenant=A, workspace=WORKSPACE, source=large, job_id="directory-interrupt")
        guards(obs, temp)
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(request, port, "verify-source", dict(lookup, idempotency_key=lookup["job_id"]),
                                  token, *DENIED)
            deadline = time.monotonic()+4
            while time.monotonic() < deadline:
                running = request(port, "status", lookup, token, (200, 403))
                if running.get("state") == "running":
                    break
                time.sleep(.005)
            check(running.get("state") == "running" and running["verified_sha256"] is None
                  and not pending.done(), "missed running lease")
            removed = snapshot(5, [])
            applied(sync(removed), removed, added=0, removed=5)
            pending.result(timeout=4)
        check(memberships(port, token) == {B: original[B]}, "empty snapshot did not revoke live token")
        request(port, "status", lookup, token, *DENIED)
        request(port, "status", allowed, token, *DENIED)
        submit(port, token, source, "post-revoke", denied=True)
        submit(port, token, source, "sibling-after", B)
        check(status(B) == independent, "unrelated tenant mutated")

        # TTL expiry alone must narrow advertised actions and block the same live token.
        short = snapshot(6, [(OWNER, [STAFF])], ttl=3)
        applied(sync(short), short, added=1, removed=0)
        active = memberships(port, token)[A]
        check(active["valid_until"] == short["valid_until"] and active["roles"] == ["member"],
              "short-lived workspace bounds")
        page = sources(port, token, active)
        check(page["valid_until"] == short["valid_until"] and
              all(item["valid_until"] == short["valid_until"] for item in page["sources"]), "source TTL")
        submit(port, token, source, "before-expiry")
        wait_until(short["valid_until"])
        check(status()["active"] is False and memberships(port, token) == {B: original[B]}, "expired membership")
        sources(port, token, active, *DENIED)
        submit(port, token, source, "expired", denied=True)
        sync(short, reject=True)

    history = policy_events(binary, home, A)
    snapshots = [event for event in history if event["kind"] == "directory_snapshot_applied"]
    check([event["generation"] for event in snapshots] == list(range(1, 7))
          and all(digest(event["snapshot_sha256"]) for event in snapshots), "snapshot audit or replay count")
    check(all(digest(event["group_sha256"]) for event in history
              if event["kind"] == "directory_role_mapping_changed"), "raw group audit")
    check(len(policy_events(binary, home, B)) == 3, "cross-tenant audit")
    audit = admin("audit", scope=scope(A), after=0, limit=1000)
    events = audit["events"]
    check(len(events) == audit["head"]["count"] and events[-1]["hash"] == audit["head"]["hash"], "audit chain")
    interrupted = [e["kind"] for e in events if e["resource"] == "directory-interrupt"]
    check(interrupted.count("claimed") == 1 and "completed" not in interrupted, "revoked job published")
    storage_check(home)
    emit(stage="lifecycle", tenants=2, primary_accepted_generations=6, sparse_bytes=512*len(chunk),
         revoked_job_completed=False, expired_directory_access=False, sensitive_audit_values=False)


def scale(binary, temp):
    observer = Observe()
    guards(observer, temp)
    tenant = "separate-scale-tenant"
    identifier = "scale-sync"
    home = temp / "separate-scale-service"
    identity, sign = issuer(temp)
    last = f"synthetic-scale-{SCALE:06d}"
    account = administer(binary, home, "account", tenant=tenant, issuer=ISSUER, subject=last, enabled=True)
    check(account["actor"] == actor(last), "wrong scale actor")
    config = dict(configure(), directory_id=identifier)
    administer(binary, home, "directory_configure", tenant=tenant, config=config)
    role = dict(mapping(), directory_id=identifier)
    administer(binary, home, "directory_role_mapping", tenant=tenant, mapping=role)
    start = time.monotonic()
    statement = dict(snapshot(1, [], ttl=240), directory_id=identifier)
    empty = encoded(dict(operation="directory_snapshot", tenant=tenant, snapshot=statement))
    before, after = empty.split(b'"members":[]')
    raw = bytearray(before+b'"members":[')
    group = encoded(STAFF)
    # Build the wire object incrementally, without a 100k-member Python object graph.
    for i in range(1, SCALE+1):
        if i % 10000 == 0:
            guards(observer, temp)
        if i != 1:
            raw.append(44)
        raw.extend(b'{"subject":"synthetic-scale-%06d","groups":[' % i + group + b']}')
    raw.extend(b']'+after)
    check(len(raw) <= 16*1024**2, "scale request too large")
    build_s = time.monotonic() - start
    guards(observer, temp)
    high = samples = 0
    started = time.monotonic()
    with subprocess.Popen([binary, "admin", home], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as importer:
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(importer.communicate, raw)
            try:
                while not pending.done():
                    check(time.monotonic()-started < 45, "directory import exceeded time bound")
                    guards(observer, temp)
                    usage = Rusage()
                    if not observer.proc.proc_pid_rusage(importer.pid, 0, c.byref(usage)):
                        samples += 1
                        high = max(high, usage.rss)
                        check(high <= 768*1024**2, "directory import RSS guard")
                    time.sleep(.01)
                out, err = pending.result()
            finally:
                if importer.poll() is None:
                    importer.kill()
                    importer.wait(3)
    imported_s = time.monotonic()-started
    no_secrets(out+err)
    check(importer.returncode == 0 and high > 0, "scale import failed or no resource observation")
    response = json.loads(out)
    status = response["directory"]
    check(response["added"] == SCALE and response["removed"] == 0 and not response["replayed"]
          and status["subjects"] == status["memberships"] == SCALE and status["active"]
          and status["directory_id"] == identifier and status["tenant"] == tenant
          and status["valid_until"] == statement["valid_until"], "scale counts or freshness")
    database_size = (home / "enterprise.sqlite").stat().st_size
    db_storage = sum(path.stat().st_size for path in home.glob("enterprise.sqlite*"))
    token = sign(last)
    latencies = []
    started = time.monotonic()
    with server(binary, home, identity) as port:
        startup_s = time.monotonic()-started
        for _ in range(6):
            guards(observer, temp)
            start = time.perf_counter_ns()
            page = discovery(port, token)
            latencies.append((time.perf_counter_ns()-start)/10**6)
            expected = dict(tenant=tenant, workspace=WORKSPACE, roles=["member"],
                            policy_revision=status["policy_revision"], valid_until=statement["valid_until"],
                            workspace_actions=[])
            check(page["actor"] == account["actor"] and page["memberships"] == [expected]
                  and page["next"] is None, "scale member resolution")
        outsider = "synthetic-scale-000001"
        check(not memberships(port, sign(outsider, groups=[STAFF]), outsider), "snapshot created accounts")
    check(len(policy_events(binary, home, tenant)) == 3, "scale policy mutations")
    history = administer(binary, home, "audit", scope=dict(tenant=tenant, workspace=WORKSPACE,
                         actor=actor(last)), after=0, limit=20)
    check(len(history["events"]) == 6 and all(event["reason"] == "workspace_discovered"
          for event in history["events"]), "scale audit coverage")
    storage_check(home)
    guards(observer, temp)
    emit(stage="scale", subjects=SCALE, memberships=SCALE, provisioned_accounts=1, workspace_count=1,
         request_bytes=len(raw), generation_s=build_s, import_wall_s=imported_s, import_rss_samples=samples,
         sampled_import_peak_rss_bytes=high, database_bytes_after_import=database_size,
         sqlite_with_sidecars_bytes_after_import=db_storage, startup_s=startup_s, first_http_ms=latencies[0],
         warm_http_ms=latencies[1:], median_warm_http_ms=statistics.median(latencies[1:]),
         raw_audit_or_storage_markers=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--scale", action="store_true", help="add one bounded 100,000-subject snapshot")
    args = parser.parse_args()
    binary = args.binary.expanduser().resolve(strict=True)
    check(binary.is_file() and os.access(binary, os.X_OK), "gateway executable required")
    os.umask(0o077)
    with binary.open("rb") as f:
        emit(stage="start", binary_sha256=hashlib.file_digest(f, "sha256").hexdigest())
    with tempfile.TemporaryDirectory(prefix="directory-http-") as tmp:
        exercise(binary, Path(tmp).resolve())
    if args.scale:
        with tempfile.TemporaryDirectory(prefix="directory-scale-") as tmp:
            scale(binary, Path(tmp).resolve())
    emit(stage="clean")
