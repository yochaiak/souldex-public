"""Measure the native managed saved-comparison queue with two synthetic tenants."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
from hashlib import file_digest, sha256
import http.client
import json
import os
from pathlib import Path
import shutil
import sqlite3
import statistics
import subprocess
import sys
import tempfile
import threading
import time

PERIODS = ["2024", "2025"]
TENANTS = ("synthetic-load-alpha", "synthetic-load-beta")
WORKSPACE = "synthetic-managed-load"
RESERVE = 20 * 1024**3
ALLOWANCE = 384 * 1024**2


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def number_summary(values):
    return dict(count=len(values), min=min(values), median=statistics.median(values), max=max(values)) if values else dict(count=0)


def fixture_rows(label):
    return [(f"{label}-{n:05}", f"{(n % 31)-15}.{n % 97:012}", "USD" if n % 19 == 0 else "ILS",
             PERIODS[n % 2], "synthetic")
            for n in range(1200)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("source", "binary", "runtime", "work-dir"):
        parser.add_argument(f"--{key}", type=Path, required=True)
    parser.add_argument("--binary-sha256", required=True)
    parser.add_argument("--approved-runtime-sha256", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    binary = args.binary.resolve(strict=True)
    root = args.source.resolve(strict=True)
    runtime = args.runtime.resolve(strict=True)
    check(digest(binary) == args.binary_sha256, "candidate binary pin mismatch")
    check(subprocess.check_output([binary, "--version"], text=True).strip() == "0.26.0", "wrong release")
    check(digest(runtime / "runtime-manifest.json") == args.approved_runtime_sha256, "standalone approval pin mismatch")
    sys.path.insert(0, str(root / "crates/enterprise/tests"))
    from finance_http import FIELDS, csv_body, definition, oracle
    from gateway_http import ISSUER, encoded, issuer
    from quality_http import Observe, Rusage, serve

    class ObserveLoad(Observe):
        def __init__(self, private):
            super().__init__()
            self.private = private
            self.rss = 0
            self.disk = 0
            self.available = shutil.disk_usage(private).free
            self.gateway_samples = 0

        def checkpoint(self):
            allocated = 0
            for candidate in self.private.rglob("*"):
                try:
                    if candidate.is_file():
                        allocated += candidate.stat().st_blocks * 512
                except FileNotFoundError:
                    # The native service may have removed a temporary file.
                    continue
            self.disk = max(self.disk, allocated)
            self.available = min(self.available, shutil.disk_usage(self.private).free)

        def sample(self, gateway, stop):
            worker = threading.Thread(target=super().sample, args=(gateway, stop), daemon=True)
            worker.start()
            while not stop.is_set():
                usage = Rusage()
                if not self.proc.proc_pid_rusage(gateway, 0, ctypes.byref(usage)):
                    self.rss = max(self.rss, usage.rss)
                    self.gateway_samples += 1
                self.checkpoint()
                stop.wait(.04)
            worker.join(.25)

    check(shutil.disk_usage(args.work_dir).free > RESERVE + ALLOWANCE, "initial fixture storage reserve")
    with tempfile.TemporaryDirectory(prefix="managed-queue-load-", dir=args.work_dir) as directory:
        work = Path(directory).resolve()
        config, sign = issuer(work)
        state = work / "service"
        observer = ObserveLoad(work)
        people, sources, expected = {}, {}, {}
        port = None
        checks = {}

        def admin(operation, **fields):
            result = subprocess.run([binary, "admin", state], input=encoded(dict(operation=operation, **fields)),
                                    capture_output=True, timeout=15)
            check(result.returncode == 0, f"fixture admin {operation} failed")
            return json.loads(result.stdout)

        def scope(tenant):
            return dict(tenant=tenant, workspace=WORKSPACE)

        def provision(label, tenant, role):
            actor = admin("account", tenant=tenant, issuer=ISSUER, subject=label, enabled=True)["actor"]
            record = dict(scope(tenant), actor=actor)
            admin("role", scope=record, role=role, enabled=True)
            people[label] = (record, sign(label))

        def add_source(label, tenant, path):
            obj = digest(path)
            target = state / "objects" / obj
            path.rename(target)
            target.chmod(0o400)
            src = dict(id=label, version=obj, acl_revision=1)
            admin("source", **scope(tenant), source=src, valid_until=int(time.time()) + 900)
            admin("grant", scope=people[tenant + "-owner"][0], source=src, read=True, analyze=True, export=False)
            admin("grant", scope=people[tenant + "-reviewer"][0], source=src, read=True, analyze=False, export=False)
            sources[label] = src
            return src, target.stat().st_size

        def call(route, payload, who, codes=(200,)):
            client = http.client.HTTPConnection("127.0.0.1", port, timeout=45)
            started = time.monotonic_ns()
            try:
                headers = {"Content-Type": "application/json", "Authorization": "Bearer " + people[who][1]}
                client.request("POST", "/v1/" + route, encoded(payload), headers)
                response = client.getresponse()
                body = response.read(512 * 1024 + 1)
                check(len(body) <= 512 * 1024, "response exceeds fixture budget")
                parsed = json.loads(body)
                check(response.status in codes, f"{route}: expected {codes}, received {response.status}")
                if response.status != 200:
                    check(parsed == {"error": {403: "authorization_denied", 503: "service_unavailable"}[response.status]},
                          "unexpected admission or authorization response")
                return response.status, parsed, (time.monotonic_ns() - started) / 1e6
            finally:
                client.close()

        def task(tenant, metric, key, revisions):
            return dict(scope(tenant), source=sources[metric], policy_revision=revisions[tenant], investigation_id=sha256(key.encode()).hexdigest()[:32],
                        plan=dict(kind="compare_metric", metric_id=metric, metric_version=1, periods=PERIODS))

        def with_id(spec):
            return dict({key: spec[key] for key in ("tenant", "workspace", "source", "policy_revision")},
                        task_id=spec["investigation_id"])

        def submit(spec, codes=(200,)):
            return call("comparison-tasks/submit", spec, spec["tenant"] + "-owner", codes)

        def inspect(spec, codes=(200,), who=None):
            return call("comparison-tasks/status", with_id(spec), who or spec["tenant"] + "-owner", codes)[1]

        def cancel(spec):
            return call("comparison-tasks/cancel", with_id(spec), spec["tenant"] + "-owner")[1]

        def until_running(spec):
            deadline = time.monotonic() + 12
            while time.monotonic() < deadline:
                result = inspect(spec)
                if result["child_state"] == "running":
                    return
                check(result["task"]["state"] in ("queued", "running"), "wide job finished without observed running overlap")
                time.sleep(.004)
            raise RuntimeError("wide job never observed running")

        def approve(metric, tenant):
            fields = scope(tenant)
            src = sources[metric]
            proposal = dict(fields, id=metric, expected_version=None, definition=definition(src, name=metric))
            draft = call("metrics/propose", proposal, tenant + "-owner")[1]
            payload = dict(fields, source=src, id=metric, version=1, definition_sha256=draft["definition_sha256"])
            check(call("metrics/approve", payload, tenant + "-reviewer")[1]["active"], "independent metric approval failed")

        def scope_audit(tenant):
            scope_filter = people[tenant + "-owner"][0]
            events = admin("audit", scope=scope_filter, after=0, limit=1000)["events"]
            check(all(event["scope"] == scope_filter for event in events), "audit crossed admitted scope")
            return events

        for tenant in TENANTS:
            provision(tenant + "-owner", tenant, "member")
            provision(tenant + "-reviewer", tenant, "metric_reviewer")
        source_bytes = {}
        for tenant in TENANTS:
            metric = tenant + "-narrow"
            rows = fixture_rows(metric)
            path = work / "narrow.csv"
            path.write_bytes(csv_body(rows))
            src, source_bytes[metric] = add_source(metric, tenant, path)
            expected[metric] = [oracle(rows, src, period, "ILS", "major") for period in PERIODS]
        wide = work / "wide.csv"
        with wide.open("wb") as stream:
            stream.write((",".join(FIELDS) + "\n").encode())
            pad = b"w" * 2000
            for i in range(100000):
                stream.write(f"wide-{i},1.125,ILS,{2024 + i % 2},".encode() + pad + b"\n")
        _, source_bytes["wide-blocker"] = add_source("wide-blocker", TENANTS[1], wide)
        observer.checkpoint()

        with serve(binary, state, config, runtime, observer, standalone_digest=args.approved_runtime_sha256) as active_port:
            port = active_port
            for tenant in TENANTS:
                approve(tenant + "-narrow", tenant)
            approve("wide-blocker", TENANTS[1])
            revisions = {}
            for tenant in TENANTS:
                memberships = call("session/workspaces", {"limit": 10}, tenant + "-owner")[1]["memberships"]
                revisions[tenant] = next(m["policy_revision"] for m in memberships
                                         if m["tenant"] == tenant and m["workspace"] == WORKSPACE)
            stock = admin("saved_queue_limit_status")
            check(stock == {"global_pending_limit": 8, "pending_per_tenant": None, "last_change": None}, "fixture starts outside the default")
            rows = []
            expected_durable = {}
            started = time.monotonic_ns()
            for iteration, (levels, caps) in enumerate((((4, 9), (None, 2)), ((9, 4), (2, None))), start=1):
                for concurrency in levels:
                    for cap in caps:
                        if cap is None:
                            current = admin("saved_queue_limit_clear")
                        else:
                            current = admin("saved_queue_limit_set", pending_per_tenant=cap)
                        check(current["pending_per_tenant"] == cap and current["global_pending_limit"] == 8,
                              "unexpected fixture queue bounds")
                        tag = f"r{iteration}-n{concurrency}-" + ("stock" if cap is None else f"cap-{cap}")
                        blocker = task(TENANTS[1], "wide-blocker", tag + "-block", revisions)
                        submit(blocker)
                        until_running(blocker)

                        beta_count = 1 if concurrency == 4 else 2
                        tenant_cohort = [TENANTS[0]] * (concurrency - beta_count) + [TENANTS[1]] * beta_count
                        specs = [task(tenant, tenant + "-narrow", f"{tag}-job-{idx}", revisions)
                                 for idx, tenant in enumerate(tenant_cohort)]
                        barrier = threading.Barrier(len(specs))

                        def contender(spec):
                            barrier.wait(5)
                            return submit(spec, (200, 503))

                        phase_start = time.monotonic_ns()
                        with ThreadPoolExecutor(max_workers=len(specs)) as pool:
                            replies = list(pool.map(contender, specs))
                        counts = {tenant: dict(offered=tenant_cohort.count(tenant), accepted=0, queued=0, refused=0,
                                              cancelled=0, completed=0) for tenant in TENANTS}
                        accepted, refused, timings, queue_waits, claim_to_complete = [], [], [], [], []
                        for spec, (code, data, elapsed) in zip(specs, replies, strict=True):
                            tenant = spec["tenant"]
                            timings.append({"tenant": tenant, "status": code, "submit_http_ms": round(elapsed, 3)})
                            if code == 200:
                                counts[tenant]["accepted"] += 1
                                view = inspect(spec)
                                check(view["task"]["state"] == "queued" and view["child_state"] is None
                                      and data["state"] == "queued", "admitted task was not observed in pending FIFO")
                                counts[tenant]["queued"] += 1
                                accepted.append((spec, data))
                            else:
                                counts[tenant]["refused"] += 1
                                inspect(spec, (403,))
                                refused.append(spec)
                                expected_durable[spec["investigation_id"]] = None
                        if cap is None:
                            check(len(accepted) == min(concurrency, 8), "stock global admission differs")
                        else:
                            for tenant in TENANTS:
                                check(counts[tenant]["accepted"] == min(cap, counts[tenant]["offered"]),
                                      "opt-in waiting ceiling differs by tenant")
                        check(inspect(blocker)["child_state"] == "running",
                              "overlap proof lost before all admissions were observed")
                        check(all(ev["kind"] not in ("submitted", "claimed", "completed") or
                                  ev["time_ms"] < min(data["created_ms"] for _, data in accepted)
                                  for ev in scope_audit(TENANTS[0])), "blocker allowed a second concurrent child")

                        check(inspect(accepted[0][0], (403,), who=TENANTS[1] + "-owner") == {"error": "authorization_denied"},
                              "cross-tenant status exposed")
                        check(submit(accepted[0][0])[1] == accepted[0][1], "pending replay changed the submission")
                        cancelled, retired = accepted.pop(0)
                        state_after_cancel = cancel(cancelled)
                        check(state_after_cancel["state"] == "cancelled" and state_after_cancel["report_sha256"] is None,
                              "pending cancellation was not observable")
                        check(inspect(cancelled)["child_state"] is None,
                              "pending cancellation created a child")
                        counts[cancelled["tenant"]]["cancelled"] += 1
                        expected_durable[cancelled["investigation_id"]] = (cancelled["tenant"], "cancelled")
                        check(inspect(blocker)["child_state"] == "running", "overlap lost before deliberate blocker cancellation")
                        check(cancel(blocker)["state"] == "cancelled", "wide control didn't cancel cleanly")
                        observer.checkpoint()

                        pending = list(accepted)
                        seen = []
                        deadline = time.monotonic() + 60
                        while pending and time.monotonic() < deadline:
                            for spec, queued in list(pending):
                                summary=inspect(spec)["task"]
                                if summary["state"] != "completed":
                                    check(summary["state"] in ("queued","running"), "admitted comparison finished without a report")
                                    continue
                                tenant = spec["tenant"]
                                report=call("comparison-tasks/report", with_id(spec), tenant + "-owner")[1]
                                metric=spec["plan"]["metric_id"]
                                check([entry["result"] for entry in report["investigation"]["finance"]] == expected[metric],
                                      "Decimal totals or coverage differ")
                                artifact=state / "receipts" / (report["report_sha256"] + ".json")
                                child_receipt=state / "receipts" / (report["child_receipt_sha256"] + ".json")
                                check(digest(artifact) == report["report_sha256"] and digest(child_receipt) == report["child_receipt_sha256"],
                                      "published receipt bytes differ")
                                parent=json.loads(artifact.read_bytes())
                                check(parent["owner"] == people[tenant+"-owner"][0] and parent["reports"] == expected[metric],
                                      "receipt lost tenant binding or verified totals")
                                seen.append((spec,queued,report,parent["child_job_id"]))
                                pending.remove((spec,queued))
                                counts[tenant]["completed"] += 1
                                expected_durable[spec["investigation_id"]] = (tenant, "completed")
                            if pending:
                                time.sleep(.015)
                        check(not pending, "fixture did not drain all accepted noncancelled tasks")
                        histories={tenant: scope_audit(tenant) for tenant in TENANTS}
                        for spec, queued, report, child in seen:
                            events=histories[spec["tenant"]]
                            claims=[r["time_ms"] for r in events if r["resource"]==child and r["kind"]=="claimed"]
                            completions=[r["time_ms"] for r in events if r["resource"]==child and r["kind"]=="completed"]
                            publishes=[r for r in events if r["resource"]==spec["investigation_id"] and
                                       r["reason"]=="comparison_report_"+report["report_sha256"]]
                            check(len(claims)==len(completions)==len(publishes)==1, "duplicate or absent claim/completion/publication")
                            check(queued["created_ms"] <= claims[0] <= completions[0], "audit timing went backwards")
                            queue_waits.append(claims[0]-queued["created_ms"])
                            claim_to_complete.append(completions[0]-claims[0])
                        check(all(not any(e["resource"]==bad["investigation_id"] and
                                          (e["reason"] or "").startswith("comparison_report_") for e in histories[bad["tenant"]])
                                  for bad in refused+[cancelled,blocker]), "refusal or cancellation published a result")
                        observer.checkpoint()
                        rows.append(dict(repeat=iteration, concurrency=concurrency, pending_per_tenant=cap, counts=counts,
                                         phase_wall_ms=round((time.monotonic_ns()-phase_start)/1e6,3),
                                         admitted_http_ms=number_summary([r["submit_http_ms"] for r in timings if r["status"]==200]),
                                         refused_http_ms=number_summary([r["submit_http_ms"] for r in timings if r["status"]==503]),
                                         queued_to_child_claim_ms=number_summary(queue_waits),
                                         claim_to_completed_ms=number_summary(claim_to_complete)))
            checks=dict(cross_tenant_status_withheld=True, exact_pending_replay=True,
                        rejected_tasks_never_visible=True, all_completed_receipts_independently_verified=True,
                        each_completed_task_audited_once=True, cancelled_tasks_never_published=True)
            total_wall_ms=round((time.monotonic_ns()-started)/1e6,3)

        # API lookup returns the same 403 for an absent task and unauthorized lookup.
        # Inspect only the disposable stopped store to establish actual non-admission.
        with sqlite3.connect((state / "enterprise.sqlite").as_uri() + "?mode=ro", uri=True) as stopped:
            stopped.execute("PRAGMA query_only=ON")
            actual = {job: (tenant, status) for job,tenant,status in stopped.execute(
                "SELECT task_id, tenant, state FROM enterprise_saved_comparisons")}
            check(all(actual.get(job) == expected for job, expected in expected_durable.items()),
                  "stopped store disagrees with admitted, cancelled, completed or refused task identities")
        checks["refused_tasks_have_no_durable_row"] = True
        observer.checkpoint()
        worker_metrics=observer.summary()
        check(observer.available>RESERVE and observer.disk<ALLOWANCE, "fixture storage bound violated")
        check(observer.gateway_samples>0 and worker_metrics["sampled_rss_bytes"] is not None and
              worker_metrics["max_simultaneous_children"]==1, "missing resource evidence")
        receipt=dict(
            edition="0.26.0", gateway_sha256=args.binary_sha256, approved_worker_manifest_sha256=args.approved_runtime_sha256,
            scope="Single Apple silicon host loopback, independently approved standalone managed worker, synthetic finance comparisons",
            workload=dict(tenants=2, actors=4, physical_rows=102400, source_allocations=source_bytes,
                          repetitions=2, concurrency=[4,9], waiting_caps=["global default 8","per-tenant 2"]),
            measurement=dict(phase_wall_includes="submission, overlap and scope checks, deliberate cancellations, complete drain and audit",
                             wait="durable queued creation to child claim using wall-clock audit milliseconds",
                             roundtrip="client monotonic wall-clock HTTP submit duration",
                             wide_control="one actual separate running financial comparison per phase, observed and then deliberately cancelled; excluded from cohort counts",
                             sampling="worker RSS every 30ms; gateway RSS and disposable allocated bytes every 40ms; observed peaks can miss transients",
                             limit="local synthetic operating envelope"),
            phases=rows, checks=checks, measured_wall_ms=total_wall_ms,
            resources=dict(gateway_peak_sampled_rss_bytes=observer.rss, gateway_samples=observer.gateway_samples,
                           worker=worker_metrics, peak_sampled_service_fixture_disk_bytes=observer.disk,
                           minimum_host_free_bytes=observer.available),
        )
        print(json.dumps(receipt,indent=2,sort_keys=True))


if __name__=="__main__":
    main()
