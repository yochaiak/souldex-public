"""Authenticated actor-scoped workspace and source discovery acceptance.

Run with python3.14 -IBS crates/enterprise/tests/session_http.py --binary BINARY
and optionally --runtime DATARUNTIME for the managed-worker branch.
Only synthetic identities, objects, and temporary loopback listeners are used.
"""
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
from gateway_http import DEFAULT, ISSUER, check, command, encoded, issuer, request, server
from quality_http import Observe, serve

GIB = 1024**3
MIB = 1024**2
WORK_A = "workspace-a"
WORK_B = "workspace-b"
FIELDS = ["id", "internal-column"]


def exercise(binary, runtime, directory, standalone_digest=None):
    root = directory / "service"
    config, sign = issuer(directory)
    sensitive = [str(root).encode(), ISSUER.encode(), b"Bearer ", b"private-cell-"]
    tokens = {}
    users = {}

    def admin(operation, **fields):
        raw = command(binary, "admin", root, data=encoded(dict(operation=operation, **fields)))
        check(all(item not in raw for item in sensitive), "private value in admin response")
        result = json.loads(raw)
        check(operation in ("account", "audit") or result == {"ok": True}, operation)
        return result

    def actor(tenant, workspace, subject, roles):
        key = tenant, subject
        if key not in users:
            users[key] = admin("account", tenant=tenant, issuer=ISSUER, subject=subject,
                               enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=workspace, actor=users[key])
        for role in roles:
            admin("role", scope=scope, role=role, enabled=True)
        if subject not in tokens:
            tokens[subject] = sign(subject)
            sensitive.extend([subject.encode(), tokens[subject].encode()])
        return scope

    def source(tenant, workspace, item_id, *, expires=None, revision=1):
        content = f"id,internal-column\n1,private-cell-{tenant}-{workspace}-{item_id}-{revision}\n2,\n".encode()
        version = hashlib.sha256(content).hexdigest()
        path = root / "objects" / version
        if not path.exists():
            path.write_bytes(content)
        ref = dict(id=item_id, version=version, acl_revision=revision)
        admin("source", tenant=tenant, workspace=workspace, source=ref,
              valid_until=int(time.time()) + 600 if expires is None else expires)
        return ref

    def grant(scope, ref, *, read=True, analyze=False, export=False):
        admin("grant", scope=scope, source=ref, read=read, analyze=analyze, export=export)

    alice_name = "directory-session-alice"
    peer_name = "directory-session-peer"
    reviewer_name = "directory-session-reviewer"
    auditor_name = "directory-session-auditor"
    alice = actor("alpha", WORK_A, alice_name, ["member", "auditor"])
    elsewhere = actor("alpha", WORK_B, alice_name, ["approver"])
    twin = actor("beta", WORK_A, alice_name, ["member"])
    peer = actor("alpha", WORK_A, peer_name, ["member"])
    auditor = actor("alpha", WORK_A, auditor_name, ["auditor", "operator"])
    reviewer = actor("alpha", WORK_A, reviewer_name, ["approver", "metric_reviewer"])
    actor("other-tenant", "private-workspace", peer_name, ["member"])
    actor("hidden-account", "without-role", alice_name, [])
    actor("disabled-account", "private-workspace", alice_name, ["member"])
    admin("account", tenant="disabled-account", issuer=ISSUER, subject=alice_name, enabled=False)
    actor("reactivated-account", "private-workspace", alice_name, ["member"])
    admin("account", tenant="reactivated-account", issuer=ISSUER, subject=alice_name, enabled=False)
    admin("account", tenant="reactivated-account", issuer=ISSUER, subject=alice_name, enabled=True)
    token = tokens[alice_name]
    check(alice["actor"] == twin["actor"] and alice["actor"] != peer["actor"], "principal fixture")

    read = source("alpha", WORK_A, "a-read")
    analysis = source("alpha", WORK_A, "b-analysis")
    full = source("alpha", WORK_A, "c-full")
    grant(alice, read)
    grant(alice, analysis, analyze=True)
    grant(alice, full, analyze=True, export=True)
    grant(auditor, full, analyze=True, export=True)
    grant(reviewer, read)
    expired = source("alpha", WORK_A, "d-expired", expires=int(time.time()))
    grant(alice, expired, analyze=True, export=True)
    old = source("alpha", WORK_A, "e-stale")
    grant(alice, old, analyze=True)
    source("alpha", WORK_A, "e-stale", revision=2)
    hidden = source("alpha", WORK_A, "f-peer")
    grant(peer, hidden, analyze=True)
    unread = source("alpha", WORK_A, "g-unread")
    grant(alice, unread, read=False)
    revoked = source("alpha", WORK_A, "h-revoked")
    grant(alice, revoked, analyze=True, export=True)
    admin("revoke", tenant="alpha", workspace=WORK_A, id=revoked["id"])

    other_source = source("alpha", WORK_B, "a-read")
    grant(elsewhere, other_source, analyze=True, export=True)
    twin_source = source("beta", WORK_A, "a-read")
    grant(twin, twin_source, analyze=True)

    def post(port, route, body, user_token, status=200, error=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=40)
        try:
            headers = {"Content-Type": "application/json"}
            if user_token is not None:
                headers["Authorization"] = "Bearer " + user_token
            connection.request("POST", "/v1/session/" + route, encoded(body), headers)
            response = connection.getresponse()
            raw = response.read(256*1024 + 1)
            check(len(raw) <= 256*1024 and all(item not in raw for item in sensitive),
                  "sensitive session response")
            check(response.status == status, f"session {route} expected {status}, got {response.status}")
            result = json.loads(raw)
            if status != 200:
                check(result == {"error": error}, f"session {route}: unexpected error")
            return result
        finally:
            connection.close()

    capability_keys = {
        "runtime_configured", "source_integrity", "csv_quality", "csv_schema_discovery",
        "jsonl_schema_discovery", "jsonl_schema_comparison", "finance_metrics", "investigations", "saved_comparison_tasks",
        "reconciliations", "record_reconciliations", "grouped_record_reconciliations",
        "document_search", "pdf_search", "mixed_document_search", "document_search_reopen",
        "document_report_exports", "document_comparison_exports", "document_format_detection",
        "quality_approvals", "finance_exports", "grouped_report_exports", "workspace_audit",
        "metric_catalog", "directory_role_resolution", "connector_scheduling", "model_inference", "model_planning",
        "job_slots", "threads", "reservation_bytes", "worker_rss_limit_bytes",
        "duckdb_memory_bytes", "internal_disk_reserve_bytes", "worker_timeout_seconds",
        "finance_spill_configured", "finance_spill_max_job_bytes", "finance_spill_memory_bytes",
        "service_version",
    }

    def capabilities(value, managed):
        check(set(value) == capability_keys, "configured capability fields")
        check(value["runtime_configured"] is managed and value["source_integrity"] is True and
              value["csv_quality"] is managed and value["csv_schema_discovery"] is managed and value["finance_metrics"] is managed and value["investigations"] is managed and value["reconciliations"] is managed and value["record_reconciliations"] is managed and
              value["quality_approvals"] is managed and value["finance_exports"] is managed and value["document_search"] is True and value["pdf_search"] is managed and value["workspace_audit"] is True and
              value["metric_catalog"] is True and value["directory_role_resolution"] is True and value["connector_scheduling"] is True and
              value["jsonl_schema_discovery"] is True and value["jsonl_schema_comparison"] is True and value["saved_comparison_tasks"] is managed and
              value["grouped_record_reconciliations"] is managed and value["grouped_report_exports"] is managed and
              value["mixed_document_search"] is managed and value["document_search_reopen"] is True and
              value["document_report_exports"] is True and value["document_comparison_exports"] is True and
              value["document_format_detection"] is True and
              value["model_inference"] is False and value["model_planning"] is False,
              "actual configured operations")
        check(value["job_slots"] == 1 and value["threads"] == 1 and
              value["reservation_bytes"] == (GIB if managed else 8*MIB), "configured admission budget")
        check(value["finance_spill_configured"] is False and
              value["finance_spill_max_job_bytes"] is None and value["finance_spill_memory_bytes"] is None,
              "spill requires explicit administrator configuration")
        if managed:
            check(value["worker_rss_limit_bytes"] == 768*MIB and value["duckdb_memory_bytes"] == 512*MIB
                  and value["internal_disk_reserve_bytes"] == 20*GIB and
                  value["worker_timeout_seconds"] == 120, "managed worker configuration")
        else:
            check(all(value[key] is None for key in ("worker_rss_limit_bytes", "duckdb_memory_bytes",
                  "internal_disk_reserve_bytes", "worker_timeout_seconds")), "integrity-only limits")
        check(isinstance(value["service_version"], str) and value["service_version"].count(".") >= 2,
              "service version")

    def memberships(port, user_token, limit=1, managed=False):
        cursor = None
        result = []
        for _ in range(12):
            query = {"limit": limit}
            if cursor is not None:
                query["after"] = cursor
            page = post(port, "workspaces", query, user_token)
            check(set(page) == {"actor", "memberships", "next", "capabilities"}, "workspace page shape")
            capabilities(page["capabilities"], managed)
            for membership in page["memberships"]:
                check(set(membership) == {"tenant", "workspace", "roles", "policy_revision",
                                          "valid_until", "workspace_actions"}, "membership shape")
                check(membership["policy_revision"] > 0 and membership["valid_until"] > int(time.time()),
                      "current workspace revision and expiration")
            check(len(page["memberships"]) <= limit, "workspace page bound")
            result.extend(page["memberships"])
            cursor = page["next"]
            if cursor is None:
                return page["actor"], result
            last = page["memberships"][-1]
            check(cursor == {key: last[key] for key in ("tenant", "workspace")}, "workspace cursor")
        raise AssertionError("workspace pagination did not terminate")

    def source_query(membership, *, limit=2, after=None):
        payload = dict(tenant=membership["tenant"], workspace=membership["workspace"],
                       expected_revision=membership["policy_revision"], limit=limit)
        if after is not None:
            payload["after"] = after
        return payload

    def source_page(port, membership, user_token, expected, *, limit=2, after=None):
        reply = post(port, "sources", source_query(membership, limit=limit, after=after), user_token)
        check(set(reply) == {"tenant", "workspace", "policy_revision", "valid_until", "sources", "next"},
              "source response shape")
        check(reply["tenant"] == membership["tenant"] and reply["workspace"] == membership["workspace"] and
              reply["policy_revision"] == membership["policy_revision"], "selected workspace binding")
        check(len(reply["sources"]) <= limit and reply["valid_until"] > int(time.time()), "fresh source page")
        actual = [(entry["source"], entry["actions"]) for entry in reply["sources"]]
        check(actual == expected, "exact source/action visibility")
        for entry in reply["sources"]:
            check(set(entry) == {"source", "actions", "valid_until"} and
                  int(time.time()) < entry["valid_until"] <= membership["valid_until"],
                  "source validity")
        if reply["sources"]:
            check(reply["valid_until"] == min(e["valid_until"] for e in reply["sources"]),
                  "source page freshness")
        if reply["next"] is not None:
            check(reply["next"] == reply["sources"][-1]["source"]["id"], "source cursor")
        return reply

    def job_query(ref, job_id):
        return dict(tenant="alpha", workspace=WORK_A, source=ref, job_id=job_id, idempotency_key=job_id)

    with server(binary, root, config) as port:
        post(port, "workspaces", {"limit": 1}, None, 401, "authentication_required")
        post(port, "workspaces", {"limit": 0}, token, 400, "invalid_request")
        post(port, "workspaces", {"limit": 101}, token, 400, "invalid_request")
        actor_id, all_memberships = memberships(port, token)
        check(actor_id == alice["actor"], "authenticated actor")
        check([(m["tenant"], m["workspace"], set(m["roles"])) for m in all_memberships] ==
              [("alpha", WORK_A, {"member", "auditor"}), ("alpha", WORK_B, {"approver"}),
               ("beta", WORK_A, {"member"})], "actor-scoped memberships")
        check(all_memberships[0]["workspace_actions"] == ["inspect_audit"] and
              all_memberships[1]["workspace_actions"] == [], "actual workspace action flags")
        first, other, same_id_other_tenant = all_memberships
        page = source_page(port, first, token,
                           [(read, ["read"]), (analysis, ["read", "analyze", "submit_job"])])
        check(page["next"] == analysis["id"], "first page continuation")
        last = source_page(port, first, token, [(full, ["read", "analyze", "submit_job", "export"])],
                           after=page["next"])
        check(last["next"] is None, "source page end")
        source_page(port, other, token, [(other_source, ["approve_operation"])])
        source_page(port, same_id_other_tenant, token, [(twin_source, ["read", "analyze", "submit_job"])])
        _, auditor_membership = memberships(port, tokens[auditor_name])
        source_page(port, auditor_membership[0], tokens[auditor_name], [])
        _, reviewer_membership = memberships(port, tokens[reviewer_name])
        source_page(port, reviewer_membership[0], tokens[reviewer_name],
                    [(read, ["approve_operation", "approve_metric"])])
        post(port, "sources", dict(source_query(first), workspace="private-workspace"), token,
             403, "authorization_denied")
        post(port, "sources", dict(source_query(first), tenant="other-tenant"), token,
             403, "authorization_denied")
        post(port, "sources", dict(source_query(first), after="bad cursor"), token,
             400, "invalid_request")
        verified = request(port, "verify-source", job_query(analysis, "allowed"), token)
        check(verified["verified_sha256"] == analysis["version"], "advertised submit action works")
        request(port, "verify-source", job_query(read, "read-only-denied"), token, 403,
                "authorization_denied")
        request(port, "verify-source", job_query(full, "auditor-denied"), tokens[auditor_name], 403,
                "authorization_denied")
        request(port, "verify-source", job_query(read, "reviewer-denied"), tokens[reviewer_name], 403,
                "authorization_denied")

    if runtime is not None:
        with serve(binary, root, config, runtime, Observe(), standalone_digest=standalone_digest) as port:
            _, managed_memberships = memberships(port, token, managed=True)
            check(managed_memberships == all_memberships, "managed mode changed source membership")
            source_page(port, first, token,
                        [(read, ["read"]), (analysis, ["read", "analyze", "submit_job"])])
            quality = request(port, "quality-csv", dict(job_query(analysis, "native-quality"), header=True,
                                                       fields=FIELDS), token)
            check(quality["state"] == "completed" and quality["result"] == {
                "version": analysis["version"], "rows": "2", "header": True,
                "fields": [{"name": FIELDS[0], "present": "2", "missing": "0"},
                           {"name": FIELDS[1], "present": "1", "missing": "1"}],
            }, "advertised managed action reaches exact native worker")

    with server(binary, root, config) as port:
        # Refresh only the ACL deadline. All other source facts remain stable,
        # but the tenant policy revision must invalidate any existing cursor.
        admin("source", tenant="alpha", workspace=WORK_A, source=read, valid_until=int(time.time()) + 620)
        post(port, "sources", source_query(first, after=page["next"]), token, 409, "policy_stale")
        _, fresh_memberships = memberships(port, token)
        refreshed = fresh_memberships[0]
        check(refreshed["policy_revision"] > first["policy_revision"], "membership revision refresh")
        source_page(port, refreshed, token,
                    [(read, ["read"]), (analysis, ["read", "analyze", "submit_job"])])
        # Removing Member leaves the Auditor membership, but every source
        # disappears. Removing the final role denies the workspace entirely.
        admin("role", scope=alice, role="member", enabled=False)
        post(port, "sources", source_query(refreshed), token, 409, "policy_stale")
        _, limited = memberships(port, token)
        check(limited[0]["roles"] == ["auditor"], "remaining role")
        source_page(port, limited[0], token, [])
        admin("role", scope=alice, role="auditor", enabled=False)
        post(port, "sources", source_query(limited[0]), token, 403, "authorization_denied")
        _, reduced = memberships(port, token)
        check([(m["tenant"], m["workspace"]) for m in reduced] ==
              [("alpha", WORK_B), ("beta", WORK_A)], "revoked membership was still discoverable")
        # Independent tenant remains exactly authorized.
        source_page(port, reduced[1], token, [(twin_source, ["read", "analyze", "submit_job"])])

    for scope in (alice, elsewhere, twin, auditor, reviewer):
        audit = admin("audit", scope=scope, after=0, limit=1000)
        check(audit["head"]["count"] == len(audit["events"]), "scoped audit chain")
        check(FIELDS[1].encode() not in encoded(audit), "schema in discovery audit")
        check(all(event["scope"] == scope for event in audit["events"]), "audit scope identity")
        for operation in ("discover_workspace", "discover_sources"):
            check(any(event["operation"] == operation and event["outcome"] == "allowed" and
                      event["source_binding"] is None for event in audit["events"]),
                  "successful discovery audit missing")
    own_audit = admin("audit", scope=alice, after=0, limit=1000)
    check(any(e["operation"] == "discover_sources" and e["outcome"] == "denied" for e in own_audit["events"]),
          "revoked or stale discovery denial missing from audit")
    print("Passed authenticated session HTTP discovery: workspace/source isolation, capability parity, "
          "pagination, stale ACL revision, live role revocation, configured limits and scoped audit" +
          ("; actual managed quality worker verified" if runtime is not None else ""))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--runtime", type=Path)
    parser.add_argument("--standalone-digest")
    args = parser.parse_args()
    os.umask(0o077)
    runtime = args.runtime.resolve(strict=True) if args.runtime else None
    if runtime and args.standalone_digest is None:
        command("/usr/bin/codesign", "--verify", "--strict", runtime.parents[2])
    with tempfile.TemporaryDirectory(prefix="session-http-") as temporary:
        exercise(args.binary.resolve(strict=True), runtime, Path(temporary).resolve(), args.standalone_digest)
