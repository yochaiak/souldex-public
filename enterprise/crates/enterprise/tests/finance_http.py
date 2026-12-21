"""Offline HTTP acceptance for approved, exact enterprise finance metrics.

Run with python3.14 -IBS crates/enterprise/tests/finance_http.py after building
the gateway. The signed local data runtime and isolated loopback service only
receive disposable synthetic CSV objects and locally signed test identities.
"""
import argparse
import csv
from decimal import Decimal, localcontext
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "crates/enterprise/tests"))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, command, encoded, issuer, request
from quality_http import Observe, RUNTIME, serve

TENANT = "finance-alpha"
OTHER_TENANT = "finance-beta"
OTHER_WORKSPACE = "another-workspace"
METRIC = "finance-metric-fixture"
PERIOD = "2025"
FIELDS = ["Ledger entry ID", "Net expenditure", "Currency", "Fiscal year", "Private annotation"]
MARKERS = ["private-finance-row-fixture", "private-duplicate-row-fixture", "private-null-row-fixture"]
DECIMAL = {"kind": "decimal", "precision": 38, "scale": 12}
TEXT = {"kind": "text"}


def csv_body(rows):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(FIELDS)
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8")


def definition(source, *, currency="ILS", scale="major", name="Private finance metric name"):
    types = [TEXT, DECIMAL, TEXT, DECIMAL, TEXT]
    return dict(
        name=name, source=source,
        schema=[dict(name=label, column_type=kind) for label, kind in zip(FIELDS, types)],
        amount_column=FIELDS[1],
        currency=dict(code=currency, scale=scale, column=FIELDS[2]),
        period=dict(column=FIELDS[3], grain="fiscal_year", value_type=DECIMAL),
        record_key=FIELDS[0],
    )


def oracle(rows, source, period, currency, scale):
    # Independent Python decimal arithmetic and filtering, with no runtime
    # parser, DuckDB or gateway result contributing any part of the answer.
    check(len({row[0] for row in rows}) == len(rows), "oracle source grain")
    selected = [row[1] for row in rows if row[2] == currency and row[3] == period]
    check(all(selected), "oracle amount presence")
    with localcontext() as context:
        context.prec = 80
        total = sum(map(Decimal, selected), Decimal(0))
        amount = format(total, ".12f") if selected else None
    return dict(
        version=source["version"], period=period, currency=currency, scale=scale,
        total=str(len(rows)), distinct_keys=str(len(rows)), matched=str(len(selected)),
        excluded=str(len(rows)-len(selected)), present=str(len(selected)), missing="0", sum=amount,
    )


def exercise(binary, runtime, directory):
    config, sign = issuer(directory)
    service = directory / "service"
    observer = Observe()
    ban = [marker.encode() for marker in MARKERS] + [str(service).encode()]
    runtime_hashes = set()
    timings = {}

    def admin(operation, **fields):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in ban), "sensitive admin output")
        result = json.loads(raw)
        check(operation in ("account", "audit", "policy_audit") or result == {"ok": True}, operation)
        return result

    def person(tenant, workspace, subject, roles):
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=workspace, actor=actor)
        for role in roles:
            admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        ban.append(token.encode())
        return scope, token

    owner, owner_token = person(TENANT, WORKSPACE, "owner", ["member", "metric_reviewer"])
    reviewer, reviewer_token = person(TENANT, WORKSPACE, "reviewer", ["metric_reviewer"])
    reader, reader_token = person(TENANT, WORKSPACE, "reader", ["member"])
    beta, beta_token = person(OTHER_TENANT, WORKSPACE, "beta", ["member", "metric_reviewer"])
    other, other_token = person(TENANT, OTHER_WORKSPACE, "other", ["member", "metric_reviewer"])

    def object_source(identifier, rows):
        body = csv_body(rows)
        version = hashlib.sha256(body).hexdigest()
        path = service / "objects" / version
        path.write_bytes(body)
        return dict(id=identifier, version=version, acl_revision=1), path

    main_rows = [
        ("entry-1", "9007199254740993.123456789012", "ILS", "2025", MARKERS[0]),
        ("entry-2", "-7.123456789013", "ILS", "2025", MARKERS[0]),
        ("entry-3", "1.000000000002", "ILS", "2025", MARKERS[0]),
        ("entry-4", "400000.125", "USD", "2025", MARKERS[0]),
        ("entry-5", "9999999.75", "ILS", "2024", MARKERS[0]),
        ("entry-6", "3.875", "USD", "2025", MARKERS[0]),
    ]
    main_source, _ = object_source("facts-main", main_rows)
    # Cross the ordinary streaming/chunk boundary, and place an invalid
    # record at the end. The duplicate is outside both selected filters.
    large_rows = [
        (f"entry-{n}", "1.125", "ILS", PERIOD, MARKERS[1])
        for n in range(8193)
    ]
    duplicate_source, _ = object_source(
        "facts-duplicate", large_rows + [("entry-0", "1", "USD", "2024", MARKERS[1])]
    )
    missing_rows = [(f"entry-{n}", "1.125", "ILS", PERIOD, MARKERS[2]) for n in range(8193)]
    missing_source, _ = object_source(
        "facts-missing", missing_rows + [("entry-final-null", "", "ILS", PERIOD, MARKERS[2])]
    )

    def authorize_source(scope, source, *, analyze):
        admin("source", tenant=scope["tenant"], workspace=scope["workspace"], source=source,
              valid_until=int(time.time())+600)
        admin("grant", scope=scope, source=source, read=True, analyze=analyze, export=False)

    for source in (main_source, duplicate_source, missing_source):
        authorize_source(owner, source, analyze=True)
        authorize_source(reviewer, source, analyze=False)
        authorize_source(reader, source, analyze=True)
    # Identical source identity is deliberately present in a different
    # tenant and workspace. Their authorization should reveal no main metric.
    authorize_source(beta, main_source, analyze=True)
    authorize_source(other, main_source, analyze=True)

    def post(route, body, token, *, status=200, code=None):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=48)
        try:
            client.request("POST", "/v1/metrics/"+route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer "+token})
            reply = client.getresponse()
            raw = reply.read(64*1024+1)
            check(len(raw) <= 64*1024 and all(marker not in raw for marker in ban),
                  "sensitive or unbounded finance response")
            check(reply.status == status,
                  f"{route} expected {status}, got {reply.status}: {raw[:160]!r}")
            result = json.loads(raw)
            if status != 200:
                check(set(result) == {"error"} and re.fullmatch("[a-z_]{1,64}", result["error"]),
                      "unsafe error")
                if status == 403:
                    check(result["error"] == "authorization_denied", "unexpected authorization error")
                if code is not None:
                    check(result["error"] == code, f"{route} unexpected error {result['error']}")
            return result
        finally:
            client.close()

    def scope_fields(source, *, tenant=TENANT, workspace=WORKSPACE):
        return dict(tenant=tenant, workspace=workspace, source=source)

    def list_metrics(source, token=owner_token, *, tenant=TENANT, workspace=WORKSPACE, status=200):
        return post("list", dict(scope_fields(source, tenant=tenant, workspace=workspace), limit=20),
                    token, status=status)

    def inbox(source, token=reviewer_token, *, route="review-pending", after=None,
              limit=20, tenant=TENANT, workspace=WORKSPACE, status=200):
        return post(route, dict(scope_fields(source, tenant=tenant, workspace=workspace),
                                after=after, limit=limit), token, status=status)

    def draft_summary(draft):
        return dict(id=draft["id"], version=draft["version"], name=draft["definition"]["name"],
                    owner=draft["owner"], definition_sha256=draft["definition_sha256"],
                    proposed_ms=draft["proposed_ms"])

    def lookup_metric(source, metric_id=METRIC, version=1, *, tenant=TENANT, workspace=WORKSPACE):
        return dict(scope_fields(source, tenant=tenant, workspace=workspace), id=metric_id, version=version)

    def propose(declaration, metric_id=METRIC, expected_version=None):
        body = dict(tenant=TENANT, workspace=WORKSPACE, id=metric_id,
                    expected_version=expected_version, definition=declaration)
        draft = post("propose", body, owner_token)
        check(draft["id"] == metric_id and draft["version"] == (expected_version or 0)+1
              and draft["definition"] == declaration and draft["owner"] == owner["actor"]
              and draft["reviewer"] is None and draft["approved_ms"] is None and not draft["active"]
              and re.fullmatch("[a-f0-9]{64}", draft["definition_sha256"]), "definition mismatch")
        return draft, body

    def approval_request(draft):
        return dict(lookup_metric(draft["definition"]["source"], draft["id"], draft["version"]),
                    definition_sha256=draft["definition_sha256"])

    def approve(draft):
        lookup = lookup_metric(draft["definition"]["source"], draft["id"], draft["version"])
        reviewed = post("review", lookup, reviewer_token)
        check(reviewed == draft, "reviewed declaration differs from proposal")
        approved = post("approve", approval_request(draft), reviewer_token)
        check(approved["id"] == draft["id"] and approved["version"] == draft["version"]
              and approved["definition"] == draft["definition"]
              and approved["definition_sha256"] == draft["definition_sha256"]
              and approved["owner"] == owner["actor"] and approved["reviewer"] == reviewer["actor"]
              and approved["active"] is True and type(approved["approved_ms"]) is int,
              "approved definition mismatch")
        return approved

    def run_lookup(source, job_id, *, metric_id=METRIC, metric_version=1, period=PERIOD):
        return dict(scope_fields(source), metric_id=metric_id, metric_version=metric_version,
                    period=period, job_id=job_id)

    def submit(lookup, token=owner_token, *, status=200, code=None, key=None):
        return post("run", dict(lookup, idempotency_key=key or lookup["job_id"]), token,
                    status=status, code=code)

    def completed(lookup, metric, expected):
        start = time.monotonic()
        view = submit(lookup)
        timings[lookup["job_id"]] = round((time.monotonic()-start)*1000, 1)
        check(view["kind"] == "finance_job" and view["job_id"] == lookup["job_id"]
              and view["state"] == "completed" and view["retryable"] is False
              and view["metric_id"] == lookup["metric_id"]
              and view["metric_version"] == metric["version"]
              and view["definition_sha256"] == metric["definition_sha256"]
              and type(view["policy_revision"]) is int and view["policy_revision"] > 0,
              "typed completed finance job")
        check(view["result"] == expected, "independent exact finance result mismatch")
        sha = view["receipt_sha256"]
        check(re.fullmatch("[a-f0-9]{64}", sha), "receipt digest")
        receipt = service / "receipts" / (sha+".json")
        check(receipt.is_file() and not receipt.is_symlink() and not receipt.stat().st_mode & 0o077,
              "private receipt object")
        raw = receipt.read_bytes()
        check(hashlib.sha256(raw).hexdigest() == sha, "receipt digest mismatch")
        stored = json.loads(raw)
        check(set(stored) == {"runtime_sha256", "object", "metric_id", "metric_version",
                             "definition_sha256", "report"}, "unknown receipt fields")
        check(stored["report"] == expected and stored["metric_id"] == metric["id"]
              and stored["metric_version"] == metric["version"]
              and stored["definition_sha256"] == metric["definition_sha256"]
              and re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "receipt binding")
        runtime_hashes.add(stored["runtime_sha256"])
        source_meta = (service / "objects" / lookup["source"]["version"]).stat()
        mtime, mns = divmod(source_meta.st_mtime_ns, 10**9)
        ctime, cns = divmod(source_meta.st_ctime_ns, 10**9)
        check(stored["object"] == dict(dev=source_meta.st_dev, ino=source_meta.st_ino,
                                    bytes=source_meta.st_size, mtime=mtime, mtime_ns=mns,
                                    ctime=ctime, ctime_ns=cns), "receipt source identity")
        check(post("status", lookup, owner_token) == view, "typed status mismatch")
        generic = request(port, "status", dict(scope_fields(lookup["source"]), job_id=lookup["job_id"]),
                          owner_token)
        check(generic["state"] == "completed" and generic.get("result") is None
              and generic["verified_sha256"] is None, "generic endpoint disclosed finance evidence")
        return view, receipt

    def failed_metric(source, name, error, declaration=None):
        draft, _ = propose(declaration or definition(source), metric_id=name)
        approved = approve(draft)
        lookup = run_lookup(source, "failed-"+name, metric_id=name)
        submit(lookup, status=409, code=error)
        view = post("status", lookup, owner_token)
        check(view["kind"] == "finance_job" and view["state"] == "failed"
              and view["result"] is None and view["receipt_sha256"] is None
              and view["definition_sha256"] == approved["definition_sha256"], "failed metric published a receipt")

    with serve(binary, service, config, runtime, observer) as port:
        declaration = definition(main_source)
        draft, proposal = propose(declaration)
        check(list_metrics(main_source, reader_token) == [], "draft visible to unrelated member")
        page = dict(items=[draft_summary(draft)], next_after=None)
        check(inbox(main_source) == page, "reviewer cannot discover pending metric")
        check(inbox(main_source, owner_token, route="my-pending") == page, "owner cannot discover pending metric")
        check(inbox(main_source, owner_token) == {"items":[], "next_after":None}, "self-review inbox leaked draft")
        check(inbox(main_source, reader_token, route="my-pending") == {"items":[], "next_after":None}, "peer draft leaked")
        check(inbox(duplicate_source) == {"items":[], "next_after":None}, "other source draft leaked")
        check(inbox(main_source, beta_token, tenant=OTHER_TENANT) == {"items":[], "next_after":None}, "tenant inbox leaked")
        check(inbox(main_source, other_token, workspace=OTHER_WORKSPACE) == {"items":[], "next_after":None}, "workspace inbox leaked")
        check(inbox(main_source, after=METRIC) == {"items":[], "next_after":None}, "cursor did not narrow inbox")
        inbox(main_source, reader_token, status=403)
        inbox(main_source, after="bad cursor", status=400)
        lookup = lookup_metric(main_source)
        check(post("my-draft", lookup, owner_token) == draft, "owner draft lookup mismatch")
        post("my-draft", lookup, reader_token, status=403)
        preapproval = run_lookup(main_source, "before-approval")
        submit(preapproval, status=403)
        post("review", lookup, owner_token, status=403)
        post("approve", approval_request(draft), owner_token, status=403)
        post("approve", approval_request(draft), reader_token, status=403)
        post("approve", dict(approval_request(draft), definition_sha256="0"*64),
             reviewer_token, status=409, code="job_conflict")
        post("approve", dict(approval_request(draft), definition_sha256="bad"),
             reviewer_token, status=400, code="invalid_request")
        post("propose", proposal, owner_token, status=409, code="job_conflict")
        post("review", lookup_metric(duplicate_source), reviewer_token, status=403)
        post("review", lookup, beta_token, status=403)
        post("review", lookup_metric(main_source, tenant=OTHER_TENANT), beta_token, status=403)
        post("review", lookup_metric(main_source, workspace=OTHER_WORKSPACE), other_token, status=403)
        check(list_metrics(main_source, beta_token, tenant=OTHER_TENANT) == [], "tenant metadata leaked")
        check(list_metrics(main_source, other_token, workspace=OTHER_WORKSPACE) == [], "workspace metadata leaked")
        active = approve(draft)
        check(inbox(main_source) == {"items":[], "next_after":None}, "approved metric retained pending review")
        check(inbox(main_source, owner_token, route="my-pending") == {"items":[], "next_after":None}, "approved metric retained owner draft")
        post("approve", approval_request(draft), reviewer_token, status=409, code="job_conflict")
        check(list_metrics(main_source, reader_token) == [active], "approved catalog not shared")
        check(list_metrics(duplicate_source) == [], "other source catalog leaked")
        post("review", lookup, reviewer_token, status=403)

        current = run_lookup(main_source, "actual-spend")
        expected = oracle(main_rows, main_source, PERIOD, "ILS", "major")
        check(expected["sum"] == "9007199254740987.000000000001", "independent fixture arithmetic")
        view, receipt = completed(current, active, expected)
        post("status", current, reader_token, status=403)
        post("status", dict(current, tenant=OTHER_TENANT), beta_token, status=403)
        post("status", dict(current, workspace=OTHER_WORKSPACE), other_token, status=403)
        post("status", dict(current, source=duplicate_source), owner_token, status=403)
        post("status", dict(current, period="2024"), owner_token, status=403)
        submit(dict(current, period="2024"), status=409, code="job_conflict")
        empty = run_lookup(main_source, "empty-period", period="2099")
        empty_view, _ = completed(empty, active, oracle(main_rows, main_source, "2099", "ILS", "major"))
        check(empty_view["result"]["sum"] is None, "empty period converted to zero")

        failed_metric(duplicate_source, "late-duplicate", "metric_unverified")
        failed_metric(missing_source, "late-null-amount", "metric_unverified")
        reversed_schema = dict(declaration, schema=declaration["schema"][::-1])
        failed_metric(main_source, "wrong-ordered-schema", "schema_mismatch", reversed_schema)

        # Preparing a new version is not approval, and must not retire the
        # existing active definition. The review and old result survive restart.
        next_definition = definition(main_source, currency="USD", scale="thousands",
                                     name="Revised private finance metric")
        pending, pending_proposal = propose(next_definition, expected_version=1)
        pending_page = dict(items=[draft_summary(pending)], next_after=None)
        check(inbox(main_source) == pending_page, "newest pending metric undiscoverable")
        check(pending["definition_sha256"] != active["definition_sha256"], "semantic change not digest-bound")
        check([m for m in list_metrics(main_source) if m["id"] == METRIC] == [active],
              "pending proposal changed active catalog")
        post("propose", pending_proposal, owner_token, status=409, code="job_conflict")
        check(post("status", current, owner_token) == view, "pending proposal invalidated active result")
        submit(run_lookup(main_source, "pending-version", metric_version=2), status=403)

    with serve(binary, service, config, runtime, observer) as port:
        check(post("status", current, owner_token) == view, "finance receipt lost after restart")
        check(submit(current) == view, "idempotent approved replay mismatch")
        check(post("review", lookup_metric(main_source, version=2), reviewer_token) == pending,
              "draft lost after restart")
        check(inbox(main_source) == pending_page, "review inbox lost after restart")
        check(post("my-draft", lookup_metric(main_source, version=2), owner_token) == pending,
              "owner draft lost after restart")
        raw = receipt.read_bytes()
        corrupt = json.loads(raw)
        corrupt["report"]["sum"] = "0.000000000000"
        receipt.write_bytes(encoded(corrupt))
        post("status", current, owner_token, status=409, code="source_unverified")
        submit(current, status=409, code="source_unverified")
        receipt.write_bytes(raw)
        check(post("status", current, owner_token) == view, "restored receipt failed")

        next_active = approve(pending)
        post("status", current, owner_token, status=403)
        submit(current, status=403)
        next_run = run_lookup(main_source, "new-approved-version", metric_version=2)
        next_expected = oracle(main_rows, main_source, PERIOD, "USD", "thousands")
        next_view, _ = completed(next_run, next_active, next_expected)
        check(next_view["result"]["sum"] == "400004.000000000000",
              "declared currency/scale unexpectedly converted the amount")
        retired = post("retire", lookup_metric(main_source, version=2), reviewer_token)
        check(retired == {"id": METRIC, "version": 2, "retired": True}, "metric not retired")
        post("status", next_run, owner_token, status=403)
        submit(next_run, status=403)
        check(all(m["id"] != METRIC for m in list_metrics(main_source)), "retired metric remains active")

        third, _ = propose(declaration, expected_version=2)
        third_active = approve(third)
        role_run = run_lookup(main_source, "role-revocation", metric_version=3)
        completed(role_run, third_active, expected)
        admin("role", scope=owner, role="member", enabled=False)
        post("status", role_run, owner_token, status=403)
        submit(role_run, status=403)
        list_metrics(main_source, status=403)
        inbox(main_source, owner_token, route="my-pending", status=403)
        admin("role", scope=owner, role="member", enabled=True)
        # A new policy epoch does not rebind a completed earlier job.
        post("status", role_run, owner_token, status=403)
        source_run = run_lookup(main_source, "source-revocation", metric_version=3)
        completed(source_run, third_active, expected)
        admin("revoke", tenant=TENANT, workspace=WORKSPACE, id=main_source["id"])
        post("status", source_run, owner_token, status=403)
        submit(source_run, status=403)
        list_metrics(main_source, status=403)
        post("retire", lookup_metric(main_source, version=3), reviewer_token, status=403)
        inbox(main_source, status=403)
        check(list_metrics(main_source, beta_token, tenant=OTHER_TENANT) == [], "other tenant disturbed")

    # Inspect the durable audit chains through the trusted admin interface.
    # No raw declaration, field, row marker or token belongs in them.
    owner_audit = admin("audit", scope=owner, after=0, limit=1000)
    reviewer_audit = admin("audit", scope=reviewer, after=0, limit=1000)
    policy = admin("policy_audit", tenant=TENANT, after=0, limit=1000)
    logs = json.dumps([owner_audit, reviewer_audit, policy], ensure_ascii=False)
    for secret in FIELDS + MARKERS + [declaration["name"], next_definition["name"]]:
        check(secret not in logs, "raw finance content entered audit")
    for scope, audit in [(owner, owner_audit), (reviewer, reviewer_audit)]:
        events = audit["events"]
        check(all(event["scope"] == scope for event in events), "audit scope mismatch")
        check(len(events) == audit["head"]["count"] and events[-1]["hash"] == audit["head"]["hash"],
              "audit chain mismatch")
    owner_events = owner_audit["events"]
    check(sum(event["kind"] == "claimed" for event in owner_events if event["resource"] == current["job_id"]) == 1,
          "idempotent replay started another worker")
    check(not any(event["kind"] == "completed" and event["resource"].startswith("failed-")
                  for event in owner_events), "failed metric obtained a completion receipt")
    check(any(event["operation"] == "metric_proposed" for event in owner_events)
          and any(event["operation"] == "metric_approved" for event in reviewer_audit["events"])
          and any(event["operation"] == "metric_retired" for event in reviewer_audit["events"]),
          "governance mutation audit missing")
    check(len(runtime_hashes) == 1, "runtime changed between requests")
    summary = observer.summary()
    if summary["sampled_rss_bytes"] is not None:
        check(summary["sampled_rss_bytes"] <= 768*1024**2, "observed child exceeded RSS watchdog")
    print(json.dumps(dict(exact_ils=expected["sum"], exact_usd=next_expected["sum"],
                          http_submit_ms=timings, rejected=["late-duplicate", "late-null", "wrong-schema"],
                          **summary)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--runtime", type=Path, default=RUNTIME)
    args = parser.parse_args()
    os.umask(0o077)
    runtime_path = args.runtime.resolve(strict=True)
    command("/usr/bin/codesign", "--verify", "--strict", runtime_path.parents[2])
    with tempfile.TemporaryDirectory(prefix="finance-http-") as temporary:
        exercise(args.binary.resolve(strict=True), runtime_path, Path(temporary).resolve())
