"""Independent native JSON Lines schema comparison acceptance over loopback HTTP."""

import argparse
from copy import deepcopy
import hashlib
import http.client
import json
from pathlib import Path
import tempfile
import time

from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer, server
from jsonl_schema_http import expected_report


SCOPE = dict(tenant="jsonl-comparison", workspace=WORKSPACE)
OTHER_WORKSPACE = dict(SCOPE, workspace="other-workspace")
OTHER_TENANT = dict(SCOPE, tenant="other-jsonl-tenant")
PRIVATE = "private-schema-comparison-value"


def exercise(binary, directory):
    home = directory / "service"
    config, sign = issuer(directory)
    forbidden = [PRIVATE.encode(), str(home).encode()]

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in forbidden), "sensitive admin output")
        return json.loads(raw)

    def account(scope, subject):
        actor = admin("account", tenant=scope["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        actor_scope = dict(scope, actor=actor)
        admin("role", scope=actor_scope, role="member", enabled=True)
        token = sign(subject)
        forbidden.append(token.encode())
        return actor_scope, token

    owner, token = account(SCOPE, "comparison-owner")
    peer, peer_token = account(SCOPE, "comparison-peer")
    partial, partial_token = account(SCOPE, "comparison-partial")
    workspace_owner, _ = account(OTHER_WORKSPACE, "comparison-owner")
    tenant_owner, _ = account(OTHER_TENANT, "comparison-owner")

    def source(scope, identifier, data, grantees):
        version = hashlib.sha256(data).hexdigest()
        path = home / "objects" / version
        if not path.exists():
            path.write_bytes(data)
            path.chmod(0o400)
        ref = dict(id=identifier, version=version, acl_revision=1)
        admin("source", **scope, source=ref, valid_until=int(time.time()) + 600)
        for grantee in grantees:
            admin("grant", scope=grantee, source=ref, read=True, analyze=True, export=False)
        return ref

    def line(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    # Deliberately change both literal path presence and exact observed types.
    # Dotted and nested keys coexist, an empty key is preserved, and values
    # or keys inside array elements must never be published as schema fields.
    baseline_data = b"\n".join([
        line({"": PRIVATE, "id": 1, "a.b": None, "a": {"b": True}, "old_only": 3,
              "items": [{"array-hidden-key": PRIVATE}], "עברית": "initial"}),
        b" \t\r",
        line({"id": 2, "a": None, "items": [], "עברית": None}),
        line({"id": "three", "a.b": False, "a": {"b": 5}, "old_only": 7}),
    ]) + b"\n"
    comparison_data = b"\r\n".join([
        line({"id": "one", "a.b": 9, "a": {"b": "nine"}, "items": False,
              "new_only": None, "עברית": {"child": PRIVATE}}),
        line({"id": 2, "a.b": [], "a": {"b": None}, "new_only": 4}),
        b"",
        line({"id": 3, "a.b": True, "items": {}, "עברית": {}}),
        line({"id": None, "new_only": "value"}),
    ])
    fresh_data = b'{"next":true}\n'
    foreign_workspace_data = b'{"workspace":1}\n'
    foreign_tenant_data = b'{"tenant":1}\n'

    baseline_ref = source(SCOPE, "baseline", baseline_data, (owner, peer, partial))
    comparison_ref = source(SCOPE, "comparison", comparison_data, (owner, peer))
    alias_ref = source(SCOPE, "baseline-alias", baseline_data, (owner,))
    malformed_ref = source(SCOPE, "malformed", b'{"broken":}\n', (owner,))
    fresh_ref = source(SCOPE, "fresh", fresh_data, (owner,))
    workspace_ref = source(OTHER_WORKSPACE, "workspace-side", foreign_workspace_data, (workspace_owner,))
    tenant_ref = source(OTHER_TENANT, "tenant-side", foreign_tenant_data, (tenant_owner,))

    def post(port, route, body, actor_token=token, status=200, error=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        try:
            headers = {"Content-Type": "application/json"}
            if actor_token is not None:
                headers["Authorization"] = "Bearer " + actor_token
            connection.request("POST", "/v1/" + route, encoded(body), headers)
            reply = connection.getresponse()
            raw = reply.read(512 * 1024 + 1)
            check(reply.status == status, f"{route} expected {status}, received {reply.status}: {raw[:120]!r}")
            check(len(raw) <= 512 * 1024 and all(marker not in raw for marker in forbidden),
                  "bounded response without private data")
            payload = json.loads(raw)
            if status != 200:
                check(payload == {"error": error}, f"{route} expected only {error}, received {payload}")
            return payload
        finally:
            connection.close()

    def lookup(ref, job_id, scope=SCOPE):
        return dict(scope, source=ref, job_id=job_id)

    def submit(port, query, data, actor_token=token):
        view = post(port, "jobs/schema-jsonl", dict(query, idempotency_key=query["job_id"]), actor_token)
        receipt = view["receipt_sha256"]
        expected = expected_report(data)
        check(view == dict(kind="jsonl_schema_job", job_id=query["job_id"], state="completed",
                           policy_revision=view["policy_revision"], result=expected,
                           receipt_sha256=receipt, retryable=False), "independent exact schema view")
        check(type(view["policy_revision"]) is int and view["policy_revision"] > 0,
              "completed job policy revision")
        check(isinstance(receipt, str) and len(receipt) == 64, "complete receipt digest")
        stored = (home / "receipts" / (receipt + ".json")).read_bytes()
        check(hashlib.sha256(stored).hexdigest() == receipt and json.loads(stored)["report"] == expected,
              "original receipt bound to independent schema")
        check(all(marker not in stored for marker in forbidden) and b"array-hidden-key" not in stored,
              "receipt exposes a scalar value or array element path")
        return dict(lookup=query, receipt_sha256=receipt), view

    def compare(port, left, right, left_view, right_view, actor_token=token):
        request = dict(baseline=left, comparison=right)
        result = post(port, "jobs/schema-jsonl/compare", request, actor_token)
        check(left_view["policy_revision"] == right_view["policy_revision"], "fixture revisions disagree")
        check(result == dict(policy_revision=left_view["policy_revision"], baseline=left_view, comparison=right_view),
              "comparison must return both exact original receipts in requested order")
        return result

    refusals = []

    def deny(port, label, left, right, status, error, actor_token=token):
        post(port, "jobs/schema-jsonl/compare", dict(baseline=left, comparison=right), actor_token, status, error)
        refusals.append(label)

    denied = (403, "authorization_denied")
    invalid = (400, "invalid_request")
    conflicting = (409, "job_conflict")
    unverified = (409, "source_unverified")

    scopes = (owner, peer, partial, workspace_owner, tenant_owner)

    def no_new_job_snapshot():
        # Compare every non-access audit event, retaining the explicit job
        # submissions, worker claims and completions that precede comparison.
        # Also bind the set of existing physical receipt files.
        transitions = []
        for scope in scopes:
            events = admin("audit", scope=scope, after=0, limit=1000)["events"]
            check(len(events) < 1000, "audit fixture exceeded its read bound")
            transitions.append([event for event in events if event["kind"] != "access"])
        receipts = sorted(path.name for path in (home / "receipts").iterdir())
        return transitions, receipts

    with server(binary, home, config) as port:
        workspace_page = post(port, "session/workspaces", {"limit": 10})
        caps = workspace_page["capabilities"]
        check(caps["jsonl_schema_comparison"] is True and caps["jsonl_schema_discovery"] is True
              and caps["runtime_configured"] is False, "comparison requires no managed runtime")
        baseline, baseline_view = submit(port, lookup(baseline_ref, "baseline-job"), baseline_data)
        comparison, comparison_view = submit(port, lookup(comparison_ref, "comparison-job"), comparison_data)
        alias, alias_view = submit(port, lookup(alias_ref, "alias-job"), baseline_data)
        repeat, _ = submit(port, lookup(baseline_ref, "baseline-repeat"), baseline_data)
        peer_side, _ = submit(port, lookup(comparison_ref, "peer-comparison-job"), comparison_data, peer_token)
        partial_side, _ = submit(port, lookup(baseline_ref, "partial-baseline-job"), baseline_data, partial_token)
        foreign_workspace, _ = submit(port, lookup(workspace_ref, "workspace-job", OTHER_WORKSPACE),
                                      foreign_workspace_data)
        foreign_tenant, _ = submit(port, lookup(tenant_ref, "tenant-job", OTHER_TENANT), foreign_tenant_data)
        check(baseline["receipt_sha256"] != comparison["receipt_sha256"], "distinct content receipt fixture")
        check(baseline["receipt_sha256"] == alias["receipt_sha256"] and baseline_view["result"] == alias_view["result"],
              "different source IDs can have the same original content receipt")

        broken_query = lookup(malformed_ref, "failed-schema-job")
        post(port, "jobs/schema-jsonl", dict(broken_query, idempotency_key=broken_query["job_id"]),
             status=409, error="document_unverified")
        failed = post(port, "jobs/schema-jsonl/status", broken_query)
        check(failed["state"] == "failed" and failed["receipt_sha256"] is None and failed["result"] is None,
              "fixture has no completed schema for failed job")
        broken = dict(lookup=broken_query, receipt_sha256=comparison["receipt_sha256"])

        integrity_query = lookup(comparison_ref, "integrity-job")
        integrity_view = post(port, "jobs/verify-source", dict(integrity_query, idempotency_key=integrity_query["job_id"]))
        check(integrity_view["state"] == "completed" and integrity_view["verified_sha256"] == comparison_ref["version"],
              "actual non-schema receipt fixture")
        integrity = dict(lookup=integrity_query, receipt_sha256=integrity_view["verified_sha256"])

        snapshot = no_new_job_snapshot()
        check(len(snapshot[0][0]) > 0, "missing initial owner job events")
        forward = compare(port, baseline, comparison, baseline_view, comparison_view)
        reverse = compare(port, comparison, baseline, comparison_view, baseline_view)
        equal_content = compare(port, baseline, alias, baseline_view, alias_view)
        check(compare(port, baseline, comparison, baseline_view, comparison_view) == forward,
              "repeated comparison changed verification evidence")

        deny(port, "same-source-different-jobs", baseline, repeat, *invalid)
        same_job = deepcopy(comparison)
        same_job["lookup"]["job_id"] = baseline["lookup"]["job_id"]
        deny(port, "different-source-same-job", baseline, same_job, *invalid)
        deny(port, "cross-workspace", baseline, foreign_workspace, *invalid)
        deny(port, "cross-tenant", baseline, foreign_tenant, *invalid)
        deny(port, "missing-authentication", baseline, comparison, 401, "authentication_required", None)
        deny(port, "peer-with-both-source-grants", baseline, comparison, *denied, peer_token)
        deny(port, "owner-and-peer-owned-job", baseline, peer_side, *denied)
        deny(port, "second-source-not-granted", partial_side, comparison, *denied, partial_token)
        deny(port, "first-source-not-granted", comparison, partial_side, *denied, partial_token)
        deny(port, "failed-schema-job", baseline, broken, *conflicting)
        deny(port, "completed-non-schema-job", baseline, integrity, *denied)

        missing = deepcopy(comparison)
        missing["lookup"]["job_id"] = "missing-comparison-job"
        deny(port, "missing-job", baseline, missing, *denied)
        wrong_scope = deepcopy(alias)
        wrong_scope["lookup"]["job_id"] = repeat["lookup"]["job_id"]
        deny(port, "equal-content-wrong-source-job-binding", baseline, wrong_scope, *denied)
        for label, bad_receipt, expected in (("invalid-receipt-format", "malformed", invalid),
                                              ("unknown-receipt-digest", "0" * 64, conflicting),
                                              ("swapped-receipt-digest", baseline["receipt_sha256"], conflicting)):
            altered = dict(comparison, receipt_sha256=bad_receipt)
            deny(port, label, baseline, altered, *expected)
        swapped_left = dict(baseline, receipt_sha256=comparison["receipt_sha256"])
        swapped_right = dict(comparison, receipt_sha256=baseline["receipt_sha256"])
        deny(port, "both-receipt-digests-swapped", swapped_left, swapped_right, *conflicting)
        check(no_new_job_snapshot() == snapshot, "comparison submitted work or wrote a receipt")

    with server(binary, home, config) as port:
        check(compare(port, baseline, comparison, baseline_view, comparison_view) == forward,
              "comparison changed on restart")
        check(compare(port, comparison, baseline, comparison_view, baseline_view) == reverse,
              "reversed comparison changed on restart")
        check(compare(port, baseline, alias, baseline_view, alias_view) == equal_content,
              "equal-content comparison changed on restart")

        # Corrupt each content-addressed receipt in turn. A malformed side must
        # withhold the entire comparison and restoration must produce the exact
        # original response without a replacement inspection job.
        for role, side in (("baseline", baseline), ("comparison", comparison)):
            path = home / "receipts" / (side["receipt_sha256"] + ".json")
            original = path.read_bytes()
            path.write_bytes(original + b"\n")
            try:
                deny(port, f"{role}-receipt-tampering", baseline, comparison, *unverified)
            finally:
                path.write_bytes(original)
            check(compare(port, baseline, comparison, baseline_view, comparison_view) == forward,
                  f"{role} receipt restoration failed")

        # A same-size, valid JSON mutation must invalidate the original source
        # in either comparison position. The unaffected alias pair still works.
        changed = comparison_data.replace(b'"a.b":9', b'"a.b":8', 1)
        check(changed != comparison_data and len(changed) == len(comparison_data), "same-size mutation fixture")
        object_path = home / "objects" / comparison_ref["version"]
        object_path.chmod(0o600)
        object_path.write_bytes(changed)
        object_path.chmod(0o400)
        deny(port, "comparison-object-mutated", baseline, comparison, *unverified)
        deny(port, "baseline-object-mutated", comparison, baseline, *unverified)
        check(compare(port, baseline, alias, baseline_view, alias_view) == equal_content,
              "mutation of unrelated source affected valid pair")
        check(no_new_job_snapshot() == snapshot, "restart or changed/unverified inputs submitted work")

        # Revoke one currently verified source and exercise both orientations.
        # Its old receipt can no longer authorize a response. Revisions older
        # than the current tenant policy also lose authority even when the
        # other source is still granted. Explicitly acquire new current jobs.
        admin("revoke", **SCOPE, id=alias_ref["id"])
        deny(port, "comparison-source-revoked", baseline, alias, *denied)
        deny(port, "baseline-source-revoked", alias, baseline, *denied)
        check(no_new_job_snapshot() == snapshot, "revocation re-executed previous comparison")

        current_fresh, current_fresh_view = submit(port, lookup(fresh_ref, "fresh-job"), fresh_data)
        current_baseline, current_baseline_view = submit(port, lookup(baseline_ref, "current-baseline-job"), baseline_data)
        check(current_baseline_view["policy_revision"] > baseline_view["policy_revision"], "new current policy revision")
        current_snapshot = no_new_job_snapshot()
        deny(port, "stale-policy-receipt", baseline, current_fresh, *denied)
        current_result = compare(port, current_baseline, current_fresh, current_baseline_view, current_fresh_view)
        check(no_new_job_snapshot() == current_snapshot, "current-revision comparison submitted work")

    print("JSONL_SCHEMA_COMPARISON_EVIDENCE=" + json.dumps(dict(
        forward=forward, reverse=reverse, equal_content=equal_content, current_revision=current_result,
        refusal_cases=sorted(refusals), independent_exact_schema_oracle=True, no_private_values=True,
        no_new_analytical_jobs_or_receipts=True, authorization=True, reverse_order=True, restart=True,
        receipt_tampering=True, same_size_source_mutation=True, revocation=True, no_worker_runtime=True),
        ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-jsonl-schema-comparison-") as temp:
        exercise(args.binary.resolve(), Path(temp).resolve())
