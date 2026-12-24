"""Safety an organization relies on, checked on the real gateway and data worker.

tenants  Every API route is used in one complete workflow. Each request is first sent
         unchanged by a fully authorized member of another tenant, who must be refused.
release  The gateway is killed around approved file releases. An approval is used at most
         once and its exact files can still be collected.
queue    One comparison runs and eight wait. More are refused without a record, an operator
         limit keeps room for other tenants, and killed work resumes within the limits.

Run with python3.14 -IBS safety_boundaries_http.py --binary GATEWAY --runtime WORKER
[--standalone-digest SHA256] [tenants release queue]. Only synthetic sources and identities.
"""
import argparse
from contextlib import contextmanager
import hashlib
import http.client
import json
from pathlib import Path
import re
import select
import sqlite3
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from finance_http import FIELDS, csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from pdf_fixture import make_pdf

ALPHA = dict(tenant="alpha", workspace=WORKSPACE)
BETA = dict(tenant="beta", workspace=WORKSPACE)
MARKER = "private-row-marker"
BUDGET = [("k1", "100.25", "ILS", "2025", MARKER), ("k2", "-7.5", "ILS", "2025", ""), ("k3", "9", "ILS", "2024", "")]
ACTUAL = [("k1", "100.25", "ILS", "2025", "k1"), ("k2", "3", "ILS", "2025", "k2"), ("k4", "1", "ILS", "2025", "k2")]
PERIODS = ["2024", "2025"]
IDENTIFIER = re.compile(r"[a-f0-9]{64}")


class Service:
    def __init__(self, binary, runtime, digest, directory):
        self.binary, self.runtime, self.digest = binary, runtime, digest
        self.home, self.port = directory / "service", None
        self.config, self.sign = issuer(directory)

    def admin(self, operation, **fields):
        return json.loads(command(self.binary, "admin", self.home, data=encoded(dict(operation=operation, **fields))))

    def person(self, scope, subject, roles):
        actor = self.admin("account", tenant=scope["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        for role in roles:
            self.admin("role", scope=dict(scope, actor=actor), role=role, enabled=True)
        return dict(scope, actor=actor), self.sign(subject)

    def source(self, name, version, people, body=None):
        path = self.home / "objects" / version
        if body is not None and not path.exists():
            path.write_bytes(body)
        ref = dict(id=name, version=version, acl_revision=1)
        for scope in {person["tenant"]: person for person in people}.values():
            self.admin("source", tenant=scope["tenant"], workspace=WORKSPACE, source=ref, valid_until=int(time.time()) + 800)
        for scope in people:
            self.admin("grant", scope=scope, source=ref, read=True, analyze=True, export=True)
        return ref

    @contextmanager
    def running(self):
        arguments = [self.binary, "serve-standalone" if self.digest else "serve", self.home, self.config, "0", self.runtime]
        with subprocess.Popen(arguments + ([self.digest] if self.digest else []),
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as child:
            try:
                check(select.select([child.stdout], [], [], 60)[0], "gateway startup timed out")
                host, _, port = child.stdout.readline(128).strip().partition(b":")
                check(host == b"127.0.0.1", "no loopback listener")
                self.port = int(port)
                yield child
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(5)
                    except subprocess.TimeoutExpired:
                        child.kill()

    def open(self, route, body, token):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=90)
        connection.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        return connection

    def send(self, route, body, token):
        connection = self.open(route, body, token)
        try:
            reply = connection.getresponse()
            raw = reply.read()
        finally:
            connection.close()
        check(MARKER.encode() not in raw and str(self.home).encode() not in raw, route + " disclosed private data")
        return reply.status, json.loads(raw)

    def post(self, route, body, token, status=200):
        code, value = self.send(route, body, token)
        check(code == status, f"{route}: expected {status}, received {code} {str(value)[:120]}")
        return value

    def revision(self, token):
        return self.post("session/workspaces", dict(limit=10), token)["memberships"][0]["policy_revision"]

    def approved_metric(self, scope, source, name, member, reviewer):
        draft = self.post("metrics/propose", dict(scope, id=name, expected_version=None, definition=definition(source, name=name)), member)
        self.post("metrics/approve", dict(scope, source=source, id=name, version=1, definition_sha256=draft["definition_sha256"]), reviewer)
        return dict(source=source, metric_id=name, metric_version=1, definition_sha256=draft["definition_sha256"])

    def count(self, query, *values):
        with sqlite3.connect(self.home / "enterprise.sqlite", timeout=10) as db:
            return db.execute("SELECT count(*) FROM " + query, values).fetchone()[0]

    def uses(self, approval):
        return self.count("enterprise_audit WHERE kind='approval_consumed' AND resource=?", approval)


def tenants(service):
    owner, owner_token = service.person(ALPHA, "owner", ["member"])
    reviewer, reviewer_token = service.person(ALPHA, "reviewer", ["metric_reviewer", "approver"])
    _, auditor_token = service.person(ALPHA, "auditor", ["auditor"])
    # The neighbour holds every role and every source grant, for the same files and names, in the other tenant.
    neighbour, neighbour_token = service.person(BETA, "neighbour", ["member", "metric_reviewer", "approver", "auditor"])
    everyone = (owner, reviewer, neighbour)

    def source(name, body):
        return service.source(name, hashlib.sha256(body).hexdigest(), everyone, body)

    budget, actual = source("budget", csv_body(BUDGET)), source("actual", csv_body(ACTUAL))
    events, later = source("events", b'{"a":1}\n'), source("events-later", b'{"a":"x","b":2}\n')
    note = dict(source=source("note", b"budget approved\n"), format="text")
    pdf = dict(source=source("circular", make_pdf([["budget review"]])), format="pdf")
    used, known, sent, refusals = set(), set(), set(), []
    shared = {ref["version"] for ref in (budget, actual, events, later, note["source"], pdf["source"])}
    creates = {"run", "submit", "propose", "verify-source", "quality-csv", "schema-csv", "schema-jsonl"}

    with service.running():
        for token, tenant in ((owner_token, "alpha"), (neighbour_token, "beta")):
            page = service.post("session/workspaces", dict(limit=10), token)
            check([row["tenant"] for row in page["memberships"]] == [tenant], "another tenant is visible in the session")
        used.add("session/workspaces")
        revision, neighbour_revision = service.revision(owner_token), service.revision(neighbour_token)

        def moved(value):
            """The same request and object identifiers, placed in the neighbour's own tenant."""
            if isinstance(value, dict):
                own = dict(tenant="beta", policy_revision=neighbour_revision, expected_revision=neighbour_revision)
                return {key: own.get(key, moved(item)) for key, item in value.items()}
            return [moved(item) for item in value] if isinstance(value, list) else value

        def call(route, body, token=owner_token, status=(200,)):
            used.add(route)
            refused = service.send(route, body, neighbour_token)
            check(refused == (403, dict(error="authorization_denied")), f"{route} accepted another tenant: {refused}")
            refusals.append(route)
            if route.rsplit("/", 1)[1] not in creates:
                sent.update(IDENTIFIER.findall(json.dumps(body)))  # The neighbour's own audit repeats what it asked for.
                code, value = service.send(route, moved(body), neighbour_token)
                foreign = set(IDENTIFIER.findall(json.dumps(value))) & known - sent
                result = value.get("result") if isinstance(value, dict) else None
                check(code != 200 or not foreign and result is None, f"{route} revealed another tenant's work")
            code, value = service.send(route, body, token)
            check(code in status, f"{route}: expected {status}, received {code} {str(value)[:120]}")
            known.update(set(IDENTIFIER.findall(json.dumps(value))) - shared)
            return value

        cancel = (200, 409)  # Finished work cannot be cancelled. Both answers come after authorization.
        call("session/sources", dict(ALPHA, expected_revision=revision, limit=10))
        inbox = dict(ALPHA, source=budget, limit=10)

        # Single-source jobs
        def job(ref, name):
            return dict(ALPHA, source=ref, job_id=name)
        call("jobs/verify-source", dict(job(budget, "verify"), idempotency_key="verify"))
        call("jobs/status", job(budget, "verify"))
        call("jobs/cancel", job(budget, "verify"), status=cancel)
        quality = dict(job(budget, "quality"), header=True, fields=FIELDS)
        call("jobs/quality-csv", dict(quality, idempotency_key="quality"))
        call("jobs/quality-csv/status", quality)
        call("jobs/schema-csv", dict(job(budget, "schema"), idempotency_key="schema"))
        call("jobs/schema-csv/status", job(budget, "schema"))
        structures = [dict(lookup=job(ref, name), receipt_sha256=call("jobs/schema-jsonl", dict(job(ref, name), idempotency_key=name))
                           ["receipt_sha256"]) for ref, name in ((events, "structure"), (later, "structure-later"))]
        call("jobs/schema-jsonl/status", job(events, "structure"))
        call("jobs/schema-jsonl/compare", dict(baseline=structures[0], comparison=structures[1]))

        # Approved metrics and exact totals
        metrics = {}
        for ref, name in ((budget, "budget"), (actual, "actual"), (budget, "retired")):
            version = dict(ALPHA, source=ref, id=name, version=1)
            draft = call("metrics/propose", dict(ALPHA, id=name, expected_version=None, definition=definition(ref, name=name)))
            call("metrics/my-draft", version)
            call("metrics/my-pending", dict(inbox, source=ref))
            call("metrics/review-pending", dict(inbox, source=ref), reviewer_token)
            call("metrics/review", version, reviewer_token)
            call("metrics/approve", dict(version, definition_sha256=draft["definition_sha256"]), reviewer_token)
            metrics[name] = dict(source=ref, metric_id=name, metric_version=1, definition_sha256=draft["definition_sha256"])
        call("metrics/retire", dict(ALPHA, source=budget, id="retired", version=1), reviewer_token)
        call("metrics/list", dict(ALPHA, source=budget, limit=10))
        finance = dict(job(budget, "total"), metric_id="budget", metric_version=1, period="2025")
        answer = call("metrics/run", dict(finance, idempotency_key="total"))
        check(answer["result"] == oracle(BUDGET, budget, "2025", "ILS", "major"), "independent exact total")
        call("metrics/status", finance)

        # Comparisons, saved comparisons and reconciliations
        comparison = dict(ALPHA, source=budget, policy_revision=revision, investigation_id="a" * 32,
                          plan=dict(kind="compare_metric", metric_id="budget", metric_version=1, periods=PERIODS))
        call("investigations/run", comparison)
        call("investigations/cancel", dict(comparison, investigation_id="b" * 32), status=cancel)
        saved = dict(comparison, investigation_id="c" * 32)
        task = dict(ALPHA, source=budget, policy_revision=revision, task_id="c" * 32)
        call("comparison-tasks/submit", saved)
        deadline = time.monotonic() + 60
        while call("comparison-tasks/status", task)["task"]["state"] != "completed":
            check(time.monotonic() < deadline, "saved comparison did not finish")
            time.sleep(0.1)
        call("comparison-tasks/report", task)
        call("comparison-tasks/resume", task)
        call("comparison-tasks/cancel", task, status=cancel)
        call("comparison-tasks/list", dict(ALPHA, source=budget, policy_revision=revision, limit=10))
        pair = dict(ALPHA, policy_revision=revision, period="2025", baseline=metrics["budget"], comparison=metrics["actual"])
        for route in ("reconciliations", "record-reconciliations"):
            for action, name in (("run", "match"), ("status", "match"), ("cancel", "stopped")):
                call(f"{route}/{action}", dict(pair, reconciliation_id=f"{route}-{name}"), status=cancel if action == "cancel" else (200,))
        grouped = dict(pair, reconciliation_id="grouped", comparison_group_key=FIELDS[4])
        grouped_receipt = call("record-reconciliations/run", grouped)["receipt_sha256"]

        # Documents
        searches = []
        for route, documents in (("document-search", [note]), ("pdf-search", [pdf]), ("mixed-document-search", [note, pdf])):
            plan = dict(ALPHA, policy_revision=revision, search_id=route, documents=documents, query="budget", limit=5)
            view = call(route + "/run", plan)
            call(route + "/status", plan)
            call(route + "/cancel", dict(plan, search_id=route + "-stopped"), status=cancel)
            searches.append((plan, view))

        def locator(plan, view):
            return dict({key: value for key, value in plan.items() if key != "query"}, job_id=view["job_id"], receipt_sha256=view["receipt_sha256"])
        call("document-search/reopen", locator(*searches[0]))
        call("document-search/detect-formats", dict(ALPHA, policy_revision=revision, sources=[note["source"], pdf["source"]]))
        again = dict(searches[2][0], search_id="second-query", query="review")
        mixed = [locator(*searches[2]), locator(again, call("mixed-document-search/run", again))]
        sources = [note["source"], pdf["source"]]
        receipts = [item["receipt_sha256"] for item in mixed]

        # Every kind of file release, from request to repeated collection
        def release(kind, request, scope, receipt_field=None, receipt=None, pending=None):
            request.update(approval_key=hashlib.sha256(kind.encode()).hexdigest()[:32], ttl_seconds=300)
            approval = call(f"approvals/request-{kind}", request)["approval"]
            lookup = dict(ALPHA, **scope, approval_id=approval["id"])
            if receipt_field:
                lookup[receipt_field] = receipt
            if pending:
                waiting = call(*pending, reviewer_token)
                check(approval["id"] in {item["id"] for item in waiting["items"]}, kind + " is missing from the review list")
            call(f"approvals/review-{kind}", lookup, reviewer_token)
            decision = dict(action_sha256=approval["action_sha256"])
            call(f"approvals/approve-{kind}", dict(decision, lookup=lookup) if receipt_field else dict(decision, **lookup), reviewer_token)
            call(f"approvals/status-{kind}", lookup)
            released = call(f"approvals/release-{kind}", lookup)
            recovery = dict(lookup=lookup, expected_consumption_receipt_sha256=released["consumption"]["receipt_sha256"])
            if not receipt_field:
                recovery["expected_artifact_sha256"] = approval["operation"]["artifact_sha256"]
            check(call(f"approvals/recover-{kind}", recovery) == released, kind + " files changed on recovery")
            check(service.uses(approval["id"]) == 1, kind + " approval was not used exactly once")

        one = dict(source=budget)
        release("quality", dict(quality), one, pending=("approvals/review-pending", inbox))
        release("finance", dict(lookup=finance), one, pending=("approvals/review-pending", inbox))
        both = dict(sources=[budget, actual])
        release("grouped", dict(plan=grouped), both, "expected_record_receipt_sha256", grouped_receipt,
                ("approvals/pending-grouped", dict(ALPHA, **both, limit=10)))
        release("document", dict(locator=mixed[0]), dict(sources=sources), "expected_document_receipt_sha256", receipts[0])
        release("document-comparison", dict(locators=mixed), dict(sources=sources), "expected_document_receipt_sha256", receipts)

        call("audit/events", dict(ALPHA, after=0, limit=100), auditor_token)
        planning = dict(ALPHA, source=budget, policy_revision=revision, plan_id="d" * 32)
        no_model = (200, 409, 503)  # No model is configured here, so authorization is the point of these two.
        call("planning/preview", dict(scope=planning, question="Compare the budget for 2024 and 2025"), status=no_model)
        call("planning/cancel", planning, status=no_model)

    routes = set(re.findall(r'\.route\(\s*"/v1/([^"]+)",\s*post\(', (Path(__file__).resolve().parents[1] / "src/main.rs").read_text()))
    check(used == routes, f"routes without a tenant check: {sorted(routes ^ used)}")
    trail = "enterprise_audit WHERE tenant='alpha' AND actor=? AND outcome"
    check(service.count(trail + "<>'denied'", neighbour["actor"]) == 0, "another tenant's member was allowed something")
    check(service.count(trail + "='denied'", neighbour["actor"]) == len(refusals), "a refused attempt is missing from the audit")
    return f"{len(routes)} routes, {len(refusals)} requests refused to another tenant's fully authorized member and each one audited"


def release(service):
    owner, owner_token = service.person(ALPHA, "owner", ["member"])
    reviewer, reviewer_token = service.person(ALPHA, "reviewer", ["metric_reviewer", "approver"])
    body = csv_body(BUDGET)
    budget = service.source("budget", hashlib.sha256(body).hexdigest(), (owner, reviewer), body)
    approvals = []
    with service.running():
        service.approved_metric(ALPHA, budget, "budget", owner_token, reviewer_token)
        finance = dict(ALPHA, source=budget, metric_id="budget", metric_version=1, period="2025", job_id="total")
        service.post("metrics/run", dict(finance, idempotency_key="total"), owner_token)
        # None waits for the complete reply. "held" keeps the database busy, so the release cannot finish.
        for number, moment in enumerate(("held", 0, 0.004, 0.008, 0.016, 0.032, None)):
            approval = service.post("approvals/request-finance", dict(lookup=finance, approval_key=f"{number:032x}", ttl_seconds=900), owner_token)["approval"]
            lookup = dict(ALPHA, source=budget, approval_id=approval["id"])
            reviewed = service.post("approvals/review-finance", lookup, reviewer_token)["artifact_json"]
            service.post("approvals/approve-finance", dict(lookup, action_sha256=approval["action_sha256"]), reviewer_token)
            approvals.append((moment, approval, lookup, reviewed))
    recorded = []

    def settle(approval, lookup, reviewed, delivered):
        """After the restart the owner gets the exact approved files, and the approval counts once."""
        used = service.post("approvals/status-finance", lookup, owner_token)["consumption"]
        check(used is not None or delivered is None, "delivered files without a recorded use")
        if used is None:
            files = service.post("approvals/release-finance", lookup, owner_token)
        else:
            files = service.post("approvals/recover-finance", dict(lookup=lookup, expected_artifact_sha256=approval["operation"]["artifact_sha256"],
                expected_consumption_receipt_sha256=used["receipt_sha256"]), owner_token)
        check(files["artifact_json"] == reviewed and delivered in (None, files), "collected files differ from the approved files")
        service.post("approvals/release-finance", lookup, owner_token, 409)
        check(service.uses(approval["id"]) == 1, "the approval was not used exactly once")
        recorded.append(used is not None)

    interrupted = None
    for entry in (*approvals, None):
        with service.running() as child:
            if interrupted:
                settle(*interrupted)
            if entry is None:
                break
            moment, approval, lookup, reviewed = entry
            delivered = None
            db = sqlite3.connect(service.home / "enterprise.sqlite", isolation_level=None)
            if moment == "held":
                db.execute("BEGIN IMMEDIATE")
            connection = service.open("approvals/release-finance", lookup, owner_token)
            if moment is not None:
                time.sleep(0.5 if moment == "held" else moment)
                child.kill()
            try:
                reply = connection.getresponse()
                raw = reply.read()
                check(reply.status == 200, "approved release refused")
                delivered = json.loads(raw)
            except (OSError, http.client.HTTPException):
                check(moment is not None, "the complete reply was lost")
            connection.close()
            child.kill()
            child.wait(10)
            db.close()
            interrupted = approval, lookup, reviewed, delivered
    check(recorded[0] is False and recorded[-1] is True, "both sides of the interrupted release were not reached")
    return f"{len(recorded)} releases cut off by a kill, {recorded.count(True)} after the use was recorded, every approval used once"


def queue(service):
    people = {}
    for scope in (ALPHA, BETA):
        people[scope["tenant"]] = (service.person(scope, "member-" + scope["tenant"], ["member"]),
                                   service.person(scope, "reviewer-" + scope["tenant"], ["metric_reviewer"]))
    everyone = [person[0] for pair in people.values() for person in pair]
    body = csv_body(BUDGET)
    small = service.source("budget", hashlib.sha256(body).hexdigest(), everyone, body)
    # Wide ignored notes keep one real calculation busy while the queue fills.
    large = service.home / "objects" / "large"
    with large.open("wb") as stream:
        stream.write((",".join(FIELDS) + "\n").encode())
        for index in range(100_000):
            stream.write(f"row-{index},1.125,ILS,{2024 + index % 2},{'x' * 2000}\n".encode())
    with large.open("rb") as stream:
        version = hashlib.file_digest(stream, "sha256").hexdigest()
    large.rename(large.with_name(version))
    slow = service.source("large", version, everyone)
    numbers = iter(range(1, 100))
    revisions = {}

    def request(scope, source, metric):
        return dict(scope, source=source, policy_revision=revisions[scope["tenant"]], investigation_id=f"{next(numbers):032x}",
                    plan=dict(kind="compare_metric", metric_id=metric, metric_version=1, periods=PERIODS))

    def task(item):
        return dict(tenant=item["tenant"], workspace=WORKSPACE, source=item["source"], policy_revision=item["policy_revision"], task_id=item["investigation_id"])

    def act(action, item, status=200):
        body = item if action == "submit" else task(item)
        return service.post("comparison-tasks/" + action, body, people[item["tenant"]][0][1], status)

    def state(item):
        return act("status", item)["task"]["state"]

    def wait(item, wanted, seconds=90):
        deadline = time.monotonic() + seconds
        while (current := state(item)) != wanted:
            check(time.monotonic() < deadline and current in ("queued", "running"), f"expected {wanted}, found {current}")
            time.sleep(0.02)

    with service.running() as child:
        for scope in (ALPHA, BETA):
            (_, member), (_, reviewer) = people[scope["tenant"]]
            for source, metric in ((small, "budget"), (slow, "large")):
                service.approved_metric(scope, source, metric, member, reviewer)
            revisions[scope["tenant"]] = service.revision(member)
        busy = request(ALPHA, slow, "large")
        act("submit", busy)
        wait(busy, "running")
        waiting = [request(ALPHA, small, "budget") for _ in range(8)]
        for item in waiting:
            act("submit", item)
        # The default is one shared queue. A full queue refuses every tenant and keeps no record.
        for item in (request(ALPHA, small, "budget"), request(BETA, small, "budget")):
            check(act("submit", item, 503) == dict(error="service_unavailable"), "a full queue accepted work")
            check(service.count("enterprise_saved_comparisons WHERE task_id=?", item["investigation_id"]) == 0, "refused work left a record")
        check(state(busy) == "running", "the running comparison ended before the queue was full")
        act("cancel", waiting.pop())
        neighbour = request(BETA, small, "budget")
        act("submit", neighbour)
        child.kill()
        child.wait(10)

    service.admin("saved_queue_limit_set", pending_per_tenant=2)
    with service.running():
        check({state(item) for item in (busy, *waiting, neighbour)} == {"interrupted"}, "a killed gateway lost or repeated queued work")
        act("resume", busy)
        wait(busy, "running")
        for item in waiting[:2]:
            act("resume", item)
        for item in waiting[2:4]:
            act("resume", item, 503)
            check(state(item) == "interrupted", "refused work changed state")
        act("submit", request(ALPHA, small, "budget"), 503)
        act("resume", neighbour)
        check(state(busy) == "running", "the running comparison ended before the tenant limit was checked")
        for item in (busy, *waiting[:2], neighbour):
            wait(item, "completed")
        expected = [oracle(BUDGET, small, period, "ILS", "major") for period in PERIODS]
        for item in (*waiting[:2], neighbour):
            check([view["result"] for view in act("report", item)["investigation"]["finance"]] == expected, "resumed comparison is not exact")
    return "eight waiting comparisons, refusal without a record, a tenant limit of two, and exact results after a kill"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--standalone-digest", help="independently approved standalone manifest SHA-256")
    parser.add_argument("parts", nargs="*", choices=("tenants", "release", "queue", []), default=["tenants", "release", "queue"])
    options = parser.parse_args()
    for part in options.parts:
        with tempfile.TemporaryDirectory(prefix="souldex-safety-") as temporary:
            fixture = Service(options.binary.resolve(), options.runtime.resolve(), options.standalone_digest, Path(temporary).resolve())
            print(f"Passed {part}: {globals()[part](fixture)}.", flush=True)
