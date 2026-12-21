"""Paired actual HTTP comparison and upgrade acceptance on signed local runtimes.

Run with python3.14 -IBS crates/enterprise/tests/investigation_batch_upgrade.py
    --baseline BASELINE --candidate CANDIDATE --runtime DATA_RUNTIME

Both binaries use the same desktop DataRuntime. All input is generated in a
private temporary directory, and the upgrade targets a disposable baseline DB.
The timing includes the authenticated POST, computation and receipt publication.
RSS and physical footprint are sampled peaks of direct gateway worker processes.
An optional --upgraded-runtime reopens verified results using a newer signed
desktop DataRuntime and verifies a fresh comparison with its new fingerprint.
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
import statistics
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import FIELDS, definition
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from investigation_http import comparison_receipt
from quality_http import Observe, serve

TENANT = "comparison-upgrade-fixture"
SCOPE = dict(tenant=TENANT, workspace=WORKSPACE)
METRIC = "expenditure"
MARKER = "private-comparison-upgrade-fixture"
PERIODS = ("2027", "2025", "2026", "2024")
SCALE = 10**12


def emit(**fields):
    print(json.dumps(fields, sort_keys=True), flush=True)


def amount_string(amount):
    whole, fraction = divmod(abs(amount), SCALE)
    return ("-" if amount < 0 else "") + f"{whole}.{fraction:012d}"


def fixture(directory, count):
    """Generate bytes and a separate exact integer picounit oracle in one pass."""
    path = directory / "fixture.csv"
    matched = dict.fromkeys(PERIODS, 0)
    sums = dict.fromkeys(PERIODS, 0)
    with path.open("wb", buffering=1024 * 1024) as output:
        output.write((",".join(FIELDS) + "\n").encode())
        for index in range(count):
            period = "2024" if index % 5 == 4 else "2025"
            currency = "USD" if index % 7 == 3 else "ILS"
            amount = (index * 128342916733923) % 10**14 - 4 * 10**13
            if index == 0:
                amount = 9007199254740993 * SCALE + 1
            if index in (1, 2):
                period = "2026"
                amount = 1 if index == 1 else -1
            if currency == "ILS":
                matched[period] += 1
                sums[period] += amount
            note = f'"{MARKER}, with two\nlines"' if index % 11 == 5 else MARKER
            output.write(f"entry-{index:09d},{amount_string(amount)},{currency},{period},{note}\n".encode())
    with path.open("rb") as stream:
        version = hashlib.file_digest(stream, "sha256").hexdigest()
    source = dict(id="synthetic-ledger", version=version, acl_revision=1)
    expected = [dict(version=version, period=period, currency="ILS", scale="major", total=str(count),
                     distinct_keys=str(count), matched=str(matched[period]), excluded=str(count-matched[period]),
                     present=str(matched[period]), missing="0",
                     sum=amount_string(sums[period]) if matched[period] else None)
                for period in PERIODS]
    check(expected[0]["sum"] is None and expected[2]["sum"] == "0.000000000000" and
          abs(sums["2025"]) > 2**53 * SCALE, "fixture lost exact, null or zero coverage")
    return path, source, expected


def post(port, route, body, token, sensitive, status=200, error=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
    try:
        connection.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        response = connection.getresponse()
        raw = response.read(512 * 1024 + 1)
        check(len(raw) <= 512 * 1024 and all(value not in raw for value in sensitive),
              f"{route} exposed private data or exceeded response bound")
        check(response.status == status, f"{route}: expected {status}, received {response.status}")
        result = json.loads(raw)
        if error is not None:
            check(result == {"error": error}, f"{route} error mismatch")
        return result
    finally:
        connection.close()


def admin(binary, home, operation, sensitive, **fields):
    raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
    check(all(value not in raw for value in sensitive), "private administrative output")
    result = json.loads(raw)
    check(operation in ("account", "audit") or result == {"ok": True}, operation)
    return result


def audit(binary, home, scope, sensitive):
    page = admin(binary, home, "audit", sensitive, scope=scope, after=0, limit=1000)
    check(page["head"]["count"] == len(page["events"]), "truncated audit history")
    raw = encoded(page)
    check(all(field.encode() not in raw for field in FIELDS), "source fields exposed in audit")
    return [(event["resource"], event["kind"], event["hash"]) for event in page["events"]
            if event["kind"] in ("claimed", "completed")]


def legacy_receipts(home, body, answer, expected, definition_hash, sensitive):
    check(answer["kind"] == "compare_metric" and answer["state"] == "completed" and
          answer["investigation_id"] == body["investigation_id"] and answer["source"] == body["source"] and
          answer["policy_revision"] == body["policy_revision"] and len(answer["finance"]) == len(expected),
          "legacy comparison binding")
    jobs, digests, receipts = set(), set(), []
    for view, report in zip(answer["finance"], expected):
        check(view["kind"] == "finance_job" and view["state"] == "completed" and not view["retryable"] and
              view["metric_id"] == METRIC and view["metric_version"] == 1 and view["policy_revision"] == body["policy_revision"] and
              view["definition_sha256"] == definition_hash and view["result"] == report and "resources" not in view,
              "legacy finance result differs from the independent exact oracle")
        job, digest = view["job_id"], view["receipt_sha256"]
        check(re.fullmatch("[A-Za-z0-9_.:-]{1,128}", job) and re.fullmatch("[a-f0-9]{64}", digest), "legacy job identity")
        jobs.add(job)
        digests.add(digest)
        path = home / "receipts" / (digest + ".json")
        check(path.is_file() and not path.is_symlink() and not path.stat().st_mode & 0o077, "private legacy receipt")
        raw = path.read_bytes()
        check(hashlib.sha256(raw).hexdigest() == digest and all(value not in raw for value in sensitive), "legacy receipt privacy or hash")
        stored = json.loads(raw)
        check(stored["report"] == report and stored["definition_sha256"] == definition_hash and
              re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "legacy receipt content mismatch")
        receipts.append(raw)
    check(len(jobs) == len(digests) == len(expected), "legacy periods did not have separate receipts and jobs")
    return jobs, receipts


def check_status(port, body, view, token, sensitive, *, legacy):
    for evidence in view["finance"]:
        lookup = dict(SCOPE, source=body["source"], job_id=evidence["job_id"], metric_id=METRIC,
                      metric_version=1, period=evidence["result"]["period"])
        if legacy:
            check(post(port, "metrics/status", lookup, token, sensitive) == evidence, "legacy child status changed")
        else:
            post(port, "metrics/status", lookup, token, sensitive, 403, "authorization_denied")


class Trial:
    def __init__(self, stack, variant, binary, runtime, directory, config, sign, source, expected, path):
        self.variant, self.binary = variant, binary
        self.legacy = variant == "baseline"
        self.home = directory / variant
        self.source, self.expected = source, expected
        self.sensitive = [MARKER.encode(), str(directory).encode()]
        self.observer = Observe()
        self.history = []
        self.saved_legacy = None
        reviewer = None
        for subject, role in (("member", "member"), ("reviewer", "metric_reviewer")):
            token = sign(subject)
            self.sensitive.append(token.encode())
            actor = self.admin("account", tenant=TENANT, issuer=ISSUER, subject=subject, enabled=True)["actor"]
            scope = dict(SCOPE, actor=actor)
            self.admin("role", scope=scope, role=role, enabled=True)
            if subject == "member":
                self.scope, self.token = scope, token
                destination = self.home / "objects" / source["version"]
                shutil.copyfile(path, destination)
                destination.chmod(0o400)
                self.admin("source", **SCOPE, source=source, valid_until=int(time.time())+600)
            else:
                reviewer = token
            self.admin("grant", scope=scope, source=source, read=True, analyze=subject == "member", export=False)
        self.port = stack.enter_context(serve(binary, self.home, config, runtime, self.observer, allow_warning=True))
        draft = self.post("metrics/propose", dict(SCOPE, id=METRIC, expected_version=None, definition=definition(source)))
        approved = self.post("metrics/approve", dict(SCOPE, source=source, id=METRIC, version=1,
                             definition_sha256=draft["definition_sha256"]), token=reviewer)
        check(approved["active"], "independent approval failed")
        self.definition_hash = approved["definition_sha256"]
        memberships = self.post("session/workspaces", {"limit": 10})["memberships"]
        active = [item for item in memberships if all(item[key] == value for key, value in SCOPE.items())]
        check(len(active) == 1 and type(active[0]["policy_revision"]) is int, "workspace policy binding")
        self.query = dict(SCOPE, source=source, policy_revision=active[0]["policy_revision"],
                          plan=dict(kind="compare_metric", metric_id=METRIC, metric_version=1, periods=list(PERIODS)))

    def admin(self, operation, **fields):
        return admin(self.binary, self.home, operation, self.sensitive, **fields)

    def post(self, route, body, token=None):
        return post(self.port, route, body, token or self.token, self.sensitive)

    def run(self, pair, count, size):
        check(self.observer.pressure() in (1, 2), "memory pressure outside benchmark budget")
        check(shutil.disk_usage(self.home).free > 20*1024**3, "disk reserve")
        body = dict(self.query, investigation_id=f"paired-comparison-{pair}")
        before = set(self.observer.peaks)
        prior = audit(self.binary, self.home, self.scope, self.sensitive)
        start = time.perf_counter()
        result = self.post("investigations/run", body)
        elapsed = time.perf_counter() - start
        current = audit(self.binary, self.home, self.scope, self.sensitive)
        check(current[:len(prior)] == prior, "earlier worker history changed")
        claimed = [job for job, kind, _ in current[len(prior):] if kind == "claimed"]
        completed = [job for job, kind, _ in current[len(prior):] if kind == "completed"]
        if self.legacy:
            jobs, receipts = legacy_receipts(self.home, body, result, self.expected, self.definition_hash, self.sensitive)
            if self.saved_legacy is None:
                self.saved_legacy = (body, result, receipts)
            check(len(claimed) == len(PERIODS), "legacy claims per period")
        else:
            job, _, _ = comparison_receipt(self.home, body, result, self.expected, self.definition_hash, self.sensitive)
            jobs = {job}
            check(len(claimed) == 1, "candidate comparison required multiple worker claims")
        check(set(claimed) == set(completed) == jobs and len(completed) == len(jobs), "audit job binding")
        samples = [sample for key, sample in self.observer.peaks.copy().items() if key not in before]
        check(len(samples) == len(jobs), "unexpected number of sampled workers")
        rss = max(sample[0] for sample in samples)
        physical = max(sample[1] for sample in samples)
        emit(variant=self.variant, pair=pair, rows=count, bytes=size, periods=len(PERIODS), elapsed_ms=elapsed*1000,
             worker_claims=len(claimed), observed_workers=len(samples), sampled_peak_worker_rss_bytes=rss,
             sampled_peak_worker_physical_bytes=physical, exact=True)
        check_status(self.port, body, result, self.token, self.sensitive, legacy=self.legacy)
        initial = set(self.observer.peaks)
        start = time.perf_counter()
        check(self.post("investigations/run", body) == result, "identical plan replay changed")
        replay_ms = (time.perf_counter() - start)*1000
        check(audit(self.binary, self.home, self.scope, self.sensitive) == current and set(self.observer.peaks) == initial,
              "exact replay launched computation")
        emit(variant=self.variant, pair=pair, replay_ms=replay_ms, replay_worker_claims=0, replay_observed_workers=0)
        self.history.append(elapsed)
        return result


def exercise(options, directory):
    config, sign = issuer(directory)
    path, source, expected = fixture(directory, options.rows)
    size = path.stat().st_size
    with ExitStack() as stack:
        baseline = Trial(stack, "baseline", options.baseline, options.runtime, directory, config, sign, source, expected, path)
        candidate = Trial(stack, "candidate", options.candidate, options.runtime, directory, config, sign, source, expected, path)
        check(baseline.definition_hash == candidate.definition_hash, "approved definition differs across binary versions")
        for pair in range(options.pairs):
            order = (baseline, candidate) if pair % 2 == 0 else (candidate, baseline)
            results = [trial.run(pair, options.rows, size) for trial in order]
            check([v["result"] for v in results[0]["finance"]] == [v["result"] for v in results[1]["finance"]],
                  "paired results differ")
    old = statistics.median(baseline.history)
    new = statistics.median(candidate.history)
    emit(stage="paired_summary", rows=options.rows, bytes=size, periods=len(PERIODS), pairs=options.pairs,
         median_baseline_ms=old*1000, median_candidate_ms=new*1000, fractional_reduction=1-new/old,
         baseline_observation=baseline.observer.summary(), candidate_observation=candidate.observer.summary(),
         exact=True)

    # Stop both servers before reopening the original baseline database with
    # the candidate. Read each old child by its original ID as well as replaying
    # the exact composite, and verify each receipt remains exactly the same.
    observer = Observe()
    token = sign("member")
    sensitive = baseline.sensitive + [token.encode()]
    home = baseline.home
    body, original, original_bytes = baseline.saved_legacy
    previous = audit(options.candidate, home, baseline.scope, sensitive)
    check(len(previous) == 2*options.pairs*len(PERIODS), "unexpected baseline audit history")
    with serve(options.candidate, home, config, options.runtime, observer, allow_warning=True) as port:
        initial = set(observer.peaks)
        check_status(port, body, original, token, sensitive, legacy=True)
        upgraded = post(port, "investigations/run", body, token, sensitive)
        check(upgraded == original, "upgraded replay changed original job IDs or digests")
        _, raw = legacy_receipts(home, body, upgraded, expected, baseline.definition_hash, sensitive)
        check(raw == original_bytes and audit(options.candidate, home, baseline.scope, sensitive) == previous and
              set(observer.peaks) == initial, "historical investigations were recomputed or altered after upgrade")
        altered = dict(body, plan=dict(body["plan"], periods=list(reversed(PERIODS))))
        post(port, "investigations/run", altered, token, sensitive, 409, "job_conflict")
        check(audit(options.candidate, home, baseline.scope, sensitive) == previous, "changed plan admitted a worker")
        fresh = dict(body, investigation_id="fresh-after-upgrade")
        new_answer = post(port, "investigations/run", fresh, token, sensitive)
        job, digest, data = comparison_receipt(home, fresh, new_answer, expected, baseline.definition_hash, sensitive)
        historical_runtime = {json.loads(value)["runtime_sha256"] for value in original_bytes}
        check(json.loads(data)["runtime_sha256"] not in historical_runtime, "batch receipt reused old runtime identity")
        after = audit(options.candidate, home, baseline.scope, sensitive)
        check(after[:len(previous)] == previous and [(resource, kind) for resource, kind, _ in after[len(previous):]] ==
              [(job, "claimed"), (job, "completed")], "fresh post-upgrade comparison must claim exactly one worker")
        check_status(port, fresh, new_answer, token, sensitive, legacy=False)
        before = set(observer.peaks)
        check(len(before - initial) == 1 and post(port, "investigations/run", fresh, token, sensitive) == new_answer and
              audit(options.candidate, home, baseline.scope, sensitive) == after and set(observer.peaks) == before,
              "fresh batch replay launched computation")
        check_status(port, body, original, token, sensitive, legacy=True)
        check(post(port, "investigations/run", body, token, sensitive) == original, "fresh batch overwrote legacy investigation")
        check(legacy_receipts(home, body, original, expected, baseline.definition_hash, sensitive)[1] == original_bytes,
              "historical receipts changed after fresh comparison")
        check((home / "receipts" / (digest + ".json")).read_bytes() == data, "fresh receipt bytes changed")
    with serve(options.candidate, home, config, options.runtime, Observe(), allow_warning=True) as port:
        check(post(port, "investigations/run", fresh, token, sensitive) == new_answer and
              post(port, "investigations/run", body, token, sensitive) == original and
              audit(options.candidate, home, baseline.scope, sensitive) == after, "restart changed upgraded evidence")
    emit(stage="verified_upgrade", legacy_period_jobs=len(PERIODS), original_child_ids_and_receipt_digests_preserved=True,
         original_receipt_bytes_preserved=True, fresh_comparison_worker_claims=1, replay_worker_claims=0,
         restart_preserved=True, exact=True, **observer.summary())
    if options.upgraded_runtime:
        runtime_observer = Observe()
        with serve(options.candidate, home, config, options.upgraded_runtime, runtime_observer, allow_warning=True) as port:
            check(post(port, "investigations/run", fresh, token, sensitive) == new_answer and
                  post(port, "investigations/run", body, token, sensitive) == original and
                  audit(options.candidate, home, baseline.scope, sensitive) == after,
                  "signed runtime upgrade changed historical receipts")
            check_status(port, body, original, token, sensitive, legacy=True)
            current = dict(body, investigation_id="fresh-after-runtime-upgrade")
            current_answer = post(port, "investigations/run", current, token, sensitive)
            current_job, current_digest, current_data = comparison_receipt(
                home, current, current_answer, expected, baseline.definition_hash, sensitive)
            check(json.loads(current_data)["runtime_sha256"] != json.loads(data)["runtime_sha256"],
                  "fresh comparison did not bind the upgraded runtime")
            latest = audit(options.candidate, home, baseline.scope, sensitive)
            check(latest[:len(after)] == after and [(resource, kind) for resource, kind, _ in latest[len(after):]] ==
                  [(current_job, "claimed"), (current_job, "completed")], "runtime upgrade recomputed evidence")
            check(post(port, "investigations/run", current, token, sensitive) == current_answer and
                  audit(options.candidate, home, baseline.scope, sensitive) == latest and
                  (home / "receipts" / (current_digest + ".json")).read_bytes() == current_data and
                  (home / "receipts" / (digest + ".json")).read_bytes() == data,
                  "runtime upgrade did not preserve the immutable verified comparisons")
        emit(stage="verified_runtime_upgrade", legacy_and_batch_receipts_preserved=True,
             fresh_comparison_worker_claims=1, replay_worker_claims=0, exact=True, **runtime_observer.summary())


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "runtime"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--upgraded-runtime", type=Path)
    parser.add_argument("--rows", type=int, default=100_001, choices=(100_001, 750_001))
    parser.add_argument("--pairs", type=int, default=3, choices=range(1, 5))
    options = parser.parse_args()
    try:
        for name in ("baseline", "candidate", "runtime"):
            setattr(options, name, getattr(options, name).expanduser().resolve(strict=True))
        if options.upgraded_runtime:
            options.upgraded_runtime = options.upgraded_runtime.expanduser().resolve(strict=True)
            if options.upgraded_runtime == options.runtime or not (
                options.upgraded_runtime / "apps/desktop/scripts/data_worker.py"
            ).is_file():
                parser.error("--upgraded-runtime must point to a distinct signed DataRuntime directory")
        for binary in (options.baseline, options.candidate):
            if not binary.is_file() or not os.access(binary, os.X_OK):
                parser.error("both gateways must be executable files")
        if options.baseline.samefile(options.candidate):
            parser.error("use two distinct gateway binaries")
        if not (options.runtime / "apps/desktop/scripts/data_worker.py").is_file():
            parser.error("--runtime must point to the signed desktop DataRuntime directory")
    except (OSError, RuntimeError) as error:
        parser.error(str(error))
    return options


if __name__ == "__main__":
    options = arguments()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-comparison-upgrade-") as directory:
        exercise(options, Path(directory).resolve(strict=True))
