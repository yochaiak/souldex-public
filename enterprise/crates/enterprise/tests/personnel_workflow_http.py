"""Qualify a governed synthetic personnel reconciliation and approved export."""

import argparse
from collections import defaultdict
from contextlib import closing, contextmanager
import csv
from datetime import date
from decimal import Decimal, localcontext
from hashlib import sha256
import http.client
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from zipfile import ZipFile


HARD_STORAGE_FLOOR = 20 * 2**30 + 48 * 2**20
DAYS = ("2025-05-30", "2025-06-30")
CURRENCY = "ILS"
SYNTHETIC = "private-personnel-fixture-"
PARENT_FIELDS = ("Assignment key", "Entitlement", "Currency", "Payroll day", "Staff reference", "Effective from")
CHILD_FIELDS = ("Transfer key", "Actual payment", "Currency", "Payroll day", "Assignment reference", "Posting day")
GATEWAY_FILES = ("gateway_http", "quality_http")


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def digest(raw):
    return sha256(raw).hexdigest()


def csv_bytes(fields, rows):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\n")
    writer.writerow(fields)
    writer.writerows(rows)
    return stream.getvalue().encode()


def fixture():
    previous, current = DAYS
    # The staff ID survives the amendment. The approved versioned assignment
    # changes. Payments explicitly reference a version and are never relinked.
    parents = [
        ("A-v1", "100.100000000001", "ILS", previous, "staff-A", "2025-04-15"),
        ("A-v2", "125.250000000001", "ILS", current, "staff-A", "2025-06-15"),
        ("B-v1", "80.01", "ILS", current, "staff-B", "2025-01-01"),
        ("C-v1", "44.44", "ILS", current, "staff-C", "2025-02-02"),
        ("D-v1", "9007199254740993.123456789012", "ILS", current, "staff-D", "2025-01-01"),
        ("E-usd", "50", "USD", current, "staff-E", "2025-01-01"),
    ]
    children = [
        ("may-A", "100.100000000001", "ILS", previous, "A-v1", previous),
        ("jun-A-1", "83.250000000001", "ILS", current, "A-v2", "2025-06-25"),
        ("jun-A-2", "42", "ILS", current, "A-v2", current),
        ("jun-B", "82.01", "ILS", current, "B-v1", current),
        ("jun-D", "9007199254740993.123456789012", "ILS", current, "D-v1", current),
        ("stale-A", "0.80", "ILS", current, "A-v1", current),
        ("unknown", "2.20", "ILS", current, "not-in-roster", current),
        ("excluded-usd", "11", "USD", current, "E-usd", current),
    ]
    parents = [(SYNTHETIC + key, value, unit, day, SYNTHETIC + staff, effective)
               for key, value, unit, day, staff, effective in parents]
    children = [(SYNTHETIC + key, value, unit, day, SYNTHETIC + parent, posted)
                for key, value, unit, day, parent, posted in children]
    duplicate = (*children, (children[0][0], "1", "USD", "2025-07-31", parents[0][0], "2025-07-31"))
    return {"personnel": (PARENT_FIELDS, parents), "payments": (CHILD_FIELDS, children),
            "ambiguous-payments": (CHILD_FIELDS, duplicate)}


def oracle(panel, sources, period):
    """Calculate expected aggregates and private row numbers without worker inputs."""
    parent_rows = panel["personnel"][1]
    child_rows = panel["payments"][1]
    for rows in (parent_rows, child_rows):
        keys = {row[0] for row in rows}
        check(len(keys) == len(rows), "oracle input has a duplicate record key")
        check(all(date.fromisoformat(row[5]) <= date.fromisoformat(row[3]) for row in rows),
              "posting or approval begins after payroll day")
    baseline_amounts = {}
    payment_amounts = defaultdict(Decimal)
    attribution = defaultdict(lambda: dict(personnel=[], payments=[]))
    selected_parents = selected_children = 0
    for number, (key, amount, currency, day, _, _) in enumerate(parent_rows, start=1):
        if (currency, day) == (CURRENCY, period):
            baseline_amounts[key] = Decimal(amount)
            attribution[key]["personnel"].append(number)
            selected_parents += 1
    for number, (_, amount, currency, day, parent, _) in enumerate(child_rows, start=1):
        if (currency, day) == (CURRENCY, period):
            payment_amounts[parent] += Decimal(amount)
            attribution[parent]["payments"].append(number)
            selected_children += 1
    overlap = baseline_amounts.keys() & payment_amounts.keys()
    equal = {key for key in overlap if baseline_amounts[key] == payment_amounts[key]}
    matched_children = sum(len(attribution[key]["payments"]) for key in overlap)

    def amount_report(name, rows, values, selected):
        return dict(version=sources[name]["version"], period=period, currency=CURRENCY, scale="major",
                    total=str(len(rows)), distinct_keys=str(len(rows)), matched=str(selected),
                    excluded=str(len(rows) - selected), present=str(selected), missing="0",
                    sum=format(sum(values, Decimal(0)), ".12f") if selected else None)

    baseline = amount_report("personnel", parent_rows, baseline_amounts.values(), selected_parents)
    comparison = amount_report("payments", child_rows, payment_amounts.values(), selected_children)
    delta = Decimal(comparison["sum"]) - Decimal(baseline["sum"])
    result = dict(baseline=baseline, comparison=comparison, union_keys=str(len(attribution)),
                  matched_keys=str(len(overlap)), equal_amount_keys=str(len(equal)),
                  mismatched_amount_keys=str(len(overlap) - len(equal)),
                  baseline_only_keys=str(len(baseline_amounts.keys() - payment_amounts.keys())),
                  comparison_only_keys=str(len(payment_amounts.keys() - baseline_amounts.keys())),
                  joined_baseline_keys=str(len(baseline_amounts)), joined_comparison_keys=str(len(payment_amounts)),
                  intersection_keys=str(len(overlap)), intersection_equal_amount_keys=str(len(equal)),
                  joined_baseline_sum=baseline["sum"], joined_comparison_sum=comparison["sum"],
                  grouping=dict(comparison_group_key=CHILD_FIELDS[4], distinct_selected_groups=str(len(payment_amounts)),
                                joined_child_rows=str(selected_children), matched_child_rows=str(matched_children),
                                unmatched_child_rows=str(selected_children - matched_children),
                                independent_matched_child_rows=str(matched_children)))
    for key, rows in attribution.items():
        rows["classification"] = ("equal" if key in equal else "amount_mismatch" if key in overlap else
                                  "unpaid_entitlement" if key in baseline_amounts else "orphan_payment")
    return dict(report=result, difference=("+" if delta > 0 else "") + format(delta, ".12f"),
                private_attribution=dict(attribution))


def source_inputs():
    panel = fixture()
    objects = {name: csv_bytes(fields, rows) for name, (fields, rows) in panel.items()}
    sources = {name: dict(id=name, version=digest(raw), acl_revision=1) for name, raw in objects.items()}
    with localcontext() as context:
        context.prec = 80
        expectations = {day: oracle(panel, sources, day) for day in DAYS}
    first, last = (expectations[day] for day in DAYS)
    check(first["difference"] == "0.000000000000" and first["report"]["equal_amount_keys"] == "1",
          "previous amendment baseline control")
    check(last["difference"] == "-39.440000000000" and
          {key: last["report"][key] for key in ("equal_amount_keys", "mismatched_amount_keys",
                                               "baseline_only_keys", "comparison_only_keys")} ==
          dict(equal_amount_keys="2", mismatched_amount_keys="1", baseline_only_keys="1", comparison_only_keys="2"),
          "current effective date, amount and foreign reference controls")
    check(last["private_attribution"][SYNTHETIC + "A-v1"] ==
          dict(personnel=[], payments=[6], classification="orphan_payment"), "stale assignment must stay orphaned")
    ambiguous = panel["ambiguous-payments"][1]
    check(len({row[0] for row in ambiguous}) == len(ambiguous) - 1 and ambiguous[-1][2:4] == ("USD", "2025-07-31"),
          "duplicate control must be outside both selected dimensions")
    return objects, sources, expectations


def verify_export_csv(content, expected, sources, receipt_sha, record_runtime_sha):
    reader = csv.reader(io.StringIO(content, newline=""))
    check(next(reader) == ["field", "exact_value"], "approved CSV columns")
    rows = list(reader)
    values = dict(rows)
    check(len(rows) == len(values), "export CSV contains duplicate labels")
    check(values["comparison_minus_baseline"] == "decimal:" + expected["difference"] and
          values["baseline.source_version"] == "sha256:" + sources["personnel"]["version"] and
          values["comparison.source_version"] == "sha256:" + sources["payments"]["version"] and
          values["record_receipt_sha256"] == "sha256:" + receipt_sha and
          values["runtime_sha256"] == "sha256:" + record_runtime_sha, "export CSV pins or exact difference")

    def report_fields(prefix, expected_fields):
        fields = {}
        for name, value in expected_fields.items():
            field = prefix + "." + name
            if isinstance(value, dict):
                fields.update(report_fields(field, value))
            else:
                fields[field] = "null:no_matches" if value is None else "text:" + value
        return fields

    check({key: value for key, value in values.items() if key.startswith("verified.")} ==
          report_fields("verified", expected["report"]), "export CSV disagrees with the independent oracle")


def metric_definition(name, source, fields):
    text = {"kind": "text"}
    day = {"kind": "date"}
    types = (text, {"kind": "decimal", "precision": 38, "scale": 12}, text, day, text, day)
    return dict(name=name, source=source,
                schema=[dict(name=field, column_type=kind) for field, kind in zip(fields, types, strict=True)],
                record_key=fields[0], amount_column=fields[1],
                currency=dict(code=CURRENCY, scale="major", column=fields[2]),
                period=dict(column=fields[3], grain="day", value_type=day))


def stage_helpers(archive, archive_sha, scratch):
    verify_pin("source archive", archive, archive_sha)
    tests = scratch / "crates/enterprise/tests"
    tests.mkdir(parents=True)
    hashes = {}
    with ZipFile(archive) as zip_file:
        for module in GATEWAY_FILES:
            raw = zip_file.read(f"souldex-enterprise/crates/enterprise/tests/{module}.py")
            (tests / f"{module}.py").write_bytes(raw)
            hashes[module] = digest(raw)
    return tests, hashes


def fetch_offer(port, offer_sha):
    with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=15)) as client:
        client.request("GET", "/source")
        response = client.getresponse()
        raw = response.read(2 * 1024 * 1024 + 1)
        check(response.status == 200 and len(raw) <= 2 * 1024 * 1024 and digest(raw) == offer_sha,
              "gateway does not serve the matched source offer")


def exercise(binary, runtime, worker_sha, offer_sha, stage, objects, sources, expectations, checkpoint):
    from gateway_http import ISSUER, WORKSPACE, command, encoded, issuer
    from quality_http import Observe, serve

    scope = dict(tenant="synthetic-ministry-personnel", workspace=WORKSPACE)
    config, sign = issuer(stage)
    service = stage / "service"
    ban = [SYNTHETIC.encode(), str(stage).encode()]
    observer = Observe()

    def admin(operation, **fields):
        raw = command(binary, "admin", service, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in ban), f"unexpected data in admin response {operation}")
        return json.loads(raw)

    def person(subject, roles):
        actor = admin("account", tenant=scope["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        identity = dict(scope, actor=actor)
        for role in roles:
            admin("role", scope=identity, role=role, enabled=True)
        token = sign(subject)
        ban.append(token.encode())
        return identity, token

    owner, owner_token = person("payroll-officer", ("member",))
    reviewer, reviewer_token = person("independent-controller", ("metric_reviewer", "approver"))
    restricted, restricted_token = person("payments-only-analyst", ("member",))
    for name, source in sources.items():
        path = service / "objects" / source["version"]
        with path.open("xb") as stream:
            stream.write(objects[name])
        path.chmod(0o400)
        admin("source", **scope, source=source, valid_until=int(time.time()) + 600)
        admin("grant", scope=owner, source=source, read=True, analyze=True, export=name != "ambiguous-payments")
        admin("grant", scope=reviewer, source=source, read=True, analyze=False, export=False)
    admin("grant", scope=restricted, source=sources["payments"], read=True, analyze=True, export=False)

    def post(port, route, body, token=owner_token, expected=(200,)):
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=40)) as client:
            client.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            response = client.getresponse()
            cap = 512 * 1024
            data = response.read(cap + 1)
            check(response.status in expected and len(data) <= cap,
                  f"{route} expected {expected}, got HTTP {response.status}")
            check(all(marker not in data for marker in ban), f"{route} disclosed private fixture data")
            parsed = json.loads(data)
            if response.status != 200:
                check(set(parsed) == {"error"}, f"{route} failed response published data")
            return parsed

    def audit():
        return admin("audit", scope=owner, after=0, limit=1000)["events"]

    def claims():
        return [event["resource"] for event in audit() if event["kind"] == "claimed"]

    def consumption_events(identifier):
        return sum(event["kind"] == "approval_consumed" and event["resource"] == identifier for event in audit())

    def metric(port, name, fields):
        source = sources[name]
        definition = metric_definition(name, source, fields)
        proposed = post(port, "metrics/propose", dict(scope, id=name, expected_version=None, definition=definition))
        accepted = post(port, "metrics/approve", dict(scope, source=source, id=name, version=1,
                        definition_sha256=proposed["definition_sha256"]), reviewer_token)
        check(accepted["active"] and accepted["definition"] == definition, "reviewed source definition")
        return dict(source=source, metric_id=name, metric_version=1, definition_sha256=accepted["definition_sha256"])

    samples = {}
    checkpoint("synthetic_sources_and_roles_provisioned")
    with serve(binary, service, config, runtime, observer, standalone_digest=worker_sha) as port:
        checkpoint("loopback_health_verified")
        fetch_offer(port, offer_sha)
        personnel = metric(port, "personnel", PARENT_FIELDS)
        payments = metric(port, "payments", CHILD_FIELDS)
        ambiguous = metric(port, "ambiguous-payments", CHILD_FIELDS)
        checkpoint("exact_source_offer_and_metric_approvals_verified")
        session = post(port, "session/workspaces", {"limit": 10})
        check(session["capabilities"]["grouped_record_reconciliations"], "grouped reconciliation capability")
        revision = session["memberships"][0]["policy_revision"]
        plan = dict(scope, reconciliation_id="dated-roster", policy_revision=revision, period=DAYS[-1],
                    baseline=personnel, comparison=payments, comparison_group_key=CHILD_FIELDS[4])
        before = claims()
        post(port, "record-reconciliations/run", plan, restricted_token, (403,))
        check(claims() == before, "payments-only analyst was admitted")
        checkpoint("payments_only_denied_before_claim", http_status=403, claims=len(before))
        for period, identifier in zip(DAYS, ("earlier-roster", "dated-roster"), strict=True):
            selected = dict(plan, period=period, reconciliation_id=identifier)
            view = post(port, "record-reconciliations/run", selected)
            expected = expectations[period]
            check(view["state"] == "completed" and view["result"] == expected["report"] and
                  view["difference"] == expected["difference"] and view["baseline"] == personnel and
                  view["comparison"] == payments and claims() == before + [view["job_id"]],
                  "native grouped result must match the independent dated oracle and use one claim")
            before = claims()
            sha = view["receipt_sha256"]
            check(re.fullmatch("[a-f0-9]{64}", sha), "invalid record receipt pin")
            stored = (service / "receipts" / (sha + ".json")).read_bytes()
            check(digest(stored) == sha and all(marker not in stored for marker in ban),
                  "record receipt bytes or private boundary")
            record = json.loads(stored)
            check(record["report"] == expected["report"] and re.fullmatch(r"[a-f0-9]{64}", record["runtime_sha256"]) and
                  [obj["bytes"] for obj in record["objects"]] == [len(objects["personnel"]), len(objects["payments"])],
                  "record receipt was not bound to both objects")
            samples[period] = dict(job_id=view["job_id"], record_receipt_sha256=sha, difference=view["difference"],
                                   record_runtime_sha256=record["runtime_sha256"])
            checkpoint("native_exact_" + period, artifacts={f"record-receipt-{sha}.json": stored},
                       **samples[period])
        runtime_fingerprints = {sample["record_runtime_sha256"] for sample in samples.values()}
        check(len(runtime_fingerprints) == 1, "grouped execution runtime changed between dates")
        record_runtime_sha = runtime_fingerprints.pop()

        proposal = post(port, "approvals/request-grouped", dict(plan=plan, approval_key="a" * 32, ttl_seconds=180))
        approval = proposal["approval"]
        receipt_sha = samples[DAYS[-1]]["record_receipt_sha256"]
        check(proposal["record_receipt_sha256"] == receipt_sha and "artifact_json" not in proposal,
              "proposal is bound to the dated reconciliation without pre-release bytes")
        lookup = dict(scope, sources=[sources["personnel"], sources["payments"]], approval_id=approval["id"])
        request = dict(lookup, expected_record_receipt_sha256=receipt_sha)
        post(port, "approvals/release-grouped", request, expected=(409,))
        review = post(port, "approvals/review-grouped", lookup, reviewer_token)
        artifact_raw = review["artifact_json"].encode()
        check(digest(artifact_raw) == approval["operation"]["artifact_sha256"], "independent reviewer bytes")
        artifact = json.loads(artifact_raw)
        check(artifact["kind"] == "grouped-record-report-export-v1", "approved grouped export kind")
        files = {item["filename"]: item for item in artifact["files"]}
        check(set(files) == {"grouped-reconciliation.csv", "grouped-reconciliation-evidence.json"},
              "editable grouped export files")
        manifests = {item["filename"]: item for item in proposal["files"]}
        for name, file in files.items():
            raw = file["content"].encode()
            check(digest(raw) == file["sha256"] == manifests[name]["sha256"] and len(raw) == manifests[name]["bytes"],
                  "export exact manifest")
        proof = json.loads(files["grouped-reconciliation-evidence.json"]["content"])
        last = expectations[DAYS[-1]]
        check(proof["plan"] == plan and proof["report"] == last["report"] and
              proof["difference"] == last["difference"] and proof["record_receipt_sha256"] == receipt_sha and
              proof["runtime_sha256"] == record_runtime_sha,
              "export proof matches the independently checked snapshot")
        verify_export_csv(files["grouped-reconciliation.csv"]["content"], last, sources, receipt_sha,
                          record_runtime_sha)
        decision = dict(lookup=lookup, action_sha256=approval["action_sha256"])
        post(port, "approvals/approve-grouped", decision, expected=(403,))
        approved = post(port, "approvals/approve-grouped", decision, reviewer_token)
        check(approved["decision"]["approver"] == reviewer["actor"] != owner["actor"], "separate reviewer")
        released = post(port, "approvals/release-grouped", request)
        check(released["artifact_json"].encode() == artifact_raw, "release must match reviewed bytes")
        recovery = dict(lookup=request, expected_consumption_receipt_sha256=released["consumption"]["receipt_sha256"])
        live = post(port, "approvals/recover-grouped", recovery)
        check(live == released and consumption_events(approval["id"]) == 1,
              "live recovery changed bytes or consumed a second approval")
        checkpoint(
            "released_and_recovered_exact_approved_bytes",
            artifacts={"released-artifact.json": released["artifact_json"].encode(),
                       "reviewed-artifact.json": artifact_raw,
                       "live-recovered-artifact.json": live["artifact_json"].encode(),
                       **{name: file["content"].encode() for name, file in files.items()}},
            artifact_sha256=digest(artifact_raw),
            action_sha256=approval["action_sha256"],
            record_receipt_sha256=receipt_sha,
            consumption_sha256=recovery["expected_consumption_receipt_sha256"],
            ordered_source_versions=[source["version"] for source in lookup["sources"]],
            evidence_files={name: file["sha256"] for name, file in files.items()},
            consumption_events=1,
        )

    with serve(binary, service, config, runtime, observer, standalone_digest=worker_sha) as port:
        fetch_offer(port, offer_sha)
        restarted = post(port, "approvals/recover-grouped", recovery)
        check(restarted == released and consumption_events(approval["id"]) == 1,
              "restart changed the released bytes or consumed the approval twice")
        checkpoint("approved_bytes_recovered_after_restart",
                   artifacts={"restarted-artifact.json": restarted["artifact_json"].encode()},
                   artifact_sha256=digest(restarted["artifact_json"].encode()), consumption_events=1)
        bad_plan = dict(plan, reconciliation_id="ambiguous-transfer-key", comparison=ambiguous)
        def receipt_inventory():
            return {path.name: digest(path.read_bytes()) for path in (service / "receipts").iterdir()}

        receipts_before = receipt_inventory()
        error = post(port, "record-reconciliations/run", bad_plan, expected=(409,))
        # Duplicate source grain is rejected even when the duplicate row would be excluded.
        check(error == {"error": "metric_unverified"}, f"unexpected duplicate-key refusal: {error}")
        failed = post(port, "record-reconciliations/status", bad_plan)
        check(failed["state"] == "failed" and all(failed[key] is None for key in ("result", "difference", "receipt_sha256")),
              "duplicate outside selected payroll/currency had a result")
        check(claims() == before + [failed["job_id"]] and receipt_inventory() == receipts_before,
              "the duplicate must fail one claimed job without creating or changing a receipt")
        checkpoint("scope_and_ambiguous_key_controls_verified", duplicate_error=error["error"],
                   duplicate_job_id=failed["job_id"], claims_before=len(before),
                   claims_after=len(claims()), published_receipts=len(receipts_before))
        current = admin("source_acl_status", **scope, source_id=sources["personnel"]["id"])
        payments_before = admin("source_acl_status", **scope, source_id=sources["payments"]["id"])
        now = int(time.time())
        revoked = admin("source_acl_snapshot", **scope, snapshot=dict(expected_source=current["source"],
              expected_policy_revision=current["policy_revision"], observed_at=now, valid_until=now + 300,
              complete=True, grants=[]))
        payments_after = admin("source_acl_status", **scope, source_id=sources["payments"]["id"])
        check(current["grants"] == 2 and revoked["removed"] == 2 and revoked["status"]["grants"] == 0,
              "complete personnel observation did not revoke both grants")
        check({key: value for key, value in payments_before.items() if key != "policy_revision"} ==
              {key: value for key, value in payments_after.items() if key != "policy_revision"} and
              payments_after["active"] and payments_after["grants"] == 3, "payment grants changed on personnel revocation")
        post(port, "approvals/recover-grouped", recovery, expected=(403,))
        post(port, "record-reconciliations/status", plan, expected=(403,))
        check(consumption_events(approval["id"]) == 1, "revocation was followed by a second consumption")
        checkpoint(
            "restart_and_personnel_revocation_controls_verified",
            recovery_http_status=403,
            record_status_http_status=403,
            personnel_grants_removed=revoked["removed"],
            active_payments_grants=payments_after["grants"],
            consumption_events=1,
        )

    for name, source in sources.items():
        check((service / "objects" / source["version"]).read_bytes() == objects[name], "source bytes changed")
    result = dict(status="pass", served_offer_sha256=offer_sha, dated_reconciliation=samples,
                approved_artifact_sha256=digest(artifact_raw), consumption_sha256=recovery["expected_consumption_receipt_sha256"],
                evidence_files={name: file["sha256"] for name, file in files.items()},
                controls=["unauthorized_before_claim", "ambiguous_key_failed_without_receipt", "separate_reviewer",
                          "byte_identical_owner_recovery", "byte_identical_restart_recovery", "single_consumption",
                          "personnel_scope_revocation_denied_same_receipt", "registered_bytes_unchanged"],
                  sampled_worker_resources=observer.summary())
    return result, artifact_raw, {name: file["content"].encode() for name, file in files.items()}


def write_private(path, raw):
    with path.open("xb") as stream:
        stream.write(raw)


def record(path, payload):
    write_private(path, (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode())


def persist_checkpoint(output, name, evidence, artifacts):
    for filename, raw in (artifacts or {}).items():
        check(Path(filename).name == filename, "checkpoint needs a local artifact filename")
        write_private(output / filename, raw)
    with (output / "phases.jsonl").open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(dict(phase=name, **evidence)) + "\n")


def verify_pin(name, path, expected):
    check(re.fullmatch(r"[a-f0-9]{64}", expected) and digest(path.read_bytes()) == expected,
          f"{name} differs from its independently approved SHA-256")


@contextmanager
def private_environment(scratch):
    previous = os.environ.copy()
    home, temp = (scratch / name for name in ("home", "tmp"))
    home.mkdir(mode=0o700)
    temp.mkdir(mode=0o700)
    os.environ.clear()
    os.environ.update(HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(temp),
                      PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                      LANG="en_US.UTF-8", PYTHONDONTWRITEBYTECODE="1")
    try:
        yield
    finally:
        os.environ.clear()
        os.environ.update(previous)


def configured_machine(scratch):
    check(sys.platform == "darwin" and platform.machine() == "arm64",
          "native mode requires Apple silicon macOS")
    free_bytes = shutil.disk_usage(scratch).free
    check(free_bytes >= HARD_STORAGE_FLOOR, "insufficient free storage for the isolated fixture")
    pressure = int(subprocess.check_output(
        ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], timeout=4))
    check(pressure == 1, "native mode requires normal memory pressure")
    check(shutil.which("openssl") is not None, "disposable synthetic identity requires OpenSSL")
    return dict(architecture=platform.machine(), macos=platform.mac_ver()[0], python=platform.python_version(),
                free_bytes_at_admission=free_bytes, pressure_at_admission=pressure)


def stop(_number, _frame):
    raise TimeoutError("personnel fixture interrupted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("plan", "run"))
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--archive-sha256", required=True)
    parser.add_argument("--offer-sha256", required=True)
    parser.add_argument("--edition", default="0.27.0")
    parser.add_argument("--binary", type=Path)
    parser.add_argument("--approved-binary-sha256")
    parser.add_argument("--runtime", type=Path)
    parser.add_argument("--approved-worker-sha256")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.mode == "run" and not all((args.binary, args.approved_binary_sha256, args.runtime,
                                       args.approved_worker_sha256, args.output)):
        parser.error("run needs a preapproved gateway, worker and new evidence directory")
    check(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode, "use Python -IBS")
    check(re.fullmatch(r"[a-f0-9]{64}", args.offer_sha256), "approved offer SHA-256 required")
    os.umask(0o077)
    objects, sources, expectations = source_inputs()
    # Keep synthetic service state in one disposable tree and retain evidence separately.
    with tempfile.TemporaryDirectory(prefix="enterprise-personnel-") as directory:
        scratch = Path(directory)
        tests, helper_hashes = stage_helpers(args.archive, args.archive_sha256, scratch)
        plan = dict(source_archive_sha256=args.archive_sha256, expected_offer_sha256=args.offer_sha256,
                    edition=args.edition, staged_helpers=helper_hashes,
                    source_objects={name: dict(source=dict(sources[name]), bytes=len(raw)) for name, raw in objects.items()},
                    oracle={day: {k: v for k, v in expected.items() if k != "private_attribution"}
                            for day, expected in expectations.items()})
        if args.mode == "plan":
            print(json.dumps(plan, indent=2))
            return
        binary, runtime = args.binary.resolve(strict=True), args.runtime.resolve(strict=True)
        manifest = runtime / "runtime-manifest.json"
        check(binary.is_file() and os.access(binary, os.X_OK), "gateway is not executable")
        verify_pin("gateway", binary, args.approved_binary_sha256)
        verify_pin("worker manifest", manifest, args.approved_worker_sha256)
        check(not args.output.is_symlink(), "choose a new private output directory")
        args.output.mkdir(mode=0o700)
        record(args.output / "inputs.json", plan)
        for name, raw in objects.items():
            write_private(args.output / f"source-{name}.csv", raw)
        stage = scratch / "exercise"
        stage.mkdir(mode=0o700)
        sys.path.insert(0, str(tests))
        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGALRM, stop)
        signal.alarm(120)
        def checkpoint(name, artifacts=None, **evidence):
            persist_checkpoint(args.output, name, evidence, artifacts)

        try:
            with private_environment(scratch):
                machine = configured_machine(scratch)
                actual_edition = subprocess.check_output([binary, "--version"], timeout=4, text=True).strip()
                check(actual_edition == args.edition, "gateway version differs from the pinned edition")
                start = time.monotonic()
                result, artifact, files = exercise(binary, runtime, args.approved_worker_sha256,
                                                   args.offer_sha256, stage, objects, sources, expectations, checkpoint)
                result["native_seconds"] = time.monotonic() - start
            verify_pin("gateway", binary, args.approved_binary_sha256)
            verify_pin("worker manifest", manifest, args.approved_worker_sha256)
        except (Exception, KeyboardInterrupt) as error:
            record(args.output / "failure.json", dict(status="failed", reason=str(error)))
            raise
        finally:
            signal.alarm(0)
            sys.path.remove(str(tests))
        for name, raw in {"released-artifact.json": artifact, **files}.items():
            check((args.output / name).read_bytes() == raw, "retained approved artifact changed")
        record(args.output / "oracle-source-rows.json", {
            day: dict(record_receipt_sha256=sample["record_receipt_sha256"],
                      ordered_source_versions=[sources[name]["version"] for name in ("personnel", "payments")],
                      csv_data_rows_one_based=expectations[day]["private_attribution"])
            for day, sample in result["dated_reconciliation"].items()
        })
        record(args.output / "report.json", dict(result, machine=machine, source_objects=plan["source_objects"],
                        candidate_edition=args.edition, source_archive_sha256=args.archive_sha256,
                        fixture_sha256=digest(Path(__file__).read_bytes()),
                        gateway_sha256=args.approved_binary_sha256, worker_sha256=args.approved_worker_sha256))
        print(f"Verified two synthetic personnel reconciliation receipts and guarded export: {args.output}")


if __name__ == "__main__":
    main()
