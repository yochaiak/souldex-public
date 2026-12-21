"""One isolated synthetic ministry: budget revisions, purchases, receipts,
exact finance, restricted access, reviewed export, recovery and revocation.

Use a signed Desktop-managed worker or an independently pinned standalone
worker. The fixture uses a disposable offline identity and synthetic sources.
The Decimal and byte-witness oracles are independent of the gateway worker.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import http.client
import io
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from document_search_http import verify_report
from finance_http import csv_body, definition, oracle
from gateway_http import ISSUER, check, command, encoded, issuer
from quality_http import Observe, serve
from record_reconciliation_http import record_oracle

SCOPE = dict(tenant="synthetic-finance-ministry", workspace="budget-review")
PERIOD = "2026"
MARKER = "synthetic-private-row"


def digest(body):
    return hashlib.sha256(body).hexdigest()


def ledger(entries):
    return [(key, amount, "ILS", PERIOD, MARKER) for key, amount in entries]


def exercise(binary, runtime, directory, standalone_digest=None):
    config, sign = issuer(directory)
    service = directory / "service"
    observer = Observe()
    private = [str(directory).encode(), MARKER.encode()]

    def admin(operation, **fields):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in private), "private admin output")
        return json.loads(raw)

    def person(subject, roles):
        actor = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        for role in roles:
            admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        private.append(token.encode())
        return scope, token

    officer, officer_token = person("budget-officer", ["member", "approver"])
    reviewer, reviewer_token = person("independent-controller", ["metric_reviewer", "approver"])
    restricted, restricted_token = person("invoice-reader", ["member"])
    source_bytes = {}

    def register(name, body):
        version = digest(body)
        path = service / "objects" / version
        if not path.exists():
            path.write_bytes(body)
        path.chmod(0o400)
        source_bytes[name] = len(body)
        source = dict(id=name, version=version, acl_revision=1)
        admin("source", **SCOPE, source=source, valid_until=int(time.time()) + 600)
        admin("grant", scope=officer, source=source, read=True, analyze=True, export=True)
        admin("grant", scope=reviewer, source=source, read=True, analyze=False, export=False)
        return source

    rows = {
        "budget-original": ledger([("health", "100.000000000001"), ("schools", "200")]),
        "budget-revision": ledger([("health", "130.000000000001"), ("schools", "190")]),
        "procurement": ledger([("p-101", "80"), ("p-102", "20"), ("p-103", "40")]),
        "invoices": ledger([("p-101", "80"), ("p-102", "19.000000000001"), ("p-104", "13")]),
        "payments": ledger([("p-101", "80"), ("p-102", "18.999999999999"), ("p-105", "7")]),
    }
    sources = {name: register(name, csv_body(data)) for name, data in rows.items()}
    notes = {
        "appropriation-note": "# תיק תקציב\nCeiling ILS 320 after revision.\n".encode(),
        "controller-note": "Ceiling ILS 300 pending signed review.\n# בקרה\n".encode(),
    }
    documents = {name: register(name, body) for name, body in notes.items()}
    admin("grant", scope=restricted, source=sources["invoices"], read=True, analyze=True, export=False)
    admin("grant", scope=restricted, source=sources["payments"], read=True, analyze=False, export=False)

    # A bounded synthetic document provides a real, observable live job for
    # cross-source revocation. No large physical allocations or model needed.
    chunk = b"Ceiling pending reconciliation\n" * 4096
    parts = 384  # 1,572,864 lines; 48,758,784 bytes.
    sha = hashlib.sha256()
    for _ in range(parts):
        sha.update(chunk)
    slow = dict(id="controller-evidence-register", version=sha.hexdigest(), acl_revision=1)
    with (service / "objects" / slow["version"]).open("xb") as stream:
        for _ in range(parts):
            stream.write(chunk)
    (service / "objects" / slow["version"]).chmod(0o400)
    source_bytes[slow["id"]] = len(chunk) * parts
    admin("source", **SCOPE, source=slow, valid_until=int(time.time()) + 600)
    admin("grant", scope=officer, source=slow, read=True, analyze=True, export=False)

    def post(port, route, body, token=officer_token, statuses=(200,)):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            client.request("POST", "/v1/" + route, encoded(body), {
                "Content-Type": "application/json", "Authorization": "Bearer " + token,
            })
            reply = client.getresponse()
            raw = reply.read(512 * 1024 + 1)
            check(reply.status in statuses and len(raw) <= 512 * 1024 and all(x not in raw for x in private),
                  f"{route} unexpected response {reply.status}")
            result = json.loads(raw)
            if reply.status != 200:
                check(set(result) == {"error"}, "failed request disclosed result")
            return result
        finally:
            client.close()

    def approved_metric(port, name):
        source = sources[name]
        decl = definition(source, name=name)
        draft = post(port, "metrics/propose", dict(SCOPE, id=name, expected_version=None, definition=decl))
        decision = dict(SCOPE, source=source, id=name, version=draft["version"], definition_sha256=draft["definition_sha256"])
        approval = post(port, "metrics/approve", decision, reviewer_token)
        check(approval["active"] and approval["definition"] == decl, "exact authorized metric")
        return dict(source=source, metric_id=name, metric_version=approval["version"], definition_sha256=approval["definition_sha256"])

    def audit():
        return admin("audit", scope=officer, after=0, limit=1000)["events"]

    def claims():
        return [event["resource"] for event in audit() if event["kind"] == "claimed"]

    def policy_revision(port):
        return post(port, "session/workspaces", {"limit": 20})["memberships"][0]["policy_revision"]

    def receipt(view):
        sha = view["receipt_sha256"]
        check(re.fullmatch("[a-f0-9]{64}", sha), "receipt identity")
        body = (service / "receipts" / (sha + ".json")).read_bytes()
        check(digest(body) == sha and all(marker not in body for marker in private), "receipt integrity and privacy")
        return body

    sums = {}
    reconciliations = {}
    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        metrics = {name: approved_metric(port, name) for name in sources}
        # Current approved exact sums across the ministry ledger domains, not
        # an answer inferred from the two document descriptions.
        for name, metric in metrics.items():
            lookup = dict(SCOPE, source=metric["source"], metric_id=name, metric_version=metric["metric_version"],
                          job_id="calculate-" + name, period=PERIOD)
            view = post(port, "metrics/run", dict(lookup, idempotency_key=lookup["job_id"]))
            expected = oracle(rows[name], metric["source"], PERIOD, "ILS", "major")
            check(view["state"] == "completed" and view["result"] == expected, "independent sum " + name)
            receipt(view)
            sums[name] = expected["sum"]
            if name == "payments":
                release_lookup, release_view = lookup, view
        revision = policy_revision(port)
        plans = {}
        for first, second in (("budget-original", "budget-revision"), ("procurement", "invoices"), ("invoices", "payments")):
            label = first + "-to-" + second
            plan = dict(SCOPE, reconciliation_id=label, policy_revision=revision, period=PERIOD,
                        baseline=metrics[first], comparison=metrics[second])
            if first == "invoices":
                before = claims()
                post(port, "record-reconciliations/run", plan, restricted_token, (403,))
                check(claims() == before, "partial source permission admitted work")
            view = post(port, "record-reconciliations/run", plan)
            expected, delta = record_oracle(rows[first], rows[second], sources[first], sources[second], PERIOD)
            check(view["state"] == "completed" and view["result"] == expected and view["difference"] == delta,
                  "independent record reconciliation " + label)
            evidence = receipt(view)
            plans[label] = (plan, view, evidence)
            reconciliations[label] = dict(difference=delta, matched=expected["matched_keys"],
                unequal=expected["mismatched_amount_keys"], first_only=expected["baseline_only_keys"], second_only=expected["comparison_only_keys"])
        query = dict(SCOPE, policy_revision=revision, search_id="compare-budget-claims", query="Ceiling", limit=8,
                     documents=[dict(source=source, format="markdown") for source in documents.values()])
        conflicts = post(port, "document-search/run", query)
        check(conflicts["state"] == "completed", "document investigation")
        verify_report(conflicts["result"], query, list(notes.values()))
        quotes = [p["quote"] for p in conflicts["result"]["passages"]]
        check(len(quotes) == 2 and "320" in quotes[0] and "300" in quotes[1], "contradictory literal source evidence")
        search_bytes = receipt(conflicts)
        request = post(port, "approvals/request-finance", dict(lookup=release_lookup, approval_key="f" * 32, ttl_seconds=120))
        approval = request["approval"]
        lookup = dict(SCOPE, source=sources["payments"], approval_id=approval["id"])
        decision = dict(lookup, action_sha256=approval["action_sha256"])
        reviewed = post(port, "approvals/review-finance", lookup, reviewer_token)
        check(digest(reviewed["artifact_json"].encode()) == approval["operation"]["artifact_sha256"], "exact reviewed artifact")
        artifact = json.loads(reviewed["artifact_json"])
        by_name = {file["filename"]: file for file in artifact["files"]}
        check(set(by_name) == {"finance-report.csv", "finance-evidence.json"}, "editable report deliverables")
        for filename, file in by_name.items():
            check(digest(file["content"].encode()) == file["sha256"], "report content digest " + filename)
        evidence = json.loads(by_name["finance-evidence.json"]["content"])
        check(evidence["report"] == release_view["result"] and evidence["finance_receipt_sha256"] == release_view["receipt_sha256"], "review binds actual verified receipt")
        table = dict(list(csv.reader(io.StringIO(by_name["finance-report.csv"]["content"], newline="")))[1:])
        check(table["sum"] == "decimal:" + sums["payments"], "editable export exact amount")
        approved = post(port, "approvals/approve-finance", decision, reviewer_token)
        check(approved["decision"]["approver"] == reviewer["actor"], "independent release review")
        before_restart = claims()

    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        check(post(port, "approvals/status-finance", lookup) == approved, "durable approval across restart")
        for plan, expected, saved in plans.values():
            restored = post(port, "record-reconciliations/status", plan)
            check(restored == expected and receipt(restored) == saved, "exact reconciliation recovery")
        recovered = post(port, "document-search/status", query)
        check(recovered == conflicts and receipt(recovered) == search_bytes, "exact document recovery")
        check(claims() == before_restart, "recovery unexpectedly claimed new computation")
        released = post(port, "approvals/release-finance", lookup)
        check(released["artifact_json"] == reviewed["artifact_json"] and released["consumption"]["action_sha256"] == approval["action_sha256"],
              "release exact authorized bytes")
        post(port, "approvals/release-finance", lookup, statuses=(409,))
        audited_release = [event for event in audit()
                           if event["kind"] == "approval_consumed" and event["resource"] == approval["id"]]
        check(len(audited_release) == 1, "exactly one audited release")

    recovery_request = dict(lookup=lookup, expected_artifact_sha256=approval["operation"]["artifact_sha256"],
                            expected_consumption_receipt_sha256=released["consumption"]["receipt_sha256"])
    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        status = post(port, "approvals/status-finance", lookup)
        check(status["consumption"] == released["consumption"] and "artifact_json" not in status,
              "consumed status exposes only approval and receipt metadata")
        post(port, "approvals/recover-finance", recovery_request, restricted_token, (403,))
        post(port, "approvals/recover-finance", dict(recovery_request, expected_consumption_receipt_sha256="0" * 64),
             statuses=(409,))
        check(post(port, "approvals/recover-finance", recovery_request) == released,
              "exact released bytes and consumption proof after restart")
        check(claims() == before_restart and
              [event for event in audit() if event["kind"] == "approval_consumed" and event["resource"] == approval["id"]]
              == audited_release, "recovery created neither computation nor a second release")

    # A cold physical copy preserves the audit and permissions, but the old
    # source receipt was bound to the original inode and timestamps. Require
    # an exact new authorized computation on the copied source. The old
    # receipt cannot silently inherit the new physical identity.
    restored_service = directory / "cold-restored-service"
    shutil.copytree(service, restored_service)
    service = restored_service
    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        check(any(event["kind"] == "approval_consumed" and event["resource"] == approval["id"] for event in audit()), "audit survives cold copy")
        denied = post(port, "metrics/status", release_lookup, statuses=(409,))
        check(denied["error"] == "source_unverified", "copied source was incorrectly rebound to old receipt")
        post(port, "approvals/recover-finance", recovery_request, statuses=(409,))
        fresh_lookup = dict(release_lookup, job_id="payment-check-after-physical-restore")
        fresh = post(port, "metrics/run", dict(fresh_lookup, idempotency_key=fresh_lookup["job_id"]))
        check(fresh["state"] == "completed" and fresh["result"] == release_view["result"] and
              fresh["receipt_sha256"] != release_view["receipt_sha256"], "fresh exact authorized receipt after cold copy")
        receipt(fresh)
        check(post(port, "metrics/status", release_lookup, statuses=(409,))["error"] == "source_unverified",
              "new receipt must not authorize old receipt")

        live = dict(query, search_id="live-cross-source-revoke", documents=[dict(source=slow, format="text"), query["documents"][1]])
        current = admin("source_acl_status", **SCOPE, source_id=documents["controller-note"]["id"])
        now = int(time.time())
        snapshot = dict(expected_source=current["source"], expected_policy_revision=current["policy_revision"],
                        observed_at=now, valid_until=now + 300, complete=True, grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(post, port, "document-search/run", live, officer_token, (403, 409, 503))
            deadline = time.monotonic() + 5
            while True:
                check(not future.done() and time.monotonic() < deadline, "live job not observed")
                state = post(port, "document-search/status", live)
                if state["state"] == "running":
                    job = state["job_id"]
                    break
                time.sleep(.005)
            admin("source_acl_snapshot", **SCOPE, snapshot=snapshot)
            future.result(timeout=15)
        post(port, "document-search/status", live, statuses=(403,))
        post(port, "document-search/status", query, statuses=(403,))
        check(not any(event["kind"] == "completed" and event["resource"] == job for event in audit()),
              "revocation fenced result publication")
    return dict(synthetic=True, ledger_rows=sum(map(len, rows.values())), registered_sources=len(source_bytes),
                source_bytes=sum(source_bytes.values()), revocation_document_lines=parts * 4096,
                sums=sums, reconciliations=reconciliations, contradictory_passages=len(quotes),
                denied_before_claim=True, release_verified=True, restart_receipts_verified=True,
                consumed_release_recovery_verified=True,
                cold_copy_fresh_receipt_verified=True,
                live_cross_source_revocation_verified=True, observed=observer.summary())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True,
                        help="signed Desktop DataRuntime, or canonical standalone root with --standalone-digest")
    parser.add_argument("--standalone-digest", metavar="SHA256",
                        help="independently approved SHA-256 of the standalone runtime manifest")
    args = parser.parse_args()
    runtime = args.runtime
    if args.standalone_digest is None:
        runtime = runtime.resolve()
    elif not re.fullmatch("[a-f0-9]{64}", args.standalone_digest) or not runtime.is_absolute():
        parser.error("standalone mode requires an absolute runtime path and a trusted lowercase SHA-256")
    with tempfile.TemporaryDirectory(prefix="souldex-synthetic-ministry-") as temporary:
        result = exercise(args.binary.resolve(), runtime, Path(temporary).resolve(),
                          standalone_digest=args.standalone_digest)
        print(json.dumps(result, sort_keys=True))
