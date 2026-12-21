"""Offline governed investigation acceptance using the actual signed CSV runtime.

Run with python3.14 -IBS crates/enterprise/tests/investigation_http.py
    --binary GATEWAY --runtime DATA_RUNTIME
Only disposable synthetic CSVs, locally signed credentials, and loopback HTTP
are used. The expected answers are calculated independently of the gateway.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import FIELDS, csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import Observe, serve

TENANT = "investigation-alpha"
SCOPE = dict(tenant=TENANT, workspace=WORKSPACE)
METRIC = "approved-expenditure"
MARKER = "private-investigation-annotation"


def quality_oracle(rows, source, fields, header):
    return dict(version=source["version"], rows=str(len(rows)), header=header,
                fields=[dict(name=name,
                             present=str(sum(row[index] != "" for row in rows)),
                             missing=str(sum(row[index] == "" for row in rows)))
                        for index, name in enumerate(fields)])


def comparison_receipt(home, body, answer, expected, definition_hash, sensitive, *, spill=False):
    """Validate one shared receipt, its ordered reports and source identity."""
    views = answer["finance"]
    check(answer["state"] == "completed" and answer["kind"] == "compare_metric" and
          answer["source"] == body["source"] and answer["policy_revision"] == body["policy_revision"] and
          answer["investigation_id"] == body["investigation_id"] and len(views) == len(expected) and
          answer.get("schema") is None and answer.get("quality") is None, "comparison response binding")
    job = views[0]["job_id"]
    digest = views[0]["receipt_sha256"]
    check(re.fullmatch("[A-Za-z0-9_.:-]{1,128}", job) and re.fullmatch("[a-f0-9]{64}", digest),
          "comparison job or receipt identity")
    for index, (view, report) in enumerate(zip(views, expected)):
        check(view["kind"] == "finance_comparison_job" and view["state"] == "completed" and
              view["retryable"] is False and view["policy_revision"] == body["policy_revision"] and
              view["job_id"] == job and view["receipt_sha256"] == digest and
              view["metric_id"] == body["plan"]["metric_id"] and
              view["metric_version"] == body["plan"]["metric_version"] and
              view["definition_sha256"] == definition_hash and view["result"] == report,
              "ordered financial comparison or exact independent report mismatch")
        check(("resources" in view) == (spill and index == 0), "duplicated or missing shared resource usage")
    path = home / "receipts" / (digest + ".json")
    check(path.is_file() and not path.is_symlink() and not path.stat().st_mode & 0o077, "private comparison receipt")
    raw = path.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == digest and all(value not in raw for value in sensitive),
          "comparison receipt hash or privacy")
    stored = json.loads(raw)
    check(stored["reports"] == expected and stored["metric_id"] == body["plan"]["metric_id"] and
          stored["metric_version"] == body["plan"]["metric_version"] and stored["definition_sha256"] == definition_hash and
          re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "comparison receipt content")
    meta = (home / "objects" / body["source"]["version"]).stat()
    mtime, mns = divmod(meta.st_mtime_ns, 10**9)
    ctime, cns = divmod(meta.st_ctime_ns, 10**9)
    check(stored["object"] == dict(dev=meta.st_dev, ino=meta.st_ino, bytes=meta.st_size,
          mtime=mtime, mtime_ns=mns, ctime=ctime, ctime_ns=cns), "comparison object identity")
    check(stored.get("resources") == views[0].get("resources"), "comparison resource receipt mismatch")
    if spill:
        resources = stored["resources"]
        check(resources["engine_memory_bytes"] == 256*1024**2 and resources["spill_budget_bytes"] == 1024**3 and
              0 <= resources["sampled_peak_spill_logical_bytes"] <= 1024**3 and
              0 <= resources["sampled_peak_spill_allocated_bytes"] <= 1024**3, "bounded comparison spill usage")
    return job, digest, raw


def exercise(binary, runtime, directory, live_cancel=False, spill=False):
    config, sign = issuer(directory)
    home = directory / "service"
    observer = Observe()
    sensitive = [MARKER.encode(), str(home).encode()]
    spill_config = None
    if spill:
        scratch = directory / "scratch"
        scratch.mkdir(mode=0o700)
        spill_config = directory / "spill.json"
        spill_config.write_bytes(encoded(dict(root=str(scratch), max_job_bytes=1024**3)))
        sensitive.append(str(scratch).encode())

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(value not in raw for value in sensitive), "sensitive admin response")
        return json.loads(raw)

    def account(tenant, subject, role):
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        sensitive.append(token.encode())
        return scope, token

    owner, owner_token = account(TENANT, "investigator", "member")
    reviewer, reviewer_token = account(TENANT, "reviewer", "metric_reviewer")
    reader, reader_token = account(TENANT, "reader", "member")
    _, outsider_token = account("investigation-beta", "outsider", "member")

    def register(name, body):
        if body is None:
            # Sparse bytes give a real bounded streaming verification window
            # without materializing hundreds of MiB on the source volume.
            chunk = bytes(1024 * 1024)
            digest = hashlib.sha256()
            for _ in range(512):
                digest.update(chunk)
            version = digest.hexdigest()
        else:
            version = hashlib.sha256(body).hexdigest()
        source = dict(id=name, version=version, acl_revision=1)
        path = home / "objects" / source["version"]
        if body is None:
            with path.open("xb") as sparse:
                sparse.truncate(512 * 1024 * 1024)
            check(path.stat().st_blocks * 512 < 1024 * 1024, "live-cancel object is not sparse")
        else:
            path.write_bytes(body)
        path.chmod(0o400)
        admin("source", **SCOPE, source=source, valid_until=int(time.time()) + 600)
        for scope in (owner, reader, reviewer):
            admin("grant", scope=scope, source=source, read=True,
                  analyze=scope == owner, export=False)
        return source, path

    rows = [
        ("Entry-A", "9007199254740993.123456789012", "ILS", "2025", MARKER),
        ("Entry-B", "-7.123456789013", "ILS", "2025", ""),
        ("Entry-C", "1.000000000002", "ILS", "2025", MARKER),
        ("Entry-D", "400000.125", "USD", "2025", MARKER),
        ("Entry-E", "9999999.75", "ILS", "2024", ""),
        ("Entry-F", "3.875", "USD", "2025", MARKER),
        ("Entry-G", "2.50", "ILS", "2026", MARKER),
        ("Entry-H", "-2.50", "ILS", "2026", MARKER),
    ]
    ledger, ledger_path = register("ledger", csv_body(rows))
    normalized, _ = register("normalized", '"  פריט  ",Quantity\nCoffee,2\nTea,1\n'.encode())
    headerless, _ = register("headerless", b"1,2\n3,4\n5,6\n")
    wide_fields = [f"Column_{index}" for index in range(129)]
    wide_body = (",".join(wide_fields) + "\n" + ",".join("1" for _ in wide_fields) + "\n").encode()
    wide, _ = register("wide", wide_body)
    live_source = register("live-cancellation-source", None)[0] if live_cancel else None

    def post(port, route, body, token=owner_token, *, status=200, error=None):
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            connection.request("POST", "/v1/" + route, encoded(body), headers)
            response = connection.getresponse()
            raw = response.read(512 * 1024 + 1)
            check(len(raw) <= 512 * 1024 and all(value not in raw for value in sensitive),
                  f"{route} leaked private data or exceeded response bound")
            expected = status if isinstance(status, tuple) else (status,)
            check(response.status in expected, f"{route} expected {status}, got {response.status}")
            if response.status == 422:
                # Axum rejects a malformed JSON shape before gateway dispatch.
                return None
            result = json.loads(raw)
            if response.status != 200:
                check(set(result) == {"error"} and re.fullmatch("[a-z_]{1,64}", result["error"]),
                      f"{route} returned an invalid error body")
                if error is not None:
                    check(result == {"error": error}, f"{route} error mismatch")
            return result
        finally:
            connection.close()

    def membership(port):
        page = post(port, "session/workspaces", {"limit": 10})
        check(page["capabilities"]["investigations"] is True and page["capabilities"]["model_inference"] is False,
              "governed investigation capability does not match local runtime")
        matches = [m for m in page["memberships"]
                   if {key: m[key] for key in SCOPE} == SCOPE]
        check(page["actor"] == owner["actor"] and len(matches) == 1, "owner membership")
        revision = matches[0]["policy_revision"]
        check(type(revision) is int and revision > 0, "policy revision")
        return revision

    def query(source, investigation_id, revision, plan):
        return dict(SCOPE, source=source, policy_revision=revision,
                    investigation_id=investigation_id, plan=plan)

    def run(port, body, token=owner_token, **kwargs):
        return post(port, "investigations/run", body, token, **kwargs)

    def cancel(port, body, token=owner_token, **kwargs):
        return post(port, "investigations/cancel", body, token, **kwargs)

    def compare(periods, metric_version=1, metric_id=METRIC):
        return dict(kind="compare_metric", metric_id=metric_id, metric_version=metric_version,
                    periods=periods)

    def bound_answer(answer, body, state="completed"):
        check(answer["state"] == state and answer["kind"] == body["plan"]["kind"] and
              answer["investigation_id"] == body["investigation_id"] and
              answer["policy_revision"] == body["policy_revision"] and answer["source"] == body["source"],
              "investigation response scope")

    child_jobs = set()

    def child(view, body, kind):
        check(view["kind"] == kind + "_job" and view["state"] == "completed" and
              view["retryable"] is False and view["policy_revision"] == body["policy_revision"] and
              view["result"]["version"] == body["source"]["version"] and
              re.fullmatch("[A-Za-z0-9_.:-]{1,128}", view["job_id"]) and
              re.fullmatch("[a-f0-9]{64}", view["receipt_sha256"]), "child result binding")
        receipt = home / "receipts" / (view["receipt_sha256"] + ".json")
        raw = receipt.read_bytes()
        check(hashlib.sha256(raw).hexdigest() == view["receipt_sha256"] and
              all(value not in raw for value in sensitive), "child receipt identity or privacy")
        check(view["job_id"] not in child_jobs, "unexpected reused child job")
        child_jobs.add(view["job_id"])
        return dict(SCOPE, source=body["source"], job_id=view["job_id"])

    def profile_checks(port, answer, body, expected_quality):
        bound_answer(answer, body)
        check(answer.get("finance") is None, "unexpected finance result on profile")
        schema = answer["schema"]
        schema_lookup = child(schema, body, "schema")
        check(post(port, "jobs/schema-csv/status", schema_lookup) == schema, "schema child status")
        check(schema["result"]["header"] == expected_quality["header"] and
              [f["name"] for f in schema["result"]["fields"]] == [f["name"] for f in expected_quality["fields"]],
              "profile used a different schema")
        quality = answer["quality"]
        quality_lookup = child(quality, body, "quality")
        quality_lookup.update(header=expected_quality["header"],
                              fields=[f["name"] for f in expected_quality["fields"]])
        check(quality["result"] == expected_quality, "independent quality oracle mismatch")
        check(post(port, "jobs/quality-csv/status", quality_lookup) == quality, "quality child status")

    def verify_comparison(port, answer, body, definition_hash):
        expected = [oracle(rows, body["source"], period, "ILS", "major") for period in body["plan"]["periods"]]
        job, digest, _ = comparison_receipt(home, body, answer, expected, definition_hash, sensitive, spill=spill)
        check(job not in child_jobs, "unexpected reused comparison job")
        child_jobs.add(job)
        lookup = dict(SCOPE, source=body["source"], job_id=job)
        generic = post(port, "jobs/status", lookup)
        check(generic["state"] == "completed" and generic["verified_sha256"] is None, "comparison generic metadata")
        # Individual metric status cannot retrieve a partial report from the shared receipt.
        post(port, "metrics/status", dict(lookup, metric_id=body["plan"]["metric_id"],
             metric_version=body["plan"]["metric_version"], period=body["plan"]["periods"][0]),
             status=403, error="authorization_denied")
        return digest

    def interrupt_running(port, body):
        def claimed():
            events = admin("audit", scope=owner, after=0, limit=1000)["events"]
            return {event["resource"] for event in events if event["kind"] == "claimed"}

        existing = claimed()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(run, port, body, status=409, error="job_conflict")
            deadline = time.monotonic() + 10
            new_jobs = set()
            while time.monotonic() < deadline and not future.done():
                new_jobs = claimed() - existing
                if new_jobs:
                    break
                time.sleep(.01)
            check(len(new_jobs) == 1 and not future.done(), "no live child claim observed for cancellation")
            cancellation = cancel(port, body)
            check(cancellation == dict(investigation_id=body["investigation_id"],
                                       policy_revision=body["policy_revision"], state="cancelled"),
                  "live cancellation response")
            future.result(timeout=12)
        child = next(iter(new_jobs))
        lookup = dict(SCOPE, source=body["source"], job_id=child)
        generic = post(port, "jobs/status", lookup)
        check(generic["state"] == "cancelled" and generic["verified_sha256"] is None,
              "live claim was not cancelled")
        if body["plan"]["kind"] == "profile":
            view = post(port, "jobs/schema-csv/status", lookup)
            check(view["state"] == "cancelled" and view["result"] is None and view["receipt_sha256"] is None,
                  "cancelled live child published a receipt")
        check(cancel(port, body) == cancellation, "live cancellation replay changed")
        run(port, body, status=409)
        return cancellation, child

    with serve(binary, home, config, runtime, observer, spill_config, allow_warning=True) as port:
        revision = membership(port)
        profile = query(ledger, "ledger-profile", revision, {"kind": "profile"})
        comparison = query(ledger, "expenditure-comparison", revision, compare(["2025", "2024", "2026", "2027"]))
        run(port, profile, None, status=401, error="authentication_required")
        run(port, profile, reader_token, status=403, error="authorization_denied")
        run(port, profile, outsider_token, status=403, error="authorization_denied")
        run(port, dict(profile, policy_revision=revision - 1), status=409, error="policy_stale")
        run(port, dict(profile, actor=owner["actor"]), status=(400, 422))
        run(port, dict(profile, plan={"kind": "profile", "sql": "SELECT 1"}), status=(400, 422))

        draft = post(port, "metrics/propose", dict(SCOPE, id=METRIC, expected_version=None,
                                                   definition=definition(ledger)))
        run(port, comparison, status=403, error="authorization_denied")
        approved = post(port, "metrics/approve", dict(SCOPE, source=ledger, id=METRIC, version=1,
                                                      definition_sha256=draft["definition_sha256"]), reviewer_token)
        check(approved["active"] is True and approved["reviewer"] == reviewer["actor"], "independent approval")
        check(membership(port) == revision, "metric approval unexpectedly changed policy revision")

        # Reject the complete invalid plan before any child can be claimed.
        for index, periods in enumerate((["2025"], ["2025", "2025"], [str(2000 + n) for n in range(13)],
                                          ["2025", ""], ["2025", " 2024"], ["2025", "2025.0"])):
            bad = query(ledger, f"invalid-comparison-{index}", revision, compare(periods))
            run(port, bad, status=400, error="invalid_request")
        bad_type = query(ledger, "period-type", revision, compare(["2025", "FY2024"]))
        run(port, bad_type, status=409, error="metric_unverified")
        run(port, dict(comparison, investigation_id="unknown-version", plan=compare(["2025", "2024"], 99)),
            status=403, error="authorization_denied")

        # Bind cancellation before the first step starts. It must persist,
        # reject a different plan under the same ID, and never claim a job.
        cancelled = query(ledger, "cancelled-before-run", revision, compare(["2025", "2024"]))
        cancel(port, cancelled, None, status=401, error="authentication_required")
        cancel(port, cancelled, reader_token, status=403, error="authorization_denied")
        cancel(port, cancelled, outsider_token, status=403, error="authorization_denied")
        cancel(port, dict(cancelled, policy_revision=revision - 1), status=409, error="policy_stale")
        cancellation = cancel(port, cancelled)
        check(cancellation == dict(investigation_id=cancelled["investigation_id"],
                                   policy_revision=revision, state="cancelled"), "cancellation binding")
        check(cancel(port, cancelled) == cancellation, "cancellation replay changed")
        cancel(port, dict(cancelled, plan=compare(["2024", "2025"])), status=409)
        run(port, cancelled, status=409)
        run(port, dict(cancelled, plan={"kind": "profile"}), status=409)

        if live_source is not None:
            live_metric = "live-cancel-metric"
            draft = post(port, "metrics/propose", dict(SCOPE, id=live_metric, expected_version=None,
                         definition=definition(live_source)))
            post(port, "metrics/approve", dict(SCOPE, source=live_source, id=live_metric, version=1,
                 definition_sha256=draft["definition_sha256"]), reviewer_token)
            live_query = query(live_source, "cancelled-during-source-verification", revision, {"kind": "profile"})
            live_cancellation, live_child = interrupt_running(port, live_query)
            live_batch = query(live_source, "batch-cancelled-during-source-verification", revision,
                               compare(["2025", "2024"], metric_id=live_metric))
            live_batch_cancellation, live_batch_child = interrupt_running(port, live_batch)

        first = run(port, profile)
        profile_checks(port, first, profile, quality_oracle(rows, ledger, FIELDS, True))
        check(first["schema"]["result"]["exact_header"] is True, "known header lost exactness")
        check(run(port, profile) == first, "profile replay changed")

        # Results preserve explicit order, decimal precision, matched coverage,
        # and the semantic distinction between an empty period and a zero sum.
        result = run(port, comparison)
        comparison_digest = verify_comparison(port, result, comparison, approved["definition_sha256"])
        check(result["finance"][0]["result"]["sum"] == "9007199254740987.000000000001" and
              result["finance"][2]["result"]["sum"] == "0.000000000000" and
              result["finance"][3]["result"]["sum"] is None, "precision, zero or empty-coverage fixture")
        check(run(port, comparison) == result, "comparison replay changed")
        run(port, dict(comparison, plan=compare(["2025", "2024"])), status=409)
        run(port, dict(profile, plan=comparison["plan"]), status=409)

        normalized_query = query(normalized, "normalized-profile", revision, {"kind": "profile"})
        normalized_answer = run(port, normalized_query)
        bound_answer(normalized_answer, normalized_query, "needs_schema")
        schema = normalized_answer["schema"]
        child(schema, normalized_query, "schema")
        check(schema["result"]["header"] is True and schema["result"]["exact_header"] is False and
              [f["name"] for f in schema["result"]["fields"]] == ["פריט", "Quantity"] and
              normalized_answer.get("quality") is None, "normalized header silently used for quality")

        wide_query = query(wide, "wide-profile", revision, {"kind": "profile"})
        wide_answer = run(port, wide_query)
        bound_answer(wide_answer, wide_query, "needs_schema")
        child(wide_answer["schema"], wide_query, "schema")
        check([f["name"] for f in wide_answer["schema"]["result"]["fields"]] == wide_fields and
              wide_answer.get("quality") is None, "wide schema silently clipped for quality")

        headerless_query = query(headerless, "headerless-profile", revision, {"kind": "profile"})
        headerless_answer = run(port, headerless_query)
        detected = headerless_answer["schema"]["result"]
        fields = [f["name"] for f in detected["fields"]]
        check(len(fields) == 2 and detected["header"] is False and detected["exact_header"] is False,
              "headerless data misclassified")
        profile_checks(port, headerless_answer, headerless_query,
                       quality_oracle([("1", "2"), ("3", "4"), ("5", "6")], headerless, fields, False))

    with serve(binary, home, config, runtime, observer, spill_config, allow_warning=True) as port:
        check(membership(port) == revision, "policy revision changed on restart")
        check(cancel(port, cancelled) == cancellation, "restart lost cancellation")
        run(port, cancelled, status=409)
        if live_source is not None:
            check(cancel(port, live_query) == live_cancellation, "restart lost live cancellation")
            run(port, live_query, status=409)
            check(cancel(port, live_batch) == live_batch_cancellation, "restart lost live comparison cancellation")
            run(port, live_batch, status=409)
        for body, answer in ((profile, first), (comparison, result), (normalized_query, normalized_answer),
                             (wide_query, wide_answer), (headerless_query, headerless_answer)):
            check(run(port, body) == answer, "restart lost exact child receipts")

        # A child receipt must still verify whenever the composite is replayed.
        quality_receipt = home / "receipts" / (first["quality"]["receipt_sha256"] + ".json")
        original = quality_receipt.read_bytes()
        tampered = json.loads(original)
        tampered["report"]["rows"] = "0"
        quality_receipt.write_bytes(encoded(tampered))
        run(port, profile, status=409, error="source_unverified")
        quality_receipt.write_bytes(original)
        check(run(port, profile) == first, "restored child receipt could not replay")

        batch_receipt = home / "receipts" / (comparison_digest + ".json")
        original = batch_receipt.read_bytes()
        tampered = json.loads(original)
        tampered["reports"][1]["sum"] = "100.000000000000"
        batch_receipt.write_bytes(encoded(tampered))
        run(port, comparison, status=409, error="source_unverified")
        batch_receipt.write_bytes(original)
        check(run(port, comparison) == result, "restored comparison receipt could not replay")

        retired = post(port, "metrics/retire", dict(SCOPE, source=ledger, id=METRIC, version=1), reviewer_token)
        check(retired["retired"] is True and membership(port) == revision, "retirement fixture")
        run(port, comparison, status=403, error="authorization_denied")
        check(run(port, profile) == first, "metric retirement invalidated unrelated quality evidence")

        # Restore an approved metric version while retaining the retired
        # historical job. Source changes must invalidate active receipts too.
        draft = post(port, "metrics/propose", dict(SCOPE, id=METRIC, expected_version=1,
                     definition=definition(ledger)))
        approved_next = post(port, "metrics/approve", dict(SCOPE, source=ledger, id=METRIC, version=2,
                             definition_sha256=draft["definition_sha256"]), reviewer_token)
        active = query(ledger, "active-before-source-change", revision, compare(["2025", "2024"], 2))
        active_answer = run(port, active)
        verify_comparison(port, active_answer, active, approved_next["definition_sha256"])

        ledger_path.chmod(0o600)
        ledger_path.write_bytes(csv_body(rows).replace(b"400000.125", b"500000.125"))
        ledger_path.chmod(0o400)
        run(port, profile, status=409, error="source_unverified")
        run(port, dict(profile, investigation_id="changed-source"), status=409, error="source_unverified")
        run(port, active, status=409, error="source_unverified")
        run(port, dict(active, investigation_id="changed-comparison-source"), status=409, error="source_unverified")

        admin("revoke", **SCOPE, id="ledger")
        run(port, profile, status=403, error="authorization_denied")
        run(port, active, status=403, error="authorization_denied")
        cancel(port, cancelled, status=403, error="authorization_denied")
        updated = membership(port)
        check(updated > revision, "revocation did not advance policy revision")
        run(port, headerless_query, status=409, error="policy_stale")
        run(port, dict(headerless_query, policy_revision=updated), status=(403, 409))

    events = admin("audit", scope=owner, after=0, limit=1000)["events"]
    audit_text = json.dumps(events, ensure_ascii=False)
    for secret in FIELDS + [MARKER]:
        check(secret not in audit_text, "source fields or data leaked to audit")
    claims = [event["resource"] for event in events if event["kind"] == "claimed"]
    # A fresh job against changed bytes can claim before source verification
    # rejects it. That job must not produce a receipt, and all successful
    # child jobs above must have been claimed exactly once including replay.
    check(all(claims.count(job) == 1 for job in child_jobs), "replay reran a completed child job")
    check(len(claims) == len(child_jobs) + 2 + 2 * int(live_cancel),
          "unexpected worker claims for rejected or replayed investigations")
    check(not any(event["kind"] == "completed" and event["resource"] not in child_jobs for event in events),
          "failed or cancelled child published a receipt")
    if live_cancel:
        for job in (live_child, live_batch_child):
            check(claims.count(job) == 1 and
                  sum(event["kind"] == "cancelled" and event["resource"] == job for event in events) == 1,
                  "live cancellation was not durably recorded")
        print("Live profile and comparison cancellation fenced the claimed worker during verification of a 512 MiB sparse object.")
    if spill:
        ledger_file = scratch / ".souldex-enterprise-spill.sqlite"
        check(list(scratch.iterdir()) == [ledger_file], "comparison left spill scratch files")
        with sqlite3.connect(ledger_file.as_uri()+"?mode=ro&immutable=1", uri=True) as db:
            check(db.execute("SELECT count(*) FROM spill_allocations").fetchone() == (0,),
                  "comparison left spill allocations")
    print("Passed managed investigations: exact schema/quality and financial comparisons, explicit scope, independent approval, durable cancellation/replay/restart, malformed plans, tampered receipts, changed sources and revocation.")
    print(json.dumps(observer.summary()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--live-cancel", action="store_true",
                        help="also cancel a live streaming verification of a 512 MiB sparse source")
    parser.add_argument("--spill", action="store_true",
                        help="run with managed spill and verify shared resource usage and scratch cleanup")
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="managed-investigation-") as tmp:
        exercise(args.binary.resolve(strict=True), args.runtime.resolve(strict=True), Path(tmp).resolve(), args.live_cancel, args.spill)
