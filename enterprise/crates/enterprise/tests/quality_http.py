"""Local managed CSV quality acceptance, synthetic objects only.

Run with python3.14 -IBS crates/enterprise/tests/quality_http.py after building the gateway.
Checks the exact installed desktop runtime, offline, through the loopback API.
"""
import argparse
from collections import Counter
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
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "crates/enterprise/tests"))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, command, encoded, issuer, request  # noqa: E402

RUNTIME = ROOT / "SOULDEX.app/Contents/Resources/DataRuntime"
FIELDS = ["invoice_id", "כמות", 'private note']
MARKERS = ["alpha-cell-private", "beta-cell-private"]
QUALITY = "quality-csv"
LOOKUP = QUALITY + "/status"


class Rusage(c.Structure):
    # Darwin RUSAGE_INFO_V0. Resident and physical bytes overlap.
    _fields_ = [("uuid", c.c_ubyte * 16)] + [
        (k, c.c_uint64) for k in "user system idle interrupt pageins wired rss physical start end".split()]


class Observe:
    """Sample only direct children of the private gateway. Do not inspect argv."""
    def __init__(self):
        self.proc = c.CDLL("/usr/lib/libproc.dylib")
        self.proc.proc_listchildpids.argtypes = [c.c_int, c.c_void_p, c.c_int]
        self.proc.proc_pid_rusage.argtypes = [c.c_int, c.c_int, c.c_void_p]
        self.sysctl = c.CDLL(None).sysctlbyname
        self.sysctl.argtypes = [c.c_char_p, c.c_void_p, c.POINTER(c.c_size_t), c.c_void_p, c.c_size_t]
        self.levels = Counter()
        self.peaks = {}
        self.samples = self.missing = self.max_children = 0

    def pressure(self):
        level = c.c_int()
        n = c.c_size_t(c.sizeof(level))
        if self.sysctl(b"kern.memorystatus_vm_pressure_level", c.byref(level), c.byref(n), None, 0):
            return 0
        return level.value

    def sample(self, gateway, stop):
        while not stop.is_set():
            self.levels[self.pressure()] += 1
            children = (c.c_int * 32)()
            count = self.proc.proc_listchildpids(gateway, children, c.sizeof(children))
            if count < 0:
                self.missing += 1
            active = [pid for pid in children if pid > 1]
            self.max_children = max(self.max_children, len(active))
            for pid in active:
                r = Rusage()
                if self.proc.proc_pid_rusage(pid, 0, c.byref(r)):
                    self.missing += 1
                    continue
                self.samples += 1
                prior = self.peaks.get((pid, r.start), (0, 0))
                self.peaks[pid, r.start] = max(prior[0], r.rss), max(prior[1], r.physical)
            stop.wait(.03)

    def summary(self):
        return dict(pressure_samples=dict(self.levels), sampled_children=len(self.peaks),
                    max_simultaneous_children=self.max_children, observed_samples=self.samples,
                    unavailable_samples=self.missing,
                    sampled_rss_bytes=max((rss for rss, _ in self.peaks.values()), default=None),
                    sampled_physical_bytes=max((physical for _, physical in self.peaks.values()), default=None))


@contextmanager
def serve(binary, service, config, runtime, observer, spill_config=None, allow_warning=False, standalone_digest=None):
    check(observer.pressure() in ((1, 2) if allow_warning else (1,)),
          "initial memory pressure outside fixture budget")
    check(shutil.disk_usage(service).free > 20*1024**3, "disk reserve")
    arguments = [binary, "serve" if standalone_digest is None else "serve-standalone", service, config, "0", runtime]
    if standalone_digest is not None:
        arguments.append(standalone_digest)
    if spill_config is not None:
        arguments.extend(["120", "-", spill_config])
    with subprocess.Popen(arguments,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as child:
        stop = threading.Event()
        monitor = threading.Thread(target=observer.sample, args=(child.pid, stop), daemon=True)
        monitor.start()
        try:
            check(select.select([child.stdout], [], [], 10)[0], "gateway startup timeout")
            host, sep, port = child.stdout.readline(128).strip().partition(b":")
            check(host == b"127.0.0.1" and sep and 0 < int(port) <= 65535, "listener")
            check(request(int(port), "health") == {"ready":True,"mode":"managed_quality_pilot"},
                  "managed mode missing")
            yield int(port)
        finally:
            stop.set()
            monitor.join(1)
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(3)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(3)


def fixture(tenant, marker, length):
    # Independent oracle from known input positions, no DuckDB or shared parser.
    output = bytearray((",".join(FIELDS) + "\n").encode())
    for index in range(1, length + 1):
        quantity = "" if index == length else "17"
        note = "" if index % 10 == 0 else marker
        output.extend(f"{index},{quantity},{note}\n".encode())
    version = hashlib.sha256(output).hexdigest()
    source = dict(id="quality-source", version=version, acl_revision=1)
    query = dict(tenant=tenant, workspace=WORKSPACE, source=source, job_id="count")
    report = dict(version=version, rows=str(length), header=True, fields=[
        dict(name=name, present=str(length-missing), missing=str(missing))
        for name, missing in zip(FIELDS, [0, 1, length//10])])
    return query, report, bytes(output)


def exercise(binary, runtime, directory):
    observer = Observe()
    runtime_hashes = set()
    config, sign = issuer(directory)
    service = directory / "service"
    ban = [m.encode() for m in MARKERS] + [str(service).encode()]
    elapsed = {}

    def admin(operation, **fields):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in ban), "sensitive admin response")
        value = json.loads(raw)
        check(operation in ("account", "audit", "policy_audit") or value == {"ok": True}, operation)
        return value

    def provision(tenant, marker, length):
        subject = tenant + "-member"
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
        admin("role", scope=scope, role="member", enabled=True)
        query, expected, data = fixture(tenant, marker, length)
        source = query["source"]
        path = service / "objects" / source["version"]
        path.write_bytes(data)
        admin("source", tenant=tenant, workspace=WORKSPACE, source=source, valid_until=int(time.time())+600)
        admin("grant", scope=scope, source=source, read=True, analyze=True, export=False)
        token = sign(subject)
        ban.append(token.encode())
        return scope, query, expected, token, path

    def post(route, body, token, expected=(200,), code=None):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=48)
        try:
            client.request("POST", "/v1/jobs/"+route, encoded(body),
                           {"Content-Type":"application/json", "Authorization":"Bearer "+token})
            reply = client.getresponse()
            raw = reply.read(64*1024+1)
            check(len(raw) <= 64*1024 and all(item not in raw for item in ban), "sensitive HTTP response")
            check(reply.status in expected, f"{route} {body['job_id']} got {reply.status}, expected {expected}")
            result = json.loads(raw)
            if reply.status != 200:
                check(set(result) == {"error"} and re.fullmatch("[a-z_]{1,64}", result["error"]), "unsafe error")
                if reply.status == 403:
                    check(result["error"] == "authorization_denied", "unexpected permission error")
                if code:
                    check(result["error"] == code, f"{route} expected {code}, got {result['error']}")
            return result
        finally:
            client.close()

    def completed(query, token, expected, key="same-key"):
        payload = dict(query, header=True, fields=FIELDS)
        start = time.monotonic()
        value = post(QUALITY, dict(payload, idempotency_key=key), token)
        elapsed[query["tenant"]+"-"+query["job_id"]] = round((time.monotonic()-start)*1000, 1)
        check(value["kind"] == "quality_job" and value["job_id"] == query["job_id"] and
              value["state"] == "completed" and type(value["policy_revision"]) is int and
              value["policy_revision"] > 0 and value["retryable"] is False, "typed quality completion")
        check(encoded(value["result"]) == encoded(expected), "exact count or column identity mismatch")
        sha = value["receipt_sha256"]
        check(re.fullmatch(r"[0-9a-f]{64}", sha) and sha != query["source"]["version"], "receipt identity")
        artifact = service / "receipts" / (sha+".json")
        check(artifact.is_file() and not artifact.is_symlink() and not artifact.stat().st_mode & 0o077,
              "private receipt")
        raw = artifact.read_bytes()
        stored = json.loads(raw)
        check(hashlib.sha256(raw).hexdigest() == sha and
              encoded(stored["report"]) == encoded(expected), "receipt bytes")
        check(set(stored) == {"report","runtime_sha256","object"} and
              re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "receipt runtime")
        runtime_hashes.add(stored["runtime_sha256"])
        meta = (service / "objects" / query["source"]["version"]).stat()
        mtime, mns = divmod(meta.st_mtime_ns, 10**9)
        ctime, cns = divmod(meta.st_ctime_ns, 10**9)
        check(stored["object"] == dict(dev=meta.st_dev, ino=meta.st_ino, bytes=meta.st_size,
              mtime=mtime, mtime_ns=mns, ctime=ctime, ctime_ns=cns), "object identity")
        check(post(LOOKUP, payload, token) == value, "typed status mismatch")
        generic = post("status", query, token)
        check(generic["state"] == "completed" and generic["verified_sha256"] is None and
              generic.get("result") is None and FIELDS[0].encode() not in encoded(generic), "generic metadata")
        return payload, value, artifact

    sa, a, ea, ta, obj = provision("alpha", MARKERS[0], 100_001)
    sb, b, eb, tb, _ = provision("beta", MARKERS[1], 31)
    with serve(binary, service, config, runtime, observer) as port:
        for key, header, fields in [("wrong-header", False, FIELDS), ("wrong-fields", True, FIELDS[::-1])]:
            bad = dict(a, job_id=key)
            schema = dict(bad, header=header, fields=fields)
            post(QUALITY, dict(schema, idempotency_key=key), ta, (409,), "schema_mismatch")
            status = post("status", bad, ta)
            check(status["state"] == "failed" and status.get("verified_sha256") is None, "bad schema accepted")
            denied = post(LOOKUP, schema, ta)
            check(denied["state"] == "failed" and denied["result"] is None and
                  denied["receipt_sha256"] is None, "failed schema exposed receipt")
        qa, va, receipt = completed(a, ta, ea)
        qb, vb, _ = completed(b, tb, eb)
        check(va["receipt_sha256"] != vb["receipt_sha256"], "tenant receipt collision")
        post(LOOKUP, qa, tb, (403,))
        post(QUALITY, dict(qb, idempotency_key="same-key"), ta, (403,))
        post(LOOKUP, dict(qa, header=False), ta, (403,))
        post(LOOKUP, dict(qa, fields=FIELDS[::-1]), ta, (403,))
        post(LOOKUP, dict(qa, source=b["source"]), ta, (403,))
        post(QUALITY, dict(qa, fields=FIELDS[::-1], idempotency_key="same-key"), ta, (409,), "job_conflict")
        post("verify-source", dict(a, idempotency_key="same-key"), ta, (409,), "job_conflict")
        integrity = dict(a, job_id="integrity")
        original = post("verify-source", dict(integrity, idempotency_key="integrity"), ta)
        check(original["verified_sha256"] == a["source"]["version"], "integrity result mixed up")
        post(LOOKUP, dict(integrity, header=True, fields=FIELDS), ta, (403,))

    with serve(binary, service, config, runtime, observer) as port:
        check(post(LOOKUP, qa, ta) == va, "restart lost quality report")
        duplicate = dict(qa, idempotency_key="same-key")
        check(post(QUALITY, duplicate, ta) == va, "idempotent replay mismatch")
        _, fresh_same, _ = completed(dict(a, job_id="same-object-new-job"), ta, ea, key="same-object-new-job")
        check(fresh_same["receipt_sha256"] == va["receipt_sha256"], "deduplicated durable receipt mismatch")
        raw = receipt.read_bytes()
        corrupt = json.loads(raw)
        corrupt["report"]["fields"][1].update(present="99999", missing="2")
        receipt.write_bytes(encoded(corrupt))
        post(LOOKUP, qa, ta, (409,), "source_unverified")
        post(QUALITY, duplicate, ta, (409,), "source_unverified")
        receipt.write_bytes(raw)
        check(post(LOOKUP, qa, ta) == va, "restored receipt failed")
        before = obj.read_bytes()
        meta = obj.stat()
        changed = before.replace(b"17,", b"18,", 1)
        check(before != changed and len(before) == len(changed), "same-size mutation fixture")
        obj.write_bytes(changed)
        post(LOOKUP, qa, ta, (409,), "source_unverified")
        post(QUALITY, dict(qa, job_id="changed", idempotency_key="changed"), ta, (409,), "source_unverified")
        check(post("status", dict(a, job_id="changed"), ta)["state"] == "failed", "source mismatch")
        obj.write_bytes(before)
        os.utime(obj, ns=(meta.st_atime_ns, meta.st_mtime_ns))
        check(obj.stat().st_ctime_ns != meta.st_ctime_ns, "test requires changed ctime")
        post(LOOKUP, qa, ta, (409,), "source_unverified")
        post(QUALITY, duplicate, ta, (409,), "source_unverified")
        fresh, fresh_view, _ = completed(dict(a, job_id="restored"), ta, ea, key="restored")
        check(fresh_view["receipt_sha256"] != va["receipt_sha256"], "stale receipt rebound")
        admin("revoke", tenant="alpha", workspace=WORKSPACE, id=a["source"]["id"])
        post(LOOKUP, fresh, ta, (403,))
        post(QUALITY, dict(fresh, idempotency_key="restored"), ta, (403,))
        post(LOOKUP, qa, ta, (403,))
        post(QUALITY, duplicate, ta, (403,))
        check(post(LOOKUP, qb, tb) == vb, "sibling tenant disturbed")

    for scope, value in [(sa, va), (sb, vb)]:
        audit = admin("audit", scope=scope, after=0, limit=1000)
        policy = admin("policy_audit", tenant=scope["tenant"], after=0, limit=1000)
        check(all(label.encode() not in encoded([audit, policy]) for label in FIELDS), "schema leaked in audit")
        events = audit["events"]
        check(all(e["scope"] == scope for e in events), "audit scope")
        check(len(events) == audit["head"]["count"] and events[-1]["hash"] == audit["head"]["hash"], "chain")
        job = [r for r in events if r["resource"] == "count"]
        check(sum(r["kind"] == "claimed" for r in job) == 1, "replayed worker")
        check([r["digest"] for r in job if r["kind"] == "completed"] == [value["receipt_sha256"]], "completion audit")
        check(not any(r["resource"] in {"changed","wrong-header","wrong-fields"} and
                      r["kind"] == "completed" for r in events), "failed job produced completion")
    check(len(runtime_hashes) == 1, "runtime changed between requests")
    summary = observer.summary()
    if summary["sampled_rss_bytes"] is not None:
        check(summary["sampled_rss_bytes"] <= 768*1024**2, "observed child exceeded RSS watchdog")
    print(json.dumps(dict(verified_rows=[ea["rows"],eb["rows"]], http_submit_ms=elapsed, **summary)))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--binary", type=Path, default=DEFAULT)
    p.add_argument("--runtime", type=Path, default=RUNTIME)
    args = p.parse_args()
    os.umask(0o077)
    runtime_path = args.runtime.resolve(strict=True)
    command("/usr/bin/codesign", "--verify", "--strict", runtime_path.parents[2])
    with tempfile.TemporaryDirectory(prefix="quality-http-") as tmp:
        exercise(args.binary.resolve(strict=True), runtime_path, Path(tmp).resolve())
