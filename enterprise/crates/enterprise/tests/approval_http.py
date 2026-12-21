"""Offline two-person quality report approval through the actual loopback gateway.

Run with python3.14 -IBS crates/enterprise/tests/approval_http.py --binary BINARY --runtime DATARUNTIME.
Uses a temporary service directory, synthetic CSVs, and ephemeral RSA tokens.
"""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import FIELDS, Observe, RUNTIME, fixture, serve


def exercise(binary, runtime, directory):
    config, sign = issuer(directory)
    service = directory / "service"
    observer = Observe()
    marker = "approval-private-cell-value"
    sensitive = [str(service).encode(), marker.encode(), ISSUER.encode(), b"Bearer "]
    query, expected, data = fixture("alpha", marker, 31)
    source = query["source"]
    quality = dict(query, header=True, fields=FIELDS)
    proposal = dict(quality, approval_key="1" * 32, ttl_seconds=120)

    def admin(operation, **values):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **values)))
        check(all(item not in raw for item in sensitive), "private value in admin response")
        result = json.loads(raw)
        check(operation in ("account", "audit") or result == {"ok": True}, operation)
        return result

    def actor(tenant, subject, workspace, roles, export=False):
        opaque = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=workspace, actor=opaque)
        for role in roles:
            admin("role", scope=scope, role=role, enabled=True)
        admin("grant", scope=scope, source=source, read=True, analyze="member" in roles, export=export)
        token = sign(subject)
        sensitive.extend((subject.encode(), token.encode()))
        return scope, token

    # All policy mutations are made before the first job so the exact tenant
    # revision remains stable throughout the approval and restart fixture.
    admin("source", tenant="alpha", workspace=WORKSPACE, source=source, valid_until=int(time.time()) + 600)
    (service / "objects" / source["version"]).write_bytes(data)
    admin("source", tenant="alpha", workspace="elsewhere", source=source, valid_until=int(time.time()) + 600)
    admin("source", tenant="beta", workspace=WORKSPACE, source=source, valid_until=int(time.time()) + 600)
    owner, owner_token = actor("alpha", "directory-export-owner", WORKSPACE, ["member", "approver"], True)
    reviewer, reviewer_token = actor("alpha", "directory-quality-reviewer", WORKSPACE, ["approver"])
    peer, peer_token = actor("alpha", "directory-quality-peer", WORKSPACE, ["member"], True)
    no_export, no_export_token = actor("alpha", "directory-no-export", WORKSPACE, ["member"])
    actor("alpha", "directory-quality-reviewer", "elsewhere", ["approver"])
    actor("beta", "directory-quality-reviewer", WORKSPACE, ["approver"])

    def post(route, body, token, statuses=(200,), *, jobs=False):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=40)
        try:
            headers = {"Content-Type": "application/json"}
            if token is not None:
                headers["Authorization"] = "Bearer " + token
            prefix = "/v1/jobs/" if jobs else "/v1/approvals/"
            connection.request("POST", prefix + route, encoded(body), headers)
            response = connection.getresponse()
            raw = response.read(65537)
            check(len(raw) <= 65536 and all(item not in raw for item in sensitive),
                  "private value in HTTP response")
            check(response.status in statuses,
                  f"{route}: expected {statuses}, got {response.status}")
            value = json.loads(raw)
            if response.status != 200:
                check(set(value) == {"error"} and re.fullmatch(r"[a-z_]{1,64}", value["error"]),
                      "unexpected error body")
                if response.status == 403:
                    check(value == {"error": "authorization_denied"}, "scope denial leaked details")
            return value
        finally:
            connection.close()

    def completed(token, job_id, key):
        view = post("quality-csv", dict(quality, job_id=job_id, idempotency_key=key), token, jobs=True)
        check(view["state"] == "completed" and view["result"] == expected, "quality oracle")
        check(re.fullmatch(r"[0-9a-f]{64}", view["receipt_sha256"]), "quality receipt identity")
        return view

    def approval_record(record):
        check(record["scope"] == owner, "requester scope")
        check(re.fullmatch(r"[0-9a-f]{64}", record["action_sha256"]) and
              re.fullmatch(r"[0-9a-f]{64}", record["source_binding"]), "opaque action/source binding")
        check(record["operation"]["artifact_sha256"] == receipt_sha and
              re.fullmatch(r"[0-9a-f]{64}", record["operation"]["destination_sha256"]),
              "artifact and destination binding")
        return record

    def proposal_view(value):
        check(set(value) == {"approval", "report"} and value["report"] == expected,
              "proposal report mismatch")
        return approval_record(value["approval"])

    def lookup(record):
        return dict(tenant="alpha", workspace=WORKSPACE, source=source, approval_id=record["id"])

    def action(record):
        return dict(lookup(record), action_sha256=record["action_sha256"])

    def inbox(token=reviewer_token, *, tenant="alpha", workspace=WORKSPACE, after=None, limit=20, statuses=(200,)):
        return post("review-pending", dict(tenant=tenant, workspace=workspace, source=source,
                                         after=after, limit=limit), token, statuses)

    def pending_page(record):
        return dict(items=[dict(id=record["id"], requester=record["scope"]["actor"],
                                action_sha256=record["action_sha256"], requested_ms=record["requested_ms"],
                                expires_ms=record["expires_ms"])], next_after=None)

    with serve(binary, service, config, runtime, observer) as port:
        post("request-quality", proposal, owner_token, (403, 409))
        post("request-quality", proposal, None, (401,))
        owner_job = completed(owner_token, "count", "owned-job")
        receipt_sha = owner_job["receipt_sha256"]
        no_export_job = completed(no_export_token, "not-exportable", "not-exportable")
        check(no_export_job["result"] == expected, "no-export fixture requires verified analysis")
        post("request-quality", dict(proposal, job_id="not-exportable"), no_export_token, (403,))
        post("request-quality", proposal, peer_token, (403,))
        initial = post("request-quality", proposal, owner_token)
        pending = proposal_view(initial)
        check(inbox() == pending_page(pending), "pending approval missing from authorized inbox")
        check(inbox(owner_token) == {"items":[], "next_after":None}, "self-review inbox revealed request")
        check(inbox(tenant="beta") == {"items":[], "next_after":None}, "tenant inbox leaked")
        check(inbox(workspace="elsewhere") == {"items":[], "next_after":None}, "workspace inbox leaked")
        check(inbox(after=pending["id"]) == {"items":[], "next_after":None}, "inbox cursor failed")
        inbox(peer_token, statuses=(403,))
        inbox(after="bad cursor", statuses=(400,))
        check(pending["decision"] is None and pending["consumption"] is None, "new proposal state")
        check(post("request-quality", proposal, owner_token) == initial, "idempotent request")
        check(pending["requested_ttl_seconds"] == proposal["ttl_seconds"], "exact requested TTL")
        post("request-quality", dict(proposal, ttl_seconds=121), owner_token, (409,))
        post("request-quality", dict(proposal, fields=FIELDS[::-1]), owner_token, (403, 409))
        post("review-quality", lookup(pending), peer_token, (403,))
        post("review-quality", dict(lookup(pending), workspace="elsewhere"), reviewer_token, (403,))
        post("review-quality", dict(lookup(pending), tenant="beta"), reviewer_token, (403,))
        post("approve-quality", action(pending), owner_token, (403,))
        post("approve-quality", dict(action(pending), action_sha256="f" * 64), reviewer_token, (409,))
        post("release-quality", lookup(pending), owner_token, (409,))
        receipt = service / "receipts" / (receipt_sha + ".json")
        original = receipt.read_bytes()
        check(hashlib.sha256(original).hexdigest() == receipt_sha, "fixture receipt integrity")
        corrupt = json.loads(original)
        corrupt["report"]["rows"] = "32"
        receipt.write_bytes(encoded(corrupt))
        check(inbox() == pending_page(pending), "discovery read the report artifact")
        post("review-quality", lookup(pending), reviewer_token, (403, 409))
        post("approve-quality", action(pending), reviewer_token, (403, 409))
        receipt.write_bytes(original)

    with serve(binary, service, config, runtime, observer) as port:
        check(inbox() == pending_page(pending), "pending inbox lost after restart")
        check(proposal_view(post("review-quality", lookup(pending), reviewer_token)) == pending,
              "review after restart differs")
        approved = approval_record(post("approve-quality", action(pending), reviewer_token))
        check(inbox() == {"items":[], "next_after":None}, "decided approval still in review inbox")
        check(approved["action_sha256"] == pending["action_sha256"] and
              approved["decision"]["approver"] == reviewer["actor"] and
              approved["consumption"] is None, "reviewer decision binding")
        post("approve-quality", action(pending), reviewer_token, (409,))
        post("release-quality", lookup(pending), peer_token, (403,))
        receipt.write_bytes(encoded(corrupt))
        post("release-quality", lookup(pending), owner_token, (403, 409))
        receipt.write_bytes(original)

    with serve(binary, service, config, runtime, observer) as port:
        check(approval_record(post("status-quality", lookup(pending), owner_token)) == approved,
              "approved proposal lost across restart")
        released = post("release-quality", lookup(pending), owner_token)
        check(set(released) == {"filename", "media_type", "report", "consumption"} and
              released["report"] == expected and released["media_type"] == "application/json" and
              re.fullmatch(r"[a-zA-Z0-9_.-]+\.json", released["filename"]), "formal release")
        consumption = released["consumption"]
        check(consumption["id"] == pending["id"] and consumption["scope"] == owner and
              consumption["action_sha256"] == pending["action_sha256"] and
              consumption["approver"] == reviewer["actor"] and
              re.fullmatch(r"[0-9a-f]{64}", consumption["receipt_sha256"]), "exact consumption receipt")
        post("release-quality", lookup(pending), owner_token, (409,))

    with serve(binary, service, config, runtime, observer) as port:
        persisted = approval_record(post("status-quality", lookup(pending), owner_token))
        check(persisted["consumption"] == consumption, "durable consumption lost after restart")
        post("release-quality", lookup(pending), owner_token, (409,))
        second = proposal_view(post("request-quality", dict(proposal, approval_key="2" * 32), owner_token))
        check(second["id"] != pending["id"], "separate approval required")
        approval_record(post("approve-quality", action(second), reviewer_token))
        admin("role", scope=reviewer, role="approver", enabled=False)
        inbox(statuses=(403,))
        post("review-quality", lookup(second), reviewer_token, (403,))
        post("release-quality", lookup(second), owner_token, (403,))

    def events(scope):
        page = admin("audit", scope=scope, after=0, limit=1000)
        check(page["head"]["count"] == len(page["events"]), "incomplete scoped audit")
        check(all(item.encode() not in encoded(page) for item in FIELDS), "schema in audit")
        return page["events"]

    owner_events = events(owner)
    reviewer_events = events(reviewer)
    requested = [e for e in owner_events if e["kind"] == "approval_requested"]
    approved = [e for e in reviewer_events if e["kind"] == "approval_approved"]
    consumed = [e for e in owner_events if e["kind"] == "approval_consumed"]
    check([e["digest"] for e in requested] == [pending["action_sha256"], second["action_sha256"]] and
          [e["digest"] for e in approved] == [pending["action_sha256"], second["action_sha256"]] and
          [e["digest"] for e in consumed] == [consumption["receipt_sha256"]],
          "audit transitions duplicated or failed to bind immutable digests")
    check(any(e["outcome"] == "denied" for e in owner_events) and
          any(e["outcome"] == "denied" for e in reviewer_events), "missing denied decision audit")
    print("Passed native quality approval HTTP: exact report, export policy, separate reviewer, "
          "scope isolation, tampering refusal, immutable review, restart, single consumption, "
          "revocation and atomic audit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--runtime", type=Path, default=RUNTIME)
    args = parser.parse_args()
    os.umask(0o077)
    runtime = args.runtime.resolve(strict=True)
    command("/usr/bin/codesign", "--verify", "--strict", runtime.parents[2])
    with tempfile.TemporaryDirectory(prefix="approval-http-") as temporary:
        exercise(args.binary.resolve(strict=True), runtime, Path(temporary).resolve())
