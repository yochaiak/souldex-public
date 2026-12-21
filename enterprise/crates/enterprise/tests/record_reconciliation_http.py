"""Exact one-to-one record reconciliation through the managed signed CSV runtime."""
import argparse
import csv
import io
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
from finance_http import DECIMAL, FIELDS, csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from quality_http import Observe, serve

SCOPE = dict(tenant="record-reconciliation-tenant", workspace=WORKSPACE)
MARKER = "private-reconciliation-record-"


def record_oracle(left, right, left_ref, right_ref, period, numeric_keys=False):
    def values(rows):
        key = Decimal if numeric_keys else str
        check(len({key(row[0]) for row in rows}) == len(rows), "independent source grain")
        return {key(r[0]): Decimal(r[1]) for r in rows if r[2] == 'ILS' and r[3] == period}
    with localcontext() as context:
        context.prec = 80
        baseline, comparison = values(left), values(right)
        intersection = set(baseline) & set(comparison)
        equal = {key for key in intersection if baseline[key] == comparison[key]}
        b = oracle(left, left_ref, period, "ILS", "major")
        c = oracle(right, right_ref, period, "ILS", "major")
        if b["sum"] is None or c["sum"] is None:
            difference = None
        else:
            delta = Decimal(c["sum"])-Decimal(b["sum"])
            difference = ("+" if delta > 0 else "") + format(delta, ".12f")
        expected = dict(baseline=b, comparison=c, union_keys=str(len(set(baseline)|set(comparison))),
             matched_keys=str(len(intersection)), equal_amount_keys=str(len(equal)), mismatched_amount_keys=str(len(intersection-equal)),
             baseline_only_keys=str(len(set(baseline)-set(comparison))), comparison_only_keys=str(len(set(comparison)-set(baseline))),
             joined_baseline_keys=str(len(baseline)), joined_comparison_keys=str(len(comparison)), intersection_keys=str(len(intersection)),
             intersection_equal_amount_keys=str(len(equal)), joined_baseline_sum=b["sum"], joined_comparison_sum=c["sum"])
    return expected, difference


def grouped_oracle(left, right, left_ref, right_ref, period):
    # Independently aggregate exact decimal child values by foreign key.
    with localcontext() as context:
        context.prec = 80
        parents = {r[0]: Decimal(r[1]) for r in left if r[2:4] == ("ILS", period)}
        groups, child_counts = {}, {}
        for r in right:
            if r[2:4] == ("ILS", period):
                groups[r[4]] = groups.get(r[4], Decimal(0)) + Decimal(r[1])
                child_counts[r[4]] = child_counts.get(r[4], 0) + 1
        common = parents.keys() & groups.keys()
        equal = {key for key in common if parents[key] == groups[key]}
        left_only, right_only = parents.keys() - groups.keys(), groups.keys() - parents.keys()
        b, c = oracle(left, left_ref, period, "ILS", "major"), oracle(right, right_ref, period, "ILS", "major")
        delta = None if b["sum"] is None or c["sum"] is None else Decimal(c["sum"]) - Decimal(b["sum"])
        matched = sum(child_counts[k] for k in common)
        unmatched = sum(child_counts[k] for k in right_only)
        expected = dict(baseline=b, comparison=c, union_keys=str(len(parents.keys() | groups.keys())),
            matched_keys=str(len(common)), equal_amount_keys=str(len(equal)), mismatched_amount_keys=str(len(common - equal)),
            baseline_only_keys=str(len(left_only)), comparison_only_keys=str(len(right_only)),
            joined_baseline_keys=str(len(parents)), joined_comparison_keys=str(len(groups)),
            intersection_keys=str(len(common)), intersection_equal_amount_keys=str(len(equal)),
            joined_baseline_sum=b["sum"], joined_comparison_sum=c["sum"], grouping=dict(comparison_group_key=FIELDS[4],
                distinct_selected_groups=str(len(groups)), joined_child_rows=c["matched"], matched_child_rows=str(matched),
                unmatched_child_rows=str(unmatched), independent_matched_child_rows=str(matched)))
        return expected, None if delta is None else ("+" if delta > 0 else "") + format(delta, ".12f")


def exercise(binary, runtime, directory, upgraded_runtime=None, spill=False, previous_binary=None, standalone_digest=None, evidence_out=None, grouped_export=False, grouped_recovery=False):
    grouped_export = grouped_export or grouped_recovery
    config, sign = issuer(directory)
    home = directory / "service"
    observer = Observe()
    sensitive = [MARKER.encode(), str(home).encode()]
    spill_config = None
    if spill:
        scratch = directory / "scratch"
        scratch.mkdir(mode=0o700)
        spill_config = directory / "spill.json"
        spill_config.write_bytes(encoded(dict(root=str(scratch), max_job_bytes=1024**3)))
        sensitive.append(str(scratch).encode())

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(value not in raw for value in sensitive), "private administrative output")
        return json.loads(raw)

    def account(subject, role):
        actor = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        sensitive.append(token.encode())
        return scope, token

    owner, owner_token = account("record-owner", "member")
    reviewer, reviewer_token = account("record-reviewer", "metric_reviewer")
    peer, peer_token = account("record-peer", "member")
    if grouped_export:
        admin("role", scope=reviewer, role="approver", enabled=True)
        partial, partial_token = account("grouped-partial-reviewer", "approver")

    def register(name, rows=None):
        if rows is None:
            chunk = bytes(1024*1024)
            sha = hashlib.sha256()
            for _ in range(512): sha.update(chunk)
            version = sha.hexdigest()
        else:
            body = csv_body(rows)
            version = hashlib.sha256(body).hexdigest()
        path = home / "objects" / version
        if rows is None:
            with path.open("xb") as sparse: sparse.truncate(512*1024*1024)
            check(path.stat().st_blocks*512<1024*1024, "live source allocated physical storage")
        elif not path.exists(): path.write_bytes(body)
        path.chmod(0o400)
        source = dict(id=name,version=version,acl_revision=1)
        admin("source", **SCOPE, source=source, valid_until=int(time.time())+600)
        for scope in (owner, reviewer):
            admin("grant", scope=scope, source=source, read=True, analyze=scope==owner,
                  export=grouped_export and scope==owner and name in ("baseline","grouped-comparison"))
        if rows is not None:
            sensitive.extend(r[0].encode() for r in rows if r[0].startswith(MARKER))
        return source

    left = [(MARKER+"equal", "9007199254740993.123456789012", "ILS", "2025", ""),
            (MARKER+"different", "-8.000000000001", "ILS", "2025", ""),
            (MARKER+"baseline-only", "0", "ILS", "2025", ""),
            (MARKER+"case-sensitive", "3", "ILS", "2025", ""),
            (MARKER+"other-period", "500", "ILS", "2024", ""),
            (MARKER+"other-currency", "4.5", "USD", "2025", ""),
            (MARKER+"one-side-period", "0", "ILS", "2026", "")]
    right = [(MARKER+"equal", "9007199254740993.123456789012", "ILS", "2025", ""),
             (MARKER+"different", "-8.000000000002", "ILS", "2025", ""),
             (MARKER+"comparison-only", "5", "ILS", "2025", ""),
             (MARKER+"CASE-SENSITIVE", "3", "ILS", "2025", ""),
             (MARKER+"other-period", "-2.5", "ILS", "2025", ""),
             (MARKER+"other-currency", "4.5", "ILS", "2025", "")]
    baseline = register("baseline", left)
    comparison = register("comparison", right)
    grouped_rows = [(MARKER+"child-1", "9007199254740990.123456789012", "ILS", "2025", MARKER+"equal"),
                    (MARKER+"child-2", "3", "ILS", "2025", MARKER+"equal"),
                    (MARKER+"child-3", "-8.000000000003", "ILS", "2025", MARKER+"different"),
                    (MARKER+"child-4", "0.000000000001", "ILS", "2025", MARKER+"different"),
                    (MARKER+"child-5", "2", "ILS", "2025", MARKER+"orphan"),
                    (MARKER+"child-6", "3", "ILS", "2025", MARKER+"orphan"),
                    (MARKER+"child-7", "1000", "ILS", "2024", MARKER+"other-period"),
                    (MARKER+"child-8", "2000", "USD", "2025", MARKER+"other-currency")]
    grouped = register("grouped-comparison", grouped_rows)
    blank_group = register("blank-group", [*grouped_rows, (MARKER+"child-9", "5", "USD", "2024", "")])
    duplicate = register("duplicate", [(MARKER+"duplicate", "1", "ILS", "2025", ""), (MARKER+"duplicate", "2", "USD", "2024", "")])
    missing = register("missing", [(MARKER+"missing-amount", "", "ILS", "2025", ""), (MARKER+"present", "2", "ILS", "2025", "")])
    numeric_left = [("1", "1", "ILS", "2025", ""), ("2", "2", "ILS", "2025", "")]
    numeric_right = [("1.0", "1.0", "ILS", "2025", ""), ("3", "2.75", "ILS", "2025", "")]
    numeric = register("numeric-key", numeric_left)
    numeric_other = register("numeric-other", numeric_right)
    sparse = register("sparse-cancellation")
    admin("grant", scope=peer, source=baseline, read=True, analyze=True, export=False)
    admin("grant", scope=peer, source=comparison, read=True, analyze=False, export=False)
    if grouped_export:
        admin("grant", scope=partial, source=baseline, read=True, analyze=False, export=False)

    def post(port, route, body, token=owner_token, status=200, error=None):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            connection.request("POST", "/v1/"+route, encoded(body), {"Content-Type": "application/json", "Authorization": "Bearer "+token})
            reply = connection.getresponse()
            raw = reply.read(512*1024+1)
            check(reply.status in (status if isinstance(status, tuple) else (status,)) and len(raw)<=512*1024 and all(value not in raw for value in sensitive),
                  f"{route}: expected {status}, received {reply.status}: {raw[:120]!r}")
            result = json.loads(raw)
            if reply.status != 200:
                check(set(result)=={"error"}, "unsafe error")
                if error is not None: check(result["error"]==error, f"unexpected error {result}")
            return result
        finally:
            connection.close()

    def approve(port, source, label, numeric_key=False, **kwargs):
        decl = definition(source, name=label, **kwargs)
        if numeric_key: decl["schema"][0]["column_type"] = DECIMAL
        draft = post(port,"metrics/propose",dict(SCOPE,id=label,expected_version=None,definition=decl))
        approved = post(port,"metrics/approve",dict(SCOPE,source=source,id=label,version=1,definition_sha256=draft["definition_sha256"]),reviewer_token)
        check(approved["active"],"independent approval")
        return dict(source=source,metric_id=label,metric_version=1,definition_sha256=approved["definition_sha256"])

    def revision(port):
        page = post(port,"session/workspaces",{"limit":10})
        check(page["capabilities"]["record_reconciliations"] is True, "record capability")
        return page["memberships"][0]["policy_revision"]

    def submit(port, action, body, **kwargs):
        return post(port,"record-reconciliations/"+action,body,**kwargs)

    def audit(): return admin("audit",scope=owner,after=0,limit=1000)["events"]
    def claims(): return [event["resource"] for event in audit() if event["kind"]=="claimed"]

    def complete(answer, plan):
        expected, difference = record_oracle(left,right,baseline,comparison,plan["period"])
        check(answer["state"]=="completed" and answer["baseline"]==plan["baseline"] and answer["comparison"]==plan["comparison"] and
              answer["policy_revision"]==plan["policy_revision"] and answer["reconciliation_id"]==plan["reconciliation_id"] and
              answer["result"]==expected and answer["difference"]==difference and answer["retryable"] is False and
              re.fullmatch("[a-f0-9]{64}",answer["receipt_sha256"]), "independent record reconciliation mismatch")
        path=home/"receipts"/(answer["receipt_sha256"]+".json")
        raw=path.read_bytes()
        check(hashlib.sha256(raw).hexdigest()==answer["receipt_sha256"] and all(value not in raw for value in sensitive),"private receipt digest")
        stored=json.loads(raw)
        check(stored["report"]==expected and len(stored["objects"])==2 and re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]),"immutable record proof")
        check(("resources" in answer)==spill,"spill resource binding")
        if spill:
            resources=answer["resources"]
            check(resources==stored["resources"] and resources["engine_memory_bytes"]==256*1024**2 and resources["spill_budget_bytes"]==1024**3 and
                  0<=resources["sampled_peak_spill_allocated_bytes"]<=1024**3,"bounded aggregate spill")
        return path,raw,stored["runtime_sha256"]

    def hidden(view,state):
        check(view["state"]==state and all(view[key] is None for key in ("result","difference","receipt_sha256")),"incomplete record disclosure")

    with serve(previous_binary or binary,home,config,runtime,observer,spill_config,allow_warning=True,standalone_digest=standalone_digest) as port:
        l=approve(port,baseline,"approved-baseline")
        r=approve(port,comparison,"approved-comparison")
        foreign=approve(port,comparison,"foreign-metric",currency="USD")
        bad_key=approve(port,numeric,"numeric-key-metric",numeric_key=True)
        numeric_peer=approve(port,numeric_other,"numeric-other-metric",numeric_key=True)
        repeated=approve(port,duplicate,"duplicate-key-metric")
        absent=approve(port,missing,"missing-amount-metric")
        slow=approve(port,sparse,"slow-ledger")
        plan=dict(SCOPE,reconciliation_id="exact-records",policy_revision=revision(port),period="2025",baseline=l,comparison=r)
        hidden(submit(port,"status",plan),"not_started")
        before=claims()
        submit(port,"run",plan,token=peer_token,status=403)
        submit(port,"run",dict(plan,comparison=bad_key),status=409,error="metric_unverified")
        submit(port,"run",dict(plan,comparison=foreign),status=409,error="metric_unverified")
        submit(port,"run",dict(plan,comparison=dict(r,definition_sha256="0"*64)),status=409)
        submit(port,"run",dict(plan,comparison=l),status=400)
        check(claims()==before,"rejected record plan claimed work")
        answer=submit(port,"run",plan)
        receipt=complete(answer,plan)
        check(claims()==before+[answer["job_id"]],"record reconciliation needs one combined job")
        check(submit(port,"status",plan)==answer and submit(port,"run",plan)==answer and claims()==before+[answer["job_id"]],"record replay claimed work")
        submit(port,"run",dict(plan,period="2026"),status=409)
        for period in ("2026","2027"):
            empty=dict(plan,period=period,reconciliation_id="record-period-"+period)
            complete(submit(port,"run",empty),empty)
        numeric_plan=dict(plan,reconciliation_id="exact-decimal-keys",baseline=bad_key,comparison=numeric_peer)
        numeric_answer=submit(port,"run",numeric_plan)
        numeric_expected,numeric_difference=record_oracle(numeric_left,numeric_right,numeric,numeric_other,"2025",numeric_keys=True)
        check(numeric_answer["state"]=="completed" and numeric_answer["result"]==numeric_expected and
              numeric_answer["difference"]==numeric_difference and numeric_answer["result"]["equal_amount_keys"]=="1","exact decimal key equivalence")
        for label,operand in (("duplicate",repeated),("missing",absent)):
            failing=dict(plan,reconciliation_id="fail-"+label,comparison=operand)
            submit(port,"run",failing,status=(409,503))
            hidden(submit(port,"status",failing),"failed")
        cancelled=dict(plan,reconciliation_id="cancelled-records")
        hidden(submit(port,"cancel",cancelled),"cancelled")
        hidden(submit(port,"status",cancelled),"cancelled")
        submit(port,"run",cancelled,status=409)

        live=dict(plan,reconciliation_id="live-record-cancel",baseline=slow)
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",live,status=(403,409,503))
            deadline=time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline,"record worker was not running")
                state=submit(port,"status",live)
                if state["state"]=="running": break
                time.sleep(0.005)
            hidden(submit(port,"cancel",live),"cancelled")
            future.result(timeout=15)
        hidden(submit(port,"status",live),"cancelled")
        prior_claims=claims()

    with serve(binary,home,config,upgraded_runtime or runtime,observer,spill_config,allow_warning=True,standalone_digest=standalone_digest) as port:
        check(submit(port,"run",plan)==answer and claims()==prior_claims and receipt[0].read_bytes()==receipt[1],"runtime-preserving replay")
        fresh=dict(plan,reconciliation_id="fresh-records")
        fresh_receipt=complete(submit(port,"run",fresh),fresh)
        if upgraded_runtime: check(fresh_receipt[2]!=receipt[2],"fresh record runtime fingerprint")
        receipt[0].write_bytes(receipt[1]+b"\n")
        submit(port,"status",plan,status=409)
        receipt[0].write_bytes(receipt[1])
        check(submit(port,"status",plan)==answer,"receipt integrity recovery")

        child = approve(port, grouped, "approved-grouped-comparison")
        invalid_child = approve(port, blank_group, "approved-blank-group")
        check(post(port,"session/workspaces",{"limit":10})["capabilities"]["grouped_record_reconciliations"], "grouped record capability")
        group_plan = dict(plan,reconciliation_id="grouped-records",policy_revision=revision(port),comparison=child,comparison_group_key=FIELDS[4])
        hidden(submit(port,"status",group_plan),"not_started")
        before_groups = claims()
        for missing_key in (FIELDS[0], FIELDS[1], "Missing"):
            submit(port,"run",dict(group_plan,comparison_group_key=missing_key),status=409,error="metric_unverified")
        post(port,"reconciliations/run",group_plan,status=400)
        submit(port,"run",group_plan,token=peer_token,status=403)
        check(claims()==before_groups,"invalid grouped plans claimed work")
        group_answer = submit(port,"run",group_plan)
        expected, delta = grouped_oracle(left,grouped_rows,baseline,grouped,"2025")
        check(group_answer["state"]=="completed" and group_answer["comparison_group_key"]==FIELDS[4] and
              group_answer["result"]==expected and group_answer["difference"]==delta and
              claims()==before_groups+[group_answer["job_id"]],"exact grouped evidence")
        group_receipt = home/"receipts"/(group_answer["receipt_sha256"]+".json")
        group_raw = group_receipt.read_bytes()
        check(hashlib.sha256(group_raw).hexdigest()==group_answer["receipt_sha256"] and json.loads(group_raw)["report"]==expected and
              all(value not in group_raw for value in sensitive),"exact immutable grouped receipt")
        export_evidence=None
        recovery_evidence=None
        if grouped_export:
            request=dict(plan=group_plan,approval_key="a"*32,ttl_seconds=300)
            proposed=post(port,"approvals/request-grouped",request)
            approval=proposed["approval"]
            check(proposed["record_receipt_sha256"]==group_answer["receipt_sha256"] and len(proposed["files"])==2 and
                  "artifact_json" not in proposed and post(port,"approvals/request-grouped",request)==proposed,"exact idempotent group export proposal")
            sources=[baseline,grouped]
            lookup=dict(SCOPE,sources=sources,approval_id=approval["id"])
            requester_lookup=dict(lookup,expected_record_receipt_sha256=group_answer["receipt_sha256"])
            post(port,"approvals/request-grouped",request,token=peer_token,status=403)
            post(port,"approvals/review-grouped",lookup,token=partial_token,status=403)
            post(port,"approvals/review-grouped",dict(lookup,sources=list(reversed(sources))),token=reviewer_token,status=409)
            post(port,"approvals/status-grouped",dict(requester_lookup,expected_record_receipt_sha256="0"*64),status=409)
            pending=post(port,"approvals/pending-grouped",dict(SCOPE,sources=sources,limit=20,after=None),reviewer_token)
            check(any(item["id"]==approval["id"] and item["kind"]=="grouped_export" for item in pending["items"]),"authorized combined-source review inbox")
            reverse_pending=post(port,"approvals/pending-grouped",dict(SCOPE,sources=list(reversed(sources)),limit=20,after=None),reviewer_token)
            check(all(item["id"]!=approval["id"] for item in reverse_pending["items"]),"ordered source inbox excludes reversed approval")
            post(port,"approvals/review-grouped",dict(lookup,expected_record_receipt_sha256="0"*64),token=reviewer_token,status=409)
            reviewed=post(port,"approvals/review-grouped",lookup,reviewer_token)
            artifact=json.loads(reviewed["artifact_json"])
            check(hashlib.sha256(reviewed["artifact_json"].encode()).hexdigest()==approval["operation"]["artifact_sha256"] and artifact["kind"]=="grouped-record-report-export-v1","artifact exact digest")
            files=artifact["files"]
            check([file["filename"] for file in files]==["grouped-reconciliation.csv","grouped-reconciliation-evidence.json"],"exact file types")
            for file,manifest in zip(files,proposed["files"]):
                check(hashlib.sha256(file["content"].encode()).hexdigest()==file["sha256"]==manifest["sha256"] and len(file["content"].encode())==manifest["bytes"] and
                      all(marker not in file["content"].encode() for marker in sensitive),"file manifest and private records withheld")
            fields=dict(list(csv.reader(io.StringIO(files[0]["content"])))[1:]); independent=json.loads(files[1]["content"])
            check(independent["plan"]==group_plan and independent["report"]==expected and independent["difference"]==delta and independent["record_receipt_sha256"]==group_answer["receipt_sha256"],"exact JSON proof")
            check(fields["verified.baseline.sum"]=="text:"+expected["baseline"]["sum"] and fields["verified.comparison.sum"]=="text:"+expected["comparison"]["sum"] and
                  fields["comparison_minus_baseline"]=="decimal:"+delta and fields["verified.grouping.unmatched_child_rows"]=="text:2" and fields["verified.grouping.distinct_selected_groups"]=="text:3" and
                  fields["record_receipt_sha256"]=="sha256:"+group_answer["receipt_sha256"],"exact editable CSV grouped fields")
            decision=dict(lookup=lookup,action_sha256=approval["action_sha256"])
            post(port,"approvals/approve-grouped",decision,token=owner_token,status=403)
            post(port,"approvals/approve-grouped",dict(decision,lookup=dict(lookup,expected_record_receipt_sha256="0"*64)),token=reviewer_token,status=409)
            post(port,"approvals/approve-grouped",dict(decision,action_sha256="0"*64),token=reviewer_token,status=(400,409))
            post(port,"approvals/release-grouped",requester_lookup,status=409)
            if grouped_recovery:
                post(port,"approvals/recover-grouped",dict(lookup=requester_lookup,expected_consumption_receipt_sha256="0"*64),status=409)
            approved=post(port,"approvals/approve-grouped",decision,reviewer_token)
            check(approved["decision"]["approver"]==reviewer["actor"],"independent exact approval")
            post(port,"approvals/release-grouped",dict(requester_lookup,expected_record_receipt_sha256="0"*64),status=409)
            released=post(port,"approvals/release-grouped",requester_lookup)
            check(released["artifact_json"]==reviewed["artifact_json"] and re.fullmatch("[a-f0-9]{64}",released["consumption"]["receipt_sha256"]),"identical consumed release")
            post(port,"approvals/release-grouped",requester_lookup,status=409)
            released_status=post(port,"approvals/status-grouped",requester_lookup)
            check(released_status["consumption"]==released["consumption"] and "artifact_json" not in released_status,"consumption status without second artifact")
            if grouped_recovery:
                recovery=dict(lookup=requester_lookup,expected_consumption_receipt_sha256=released["consumption"]["receipt_sha256"])
                post(port,"approvals/recover-grouped",dict(recovery,expected_consumption_receipt_sha256="0"*64),status=409)
                post(port,"approvals/recover-grouped",dict(recovery,lookup=dict(requester_lookup,expected_record_receipt_sha256="0"*64)),status=409)
                post(port,"approvals/recover-grouped",dict(recovery,lookup=dict(requester_lookup,sources=list(reversed(sources)))),status=409)
                post(port,"approvals/recover-grouped",recovery,token=peer_token,status=403)
                post(port,"approvals/recover-grouped",recovery,token=reviewer_token,status=403)
                check(post(port,"approvals/recover-grouped",recovery)==released and post(port,"approvals/recover-grouped",recovery)==released,"identical repeated recovery")
                check(sum(event["kind"]=="approval_consumed" and event["resource"]==approval["id"] for event in audit())==1,"recovery never consumes again")
                recovery_evidence=dict(identical_release=True,successful_recoveries=2,consumption_events=1,receipt_sha256=recovery["expected_consumption_receipt_sha256"])
            pending_proposal=post(port,"approvals/request-grouped",dict(request,approval_key="b"*32))
            pending_lookup=dict(lookup,approval_id=pending_proposal["approval"]["id"])
            export_evidence=dict(proposal=proposed,reviewed=reviewed,released=released,baseline_source=baseline,comparison_source=grouped)
        submit(port,"run",dict(group_plan,comparison_group_key=FIELDS[0]),status=409)
        # A blank comparison reference outside the requested period/currency
        # violates the declared complete-source reference-column admission.
        blank_plan=dict(group_plan,reconciliation_id="group-blank-reference",comparison=invalid_child)
        submit(port,"run",blank_plan,status=(409,503))
        hidden(submit(port,"status",blank_plan),"failed")
        empty_groups=[]
        for period in ("2026","2027"):
            empty=dict(group_plan,reconciliation_id="group-period-"+period,period=period)
            empty_answer=submit(port,"run",empty)
            expected_empty, delta_empty=grouped_oracle(left,grouped_rows,baseline,grouped,period)
            check(empty_answer["state"]=="completed" and empty_answer["result"]==expected_empty and empty_answer["difference"]==delta_empty,"group empty coverage")
            empty_groups.append(empty_answer)
        prior_group_claims=claims()

    with serve(binary,home,config,upgraded_runtime or runtime,observer,spill_config,allow_warning=True,standalone_digest=standalone_digest) as port:
        check(submit(port,"status",group_plan)==group_answer and submit(port,"run",group_plan)==group_answer and
              claims()==prior_group_claims and group_receipt.read_bytes()==group_raw,"grouped completion survives restart")
        group_receipt.write_bytes(group_raw+b"\n")
        submit(port,"status",group_plan,status=409)
        if grouped_recovery:
            post(port,"approvals/recover-grouped",recovery,status=409)
        group_receipt.write_bytes(group_raw)
        check(submit(port,"status",group_plan)==group_answer,"grouped receipt integrity recovery")
        if grouped_export:
            check(post(port,"approvals/status-grouped",requester_lookup)==released_status,"durable grouped release status after restart")
            post(port,"approvals/release-grouped",requester_lookup,status=409)
            if grouped_recovery:
                check(post(port,"approvals/recover-grouped",recovery)==released,"exact recovery after process restart")
                check(sum(event["kind"]=="approval_consumed" and event["resource"]==approval["id"] for event in audit())==1,"restart recovery does not consume again")
                recovery_evidence.update(successful_recoveries=3,restart_exact=True,tamper_denied=True)

        blocked=dict(plan,reconciliation_id="live-cross-source-revocation",baseline=slow)
        current=admin("source_acl_status",**SCOPE,source_id=comparison["id"])
        now=int(time.time())
        snapshot=dict(expected_source=current["source"],expected_policy_revision=current["policy_revision"],
                       observed_at=now,valid_until=now+300,complete=True,grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",blocked,status=(403,409,503))
            deadline=time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline,"record worker not observed before cross-source revocation")
                state=submit(port,"status",blocked)
                if state["state"]=="running": break
                time.sleep(0.005)
            job=state["job_id"]
            admin("source_acl_snapshot",**SCOPE,snapshot=snapshot)
            future.result(timeout=15)
        submit(port,"status",plan,status=403)
        check(not any(event["kind"]=="completed" and event["resource"]==job for event in audit()),"revoked multi-source job completed")
        # Grouped worker uses the same all-source authorization fence; revoke
        # the comparison object while the independent baseline is hashing.
        live_group=dict(group_plan,policy_revision=revision(port),reconciliation_id="live-group-revocation",baseline=slow)
        current=admin("source_acl_status",**SCOPE,source_id=grouped["id"])
        now=int(time.time())
        snapshot=dict(expected_source=current["source"],expected_policy_revision=current["policy_revision"],
                      observed_at=now,valid_until=now+300,complete=True,grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",live_group,status=(403,409,503))
            deadline=time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline,"grouped worker not observed before revocation")
                state=submit(port,"status",live_group)
                if state["state"]=="running": break
                time.sleep(0.005)
            group_job=state["job_id"]
            admin("source_acl_snapshot",**SCOPE,snapshot=snapshot)
            future.result(timeout=15)
        submit(port,"status",group_plan,status=403)
        check(not any(event["kind"]=="completed" and event["resource"]==group_job for event in audit()),"revoked grouped job completed")
        if grouped_export:
            post(port,"approvals/status-grouped",requester_lookup,status=403)
            post(port,"approvals/review-grouped",pending_lookup,reviewer_token,status=403)
            if grouped_recovery:
                post(port,"approvals/recover-grouped",recovery,status=403)
                recovery_evidence["revocation_denied"]=True
    if spill: check(not any(path.is_dir() for path in scratch.iterdir() if path.name.startswith("job-")),"residual spill")
    if evidence_out is not None:
        evidence=dict(actual=group_answer,independent_decimal_report=expected,independent_difference=delta,
                      stored_receipt=json.loads(group_raw),receipt_sha256=hashlib.sha256(group_raw).hexdigest(),
                      baseline_sha256=baseline["version"],comparison_sha256=grouped["version"],empty_group_receipts=empty_groups,
                      verified_controls=["legacy_immutable_replay","exact_one_job","wrong_fields","aggregate_grouping_refused","unauthorized_peer",
                        "blank_reference_outside_selected_scope","empty_periods","grouped_restart_replay","receipt_tamper_recovery",
                        "live_cross_source_revocation","live_grouped_revocation"])
        if grouped_export:evidence["grouped_export"]=export_evidence
        if grouped_recovery:evidence["grouped_recovery"]=recovery_evidence
        with evidence_out.open("xb") as out:
            out.write((json.dumps(evidence,ensure_ascii=False,indent=2)+"\n").encode())
    print("Passed governed one-to-one and grouped record reconciliation: exact signed totals, unmatched parents/groups and child census, zero/no match, full source checks, one verified job, immutable replay, cancellation and cross-source revocation.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,required=True)
    parser.add_argument("--runtime",type=Path,required=True)
    parser.add_argument("--upgraded-runtime",type=Path)
    parser.add_argument("--previous-binary",type=Path,help="gateway that creates original record receipts before candidate restart")
    parser.add_argument("--spill",action="store_true")
    parser.add_argument("--standalone-digest",help="independently approved loose worker manifest SHA-256")
    parser.add_argument("--evidence-out",type=Path,help="optional private synthetic grouped evidence receipt")
    parser.add_argument("--grouped-export",action="store_true",help="also exercise dual-source independent grouped release")
    parser.add_argument("--grouped-recovery",action="store_true",help="exercise exact owner recovery of already consumed grouped release")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-record-reconciliation-") as temporary:
        exercise(args.binary.resolve(),args.runtime.resolve(),Path(temporary).resolve(),args.upgraded_runtime.resolve() if args.upgraded_runtime else None,args.spill,
                 args.previous_binary.resolve() if args.previous_binary else None,args.standalone_digest,args.evidence_out,args.grouped_export,args.grouped_recovery)
