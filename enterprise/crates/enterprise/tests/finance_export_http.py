"""Independent finance export byte oracle, approval fencing and migration."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import http.client
import io
import json
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import FIELDS, csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import Observe, RUNTIME, serve

SCOPE = dict(tenant="finance-export-fixture", workspace=WORKSPACE)
MARKER = "private-finance-export-row-fixture"
NAME = '=SUM(1,2) + "תקציב"'


def digest(content):
    return hashlib.sha256(content).hexdigest()


def exercise(binary, runtime, directory, previous_binary=None, standalone_digest=None, recovery=False, evidence_out=None):
    config, sign = issuer(directory)
    service = directory / "service"
    observer = Observe()
    secrets = [str(service).encode(), MARKER.encode()]

    def admin(operation, **values):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **values)))
        check(all(marker not in raw for marker in secrets), "private admin output")
        return json.loads(raw)

    def account(subject, roles):
        actor = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        for role in roles:
            admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        secrets.append(token.encode())
        return scope, token

    owner, owner_token = account("finance-export-owner", ["member", "approver"])
    reviewer, reviewer_token = account("finance-export-reviewer", ["metric_reviewer", "approver"])
    peer, peer_token = account("finance-export-peer", ["member"])
    restricted, restricted_token = account("finance-export-no-export", ["member"])
    outsider, outsider_token = account("finance-export-ungranted-reviewer", ["approver"])
    rows = [
        ("a", "9007199254740993.123456789012", "ILS", "2025", MARKER),
        ("b", "-7.123456789013", "ILS", "2025", MARKER),
        ("c", "1.000000000002", "ILS", "2025", MARKER),
        ("d", "999999999999.1", "USD", "2025", MARKER),
        ("e", "-9007199254740993.987654321011", "ILS", "2024", MARKER),
    ]
    body = csv_body(rows)
    source = dict(id="verified-finance-ledger", version=digest(body), acl_revision=1)
    path = service / "objects" / source["version"]
    path.write_bytes(body)
    admin("source", **SCOPE, source=source, valid_until=int(time.time()) + 600)
    for scope, analyze, export in ((owner, True, True), (reviewer, False, False), (peer, True, True), (restricted, True, False)):
        admin("grant", scope=scope, source=source, read=True, analyze=analyze, export=export)

    def post(port, route, payload, token=owner_token, statuses=(200,)):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
        try:
            connection.request("POST", "/v1/" + route, encoded(payload),
                               {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            response = connection.getresponse()
            raw = response.read(512 * 1024 + 1)
            check(response.status in statuses and len(raw) <= 512 * 1024 and all(marker not in raw for marker in secrets),
                  f"{route}: expected {statuses}, got {response.status}: {raw[:160]!r}")
            value = json.loads(raw)
            if response.status != 200:
                check(set(value) == {"error"}, "rejected export disclosed evidence")
            return response.status, value
        finally:
            connection.close()

    def call(port, route, payload, token=owner_token, statuses=(200,)):
        return post(port, route, payload, token, statuses)[1]

    def operation(port, method, payload, token=owner_token, statuses=(200,), kind="finance"):
        return call(port, "approvals/" + method + "-" + kind, payload, token, statuses)

    def approve_metric(port, metric_id):
        draft = call(port, "metrics/propose", dict(SCOPE, id=metric_id, expected_version=None,
                     definition=definition(source, name=NAME)))
        return call(port, "metrics/approve", dict(SCOPE, source=source, id=metric_id, version=1,
                    definition_sha256=draft["definition_sha256"]), reviewer_token)

    def completed(port, metric, job, period="2025", token=owner_token):
        lookup = dict(SCOPE, source=source, metric_id=metric["id"], metric_version=1, job_id=job, period=period)
        view = call(port, "metrics/run", dict(lookup, idempotency_key=job), token)
        check(view["state"] == "completed" and view["result"] == oracle(rows, source, period, "ILS", "major"), "independent financial oracle")
        return lookup, view

    def proposal(lookup, key, ttl=120):
        return dict(lookup=lookup, approval_key=key * 32, ttl_seconds=ttl)

    def approval_lookup(record):
        return dict(SCOPE, source=source, approval_id=record["id"])

    def decision(record):
        return dict(approval_lookup(record), action_sha256=record["action_sha256"])

    def recover_request(record, release):
        return dict(lookup=approval_lookup(record), expected_artifact_sha256=record["operation"]["artifact_sha256"],
                    expected_consumption_receipt_sha256=release["consumption"]["receipt_sha256"])

    def check_artifact(raw, record, manifest, lookup, view, metric):
        check(digest(raw.encode()) == record["operation"]["artifact_sha256"], "whole exact artifact digest")
        artifact = json.loads(raw)
        files = artifact["files"]
        check(artifact["kind"] == "finance-report-export-v1" and len(files) == 2, "typed artifact")
        for file, info, filename, mime in zip(files, manifest, ("finance-report.csv", "finance-evidence.json"),
                                             ("text/csv; charset=utf-8", "application/json")):
            content = file["content"].encode()
            check(file["filename"] == filename and file["media_type"] == mime and
                  info == dict(filename=filename, media_type=mime, sha256=digest(content), bytes=len(content)) and
                  file["sha256"] == info["sha256"], "approved exact downloadable file")
        e = json.loads(files[1]["content"])
        receipt = json.loads((service / "receipts" / (view["receipt_sha256"] + ".json")).read_bytes())
        expected = oracle(rows, source, lookup["period"], "ILS", "major")
        check(e == dict(kind=artifact["kind"], lookup=lookup, owner=owner["actor"], policy_revision=view["policy_revision"],
                        finance_receipt_sha256=view["receipt_sha256"], runtime_sha256=receipt["runtime_sha256"],
                        definition_sha256=metric["definition_sha256"], metric_definition=metric["definition"], report=expected),
              "independent raw finance evidence")
        parsed = list(csv.reader(io.StringIO(files[0]["content"], newline="")))
        check(parsed[0] == ["field", "exact_value"] and all(len(row) == 2 for row in parsed) and len(parsed) == 21, "editable two-column CSV")
        table = dict(parsed[1:])
        check(table == {
            "metric_name": "text:" + NAME, "metric_id": "text:" + metric["id"], "metric_version": "integer:1",
            "source_id": "text:" + source["id"], "source_version": "sha256:" + source["version"],
            "source_acl_revision": "integer:1", "policy_revision": "integer:" + str(view["policy_revision"]),
            "period": "text:" + lookup["period"], "currency": "text:ILS", "source_units": "text:major",
            "sum": "decimal:" + expected["sum"] if expected["sum"] is not None else "null:no_matches",
            "total_records": "integer:" + expected["total"], "distinct_keys": "integer:" + expected["distinct_keys"],
            "matched_records": "integer:" + expected["matched"], "excluded_records": "integer:" + expected["excluded"],
            "present_amounts": "integer:" + expected["present"], "missing_amounts": "integer:" + expected["missing"],
            "definition_sha256": "sha256:" + metric["definition_sha256"], "finance_receipt_sha256": "sha256:" + view["receipt_sha256"],
            "runtime_sha256": "sha256:" + receipt["runtime_sha256"],
        }, "exact decimal and formula-safe editable CSV fields")
        check(all(not cell.lstrip().startswith(("=", "+", "-", "@")) for row in parsed for cell in row),
              "unsafe spreadsheet formula cell")

    # Start both the original financial receipt and pending quality approval
    # under the previous signed release when supplied.
    with serve(previous_binary or binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        metric = approve_metric(port, "approved-exact-spend")
        retired_metric = approve_metric(port, "retirement-control")
        lookup, view = completed(port, metric, "positive-long-decimal")
        negative_lookup, negative_view = completed(port, metric, "negative-long-decimal", "2024")
        empty_lookup, empty_view = completed(port, metric, "empty-finance", "2026")
        retirement_lookup, retirement_view = completed(port, retired_metric, "retire-finance")
        denied_lookup, _ = completed(port, metric, "no-export-finance", token=restricted_token)
        quality_lookup = dict(SCOPE, source=source, job_id="old-quality", header=True, fields=FIELDS)
        quality = call(port, "jobs/quality-csv", dict(quality_lookup, idempotency_key="old-quality"))
        old_quality = operation(port, "request", dict(quality_lookup, approval_key="a" * 32, ttl_seconds=120),
                                kind="quality")["approval"]
        check(old_quality["operation"]["artifact_sha256"] == quality["receipt_sha256"], "legacy quality receipt")
        if recovery:
            old_consumed_finance=operation(port,"request",proposal(lookup,"b"))["approval"]
            operation(port,"approve",decision(old_consumed_finance),reviewer_token)
            old_finance_release=operation(port,"release",approval_lookup(old_consumed_finance))
            old_consumed_quality=operation(port,"request",dict(quality_lookup,approval_key="c"*32,ttl_seconds=120),kind="quality")["approval"]
            operation(port,"approve",decision(old_consumed_quality),reviewer_token,kind="quality")
            old_quality_release=operation(port,"release",approval_lookup(old_consumed_quality),kind="quality")
            old_finance_recovery=recover_request(old_consumed_finance,old_finance_release)
            old_quality_recovery=recover_request(old_consumed_quality,old_quality_release)

    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        if recovery:
            check(operation(port,"recover",old_finance_recovery)==old_finance_release,"previous native consumed finance recovered after upgrade")
            check(operation(port,"recover",old_quality_recovery,kind="quality")==old_quality_release,"previous native consumed quality recovered after upgrade")
        request = proposal(lookup, "1")
        operation(port, "request", proposal(denied_lookup, "2"), restricted_token, (403,))
        operation(port, "request", request, peer_token, (403,))
        operation(port, "request", request, reviewer_token, (403,))
        operation(port, "request", proposal(dict(lookup, job_id="missing"), "3"), statuses=(403, 409))
        operation(port, "request", proposal(dict(lookup, period="2024"), "3"), statuses=(403, 409))
        pending = operation(port, "request", request)
        approval = pending["approval"]
        if recovery:
            operation(port,"recover",dict(lookup=approval_lookup(approval),expected_artifact_sha256=approval["operation"]["artifact_sha256"],expected_consumption_receipt_sha256="0"*64),statuses=(409,))
        check(set(pending) == {"approval", "files", "finance_receipt_sha256"} and
              all(set(file) == {"filename", "media_type", "sha256", "bytes"} for file in pending["files"]) and
              pending["finance_receipt_sha256"] == view["receipt_sha256"], "request exposed only approved file manifest")
        check(operation(port, "request", request) == pending, "idempotent exact request")
        operation(port, "request", dict(request, ttl_seconds=121), statuses=(409,))
        operation(port, "request", proposal(negative_lookup, "1"), statuses=(409,))
        inbox = call(port, "approvals/review-pending", dict(SCOPE, source=source, after=None, limit=30), reviewer_token)
        by_id = {item["id"]: item for item in inbox["items"]}
        check(by_id[approval["id"]]["kind"] == "finance_export" and "kind" not in by_id[old_quality["id"]],
              "mixed legacy and new typed review inbox")
        operation(port, "review", approval_lookup(approval), owner_token, (403,))
        operation(port, "review", approval_lookup(approval), outsider_token, (403,))
        operation(port, "status", approval_lookup(approval), peer_token, (403,))
        operation(port, "approve", decision(approval), owner_token, (403,))
        operation(port, "release", approval_lookup(approval), statuses=(409,))
        operation(port, "review", approval_lookup(approval), reviewer_token, (403,), kind="quality")
        operation(port, "status", approval_lookup(old_quality), statuses=(403,))
        review = operation(port, "review", approval_lookup(approval), reviewer_token)
        raw = review["artifact_json"]
        check_artifact(raw, approval, pending["files"], lookup, view, metric)
        artifact_path = service / "receipts" / (approval["operation"]["artifact_sha256"] + ".json")
        check(artifact_path.read_bytes() == raw.encode(), "immutable approved artifact bytes")
        artifact_path.write_bytes(raw.encode() + b"\n")
        operation(port, "review", approval_lookup(approval), reviewer_token, (409,))
        artifact_path.write_bytes(raw.encode())
        operation(port, "approve", dict(decision(approval), action_sha256="f" * 64), reviewer_token, (409,))
        approved = operation(port, "approve", decision(approval), reviewer_token)
        check(approved["action_sha256"] == approval["action_sha256"] and approved["decision"]["approver"] == reviewer["actor"], "independent exact approval")
        old_review = operation(port, "review", approval_lookup(old_quality), reviewer_token, kind="quality")
        check(old_review["report"] == quality["result"], "legacy approval review survived upgrade")
        operation(port, "approve", decision(old_quality), reviewer_token, kind="quality")

    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        check(operation(port, "status", approval_lookup(approval)) == approved, "durable exact approval restart")
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(post, port, "approvals/release-finance", approval_lookup(approval), owner_token, (200, 409)) for _ in range(2)]
            outcomes = [future.result(timeout=30) for future in futures]
        check(sorted(status for status, _ in outcomes) == [200, 409], "one concurrent release")
        released = next(value for status, value in outcomes if status == 200)
        check(released["artifact_json"] == raw and released["consumption"]["action_sha256"] == approved["action_sha256"], "release exact independently approved bytes")
        consumed = operation(port, "status", approval_lookup(approval))
        check(consumed["consumption"] == released["consumption"] and set(consumed) == set(approved), "status without released file bytes")
        operation(port, "release", approval_lookup(approval), statuses=(409,))
        old_release = operation(port, "release", approval_lookup(old_quality), kind="quality")
        check(old_release["report"] == quality["result"], "legacy independently approved quality release")
        if recovery:
            finance_recovery=recover_request(approval,released)
            quality_recovery=recover_request(old_quality,old_release)
            for kind,request,expected in (("finance",finance_recovery,released),("quality",quality_recovery,old_release)):
                operation(port,"recover",dict(request,expected_artifact_sha256="0"*64),statuses=(409,),kind=kind)
                operation(port,"recover",dict(request,expected_consumption_receipt_sha256="0"*64),statuses=(409,),kind=kind)
                operation(port,"recover",request,peer_token,(403,),kind=kind)
                operation(port,"recover",request,reviewer_token,(403,),kind=kind)
                check(operation(port,"recover",request,kind=kind)==expected,"identical current recovery")

    with serve(binary, service, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        if recovery:
            check(operation(port,"recover",finance_recovery)==released,"finance recovery after actual restart")
            check(operation(port,"recover",quality_recovery,kind="quality")==old_release,"quality recovery after actual restart")
            for kind,request,record in (("finance",finance_recovery,approval),("quality",quality_recovery,old_quality)):
                persisted=service/"receipts"/(record["operation"]["artifact_sha256"]+".json")
                sealed=persisted.read_bytes()
                persisted.write_bytes(sealed+b"\n")
                operation(port,"recover",request,statuses=(409,),kind=kind)
                operation(port,"status",approval_lookup(record),statuses=(409,),kind=kind)
                persisted.write_bytes(sealed)
                check(operation(port,"recover",request,kind=kind)==(released if kind=="finance" else old_release),"intact receipt recovery after tamper")
        for key, other_lookup, other_view in (("4", negative_lookup, negative_view), ("5", empty_lookup, empty_view)):
            p = operation(port, "request", proposal(other_lookup, key))
            a = p["approval"]
            checked = operation(port, "review", approval_lookup(a), reviewer_token)
            check_artifact(checked["artifact_json"], a, p["files"], other_lookup, other_view, metric)
            operation(port, "approve", decision(a), reviewer_token)
            check(operation(port, "release", approval_lookup(a))["artifact_json"] == checked["artifact_json"], "exact negative/no-match release")

        expires = operation(port, "request", proposal(lookup, "6", 1))["approval"]
        time.sleep(1.2)
        operation(port, "approve", decision(expires), reviewer_token, (403, 409))
        retired = operation(port, "request", proposal(retirement_lookup, "7"))["approval"]
        operation(port, "approve", decision(retired), reviewer_token)
        if recovery:
            retired_consumed=operation(port,"request",proposal(retirement_lookup,"d"))["approval"]
            operation(port,"approve",decision(retired_consumed),reviewer_token)
            retired_release=operation(port,"release",approval_lookup(retired_consumed))
        call(port, "metrics/retire", dict(SCOPE, source=source, id=retired_metric["id"], version=1), reviewer_token)
        operation(port, "release", approval_lookup(retired), statuses=(403, 409))
        if recovery:operation(port,"recover",recover_request(retired_consumed,retired_release),statuses=(403,409))
        revoked = operation(port, "request", proposal(lookup, "8"))["approval"]
        operation(port, "approve", decision(revoked), reviewer_token)
        mutated = operation(port, "request", proposal(lookup, "9"))["approval"]
        operation(port, "approve", decision(mutated), reviewer_token)
        path.write_bytes(body + b"\n")
        operation(port, "release", approval_lookup(mutated), statuses=(409,))
        if recovery:
            operation(port,"recover",finance_recovery,statuses=(409,))
            operation(port,"recover",quality_recovery,statuses=(409,),kind="quality")
        admin("grant", scope=owner, source=source, read=True, analyze=True, export=False)
        operation(port, "release", approval_lookup(revoked), statuses=(403,))
        if recovery:
            operation(port,"recover",finance_recovery,statuses=(403,))
            operation(port,"recover",quality_recovery,statuses=(403,),kind="quality")
        events = admin("audit", scope=owner, after=0, limit=1000)["events"]
        denied_ids = {retired["id"], revoked["id"], mutated["id"]}
        check(not any(event["kind"] == "approval_consumed" and event["resource"] in denied_ids for event in events),
              "failed release never consumed an approval")
        if recovery:
            ids=[approval["id"],old_quality["id"],old_consumed_finance["id"],old_consumed_quality["id"]]
            checks=[sum(event["kind"]=="approval_consumed" and event["resource"]==identity for event in events) for identity in ids]
            check(checks==[1,1,1,1],"each recovered historical operation has exactly one consumption")
            if evidence_out:
                with evidence_out.open("xb") as out:
                    out.write((json.dumps(dict(legacy_finance=old_finance_release,legacy_quality=old_quality_release,current_finance=released,current_quality=old_release,consumption_counts=checks,legacy_recovered=True,restart_recovered=True,retirement_denied=True,mutation_denied=True,revocation_denied=True),ensure_ascii=False,indent=2)+"\n").encode())

    print("Passed governed editable finance export: exact decimal and formula-safe CSV, typed JSON evidence, prior receipt/approval migration, independent review, restart, single concurrent release, expiry, retirement, mutation and revocation.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, default=RUNTIME)
    parser.add_argument("--previous-binary", type=Path)
    parser.add_argument("--standalone-digest")
    parser.add_argument("--recovery",action="store_true")
    parser.add_argument("--evidence-out",type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-finance-export-") as tmp:
        exercise(args.binary.resolve(), args.runtime.resolve(), Path(tmp).resolve(),
                 args.previous_binary.resolve() if args.previous_binary else None,args.standalone_digest,args.recovery,args.evidence_out)
