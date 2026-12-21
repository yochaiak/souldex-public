"""Offline CSV schema discovery through the actual signed enterprise gateway."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer, request
from quality_http import Observe, serve


def exercise(binary, runtime, directory, baseline=None, baseline_runtime=None):
    config, sign = issuer(directory)
    home = directory / "service"

    def admin(operation, **fields):
        return json.loads(command(binary, "admin", home, data=encoded(dict(operation=operation, **fields))))

    def account(tenant, subject, role):
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        return scope

    owner = account("alpha", "owner", "member")
    read_only = account("alpha", "read-only", "member")
    account("beta", "outsider", "member")
    tokens = {person: sign(person) for person in ("owner", "read-only", "outsider")}
    if baseline_runtime is not None:
        reviewer = account("alpha", "reviewer", "approver")
        peer = account("alpha", "peer", "member")
        tokens.update(reviewer=sign("reviewer"), peer=sign("peer"))

    def source(identifier, body):
        version = hashlib.sha256(body).hexdigest()
        path = home / "objects" / version
        path.write_bytes(body)
        path.chmod(0o400)
        scope = dict(tenant="alpha", workspace=WORKSPACE)
        ref = dict(id=identifier, version=version, acl_revision=1)
        admin("source", **scope, source=ref, valid_until=int(time.time())+600)
        admin("grant", scope=owner, source=ref, read=True, analyze=True, export=True)
        admin("grant", scope=read_only, source=ref, read=True, analyze=False, export=False)
        if baseline_runtime is not None:
            admin("grant", scope=reviewer, source=ref, read=True, analyze=False, export=False)
            admin("grant", scope=peer, source=ref, read=True, analyze=True, export=False)
        return ref

    ledger = source("ledger", "Entry,סכום,Currency,Period\nprivate-row-A,12.75,ILS,2025\nprivate-row-B,3.00,USD,2026\n".encode())
    numeric = source("numeric", b"1,2\n3,4\n5,6\n")
    normalized = source("normalized", b'"  Item  ",Quantity\n"private-row-C",1\n"private-row-D",2\n')
    # The schema probe refuses a declaration that exceeds its explicit bound;
    # a sampled schema does not certify that every CSV row is well formed.
    wide = source("wide", (",".join(f"Col{i}" for i in range(257)) + "\n" +
                          ",".join("1" for _ in range(257)) + "\n").encode())
    observer = Observe()

    def lookup(ref, job):
        return dict(tenant="alpha", workspace=WORKSPACE, source=ref, job_id=job)

    def submit(port, ref, job, token=tokens["owner"], status=200):
        return request(port, "schema-csv", dict(lookup(ref, job), idempotency_key=job), token, status=status)

    def approval(port, route, body, person, status=200):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
        try:
            connection.request("POST", "/v1/approvals/" + route, encoded(body),
                               {"Content-Type": "application/json",
                                "Authorization": "Bearer " + tokens[person]})
            response = connection.getresponse()
            check(response.status == status, f"{route}: expected {status}, got {response.status}")
            return json.loads(response.read(8192))
        finally:
            connection.close()

    def receipt_bytes(view):
        path = home / "receipts" / (view["receipt_sha256"] + ".json")
        raw = path.read_bytes()
        check(hashlib.sha256(raw).hexdigest() == view["receipt_sha256"], "receipt digest mismatch")
        return path, raw

    legacy_lookup = dict(lookup(ledger, "legacy-quality"), header=True,
                         fields=["Entry", "סכום", "Currency", "Period"])
    legacy = None
    legacy_schema = None
    if baseline is not None:
        with serve(baseline, home, config, baseline_runtime or runtime, observer, allow_warning=True) as port:
            legacy = request(port, "quality-csv", dict(legacy_lookup, idempotency_key="legacy-quality"), tokens["owner"])
            check(legacy["state"] == "completed" and legacy["result"]["rows"] == "2", "baseline quality failed")
            if baseline_runtime is not None:
                legacy_schema = submit(port, ledger, "legacy-schema")
                check(legacy_schema["state"] == "completed", "baseline schema failed")
                old_quality_path, old_quality_bytes = receipt_bytes(legacy)
                old_schema_path, old_schema_bytes = receipt_bytes(legacy_schema)
                failed_lookup = dict(legacy_lookup, job_id="legacy-failed", fields=list(reversed(legacy_lookup["fields"])))
                failed_submit = dict(failed_lookup, idempotency_key="legacy-failed")
                request(port, "quality-csv", failed_submit, tokens["owner"], status=409)
                failed = request(port, "quality-csv/status", failed_lookup, tokens["owner"])
                check(failed["state"] == "failed" and failed["receipt_sha256"] is None,
                      "baseline failed job published a receipt")
                proposal = dict(legacy_lookup, approval_key="1" * 32, ttl_seconds=120)
                pending = approval(port, "request-quality", proposal, "owner")["approval"]
                approval_lookup = dict(tenant="alpha", workspace=WORKSPACE, source=ledger, approval_id=pending["id"])
                approved = approval(port, "approve-quality",
                                    dict(approval_lookup, action_sha256=pending["action_sha256"]), "reviewer")
                check(approved["operation"]["artifact_sha256"] == legacy["receipt_sha256"] and
                      approved["decision"]["approver"] == reviewer["actor"], "baseline approval binding")

    with serve(binary, home, config, runtime, observer, allow_warning=True) as port:
        if legacy is not None:
            check(request(port, "quality-csv/status", legacy_lookup, tokens["owner"]) == legacy,
                  "old quality receipt changed on upgrade")
            check(request(port, "quality-csv", dict(legacy_lookup, idempotency_key="legacy-quality"), tokens["owner"]) == legacy,
                  "old quality replay changed on upgrade")
        if legacy_schema is not None:
            check(request(port, "schema-csv/status", lookup(ledger, "legacy-schema"), tokens["owner"]) == legacy_schema,
                  "old schema status changed on runtime upgrade")
            check(submit(port, ledger, "legacy-schema") == legacy_schema, "old schema replay changed")
            request(port, "quality-csv/status", legacy_lookup, tokens["peer"], status=403)
            request(port, "schema-csv/status", lookup(ledger, "legacy-schema"), tokens["peer"], status=403)
            changed_fields = dict(legacy_lookup, fields=list(reversed(legacy_lookup["fields"])))
            request(port, "quality-csv/status", changed_fields, tokens["owner"], status=403)
            request(port, "quality-csv", dict(changed_fields, idempotency_key="legacy-quality"),
                    tokens["owner"], status=409)
            request(port, "schema-csv", dict(lookup(numeric, "legacy-schema"), idempotency_key="legacy-schema"),
                    tokens["owner"], status=409)
            request(port, "quality-csv/status", failed_lookup, tokens["owner"], status=403)
            request(port, "quality-csv", failed_submit, tokens["owner"], status=409)
            check(approval(port, "status-quality", approval_lookup, "owner") == approved,
                  "historical approval changed")
            check(approval(port, "review-quality", approval_lookup, "reviewer")["report"] == legacy["result"],
                  "historical approval report changed")
            check(approval(port, "request-quality", proposal, "owner")["approval"] == approved,
                  "historical approval request changed")
            for path, raw, route, query in (
                (old_quality_path, old_quality_bytes, "quality-csv/status", legacy_lookup),
                (old_schema_path, old_schema_bytes, "schema-csv/status", lookup(ledger, "legacy-schema")),
            ):
                corrupt = json.loads(raw)
                corrupt["runtime_sha256"] = "0" * 64
                path.write_bytes(encoded(corrupt))
                try:
                    request(port, route, query, tokens["owner"], status=409)
                    request(port, route.removesuffix("/status"), dict(query, idempotency_key=query["job_id"]),
                            tokens["owner"], status=409)
                    if path == old_quality_path:
                        approval(port, "release-quality", approval_lookup, "owner", status=409)
                finally:
                    path.write_bytes(raw)
            released = approval(port, "release-quality", approval_lookup, "owner")
            check(released["report"] == legacy["result"] and
                  released["consumption"]["approver"] == reviewer["actor"], "historical approved release changed")
            approval(port, "release-quality", approval_lookup, "owner", status=409)
        submit(port, ledger, "reader", tokens["read-only"], 403)
        submit(port, ledger, "outsider", tokens["outsider"], 403)
        first = submit(port, ledger, "ledger-schema")
        fields = [{"name": "Entry", "kind": "text"}, {"name": "סכום", "kind": "decimal"},
                  {"name": "Currency", "kind": "text"}, {"name": "Period", "kind": "decimal"}]
        check(first["kind"] == "schema_job" and first["state"] == "completed" and first["result"] ==
              dict(version=ledger["version"], header=True, exact_header=True, fields=fields), "schema mismatch")
        check("private-row-" not in json.dumps(first), "row sample exposed")
        check(request(port, "schema-csv/status", lookup(ledger, "ledger-schema"), tokens["owner"]) == first,
              "status diverged")
        check(submit(port, ledger, "ledger-schema") == first, "replay diverged")
        check(request(port, "schema-csv/status", lookup(ledger, "ledger-schema"), tokens["read-only"], status=403), "status leaked")
        check(request(port, "quality-csv/status", dict(lookup(ledger, "ledger-schema"), header=True,
              fields=[f["name"] for f in fields]), tokens["owner"], status=403), "schema receipt substituted for quality")
        headerless = submit(port, numeric, "headerless")["result"]
        check(headerless["header"] is False and headerless["exact_header"] is False and
              [f["kind"] for f in headerless["fields"]] == ["decimal", "decimal"], "headerless inference")
        changed = submit(port, normalized, "normalized")["result"]
        check(changed["header"] is True and changed["exact_header"] is False and
              [f["name"] for f in changed["fields"]] == ["Item", "Quantity"], "normalized header not distinguished")
        # Header/field detection never replaces the full quality scan.
        result = request(port, "quality-csv", dict(lookup(ledger, "quality"), idempotency_key="quality",
                          header=first["result"]["header"], fields=[f["name"] for f in fields]), tokens["owner"])
        check(result["result"]["rows"] == "2" and result["state"] == "completed", "quality handoff")
        if legacy_schema is not None:
            for historical, current, raw in ((legacy, result, old_quality_bytes),
                                              (legacy_schema, first, old_schema_bytes)):
                check(current["result"] == historical["result"], "runtime upgrade changed exact result")
                check(json.loads(receipt_bytes(current)[1])["runtime_sha256"] !=
                      json.loads(raw)["runtime_sha256"], "fixture did not change runtime digest")
                check(receipt_bytes(historical)[1] == raw, "historical receipt bytes changed")
        submit(port, wide, "wide", status=(409, 503))
        failure = request(port, "schema-csv/status", lookup(wide, "wide"), tokens["owner"])
        check(failure["result"] is None and failure["receipt_sha256"] is None, "invalid schema published")

    with serve(binary, home, config, runtime, observer, allow_warning=True) as port:
        check(submit(port, ledger, "ledger-schema") == first, "restart replay lost")
        receipt = home / "receipts" / (first["receipt_sha256"] + ".json")
        check(hashlib.sha256(receipt.read_bytes()).hexdigest() == first["receipt_sha256"], "receipt digest mismatch")
        check(b"private-row-" not in receipt.read_bytes(), "row leaked to receipt")
        if legacy_schema is not None:
            path = home / "objects" / ledger["version"]
            original = path.read_bytes()
            path.chmod(0o600)
            path.write_bytes(original.replace(b"12.75", b"12.76"))
            path.chmod(0o400)
            request(port, "quality-csv/status", legacy_lookup, tokens["owner"], status=409)
            request(port, "quality-csv", dict(legacy_lookup, idempotency_key="legacy-quality"),
                    tokens["owner"], status=409)
            request(port, "schema-csv/status", lookup(ledger, "legacy-schema"), tokens["owner"], status=409)
            submit(port, ledger, "legacy-schema", status=409)
        admin("revoke", tenant="alpha", workspace=WORKSPACE, id="ledger")
        request(port, "schema-csv/status", lookup(ledger, "ledger-schema"), tokens["owner"], status=403)
        submit(port, ledger, "ledger-schema", status=403)
        if legacy_schema is not None:
            request(port, "quality-csv/status", legacy_lookup, tokens["owner"], status=403)
            request(port, "quality-csv", dict(legacy_lookup, idempotency_key="legacy-quality"),
                    tokens["owner"], status=403)
            request(port, "schema-csv/status", lookup(ledger, "legacy-schema"), tokens["owner"], status=403)
            submit(port, ledger, "legacy-schema", status=403)
            approval(port, "status-quality", approval_lookup, "owner", status=403)
    audit = admin("audit", scope=owner, after=0, limit=1000)["events"]
    check(sum(event["kind"] == "claimed" and event["resource"] == "ledger-schema" for event in audit) == 1,
          "replay claimed extra worker")
    if legacy is not None:
        check(sum(event["kind"] == "claimed" and event["resource"] == "legacy-quality" for event in audit) == 1,
              "upgrade replay claimed extra worker")
    if legacy_schema is not None:
        for job in ("legacy-schema", "legacy-failed", "quality"):
            check(sum(event["kind"] == "claimed" and event["resource"] == job for event in audit) == 1,
                  f"{job} unexpectedly claimed extra worker")
        print("Passed runtime upgrade: historical quality and schema, exact new jobs, failed-job fencing, approval, tampering and revocation.")
    print("Passed managed schema: Hebrew fields, detected types, normalized/headerless data, full quality handoff, private scopes, receipt binding, restart replay and revocation.")
    print(json.dumps(observer.summary()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--baseline", type=Path, help="previous signed gateway for upgrade verification")
    parser.add_argument("--baseline-runtime", type=Path, help="previous signed DataRuntime for runtime upgrade verification")
    args = parser.parse_args()
    if args.baseline_runtime and not args.baseline:
        parser.error("--baseline-runtime requires --baseline")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="managed-schema-") as tmp:
        exercise(args.binary.resolve(strict=True), args.runtime.resolve(strict=True), Path(tmp).resolve(),
                 args.baseline.resolve(strict=True) if args.baseline else None,
                 args.baseline_runtime.resolve(strict=True) if args.baseline_runtime else None)
