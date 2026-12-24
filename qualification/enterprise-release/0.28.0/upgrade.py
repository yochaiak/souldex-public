"""Verify the stopped upgrade from Enterprise 0.27.0 to 0.28.0 and the way back, with an invented budget.

gateway  The published 0.25.0 replay, unchanged, for the two current editions. No data worker is needed.
finance  Two reviewed reports are released on 0.27.0. One reply is lost. After the upgrade both must be
         collected again exactly, from one use each. Physical copies must refuse the old receipts and
         calculate afresh. The rollback starts 0.27.0 on the copy that was kept before the upgrade.

Both editions are started only through their own guarded restore tool.
"""
import argparse
from contextlib import contextmanager
from copy import copy
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "0.25.0"))
import upgrade_replay as replay

check, OLD, NEW = replay.check, "0.27.0", "0.28.0"


def finance(old_kit, old_binary, new_kit, new_binary, runtime, runtime_pin, work):
    sys.path.insert(0, str(new_kit / "crates/enterprise/tests"))
    from safety_boundaries_http import ALPHA, BETA, BUDGET, Service, csv_body, oracle

    kits = {old_binary: old_kit, new_binary: new_kit}
    before = Service(old_binary, runtime, runtime_pin, work)
    owner, owner_token = before.person(ALPHA, "owner", ["member"])
    reviewer, reviewer_token = before.person(ALPHA, "reviewer", ["metric_reviewer", "approver"])
    other, other_token = before.person(BETA, "other", ["member"])
    body = csv_body(BUDGET)
    budget = before.source("budget", sha256(body).hexdigest(), (owner, reviewer, other), body)

    def copied(origin, name, binary, files):
        service = copy(origin)
        service.binary, service.home = binary, replay.cold_copy(origin.home, work / name, files)
        return service

    def approve_checkpoint(service, name):
        """This exercise plays the independent reviewer. An operator needs a second person here."""
        path = work / name
        authority = copied(service, name + "-authority", service.binary, replay.inventory(service.home))
        record = replay.capture(kits[service.binary], service.binary, replay.digest(service.binary), authority.home, service.config, path)
        return path, record

    def launch(service, checkpoint):
        return [*replay.command(kits[service.binary], "serve_restored.py", service.binary, service.home, service.config, checkpoint),
                "--approved-checkpoint-sha256", replay.digest(checkpoint), "--mode", "standalone", "--port", "0",
                "--runtime", runtime, "--trusted-manifest-sha256", runtime_pin]

    @contextmanager
    def guarded(service, checkpoint):
        with replay.running(launch(service, checkpoint), replay.digest(checkpoint), replay.digest(service.binary)) as port:
            service.port = port
            yield

    def calculate(service, name, period):
        lookup = dict(ALPHA, source=budget, metric_id="budget", metric_version=1, period=period, job_id=name)
        view = service.post("metrics/run", dict(lookup, idempotency_key=name), owner_token)
        check(view["result"] == oracle(BUDGET, budget, period, "ILS", "major"), "the calculated total is not exact")
        return lookup, view

    def approved(service, calculation, key):
        approval = service.post("approvals/request-finance", dict(lookup=calculation, approval_key=key * 32, ttl_seconds=900), owner_token)["approval"]
        lookup = dict(ALPHA, source=budget, approval_id=approval["id"])
        reviewed = service.post("approvals/review-finance", lookup, reviewer_token)["artifact_json"]
        service.post("approvals/approve-finance", dict(lookup, action_sha256=approval["action_sha256"]), reviewer_token)
        return lookup, approval, reviewed

    def collect(service, lookup, approval, reviewed):
        used = service.post("approvals/status-finance", lookup, owner_token)["consumption"]
        files = recover(service, lookup, approval, used)
        check(files["artifact_json"] == reviewed and files["consumption"] == used, "the collected files differ from the approved files")
        service.post("approvals/release-finance", lookup, owner_token, 409)
        check(service.uses(approval["id"]) == 1, "the approval was not used exactly once")
        return used

    def recover(service, lookup, approval, used, status=200):
        return service.post("approvals/recover-finance", dict(lookup=lookup, expected_artifact_sha256=approval["operation"]["artifact_sha256"],
                            expected_consumption_receipt_sha256=used["receipt_sha256"]), owner_token, status)

    def refuses_copied_receipts(service):
        for (lookup, approval, _), used in zip(reports, uses):
            check(recover(service, lookup, approval, used, 409) == dict(error="source_unverified"), "a copy reopened the old report")
        check(service.post("metrics/status", total, owner_token, 409) == dict(error="source_unverified"), "a copy reopened the old calculation")

    # 0.27.0: one report is delivered, the reply to the other one is lost after its first line.
    with before.running():
        before.approved_metric(ALPHA, budget, "budget", owner_token, reviewer_token)
        total, calculated = calculate(before, "total", "2025")
        previous, _ = calculate(before, "previous-year", "2024")
        reports = [approved(before, total, "a"), approved(before, previous, "b")]
        delivered = before.post("approvals/release-finance", reports[0][0], owner_token)
        check(delivered["artifact_json"] == reports[0][2], "0.27.0 released other files than the approved ones")
        connection = before.open("approvals/release-finance", reports[1][0], owner_token)
        check(connection.getresponse().status == 200, "the second release was refused")
        connection.close()
    preserved = replay.inventory(before.home)
    backup = copied(before, "preserved-027", old_binary, preserved)
    old_checkpoint, old_record = approve_checkpoint(before, "approved-027.json")

    # 0.28.0 on the original storage.
    after = copy(before)
    after.binary = new_binary
    checkpoint, record = approve_checkpoint(after, "approved-028.json")
    check(record == dict(old_record, gateway_version=NEW, gateway_sha256=replay.digest(new_binary)), "the two editions read a different authority")
    replay.refused(launch(after, old_checkpoint), b"invalid checkpoint schema", after.home, preserved)
    with guarded(after, checkpoint):
        uses = [collect(after, *report) for report in reports]
        check(uses[0] == delivered["consumption"], "the upgrade changed the record of the delivered report")
        check(after.post("metrics/status", total, owner_token) == calculated, "the upgrade changed the old calculation")
        calculate(after, "after-upgrade", "2025")
        after.post("metrics/status", total, other_token, 403)
    upgraded = replay.inventory(after.home)
    replay.refused(launch(after, checkpoint), b"restore has a different identity key observation", after.home, upgraded)
    restart, _ = approve_checkpoint(after, "approved-028-restart.json")
    with guarded(after, restart):
        check([collect(after, *report) for report in reports] == uses, "a restart changed the record of the reports")

    # A physical copy on 0.28.0. Its files are new objects, so old receipts must not be trusted.
    moved = copied(after, "copy-028", new_binary, replay.inventory(after.home))
    moved_checkpoint, _ = approve_checkpoint(moved, "approved-028-copy.json")
    with guarded(moved, moved_checkpoint):
        refuses_copied_receipts(moved)
        calculate(moved, "fresh-on-copy", "2025")

    # Back to 0.27.0, from the copy kept before the upgrade.
    back = copied(backup, "rollback-027", old_binary, preserved)
    with guarded(back, old_checkpoint):
        refuses_copied_receipts(back)
        back.post("metrics/status", dict(total, job_id="after-upgrade"), owner_token, 403)
        fresh, _ = calculate(back, "fresh-after-rollback", "2025")
        report = approved(back, fresh, "c")
        check(back.post("approvals/release-finance", report[0], owner_token)["artifact_json"] == report[2], "the rollback released other files")
        collect(back, *report)
    check(replay.inventory(backup.home) == preserved, "the preserved copy changed")
    return {
        "approved_reports_released_before_upgrade": len(reports),
        "release_replies_lost_before_upgrade": 1,
        "exact_reports_collected_after_upgrade": len(uses),
        "exact_reports_collected_after_second_guarded_restart": len(uses),
        "uses_per_approval": 1,
        "report_artifact_sha256": [approval["operation"]["artifact_sha256"] for _, approval, _ in reports],
        "earlier_edition_checkpoint_refused_before_listener": True,
        "stale_identity_observation_refused_before_listener": True,
        "old_receipts_on_a_physical_copy": "HTTP 409 source_unverified",
        "fresh_calculation_on_a_physical_copy": "exact",
        "rollback_used_preserved_copy": True,
        "rollback_fresh_report_approved_released_and_recovered": True,
        "work_done_after_the_upgrade_is_absent_after_rollback": True,
        "preserved_copy_unchanged": True,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ("old-kit", "old-binary", "new-kit", "new-binary", "runtime"):
        parser.add_argument("--" + name, required=True, type=lambda value: Path(value).resolve(strict=True))
    for name in ("old-pin", "new-pin", "runtime-pin"):
        parser.add_argument("--" + name, required=True, help="independently approved SHA-256")
    args = parser.parse_args()
    os.umask(0o077)
    replay.VERSIONS = OLD, NEW
    with tempfile.TemporaryDirectory(prefix="souldex-upgrade-") as scratch:
        work = Path(scratch).resolve()
        for part in ("gateway", "finance"):
            (work / part).mkdir()
        result = {"gateway": replay.verify(args.old_kit, args.old_binary, args.old_pin, args.new_kit, args.new_binary, args.new_pin, work / "gateway")}
        for module in ("gateway_http", "finance_http"):
            sys.modules.pop(module, None)
        replay.TENANTS = "alpha", "beta"
        result["finance"] = finance(args.old_kit, args.old_binary, args.new_kit, args.new_binary, args.runtime, args.runtime_pin, work / "finance")
    result.update(old_edition=OLD, new_edition=NEW, old_gateway_sha256=args.old_pin, new_gateway_sha256=args.new_pin,
                  worker_manifest_sha256=args.runtime_pin, synthetic=True)
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
