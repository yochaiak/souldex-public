"""Compare two local macOS finance gateways and exercise a real database upgrade.

Run with python3.14 -IBS crates/enterprise/tests/finance_upgrade.py
    --baseline BASELINE_BINARY --candidate CANDIDATE_BINARY --runtime DATA_RUNTIME

Use trusted, comparably optimized binaries and the same signed desktop
DataRuntime. The optional --same-runtime tests unchanged runtime fingerprints;
--upgrade-spill enables scratch for the reopened database and its fresh job.
This fixture creates
only temporary synthetic objects, credentials and service roots. No existing
enterprise database is opened.
"""
import argparse
from contextlib import ExitStack
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import statistics
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import FIELDS, TENANT, definition
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import Observe, serve

ROWS = (100_001, 750_001)
PAIRS = 4
SCALE = 10**12
SCOPE = dict(tenant=TENANT, workspace=WORKSPACE)


def arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "runtime"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--same-runtime", action="store_true",
                        help="require identical read-only finance runtime fingerprints")
    parser.add_argument("--upgrade-spill", action="store_true",
                        help="reopen baseline database with candidate managed spill configured")
    args = parser.parse_args(argv)
    try:
        for name in ("baseline", "candidate", "runtime"):
            setattr(args, name, getattr(args, name).expanduser().resolve(strict=True))
        for binary in (args.baseline, args.candidate):
            if not binary.is_file() or not os.access(binary, os.X_OK):
                parser.error("both gateways must be executable files")
        if args.baseline.samefile(args.candidate):
            parser.error("use two distinct gateway binaries")
        if not (args.runtime / "apps/desktop/scripts/data_worker.py").is_file():
            parser.error("--runtime must point to the signed desktop DataRuntime directory")
    except (OSError, RuntimeError) as exc:
        parser.error(str(exc))
    return args


def emit(**fields):
    print(json.dumps(fields, sort_keys=True), flush=True)


def file_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def render(amount):
    whole, fraction = divmod(abs(amount), SCALE)
    return ("-" if amount < 0 else "") + f"{whole}.{fraction:012d}"


def source(tmp, rows):
    """Stream a deterministic ledger and accumulate its exact integer oracle."""
    path = tmp / f"{rows}.csv"
    total = selected = 0
    with path.open("wb", buffering=1024*1024) as output:
        output.write((",".join(FIELDS) + "\n").encode())
        for index in range(rows):
            currency = "USD" if index % 7 == 3 else "ILS"
            year = 2024 if index % 5 == 4 else 2025
            amount = (index * 128342916733923) % 100000000000000 - 40000000000000
            if index == 0:
                amount = 9007199254740993 * SCALE + 1
            if index % 7 != 3 and index % 5 != 4:
                selected += 1
                total += amount
            note = '"office, with two\nlines"' if index % 11 == 5 else "record-description"
            output.write(f"entry-{index:09d},{render(amount)},{currency},{year},{note}\n".encode())
    item = dict(id=f"facts-{rows}", version=file_digest(path), acl_revision=1)
    expected = dict(version=item["version"], period="2025", currency="ILS", scale="major",
                    total=str(rows), matched=str(selected), excluded=str(rows-selected),
                    present=str(selected), missing="0", distinct_keys=str(rows), sum=render(total))
    return path, item, expected


def post(port, route, body, token, status=200, error=None):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=24)
    try:
        client.request("POST", "/v1/metrics/" + route, encoded(body),
                       {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = client.getresponse()
        raw = response.read(65537)
        check(len(raw) <= 65536, "unbounded metrics response")
        check(response.status == status, f"{route} expected {status}, got {response.status}")
        value = json.loads(raw)
        if error is not None:
            check(value == {"error": error}, f"unexpected {route} error")
        return value
    finally:
        client.close()


def admin(binary, home, operation, **fields):
    row = json.loads(command(binary, "admin", home, data=encoded(dict(operation=operation, **fields))))
    check(operation in ("account", "audit") or row == {"ok": True}, operation)
    return row


def receipt(home, view):
    digest = view["receipt_sha256"]
    check(re.fullmatch("[a-f0-9]{64}", digest), "missing receipt digest")
    path = home / "receipts" / (digest + ".json")
    check(path.is_file() and not path.is_symlink(), "invalid receipt path")
    raw = path.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == digest, "receipt bytes changed")
    stored = json.loads(raw)
    check(stored["report"] == view["result"] and
          stored["definition_sha256"] == view["definition_sha256"], "receipt content mismatch")
    check(re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "invalid runtime digest")
    return raw, stored["runtime_sha256"]


class Trial:
    def __init__(self, stack, variant, binary, runtime, tmp, config, sign, fixtures):
        self.variant = variant
        self.home = tmp / variant
        self.fixtures = fixtures
        self.observer = Observe()
        self.runtime_hashes = set()
        self.hashes = {}
        self.legacy = None
        for subject, role in [("member", "member"), ("reviewer", "metric_reviewer")]:
            actor = admin(binary, self.home, "account", tenant=TENANT,
                          issuer=ISSUER, subject=subject, enabled=True)["actor"]
            scope = dict(SCOPE, actor=actor)
            admin(binary, self.home, "role", scope=scope, role=role, enabled=True)
            if subject == "member":
                self.scope = scope
            for path, item, _ in fixtures.values():
                if subject == "member":
                    shutil.copyfile(path, self.home / "objects" / item["version"])
                    admin(binary, self.home, "source", **SCOPE, source=item,
                          valid_until=int(time.time()) + 600)
                admin(binary, self.home, "grant", scope=scope, source=item,
                      read=True, analyze=subject == "member", export=False)
        self.token = sign("member")
        reviewer = sign("reviewer")
        self.port = stack.enter_context(serve(binary, self.home, config, runtime, self.observer))
        for n, (_, item, _) in fixtures.items():
            job = dict(SCOPE, id=f"metric-{n}")
            draft = post(self.port, "propose", dict(job, expected_version=None,
                         definition=definition(item)), self.token)
            lookup = dict(job, source=item, version=1)
            check(post(self.port, "review", lookup, reviewer) == draft, "metric review changed")
            approved = post(self.port, "approve", dict(lookup, definition_sha256=draft["definition_sha256"]),
                            reviewer)
            check(approved["active"], "metric approval failed")
            self.hashes[n] = approved["definition_sha256"]

    def run(self, rows, pair):
        path, item, expected = self.fixtures[rows]
        check(self.observer.pressure() == 1, "normal pressure required")
        check(shutil.disk_usage(self.home).free > 20*1024**3, "disk reserve")
        job = f"job-{rows}-{pair}"
        query = dict(SCOPE, metric_id=f"metric-{rows}", metric_version=1,
                     source=item, period="2025", job_id=job)
        before = set(self.observer.peaks)
        # Time the entire authenticated run POST through receipt publication.
        # Provisioning, oracle checks and the independent status read are outside it.
        start = time.perf_counter()
        view = post(self.port, "run", dict(query, idempotency_key=job), self.token)
        elapsed = time.perf_counter() - start
        check(view["state"] == "completed" and view["job_id"] == job and
              view["definition_sha256"] == self.hashes[rows], "unexpected job completion")
        check(view["result"] == expected, "independent exact integer oracle mismatch")
        raw, fingerprint = receipt(self.home, view)
        self.runtime_hashes.add(fingerprint)
        if rows == ROWS[0] and pair == 0:
            self.legacy = (query, view, raw)
        check(post(self.port, "status", query, self.token) == view, "status mismatch")
        samples = [v for k, v in self.observer.peaks.copy().items() if k not in before]
        check(len(samples) == 1, "expected exactly one observed worker for a fresh job")
        rss, physical = samples[0]
        emit(variant=self.variant, rows=rows, bytes=path.stat().st_size, pair=pair,
             elapsed_ms=elapsed*1000, sampled_rss_bytes=rss, sampled_physical_bytes=physical,
             exact=True)
        return elapsed


def upgrade(baseline, candidate, binary, runtime, config, sign, spill_config=None):
    """Reopen the temporary baseline database with the candidate gateway."""
    home = baseline.home
    query, expected, previous = baseline.legacy
    submit = dict(query, idempotency_key=query["job_id"])
    token = sign("member")

    def events():
        page = admin(binary, home, "audit", scope=baseline.scope, after=0, limit=1000)
        check(page["head"]["count"] == len(page["events"]), "truncated audit")
        return [(r["resource"], r["kind"], r["hash"]) for r in page["events"]
                if r["kind"] in ("claimed", "completed")]

    prior = events()
    check(len(prior) == 2 * PAIRS * len(ROWS), "unexpected baseline job history")
    observer = Observe()
    with serve(binary, home, config, runtime, observer, spill_config) as port:
        initial = set(observer.peaks)
        check(post(port, "status", query, token) == expected, "lost historical status")
        check(post(port, "run", submit, token) == expected, "changed historical replay")
        post(port, "run", dict(submit, period="2024"), token, 409, "job_conflict")
        post(port, "status", dict(query, period="2024"), token, 403, "authorization_denied")
        check(set(observer.peaks) == initial and events() == prior, "historical replay ran a worker")
        check(receipt(home, expected)[0] == previous, "historical receipt changed")
        fresh = dict(query, job_id="after-upgrade")
        current = post(port, "run", dict(fresh, idempotency_key=fresh["job_id"]), token)
        check(current["state"] == "completed" and current["result"] == expected["result"],
              "new job changed the calculation")
        current_runtime = receipt(home, current)[1]
        if spill_config is None:
            check(current_runtime in candidate.runtime_hashes, "new job reused stale runtime")
        else:
            check(current_runtime not in baseline.runtime_hashes and current_runtime not in candidate.runtime_hashes,
                  "spill job reused the read-only runtime identity")
            resources = current["resources"]
            check(resources["engine_memory_bytes"] == 256*1024**2 and
                  resources["spill_budget_bytes"] == 1024**3 and
                  json.loads(receipt(home, current)[0])["resources"] == resources,
                  "new spill job omitted resource receipt")
        check(post(port, "status", fresh, token) == current, "new job status")
        check(post(port, "status", query, token) == expected, "historical result overwritten")
        after = events()
        check(after[:len(prior)] == prior and [(job, kind) for job, kind, _ in after[len(prior):]]
              == [(fresh["job_id"], "claimed"), (fresh["job_id"], "completed")], "unexpected new work")
        admin(binary, home, "revoke", **SCOPE, id=query["source"]["id"])
        post(port, "status", query, token, 403, "authorization_denied")
        post(port, "run", submit, token, 403, "authorization_denied")
        post(port, "status", fresh, token, 403, "authorization_denied")
    emit(upgrade="passed", spill=spill_config is not None, replay_claims=0, new_job_claims=1, revocation="passed")


def exercise(args, tmp):
    check(shutil.disk_usage(tmp).free > 21*1024**3, "fixture and disk reserve")
    check(Observe().pressure() == 1, "normal initial pressure required")
    for variant, binary in [("baseline", args.baseline), ("candidate", args.candidate)]:
        emit(variant=variant, version=command(binary, "--version").decode().strip(),
             binary_sha256=file_digest(binary))
    config, sign = issuer(tmp)
    fixtures = {n: source(tmp, n) for n in ROWS}
    with ExitStack() as stack:
        baseline = Trial(stack, "baseline", args.baseline, args.runtime, tmp, config, sign, fixtures)
        candidate = Trial(stack, "candidate", args.candidate, args.runtime, tmp, config, sign, fixtures)
        check(baseline.hashes == candidate.hashes, "metric definitions differ")
        for n in ROWS:
            durations = {"baseline": [], "candidate": []}
            # Alternate pair order. Never submit simultaneous jobs.
            for pair in range(PAIRS):
                order = (candidate, baseline) if pair % 2 else (baseline, candidate)
                for trial in order:
                    durations[trial.variant].append(trial.run(n, pair))
            old = statistics.median(durations["baseline"])
            new = statistics.median(durations["candidate"])
            emit(rows=n, pairs=PAIRS, median_baseline_ms=old*1000, median_candidate_ms=new*1000,
                 fractional_reduction=1-new/old, oracle=fixtures[n][2])
    for trial in (baseline, candidate):
        check(len(trial.runtime_hashes) == 1, "runtime changed during benchmark")
        emit(variant=trial.variant, runtime_sha256=next(iter(trial.runtime_hashes)),
             **trial.observer.summary())
    check((baseline.runtime_hashes == candidate.runtime_hashes) == args.same_runtime,
          "unexpected runtime fingerprint relationship")
    if args.upgrade_spill:
        scratch = tmp / "upgrade-scratch"
        scratch.mkdir(mode=0o700)
        spill_config = tmp / "upgrade-spill.json"
        spill_config.write_bytes(encoded(dict(root=str(scratch), max_job_bytes=1024**3)))
    else:
        spill_config = None
    upgrade(baseline, candidate, args.candidate, args.runtime, config, sign, spill_config)
    if spill_config is not None:
        ledger = scratch / ".souldex-enterprise-spill.sqlite"
        check(list(scratch.iterdir()) == [ledger], "upgrade left scratch files")
        with sqlite3.connect(ledger.as_uri()+"?mode=ro&immutable=1", uri=True) as db:
            check(db.execute("SELECT count(*) FROM spill_allocations").fetchone() == (0,),
                  "upgrade left spill allocations")


if __name__ == "__main__":
    options = arguments()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-finance-upgrade-") as directory:
        exercise(options, Path(directory).resolve(strict=True))
