"""Two-source governed aggregate comparison through the signed managed gateway."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal, localcontext
import hashlib
import http.client
import json
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import Observe, serve

SCOPE = dict(tenant="reconciliation-tenant", workspace=WORKSPACE)
MARKER = "private-two-source-row"


def exercise(binary, runtime, directory, upgraded_runtime=None, previous_binary=None):
    config, sign = issuer(directory)
    home = directory / "service"
    observer = Observe()
    sensitive = [MARKER.encode(), str(home).encode()]

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(value not in raw for value in sensitive), "private administrative output")
        return json.loads(raw)

    def actor(subject, role):
        value = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=value)
        if role:
            admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        sensitive.append(token.encode())
        return scope, token

    owner, owner_token = actor("reconciliation-owner", "member")
    reviewer, reviewer_token = actor("reconciliation-reviewer", "metric_reviewer")
    partial, partial_token = actor("reconciliation-partial", "member")

    def register(name, rows=None):
        if rows is None:
            block = bytes(1024 * 1024)
            sha = hashlib.sha256()
            for _ in range(512):
                sha.update(block)
            version = sha.hexdigest()
        else:
            data = csv_body(rows)
            version = hashlib.sha256(data).hexdigest()
        path = home / "objects" / version
        if rows is None:
            with path.open("xb") as stream:
                stream.truncate(512 * len(block))
            check(path.stat().st_blocks * 512 < len(block), "live fixture is not sparse")
        elif not path.exists():
            path.write_bytes(data)
        path.chmod(0o400)
        source = dict(id=name, version=version, acl_revision=1)
        admin("source", **SCOPE, source=source, valid_until=int(time.time())+600)
        for scope in (owner, reviewer):
            admin("grant", scope=scope, source=source, read=True, analyze=scope == owner, export=False)
        return source

    baseline_rows = [("b1", "9007199254740993.123456789012", "ILS", "2025", MARKER),
                     ("b2", "-2.123456789012", "ILS", "2025", MARKER),
                     ("b3", "50", "USD", "2025", ""), ("b4", "2.50", "ILS", "2026", ""),
                     ("b5", "-2.50", "ILS", "2026", "")]
    comparison_rows = [("c1", "-9007199254740993.000000000001", "ILS", "2025", MARKER),
                       ("c2", "100", "USD", "2025", ""), ("c3", "1.75", "ILS", "2024", "")]
    baseline = register("budget", baseline_rows)
    comparison = register("actual", comparison_rows)
    failure = register("invalid-ledger", [("duplicate", "5", "ILS", "2025", MARKER),
                                           ("duplicate", "3", "USD", "2024", "")])
    sparse = register("sparse-cancellation")
    admin("grant", scope=partial, source=baseline, read=True, analyze=True, export=False)
    admin("grant", scope=partial, source=comparison, read=True, analyze=False, export=False)

    def post(port, route, body, token=owner_token, status=200, error=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            connection.request("POST", "/v1/" + route, encoded(body),
                               {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            reply = connection.getresponse()
            raw = reply.read(512 * 1024 + 1)
            expected = status if isinstance(status, tuple) else (status,)
            check(reply.status in expected and len(raw) <= 512 * 1024 and all(piece not in raw for piece in sensitive),
                  f"{route}: expected {status}, received {reply.status}: {raw[:100]!r}")
            result = json.loads(raw)
            if reply.status != 200:
                check(set(result) == {"error"}, "unsafe error body")
                if error is not None:
                    check(result["error"] == error, f"unexpected error {result}")
            return result
        finally:
            connection.close()

    def approve(port, source, name, **kwargs):
        draft = post(port, "metrics/propose", dict(SCOPE, id=name, expected_version=None,
                    definition=definition(source, name=name, **kwargs)))
        approved = post(port, "metrics/approve", dict(SCOPE, source=source, id=name, version=draft["version"],
                         definition_sha256=draft["definition_sha256"]), reviewer_token)
        check(approved["active"] and approved["definition_sha256"] == draft["definition_sha256"], "approval")
        return dict(source=source, metric_id=name, metric_version=draft["version"], definition_sha256=draft["definition_sha256"])

    def revision(port):
        workspace = post(port, "session/workspaces", {"limit": 10})
        check(workspace["capabilities"]["reconciliations"] is True, "configured reconciliation availability")
        return workspace["memberships"][0]["policy_revision"]

    def submit(port, operation, plan, **kwargs):
        return post(port, "reconciliations/"+operation, plan, **kwargs)

    def claims():
        events = admin("audit", scope=owner, after=0, limit=1000)["events"]
        return [event for event in events if event["kind"] == "claimed"]

    def complete(answer, plan, expected_left, expected_right):
        check(answer["state"] == "completed" and answer["reconciliation_id"] == plan["reconciliation_id"] and
              answer["policy_revision"] == plan["policy_revision"] and len(answer["children"]) == 2 and
              len({child["job_id"] for child in answer["children"]}) == 2, "complete comparison binding")
        receipts = []
        for index, (key, expected) in enumerate((("baseline", expected_left), ("comparison", expected_right))):
            evidence = answer[key]
            view = evidence["receipt"]
            operand = plan[key]
            check(evidence["source"] == operand["source"] and view["result"] == expected and
                  view["metric_id"] == operand["metric_id"] and view["metric_version"] == operand["metric_version"] and
                  view["definition_sha256"] == operand["definition_sha256"] and view["state"] == "completed" and
                  view["policy_revision"] == plan["policy_revision"] and answer["children"][index]["job_id"] == view["job_id"] and
                  re.fullmatch("[a-f0-9]{64}", view["receipt_sha256"]), "verified independent child evidence")
            path = home / "receipts" / (view["receipt_sha256"] + ".json")
            raw = path.read_bytes()
            check(hashlib.sha256(raw).hexdigest() == view["receipt_sha256"] and all(value not in raw for value in sensitive), "immutable receipt")
            stored = json.loads(raw)
            check(stored["report"] == expected and stored["definition_sha256"] == operand["definition_sha256"], "stored report binding")
            receipts.append((path, raw, stored["runtime_sha256"]))
        with localcontext() as context:
            context.prec = 80
            if expected_left["sum"] is None or expected_right["sum"] is None:
                difference = None
            else:
                delta = Decimal(expected_right["sum"])-Decimal(expected_left["sum"])
                difference = ("+" if delta > 0 else "") + format(delta, ".12f")
        check(answer["difference"] == difference, "independent signed decimal difference")
        return receipts

    def hidden(view, state):
        check(view["state"] == state and all(view[key] is None for key in ("baseline", "comparison", "difference")),
              "partial or cancelled result disclosed data")

    with serve(previous_binary or binary, home, config, runtime, observer, allow_warning=True) as port:
        left = approve(port, baseline, "approved-budget")
        right = approve(port, comparison, "approved-actual")
        incompatible = approve(port, comparison, "foreign-units", currency="USD")
        retiring = approve(port, comparison, "retire-during-comparison")
        invalid = approve(port, failure, "duplicate-rows")
        slow = approve(port, sparse, "sparse-source")
        plan = dict(SCOPE, policy_revision=revision(port), reconciliation_id="reconciliation-complete", period="2025",
                    baseline=left, comparison=right)
        expected_left = oracle(baseline_rows, baseline, "2025", "ILS", "major")
        expected_right = oracle(comparison_rows, comparison, "2025", "ILS", "major")
        hidden(submit(port, "status", plan), "not_started")
        initial_claims = len(claims())
        submit(port, "run", plan, token=partial_token, status=403)
        submit(port, "run", dict(plan, comparison=incompatible), status=409, error="metric_unverified")
        submit(port, "run", dict(plan, comparison=dict(right, definition_sha256="0"*64)), status=409)
        submit(port, "run", dict(plan, comparison=left), status=400)
        submit(port, "run", dict(plan, policy_revision=plan["policy_revision"]-1), status=409, error="policy_stale")
        check(len(claims()) == initial_claims, "invalid/disallowed parent admitted a child")
        answer = submit(port, "run", plan)
        receipts = complete(answer, plan, expected_left, expected_right)
        check(len(claims()) == initial_claims+2, "exactly two verified jobs")
        check(submit(port, "status", plan) == answer and submit(port, "run", plan) == answer and
              len(claims()) == initial_claims+2, "status and replay without new work")
        submit(port, "run", dict(plan, period="2024"), status=409, error="job_conflict")

        no_match = dict(plan, reconciliation_id="no-matching-rows", period="2026")
        complete(submit(port, "run", no_match), no_match,
                 oracle(baseline_rows, baseline, "2026", "ILS", "major"), oracle(comparison_rows, comparison, "2026", "ILS", "major"))

        failed = dict(plan, reconciliation_id="failed-second-child", comparison=invalid)
        submit(port, "run", failed, status=(409, 503))
        interrupted = submit(port, "status", failed)
        hidden(interrupted, "failed")
        check(interrupted["children"][0]["state"] == "completed" and interrupted["children"][1]["state"] == "failed", "durable child states on failure")

        cancelled = dict(plan, reconciliation_id="cancelled-before-run")
        hidden(submit(port, "cancel", cancelled), "cancelled")
        hidden(submit(port, "status", cancelled), "cancelled")
        submit(port, "run", cancelled, status=409, error="job_conflict")

        live = dict(plan, reconciliation_id="live-cancel", baseline=slow)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(submit, port, "run", live, status=(403, 409, 503))
            deadline = time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic() < deadline, "did not observe live reconciliation")
                view = submit(port, "status", live)
                if view["state"] == "running":
                    hidden(view, "running")
                    break
                time.sleep(0.005)
            hidden(submit(port, "cancel", live), "cancelled")
            future.result(timeout=15)
        hidden(submit(port, "status", live), "cancelled")
        retire_plan = dict(plan, reconciliation_id="live-retirement", baseline=slow, comparison=retiring)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(submit, port, "run", retire_plan, status=(403, 409))
            deadline = time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic() < deadline, "did not observe live metric retirement worker")
                view = submit(port, "status", retire_plan)
                if view["state"] == "running":
                    break
                time.sleep(0.005)
            retired = post(port, "metrics/retire", dict(SCOPE, source=retiring["source"], id=retiring["metric_id"],
                           version=retiring["metric_version"]), reviewer_token)
            check(retired["retired"] and revision(port) == plan["policy_revision"], "metric retirement changed policy fixture")
            future.result(timeout=15)
        retired_status = submit(port, "status", retire_plan)
        hidden(retired_status, "failed")
        check(retired_status["children"][0]["state"] == "failed" and retired_status["children"][1]["state"] is None,
              "retired other metric did not fence first child")
        claims_before_restart = len(claims())

    with serve(binary, home, config, upgraded_runtime or runtime, observer, allow_warning=True) as port:
        check(submit(port, "run", plan) == answer and len(claims()) == claims_before_restart,
              "historical replay after restart/runtime upgrade")
        check(all(path.read_bytes() == raw for path, raw, _ in receipts), "old receipt bytes changed")
        hidden(submit(port, "status", live), "cancelled")
        hidden(submit(port, "status", failed), "failed")
        hidden(submit(port, "status", retire_plan), "failed")
        fresh = dict(plan, reconciliation_id="fresh-after-restart")
        new_receipts = complete(submit(port, "run", fresh), fresh, expected_left, expected_right)
        if upgraded_runtime:
            check(all(before[2] != after[2] for before, after in zip(receipts, new_receipts)), "new runtime not bound to fresh receipts")

        # Revoke the other source while the first source's hash is streaming.
        # The first child cannot earn a receipt while the parent lacks its
        # second source, even though the first source's own grant is kept.
        revoke = dict(plan, reconciliation_id="cross-source-revocation", baseline=slow)
        source_status = admin("source_acl_status", **SCOPE, source_id=comparison["id"])
        now = int(time.time())
        acl = dict(expected_source=source_status["source"], expected_policy_revision=source_status["policy_revision"],
                   observed_at=now, valid_until=now+300, complete=True, grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(submit, port, "run", revoke, status=(403, 409, 503))
            deadline = time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline, "did not observe cross-source revocation worker")
                view = submit(port, "status", revoke)
                if view["state"] == "running":
                    revoked_child = view["children"][0]["job_id"]
                    break
                time.sleep(0.005)
            admin("source_acl_snapshot", **SCOPE, snapshot=acl)
            future.result(timeout=15)
        submit(port, "status", plan, status=403)
        events = admin("audit", scope=owner, after=0, limit=1000)["events"]
        check(not any(event["kind"] == "completed" and event["resource"] == revoked_child for event in events),
              "revoked parent allowed first child completion")
    print("Passed governed two-source reconciliation: exact totals/delta, zero/no match, independent approvals, all-source admission, child receipts, failures, replay/restart, cancellation and cross-source ACL revocation.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--upgraded-runtime", type=Path)
    parser.add_argument("--previous-binary", type=Path, help="gateway that creates the original receipts before candidate restart")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-reconciliation-") as temporary:
        exercise(args.binary.resolve(), args.runtime.resolve(), Path(temporary),
                 args.upgraded_runtime.resolve() if args.upgraded_runtime else None,
                 args.previous_binary.resolve() if args.previous_binary else None)
