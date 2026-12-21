"""Offline end-to-end acceptance for the opt-in managed finance spill path.

Use python3.14 -IBS spill_acceptance.py --binary GATEWAY --runtime DATA_RUNTIME
[--baseline] [--faults]. The optional control submits a distinct job on the
same object and approved metric before enabling scratch. The optional fault
cases restrict the quota, cancel a job and kill this fixture's own disposable
gateway after spill begins, then restart with the same service and scratch.
All identities and data are synthetic. Service state and scratch are temporary.
Requires macOS, OpenSSL, normal pressure and 22 GiB free on the test disk.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import ctypes as c
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from finance_http import DECIMAL, TENANT, TEXT
from finance_upgrade import admin, receipt
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer, request
from quality_http import Observe, Rusage

MIB, GIB = 1 << 20, 1 << 30
RESERVE = 20 * GIB
ROWS = 8_000_001
HASH = "6ff7fb11d964b7f0d1d4667320d363ae8f5e8142ba84f5df263ce0e068bc9554"
SCOPE = dict(tenant=TENANT, workspace=WORKSPACE)
METRIC = "exact-spill"
LEDGER = ".souldex-enterprise-spill.sqlite"
TIMEOUT = 90


def emit(**values):
    print(json.dumps(values, sort_keys=True), flush=True)


def safe(observer, directory, extra=0):
    check(observer.pressure() == 1, "normal memory pressure required")
    free = min(shutil.disk_usage(path).free for path in (directory, "/private/tmp"))
    check(free >= RESERVE + extra, "disk reserve")
    return free


def generate(observer, path):
    """Same bytes as the separately verified no-spill and spill controls."""
    started = time.monotonic()
    variants = (b",12.34,ILS,FY2025\n", b",-2.50,ILS,FY2025\n", b",95.11,USD,FY2025\n",
                b",88.00,ILS,FY2024\n", b",1.01,ILS,FY2025\n")
    with path.open("xb", buffering=MIB) as output:
        output.write(b"Entry,Amount,Currency,Period\n")
        for first in range(1, ROWS + 1, 32768):
            safe(observer, path, 2 * GIB - output.tell())
            check(time.monotonic() - started < 75, "generation timeout")
            block = bytearray()
            for i in range(first, min(ROWS+1, first+32768)):
                key = b"K%08d-" % i
                tail = variants[(i-1) % 5] if i != ROWS else b",9007199254740993.000000000001,ILS,FY2025\n"
                block += key + hashlib.sha256(key).hexdigest()[:48].encode() + tail
            output.write(block)
    path.chmod(0o400)
    check(path.stat().st_size == 606_400_129, "fixture size changed")
    return time.monotonic() - started


def oracle(observer, path):
    """Independent streaming arithmetic over every on-disk input line."""
    started = time.monotonic()
    sha = hashlib.sha256()
    total = matched = amount = 0
    with path.open("rb", buffering=MIB) as stream:
        header = stream.readline()
        check(header == b"Entry,Amount,Currency,Period\n", "schema")
        sha.update(header)
        for total, line in enumerate(stream, 1):
            if total % 65536 == 0:
                safe(observer, path, GIB)
                check(time.monotonic() - started < 75, "oracle timeout")
            sha.update(line)
            key, value, currency, period = line[:-1].split(b",")
            # Every row number is encoded by a unique prefix. This checks
            # global uniqueness in constant space, independent of SQL hashes.
            check(key[:1] == b"K" and key[9:10] == b"-" and int(key[1:9]) == total,
                  "non-unique or incomplete key sequence")
            check(value and currency and period, "required value absent")
            if currency == b"ILS" and period == b"FY2025":
                whole, fraction = value.split(b".")
                check(1 <= len(fraction) <= 12, "decimal scale")
                units = abs(int(whole)) * 10**12 + int(fraction.ljust(12, b"0"))
                amount += -units if value.startswith(b"-") else units
                matched += 1
    check(total == ROWS and sha.hexdigest() == HASH, "wrong object")
    check(matched == 4_800_001 and amount == 9_007_199_272_100_993 * 10**12 + 1, "late sentinel")
    report = dict(version=HASH, period="FY2025", currency="ILS", scale="major", total=str(total),
                  distinct_keys=str(total), matched=str(matched), excluded=str(total-matched),
                  present=str(matched), missing="0", sum="%d.%012d" % divmod(amount, 10**12))
    return report, time.monotonic() - started


def object_identity(path):
    st = path.stat()
    mtime, mns = divmod(st.st_mtime_ns, 10**9)
    ctime, cns = divmod(st.st_ctime_ns, 10**9)
    return dict(dev=st.st_dev, ino=st.st_ino, bytes=st.st_size, mtime=mtime, mtime_ns=mns,
                ctime=ctime, ctime_ns=cns)


def metric(source):
    schema = [dict(name=label, column_type=kind) for label, kind in
              (("Entry", TEXT), ("Amount", DECIMAL), ("Currency", TEXT), ("Period", TEXT))]
    return dict(name="Synthetic FY2025 ledger", source=source, schema=schema, amount_column="Amount",
                currency=dict(code="ILS", scale="major", column="Currency"),
                period=dict(column="Period", grain="fiscal_year", value_type=TEXT), record_key="Entry")


@contextmanager
def serve(binary, home, identity, runtime, config, observer):
    safe(observer, home, GIB)
    args = [binary, "serve", home, identity, "0", runtime, str(TIMEOUT)]
    if config:
        args.extend(["-", config])
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, start_new_session=True) as gateway:
        try:
            check(select.select([gateway.stdout], [], [], 15)[0], "gateway startup timeout")
            host, sep, port = gateway.stdout.readline(128).strip().partition(b":")
            check(host == b"127.0.0.1" and sep and 0 < int(port) <= 65535, "gateway listener")
            check(request(int(port), "health")["ready"] is True, "gateway not ready")
            yield gateway, int(port)
        finally:
            if gateway.poll() is None:
                gateway.terminate()
                try:
                    gateway.wait(3)
                except subprocess.TimeoutExpired:
                    gateway.kill()
                    gateway.wait(3)


def post(port, token, route, body, status=200):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=TIMEOUT+10)
    try:
        conn.request("POST", "/v1/" + route, encoded(body),
                     {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = conn.getresponse()
        raw = response.read(65537)
        check(len(raw) <= 65536 and token.encode() not in raw and b"K00000001-" not in raw
              and b".souldex-spill-" not in raw, "unbounded or sensitive response")
        check(response.status == status, f"{route} expected {status}, got {response.status}")
        return json.loads(raw)
    finally:
        conn.close()


def configure(port, owner, reviewer, source):
    definition = metric(source)
    proposal = dict(SCOPE, id=METRIC, expected_version=None, definition=definition)
    draft = post(port, owner, "metrics/propose", proposal)
    lookup = dict(SCOPE, id=METRIC, source=source, version=1)
    check(post(port, reviewer, "metrics/review", lookup) == draft, "review binding")
    approval = dict(lookup, definition_sha256=draft["definition_sha256"])
    post(port, owner, "metrics/approve", approval, 403)
    approved = post(port, reviewer, "metrics/approve", approval)
    check(approved["active"] and approved["definition"] == definition
          and approved["owner"] == draft["owner"] and approved["owner"] != approved["reviewer"]
          and approved["definition_sha256"] == draft["definition_sha256"], "approval binding")
    return approved


def capabilities(port, token, budget):
    caps = post(port, token, "session/workspaces", {"limit": 2})["capabilities"]
    check(caps["runtime_configured"] and caps["finance_metrics"] and caps["threads"] == 1
          and caps["worker_rss_limit_bytes"] == 768*MIB and caps["duckdb_memory_bytes"] == 512*MIB
          and caps["worker_timeout_seconds"] == TIMEOUT and caps["internal_disk_reserve_bytes"] == RESERVE,
          "resource policy")
    check(caps["finance_spill_configured"] is bool(budget)
          and caps.get("finance_spill_max_job_bytes") == (budget or None)
          and caps.get("finance_spill_memory_bytes") == (256*MIB if budget else None),
          "finance spill configuration")


def usage(directory):
    """Only sample metadata from this fixture's dedicated scratch allocations."""
    logical = allocated = files = 0
    for leaf in directory.iterdir():
        if not leaf.name.startswith(".souldex-spill-"):
            continue
        try:
            scratch = leaf / "scratch"
            for folder in (leaf, scratch):
                mode = folder.lstat().st_mode
                check(stat.S_ISDIR(mode) and not mode & 0o077, "non-private scratch")
            with os.scandir(scratch) as listing:
                for entry in listing:
                    try:
                        st = entry.stat(follow_symlinks=False)
                    except FileNotFoundError:
                        continue
                    check(stat.S_ISREG(st.st_mode) and st.st_nlink <= 1, "unexpected temp object")
                    logical += st.st_size
                    allocated += st.st_blocks * 512
                    files += 1
        except FileNotFoundError:  # Normal concurrent allocation and cleanup.
            continue
    return logical, allocated, files


def allocations(scratch):
    """Read the fixture ledger only when there are no writes in progress."""
    db = sqlite3.connect((scratch/LEDGER).as_uri()+"?mode=ro&immutable=1", uri=True)
    try:
        return db.execute("SELECT job FROM spill_allocations").fetchall()
    finally:
        db.close()


def clean(scratch):
    check([p.name for p in scratch.iterdir()] == [LEDGER] and not allocations(scratch),
          "residual scratch files or allocations")


def orphan_exit(observer, scratch, worker):
    """Watch the identified child retire itself after losing its parent."""
    pid, birth = worker
    start = time.monotonic()
    peak = allocated = 0
    while True:
        info = Rusage()
        if observer.proc.proc_pid_rusage(pid, 0, c.byref(info)):
            try:
                os.getpgid(pid)
            except ProcessLookupError:
                break
        elif info.start != birth:
            break
        else:
            peak = max(peak, info.rss)
        logical, blocks, _ = usage(scratch)
        allocated = max(allocated, blocks)
        safe(observer, scratch, GIB - min(blocks, GIB))
        check(max(logical, allocated) <= GIB and peak <= 768*MIB, "orphan resource guard")
        check(time.monotonic() - start < 5, "worker outlived parent guard")
        time.sleep(.02)
    emit(stage="orphan_exit", observed_s=time.monotonic()-start, sampled_peak_rss=peak,
         sampled_peak_allocated_bytes=allocated)


def no_result(view, state):
    check(view["state"] == state and view["receipt_sha256"] is None and view["result"] is None
          and view.get("resources") is None, "unexpected publication or state")


def measured(gateway, port, token, query, observer, scratch, budget):
    """Observe worker processes only during authenticated job submission."""
    levels = Counter()
    children = set()
    rss = footprint = logical = allocated = files = seen = samples = missing = 0
    first_spill = first_worker = last_worker = None
    minimum = safe(observer, scratch, GIB)
    case = query["job_id"]
    expected = {"control": 503, "quota": 503, "cancel": 409}.get(case, 200)
    cancel = {key: query[key] for key in ("tenant", "workspace", "source", "job_id")}
    lookup = {key: value for key, value in query.items() if key != "idempotency_key"}
    interrupted = False

    def submit():
        before = time.monotonic()
        try:
            value = post(port, token, "metrics/run", query, expected)
        except (http.client.RemoteDisconnected, ConnectionResetError):
            if case != "crash":
                raise
            value = None
        return value, time.monotonic() - before

    http_seconds = None
    start = time.monotonic()
    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(submit)
        try:
            while not pending.done():
                elapsed = time.monotonic() - start
                check(elapsed < TIMEOUT+10, "submit timeout")
                level = observer.pressure()
                levels[level] += 1
                check(level == 1, "pressure or pressure status unknown")
                active = (c.c_int * 16)()
                count = observer.proc.proc_listchildpids(gateway.pid, active, c.sizeof(active))
                check(count >= 0, "child observation error")
                for pid in active:
                    if pid <= 1:
                        continue
                    info = Rusage()
                    if observer.proc.proc_pid_rusage(pid, 0, c.byref(info)):
                        missing += 1
                        continue
                    samples += 1
                    children.add((pid, info.start))
                    if first_worker is None:
                        first_worker = elapsed
                    last_worker = elapsed
                    rss, footprint = max(rss, info.rss), max(footprint, info.physical)
                    check(rss <= 768*MIB, "worker RSS guard")
                sizes = usage(scratch)
                if sizes[0]:
                    seen += 1
                    if first_spill is None:
                        first_spill = elapsed
                logical = max(logical, sizes[0])
                allocated = max(allocated, sizes[1])
                files = max(files, sizes[2])
                # APFS can allocate more blocks than the logical file length.
                # Enforce the test-wide safety ceiling even on a quota failure.
                check(max(logical, allocated) <= (GIB if budget else 0), "scratch safety cap")
                minimum = min(minimum, safe(observer, scratch, GIB - min(GIB, sizes[1])))
                if not interrupted and case in ("cancel", "crash") and sizes[0] and sizes[1]:
                    no_result(post(port, token, "metrics/status", lookup), "running")
                    check(not pending.done() and len(children) == 1 and usage(scratch)[0] > 0,
                          "worker ended before interruption")
                    interrupted = True
                    if case == "cancel":
                        result = request(port, "cancel", cancel, token)
                        check(result["state"] == "cancelled" and result["verified_sha256"] is None,
                              "job cancellation did not fence results")
                    else:
                        # This Popen belongs to the temporary service alone.
                        # No signal is sent to the worker or a process group.
                        gateway.kill()
                        check(gateway.wait(timeout=3) == -signal.SIGKILL, "gateway survived")
                        orphan_exit(observer, scratch, next(iter(children)))
                        break
                time.sleep(.02)
            result, http_seconds = pending.result(timeout=3)
        except BaseException:
            if not pending.done() and gateway.poll() is None:
                try:
                    request(port, "cancel", cancel, token, status=(200, 403, 409))
                finally:
                    if not pending.done():
                        gateway.terminate()
            raise
        finally:
            emit(stage="submit", case=case, configured=bool(budget), budget=budget, http_seconds=http_seconds,
                 sampled_peak_rss=rss, sampled_peak_footprint=footprint, observed_children=len(children),
                 child_samples=samples, unavailable_samples=missing, first_worker_s=first_worker,
                 last_worker_s=last_worker, first_spill_s=first_spill, allocated=allocated, logical=logical,
                 max_files=files, spill_samples=seen, pressure=dict(levels), minimum_free=minimum)
    check(len(children) == 1 and rss > 0 and samples >= 2, "worker not independently observed")
    check((seen > 0 and allocated > 0 and logical > 0) if budget else seen == 0, "unexpected spill activity")
    check(interrupted == (case in ("cancel", "crash")), "missing fault injection")
    return result


def validate(view, expected, approved, query, home, original):
    check(view["kind"] == "finance_job" and view["job_id"] == query["job_id"]
          and view["state"] == "completed" and view["retryable"] is False and view["result"] == expected
          and view["metric_id"] == approved["id"] and view["metric_version"] == approved["version"]
          and view["definition_sha256"] == approved["definition_sha256"], "incorrect finance view")
    raw, runtime_hash = receipt(home, view)
    stored = json.loads(raw)
    check(stored["object"] == original and stored["metric_id"] == METRIC and stored["metric_version"] == 1,
          "object or metric receipt")
    report = view["resources"]
    check(report["engine_memory_bytes"] == 256*MIB and report["spill_budget_bytes"] == GIB
          and 0 < report["sampled_peak_spill_logical_bytes"] <= GIB
          and 0 < report["sampled_peak_spill_allocated_bytes"] <= GIB, "spill resource evidence")
    check(stored["resources"] == report, "resource receipt mismatch")
    emit(stage="receipt", sha256=view["receipt_sha256"], runtime_sha256=runtime_hash,
         resources=view.get("resources"), exact=True)


def exercise(binary, runtime, directory, baseline, faults):
    obs = Observe()
    free = safe(obs, directory, 2*GIB)
    identity, sign = issuer(directory)
    home = directory / "service"
    scratch = directory / "spill"
    scratch.mkdir(mode=0o700)
    config = directory / "spill.json"
    item = dict(id="ledger", version=HASH, acl_revision=1)
    accounts = {}
    for subject, role in [("owner", "member"), ("reviewer", "metric_reviewer")]:
        actor = admin(binary, home, "account", tenant=TENANT, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        admin(binary, home, "role", scope=scope, role=role, enabled=True)
        accounts[subject] = scope
    path = home / "objects" / HASH
    generation = generate(obs, path)
    expected, elapsed = oracle(obs, path)
    original = object_identity(path)
    emit(stage="reference", generation_s=generation, oracle_s=elapsed, expected=expected,
         source_bytes=original["bytes"], initial_free=free)
    admin(binary, home, "source", **SCOPE, source=item, valid_until=int(time.time())+600)
    for subject, scope in accounts.items():
        admin(binary, home, "grant", scope=scope, source=item, read=True, analyze=subject=="owner", export=False)
    owner, reviewer = sign("owner"), sign("reviewer")
    approved = None
    deployed = None
    cases = [("control", 0)] if baseline else []
    if faults:
        cases.extend([("quota", 64*MIB), ("cancel", GIB), ("crash", GIB)])
    cases.append(("managed", GIB))
    crashed = None
    for case, budget in cases:
        if budget:
            config.write_bytes(encoded(dict(root=str(scratch), max_job_bytes=budget)))
        with serve(binary, home, identity, runtime, config if budget else None, obs) as (child, port):
            capabilities(port, owner, budget)
            if budget:
                clean(scratch)
            if crashed:
                # A gateway restart must reclaim the dead worker's storage.
                # The old durable lease may still say running until it expires.
                old = post(port, owner, "metrics/status", crashed)
                check(old["state"] in ("running", "failed", "cancelled"), "unexpected crash state")
                no_result(old, old["state"])
                check(not list((home / "receipts").iterdir()), "crash published a receipt")
                emit(stage="restart", old_state=old["state"], receipt=False, residual_allocations=0)
            if approved is None:
                approved = configure(port, owner, reviewer, item)
                check(approved["owner"] == accounts["owner"]["actor"]
                      and approved["reviewer"] == accounts["reviewer"]["actor"], "wrong actors")
            lookup = dict(SCOPE, source=item, job_id=case, metric_id=METRIC,
                          metric_version=1, period="FY2025")
            job = dict(lookup, idempotency_key=lookup["job_id"])
            view = measured(child, port, owner, job, obs, scratch, budget)
            check(object_identity(path) == original, "source identity changed during execution")
            if case != "managed":
                check(not list((home / "receipts").iterdir()), "failed job published a receipt")
            if case == "crash":
                check(view is None and allocations(scratch) == [("crash",)]
                      and usage(scratch)[0] > 0, "no abandoned storage to recover")
                crashed = lookup
                emit(stage="crash", receipt=False, abandoned_allocations=1)
                continue
            if budget:
                clean(scratch)
            else:
                check(not list(scratch.iterdir()), "unconfigured scratch used")
            status = post(port, owner, "metrics/status", lookup)
            if case in ("control", "quota"):
                no_result(status, "failed")
                check(view == {"error": "service_unavailable"} and status["retryable"],
                      "configuration failure must be retryable")
                emit(stage=case, status=503, retryable=True, receipt=False, residual_allocations=0)
                continue
            if case == "cancel":
                no_result(status, "cancelled")
                check(view == {"error": "job_conflict"} and not status["retryable"],
                      "cancelled submission was not fenced")
                emit(stage="cancel", status=409, cancelled=True, receipt=False, residual_allocations=0)
                continue
            validate(view, expected, approved, lookup, home, original)
            check(status == view, "status mismatch")
            begin = time.monotonic()
            check(post(port, owner, "metrics/run", job) == view, "idempotent replay changed")
            emit(stage="replay", wall_s=time.monotonic()-begin)
            check(object_identity(path) == original, "source identity changed during replay")
            clean(scratch)
            deployed = view["receipt_sha256"]
    clean(scratch)
    check([p.name for p in (home / "receipts").iterdir()] == [deployed + ".json"], "extra receipts")
    events = admin(binary, home, "audit", scope=accounts["owner"], after=0, limit=1000)["events"]
    managed = [event for event in events if event["resource"] == "managed"]
    check(sum(event["kind"] == "claimed" for event in managed) == 1
          and [event["digest"] for event in managed if event["kind"] == "completed"] == [deployed],
          "job claim or completion audit mismatch")
    for case, _ in cases[:-1]:
        kinds = [event["kind"] for event in events if event["resource"] == case]
        check(kinds.count("claimed") == 1 and "completed" not in kinds, "unexpected failed job outcome")
        if case != "crash":
            expected_kind = "cancelled" if case == "cancel" else "failed"
            check(kinds.count(expected_kind) == 1, "missing terminal audit event")
    emit(stage="verified", replay_claims=0, residual_allocations=0, remaining_spill_files=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--baseline", action="store_true", help="first submit a no-config control")
    parser.add_argument("--faults", action="store_true",
                        help="exercise 64 MiB quota, live cancellation, and disposable gateway crash recovery")
    args = parser.parse_args()
    os.umask(0o077)
    binary = args.binary.expanduser().resolve(strict=True)
    runtime = args.runtime.expanduser().resolve(strict=True)
    check(binary.is_file() and os.access(binary, os.X_OK), "gateway executable required")
    command("/usr/bin/codesign", "--verify", "--strict", runtime.parents[2])
    with binary.open("rb") as executable:
        emit(stage="started", binary_sha256=hashlib.file_digest(executable, "sha256").hexdigest(),
             installed_app=runtime.parents[3].name, baseline=args.baseline, faults=args.faults)
    with tempfile.TemporaryDirectory(prefix="managed-spill-") as temp:
        directory = Path(temp).resolve()
        exercise(binary, runtime, directory, args.baseline, args.faults)
    emit(stage="clean", free=safe(Observe(), directory.parent))
