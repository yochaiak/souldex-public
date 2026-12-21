"""One actual governed TXT/Markdown/PDF search, shared quota and receipt."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import hashlib
import http.client
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from document_search_http import physical_lines, verify_report
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer, server
from pdf_fixture import make_pdf
from pdf_search_http import oracle as verify_pdf
from quality_http import Observe, serve

SCOPE = dict(tenant="mixed-knowledge-tenant", workspace=WORKSPACE)
PRIVATE = b"private-unmatched-mixed-line"


def independent_report(result, plan, fixtures):
    query = plan["query"].encode()
    remaining = plan["limit"]
    text_docs, pdf_docs, text_data, pdf_data = [], [], [], []
    text_count = pdf_count = 0
    for document in plan["documents"]:
        data, pages = fixtures[document["source"]["id"]]
        if document["format"] == "pdf":
            matches = sum(query in line.encode() for page in pages for line in page)
            returned = min(remaining, matches)
            pdf_count += returned
            pdf_docs.append(document)
            pdf_data.append((data, pages))
        else:
            matches = sum(query in line for _, _, line in physical_lines(data))
            returned = min(remaining, matches)
            text_count += returned
            text_docs.append(document)
            text_data.append(data)
        remaining -= returned
    verify_report(result["text"], dict(plan, documents=text_docs, limit=text_count), text_data)
    verify_pdf(result["pdf"], dict(plan, documents=pdf_docs, limit=pdf_count), pdf_data)
    text, pdf = result["text"], result["pdf"]
    check(result["query"] == plan["query"] and result["complete"] is True and
          result["total_bytes"] == text["total_bytes"] + pdf["total_bytes"] and
          result["matching_lines"] == text["matching_lines"] + pdf["matching_lines"] and
          result["occurrences"] == text["occurrences"] + pdf["occurrences"] and
          result["truncated"] == (result["matching_lines"] > text_count + pdf_count),
          "independent mixed coverage and shared quotation quota")


def exercise(binary, runtime, directory, previous_binary=None, standalone_digest=None, exercise_reopen=False,
             exercise_document_exports=False, exercise_format_detection=False,
             exercise_comparison_exports=False):
    exercise_approved_exports = exercise_document_exports or exercise_comparison_exports
    home = directory / "service"
    config, sign = issuer(directory)
    observer = Observe()
    sensitive = [str(home).encode(), PRIVATE]

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in sensitive), "private admin output")
        return json.loads(raw)

    def account(subject, role):
        actor = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        sensitive.append(token.encode())
        return scope, token

    owner, owner_token = account("mixed-owner", "member")
    partial, partial_token = account("mixed-partial", "member")
    reviewer, reviewer_token = account("mixed-reviewer", "metric_reviewer")
    if exercise_reopen:
        peer, peer_token = account("mixed-authorized-peer", "member")
    if exercise_approved_exports:
        approver, approver_token = account("document-approver", "approver")
        export_peer, export_peer_token = account("document-export-peer", "member")
        partial_approver, partial_approver_token = account("partial-document-approver", "approver")
    fixtures = {}

    def register(name, fmt, data, pages=None):
        version = hashlib.sha256(data).hexdigest()
        path = home / "objects" / version
        if not path.exists():
            path.write_bytes(data)
        path.chmod(0o400)
        source = dict(id=name, version=version, acl_revision=1)
        admin("source", **SCOPE, source=source, valid_until=int(time.time()) + 600)
        for scope in (owner, reviewer):
            admin("grant", scope=scope, source=source, read=True, analyze=scope == owner,
                  export=exercise_approved_exports and scope == owner)
        if exercise_reopen:
            admin("grant", scope=peer, source=source, read=True, analyze=True, export=False)
        if exercise_approved_exports:
            admin("grant", scope=approver, source=source, read=True, analyze=False, export=False)
            admin("grant", scope=export_peer, source=source, read=True, analyze=True, export=True)
            if name != "policy-memo":
                admin("grant", scope=partial_approver, source=source, read=True, analyze=False, export=False)
        fixtures[name] = data, pages
        return dict(source=source, format=fmt)

    text = register("analyst-note", "text", b"budget budget\r\n" + PRIVATE + b"\n" + "תקציב budget\n".encode())
    pdf_pages = [["budget review", "budget budget"], [], ["תקציב", "other"]]
    pdf = register("ministry-circular", "pdf", make_pdf(pdf_pages), pdf_pages)
    md = register("policy-memo", "markdown", "# מדיניות\nbudget end\nתקציב budget\n".encode())
    blank_pages = [[]]
    blank = register("empty-text-layer", "pdf", make_pdf(blank_pages), blank_pages)
    bad = register("bad-pdf", "pdf", b"%PDF-1.4\ninvalid xref and trailer")
    slow_pages = [["budget implementation evidence"] * 128 for _ in range(192)]
    slow = register("larger-pdf", "pdf", make_pdf(slow_pages), slow_pages)
    if exercise_document_exports:
        formula = register("formula-note", "text", b'=SUM(1,2) budget "literal"\n')
    if exercise_format_detection:
        binary_doc = register("binary-prefix", "text", b"\x00\x01\x02")
        split_utf8 = register("utf8-boundary", "text", b"a" * 8191 + "א\n".encode())
        incomplete_utf8 = register("incomplete-utf8", "text", b"abc\xd7")
        invalid_tail = register("invalid-utf8-tail", "text", b"a" * 8192 + b"\x00")
        empty_text = register("empty-text", "text", b"")
    for item in (text, pdf, md):
        admin("grant", scope=partial, source=item["source"], read=True,
              analyze=item != md, export=False)

    def post(port, route, body, token=owner_token, status=200, error=None):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
        try:
            client.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            reply = client.getresponse()
            raw = reply.read(512 * 1024 + 1)
            accepted = status if isinstance(status, tuple) else (status,)
            check(reply.status in accepted and len(raw) <= 512 * 1024 and
                  all(marker not in raw for marker in sensitive),
                  f"{route} expected {status}, received {reply.status}: {raw[:100]!r}")
            value = json.loads(raw)
            if reply.status != 200:
                check(set(value) == {"error"}, "unsafe mixed error")
                if error is not None:
                    check(value["error"] == error, f"unexpected error {value}")
            return value
        finally:
            client.close()

    def mixed(port, action, body, **kwargs):
        return post(port, "mixed-document-search/" + action, body, **kwargs)

    def locator(plan, view):
        return dict({key: value for key, value in plan.items() if key != "query"},
                    job_id=view["job_id"], receipt_sha256=view["receipt_sha256"])

    def reopen(port, body, **kwargs):
        return post(port, "document-search/reopen", body, **kwargs)

    def check_reopen(port, plan, view):
        code = locator(plan, view)
        check("query" not in code and reopen(port, code) == dict(plan=plan, view=view),
              "exact verified document reopening without submitted query")
        return code

    def report_export(port, operation, body, **kwargs):
        return post(port, "approvals/" + operation + "-document", body, **kwargs)

    def comparison_export(port, operation, body, **kwargs):
        return post(port, "approvals/" + operation + "-document-comparison", body, **kwargs)

    def detect(port, body, **kwargs):
        return post(port, "document-search/detect-formats", body, **kwargs)

    def expected_csv(plan, result):
        columns = ["record_type", "source_id", "format", "source_version", "page", "line", "line_start_byte",
                   "quote_start_byte", "match_start_byte", "matching_lines", "occurrences", "returned_passages",
                   "pages_without_text", "exact_quote"]
        if "text" in result and "pdf" in result:
            text_report, pdf_report = result["text"], result["pdf"]
        elif all(doc["format"] == "pdf" for doc in plan["documents"]):
            text_report, pdf_report = None, result
        else:
            text_report, pdf_report = result, None
        integer = lambda value: f"integer:{value}"
        rows = [columns, ["summary", "", "", "", "", "", "", "", "", integer(result["matching_lines"]),
                 integer(result["occurrences"]), integer(sum(len(report["passages"]) for report in
                 (text_report, pdf_report) if report)), integer(pdf_report["pages_without_text"] if pdf_report else 0),
                 "text:" + plan["query"]]]
        indices = {"text": 0, "pdf": 0}
        for doc in plan["documents"]:
            group = "pdf" if doc["format"] == "pdf" else "text"
            report = pdf_report if group == "pdf" else text_report
            index = indices[group]
            indices[group] += 1
            coverage = report["sources"][index]
            source_fields = ["text:" + doc["source"]["id"], doc["format"], "sha256:" + doc["source"]["version"]]
            rows.append(["source", *source_fields, "", "", "", "", "", integer(coverage["matching_lines"]),
                         integer(coverage["occurrences"]), integer(coverage["returned_passages"]),
                         integer(coverage.get("pages_without_text", 0)), ""])
            for witness in report["passages"]:
                if witness["source_index"] != index:
                    continue
                passage = witness["passage"] if group == "pdf" else witness
                rows.append(["quote", *source_fields, integer(passage["page"]) if group == "pdf" else "",
                             integer(passage["line"]), "" if group == "pdf" else integer(passage["line_start_byte"]),
                             integer(passage["quote_start_byte"]), integer(passage["match_start_byte"]), "",
                             integer(passage["line_occurrences"]), "", "", "text:" + passage["quote"]])
        return rows

    def export_artifact(review, proposal, plan, view):
        raw = review["artifact_json"].encode()
        check(hashlib.sha256(raw).hexdigest() == proposal["approval"]["operation"]["artifact_sha256"],
              "approved exact artifact digest")
        artifact = json.loads(raw)
        check(artifact["kind"] == "document-search-report-export-v1" and len(artifact["files"]) == 2,
              "document export artifact identity")
        for file, manifest, name, media in zip(artifact["files"], proposal["files"],
                ("document-search-citations.csv", "document-search-evidence.json"),
                ("text/csv; charset=utf-8", "application/json")):
            content = file["content"].encode()
            check(file["filename"] == name and file["media_type"] == media and
                  hashlib.sha256(content).hexdigest() == file["sha256"] and
                  manifest == dict(filename=name, media_type=media, bytes=len(content), sha256=file["sha256"]),
                  "exact approved file identity")
        evidence = json.loads(artifact["files"][1]["content"])
        check(evidence["kind"] == artifact["kind"] and evidence["owner"] == owner["actor"] and
              evidence["locator"] == locator(plan, view) and evidence["plan"] == plan and evidence["result"] == view["result"],
              "exact complete original evidence")
        rows = list(csv.reader(io.StringIO(artifact["files"][0]["content"], newline="")))
        check(rows == expected_csv(plan, view["result"]), "independent complete ordered CSV citations and coverage")
        return artifact

    def request_export(port, plan, view, key):
        body = dict(locator=locator(plan, view), approval_key=key, ttl_seconds=120)
        proposal = report_export(port, "request", body)
        check(proposal["document_receipt_sha256"] == view["receipt_sha256"], "approval bound to original receipt")
        lookup = dict(SCOPE, sources=[d["source"] for d in plan["documents"]],
                      approval_id=proposal["approval"]["id"], expected_document_receipt_sha256=view["receipt_sha256"])
        return body, proposal, lookup

    def approve_export(port, plan, view, key, adverse=False):
        body, proposal, lookup = request_export(port, plan, view, key)
        check(report_export(port, "request", body) == proposal, "exact approval request replay")
        review = report_export(port, "review", lookup, token=approver_token)
        artifact = export_artifact(review, proposal, plan, view)
        action = dict(lookup=lookup, action_sha256=proposal["approval"]["action_sha256"])
        if adverse:
            report_export(port, "release", lookup, status=(403,409))
            report_export(port, "review", lookup, status=(403,409))
            report_export(port, "approve", action, status=(403,409))
            report_export(port, "request", body, token=approver_token, status=(403,404,409))
            report_export(port, "release", lookup, token=approver_token, status=(403,409))
            report_export(port, "status", lookup, token=export_peer_token, status=(403,404,409))
            report_export(port, "review", lookup, token=partial_approver_token, status=403)
            for changed in (dict(lookup, sources=list(reversed(lookup["sources"]))),
                            dict(lookup, sources=lookup["sources"][:-1]),
                            dict(lookup, expected_document_receipt_sha256="0"*64)):
                report_export(port, "review", changed, token=approver_token, status=(403,404,409))
            report_export(port, "approve", dict(action, action_sha256="0"*64), token=approver_token, status=409)
            report_export(port, "request", dict(body, ttl_seconds=119), status=409)
        approved = report_export(port, "approve", action, token=approver_token)
        check(approved["decision"] is not None and approved["consumption"] is None and
              approved["decision"]["approver"] == approver["actor"], "independent approval and no consumption")
        if adverse:
            path = home / "receipts" / (approved["operation"]["artifact_sha256"] + ".json")
            original = path.read_bytes()
            path.write_bytes(original + b"\n")
            report_export(port, "release", lookup, status=409, error="source_unverified")
            path.write_bytes(original)
            check(report_export(port, "status", lookup)["consumption"] is None, "tampered artifact consumed")
        released = report_export(port, "release", lookup)
        check(released["artifact_json"] == review["artifact_json"], "exact independently approved release bytes")
        consumed = report_export(port, "status", lookup)["consumption"]
        check(consumed == released["consumption"], "durable single consumption")
        recovery = dict(lookup=lookup, expected_consumption_receipt_sha256=consumed["receipt_sha256"])
        check(report_export(port, "recover", recovery) == released, "exact consumed delivery recovery")
        report_export(port, "release", lookup, status=409)
        report_export(port, "recover", dict(recovery, expected_consumption_receipt_sha256="0"*64), status=409)
        check(export_consumptions(lookup["approval_id"]) == 1, "document release consumed more than once")
        return dict(lookup=lookup, recovery=recovery, released=released,
                    artifact_sha256=proposal["approval"]["operation"]["artifact_sha256"],
                    files=proposal["files"], receipt_sha256=view["receipt_sha256"], artifact=artifact)

    def comparison_rows(plans, views):
        # The mixed receipt reports were each checked against the original
        # synthetic text/PDF sources by independent_report before this call.
        groups = []
        for plan, view in zip(plans, views):
            result = view["result"]
            if "text" in result and "pdf" in result:
                coverage = result["text"]["sources"] + result["pdf"]["sources"]
            else:
                coverage = result["sources"]
            groups.append({item["document"]["source"]["id"]: item for item in coverage})
        rows = []
        for doc in plans[0]["documents"]:
            key = doc["source"]["id"]
            first, second = (group[key] for group in groups)
            rows.append(dict(source=doc["source"], format=doc["format"],
                bytes=first["bytes"], lines=first["lines"],
                first_matching_lines=first["matching_lines"], first_occurrences=first["occurrences"],
                first_returned_passages=first["returned_passages"],
                second_matching_lines=second["matching_lines"], second_occurrences=second["occurrences"],
                second_returned_passages=second["returned_passages"],
                pdf_pages=first.get("page_count"), pdf_pages_without_text=first.get("pages_without_text")))
        return rows

    def comparison_artifact(review, proposal, plans, views):
        raw = review["artifact_json"].encode()
        check(hashlib.sha256(raw).hexdigest() == proposal["approval"]["operation"]["artifact_sha256"],
              "paired comparison artifact hash")
        artifact = json.loads(raw)
        kind = "document-search-comparison-export-v1"
        check(set(artifact) == {"kind", "files"} and artifact["kind"] == kind and len(artifact["files"]) == 2,
              "paired comparison artifact kind and file count")
        for file, manifest, name, media in zip(artifact["files"], proposal["files"],
                ("document-search-comparison.csv", "document-search-comparison-evidence.json"),
                ("text/csv; charset=utf-8", "application/json")):
            content = file["content"].encode()
            check(file["filename"] == name and file["media_type"] == media and
                  hashlib.sha256(content).hexdigest() == file["sha256"] and
                  manifest == dict(filename=name, media_type=media, bytes=len(content), sha256=file["sha256"]),
                  "paired comparison exact file manifest")
        evidence = json.loads(artifact["files"][1]["content"])
        expected_searches = []
        for plan, view in zip(plans, views):
            original = json.loads((home / "receipts" / (view["receipt_sha256"] + ".json")).read_bytes())
            expected_searches.append(dict(kind="document-search-report-export-v1", owner=owner["actor"],
                locator=locator(plan, view), plan=plan, result=view["result"],
                reader_sha256=original.get("reader_sha256"), runtime_sha256=original.get("runtime_sha256")))
        rows = comparison_rows(plans, views)
        check(evidence == dict(kind=kind, owner=owner["actor"], searches=expected_searches, rows=rows),
              "both exact original evidence values and ordered comparison coverage")
        columns = ["source_id", "format", "source_version", "acl_revision", "bytes", "lines",
                   "first_matching_lines", "first_occurrences", "first_returned_passages",
                   "second_matching_lines", "second_occurrences", "second_returned_passages",
                   "pdf_pages", "pdf_pages_without_text"]
        expected_csv = [columns]
        for row in rows:
            source = row["source"]
            integer = lambda value: "" if value is None else f"integer:{value}"
            expected_csv.append(["text:" + source["id"], row["format"], "sha256:" + source["version"],
                integer(source["acl_revision"]), *(integer(row[column]) for column in columns[4:])])
        csv_rows = list(csv.reader(io.StringIO(artifact["files"][0]["content"], newline="")))
        check(csv_rows == expected_csv, "exact inert paired comparison CSV coverage")
        return artifact

    def request_comparison(port, plans, views, key):
        body = dict(locators=[locator(plan, view) for plan, view in zip(plans, views)],
                    approval_key=key, ttl_seconds=120)
        proposal = comparison_export(port, "request", body)
        receipts = [view["receipt_sha256"] for view in views]
        check(proposal["document_receipt_sha256"] == receipts, "comparison ordered original receipt pair")
        lookup = dict(SCOPE, sources=[d["source"] for d in plans[0]["documents"]],
                      approval_id=proposal["approval"]["id"], expected_document_receipt_sha256=receipts)
        return body, proposal, lookup

    def approve_comparison(port, plans, views, key):
        before = claims()
        body, proposal, lookup = request_comparison(port, plans, views, key)
        check(comparison_export(port, "request", body) == proposal, "comparison idempotent request")
        review = comparison_export(port, "review", lookup, token=approver_token)
        artifact = comparison_artifact(review, proposal, plans, views)
        action = dict(lookup=lookup, action_sha256=proposal["approval"]["action_sha256"])
        comparison_export(port, "release", lookup, status=(403,409))
        comparison_export(port, "review", lookup, status=(403,409))
        comparison_export(port, "approve", action, status=(403,409))
        comparison_export(port, "request", body, token=approver_token, status=(403,404,409))
        comparison_export(port, "request", body, token=export_peer_token, status=(403,404,409))
        comparison_export(port, "release", lookup, token=approver_token, status=(403,409))
        comparison_export(port, "status", lookup, token=export_peer_token, status=(403,404,409))
        comparison_export(port, "review", lookup, token=partial_approver_token, status=403)
        for changed in (dict(lookup, sources=list(reversed(lookup["sources"]))),
                        dict(lookup, sources=lookup["sources"][:-1]),
                        dict(lookup, expected_document_receipt_sha256=list(reversed(lookup["expected_document_receipt_sha256"]))),
                        dict(lookup, expected_document_receipt_sha256=[lookup["expected_document_receipt_sha256"][0], "0"*64])):
            comparison_export(port, "review", changed, token=approver_token, status=(403,404,409))
        for changed in (
            dict(body, locators=list(reversed(body["locators"]))),
            dict(body, locators=[body["locators"][0], body["locators"][0]]),
            dict(body, locators=[body["locators"][0], dict(body["locators"][1], documents=list(reversed(body["locators"][1]["documents"])))]),
            dict(body, locators=[body["locators"][0], dict(body["locators"][1], receipt_sha256="0"*64)]),
        ):
            comparison_export(port, "request", changed, status=(403,404,409))
        comparison_export(port, "request", dict(body, ttl_seconds=119), status=409)
        comparison_export(port, "approve", dict(action, action_sha256="0"*64), token=approver_token, status=409)
        # Single-document routes must not accept a paired artifact even when
        # the action and one receipt identity are legitimate.
        single_lookup = dict(lookup, expected_document_receipt_sha256=lookup["expected_document_receipt_sha256"][0])
        report_export(port, "review", single_lookup, token=approver_token, status=409)
        approved = comparison_export(port, "approve", action, token=approver_token)
        check(approved["decision"] is not None and approved["consumption"] is None and
              approved["decision"]["approver"] == approver["actor"], "independent paired approval")
        for digest in (approved["operation"]["artifact_sha256"], views[0]["receipt_sha256"], views[1]["receipt_sha256"]):
            path = home / "receipts" / (digest + ".json")
            original = path.read_bytes()
            path.write_bytes(original + b"\n")
            comparison_export(port, "release", lookup, status=409, error="source_unverified")
            path.write_bytes(original)
            check(comparison_export(port, "status", lookup)["consumption"] is None, "tampered pair consumed")
        released = comparison_export(port, "release", lookup)
        check(released["artifact_json"] == review["artifact_json"], "exact approved comparison delivery bytes")
        check(comparison_export(port, "status", lookup)["consumption"] == released["consumption"], "paired consumption")
        recovery = dict(lookup=lookup, expected_consumption_receipt_sha256=released["consumption"]["receipt_sha256"])
        check(comparison_export(port, "recover", recovery) == released, "comparison exact recovery")
        comparison_export(port, "release", lookup, status=409)
        comparison_export(port, "recover", dict(recovery, expected_consumption_receipt_sha256="0"*64), status=409)
        check(export_consumptions(lookup["approval_id"]) == 1 and claims() == before,
              "comparison must consume exactly once without submitting another search")
        return dict(lookup=lookup, recovery=recovery, released=released,
                    artifact_sha256=approved["operation"]["artifact_sha256"], files=proposal["files"],
                    receipt_sha256=lookup["expected_document_receipt_sha256"], rows=json.loads(artifact["files"][1]["content"])["rows"])

    def events():
        return admin("audit", scope=owner, after=0, limit=1000)["events"]

    def claims():
        return [event["resource"] for event in events() if event["kind"] == "claimed"]

    def export_consumptions(identifier):
        return sum(event["kind"] == "approval_consumed" and event["resource"] == identifier for event in events())

    def hidden(view, state):
        check(view["state"] == state and view["result"] is None and view["receipt_sha256"] is None,
              "partial mixed search evidence disclosed")

    # A completed older native text receipt remains bound to its historical
    # reader fingerprint even though the current validator admits zero quota
    # internally for mixed search. The public text endpoint remains positive.
    with server(previous_binary or binary, home, config) as port:
        workspace = post(port, "session/workspaces", {"limit": 10})
        check(not workspace["capabilities"].get("mixed_document_search"), "mixed reader advertised without PDF runtime")
        revision = workspace["memberships"][0]["policy_revision"]
        text_plan = dict(SCOPE, search_id="old-text", policy_revision=revision,
                         documents=[text, md], query="budget", limit=2)
        old_text = post(port, "document-search/run", text_plan)
        verify_report(old_text["result"], text_plan, [fixtures[text["source"]["id"]][0], fixtures[md["source"]["id"]][0]])
        old_receipt = (home / "receipts" / (old_text["receipt_sha256"] + ".json")).read_bytes()
        old_reader = json.loads(old_receipt)["reader_sha256"]

    historical = []
    if exercise_reopen and previous_binary:
        with serve(previous_binary, home, config, runtime, observer, allow_warning=True,
                   standalone_digest=standalone_digest) as port:
            for route, identifier, documents in (
                ("pdf-search", "old-pdf-reopen", [pdf, blank]),
                ("mixed-document-search", "old-mixed-reopen", [text, pdf, md]),
            ):
                previous_plan = dict(text_plan, search_id=identifier, documents=documents, query="תקציב")
                previous_view = post(port, route + "/run", previous_plan)
                previous_receipt = home / "receipts" / (previous_view["receipt_sha256"] + ".json")
                historical.append((previous_plan, previous_view, previous_receipt, previous_receipt.read_bytes()))

    with serve(binary, home, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        workspace = post(port, "session/workspaces", {"limit": 10})
        check(workspace["capabilities"]["mixed_document_search"] is True and
              workspace["capabilities"]["pdf_search"] is True, "mixed capability unavailable")
        if exercise_document_exports:
            check(workspace["capabilities"]["document_report_exports"] is True, "document export capability missing")
        if exercise_comparison_exports:
            check(workspace["capabilities"]["document_comparison_exports"] is True, "document comparison export capability missing")
        if exercise_format_detection:
            check(workspace["capabilities"]["document_format_detection"] is True, "document format detection capability missing")
        check(post(port, "document-search/status", text_plan) == old_text, "prior completed text receipt failed")
        check((home / "receipts" / (old_text["receipt_sha256"] + ".json")).read_bytes() == old_receipt,
              "prior text receipt mutated")
        if exercise_reopen:
            check(workspace["capabilities"]["document_search_reopen"] is True, "reopening capability missing")
            check_reopen(port, text_plan, old_text)
            for previous_plan, previous_view, previous_receipt, previous_bytes in historical:
                check_reopen(port, previous_plan, previous_view)
                check(previous_receipt.read_bytes() == previous_bytes, "historical reopening changed receipt")
        pdf_plan = dict(text_plan, search_id="pure-pdf", documents=[pdf, blank])
        pure_pdf = post(port, "pdf-search/run", pdf_plan)
        verify_pdf(pure_pdf["result"], pdf_plan, [fixtures[pdf["source"]["id"]], fixtures[blank["source"]["id"]]])
        post(port, "document-search/run", dict(text_plan, search_id="native-zero", limit=0), status=400)
        post(port, "pdf-search/run", dict(pdf_plan, search_id="pdf-zero", limit=0), status=400)

        if exercise_format_detection:
            detection_claims = claims()
            detection_receipts = set((home / "receipts").glob("*.json"))
            detection_documents = [pdf, text, md, blank, bad, binary_doc, split_utf8, incomplete_utf8, invalid_tail, empty_text]
            detection_request = dict(SCOPE, policy_revision=revision, sources=[d["source"] for d in detection_documents])
            detection = detect(port, detection_request)
            expected = [("pdf", "pdf_header"), ("text", "utf8_prefix"), ("text", "utf8_prefix"),
                        ("pdf", "pdf_header"), ("pdf", "pdf_header"), (None, "unsupported_prefix"),
                        ("text", "utf8_prefix"), (None, "unsupported_prefix"), ("text", "utf8_prefix"),
                        ("text", "utf8_prefix")]
            hints = [dict(source=d["source"], candidate=candidate, reason=reason,
                inspected_bytes=min(8192, len(fixtures[d["source"]["id"]][0])), total_bytes=len(fixtures[d["source"]["id"]][0]))
                for d,(candidate,reason) in zip(detection_documents, expected)]
            check(detection == dict(SCOPE, policy_revision=revision, documents=hints), "bounded exact ordered format hints")
            restricted = dict(detection_request, sources=[text["source"], md["source"]])
            detect(port, restricted, token=partial_token, status=403)
            detect(port, restricted, token=reviewer_token, status=403)
            detect(port, dict(restricted, sources=[text["source"], text["source"]]), status=400)
            detect(port, dict(restricted, policy_revision=revision-1), status=409)
            detect(port, dict(restricted, sources=[dict(text["source"], version="0"*64)]), status=(403,409))
            changed_path = home / "objects" / split_utf8["source"]["version"]
            original = fixtures[split_utf8["source"]["id"]][0]
            changed_path.chmod(0o600)
            changed_path.write_bytes(original[:-1] + b" ")  # after the inspected prefix and same length
            changed_path.chmod(0o400)
            detect(port, dict(detection_request, sources=[split_utf8["source"]]), status=409, error="source_unverified")
            changed_path.chmod(0o600)
            changed_path.write_bytes(original)
            changed_path.chmod(0o400)
            check(detect(port, detection_request) == detection, "restored verified bytes recover the same suggestions")
            check(claims() == detection_claims and set((home / "receipts").glob("*.json")) == detection_receipts,
                  "format preview created a durable native search or receipt")
            # A valid prefix does not certify the entire document reader format.
            invalid_plan = dict(text_plan, search_id="detected-but-invalid", documents=[invalid_tail], query="a", limit=1)
            post(port, "document-search/run", invalid_plan, status=409, error="document_unverified")
            hidden(post(port, "document-search/status", invalid_plan), "failed")

        plan = dict(SCOPE, search_id="mixed-budget", policy_revision=revision,
                    documents=[text, pdf, md], query="budget", limit=3)
        hidden(mixed(port, "status", plan), "not_started")
        before = claims()
        mixed(port, "run", plan, token=partial_token, status=403)
        mixed(port, "run", plan, token=reviewer_token, status=403)
        mixed(port, "run", dict(plan, documents=[text, text, pdf]), status=400)
        mixed(port, "run", dict(plan, documents=[text, md]), status=400)
        mixed(port, "run", dict(plan, documents=[pdf, blank]), status=400)
        mixed(port, "run", dict(plan, limit=0), status=400)
        mixed(port, "run", dict(plan, limit=65), status=400)
        mixed(port, "run", dict(plan, query="two\nlines"), status=400)
        mixed(port, "run", dict(plan, policy_revision=revision-1), status=409, error="policy_stale")
        wrong = dict(text, source=dict(text["source"], version="0"*64))
        mixed(port, "run", dict(plan, documents=[wrong, pdf, md]), status=(403,409))
        check(claims() == before, "invalid mixed scope admitted execution")
        receipts_before = set((home / "receipts").glob("*.json"))
        answer = mixed(port, "run", plan)
        check(answer["state"] == "completed" and re.fullmatch("[a-f0-9]{64}", answer["receipt_sha256"]),
              "one complete mixed receipt")
        independent_report(answer["result"], plan, fixtures)
        check(claims() == before + [answer["job_id"]], "mixed search claimed more than one job")
        receipt = home / "receipts" / (answer["receipt_sha256"] + ".json")
        check(set((home / "receipts").glob("*.json")) == receipts_before | {receipt}, "mixed search produced subreceipts")
        raw = receipt.read_bytes()
        stored = json.loads(raw)
        check(hashlib.sha256(raw).hexdigest() == answer["receipt_sha256"] and stored["report"] == answer["result"] and
              len(stored["objects"]) == 3 and re.fullmatch("[a-f0-9]{64}", stored["reader_sha256"]) and
              re.fullmatch("[a-f0-9]{64}", stored["runtime_sha256"]), "mixed receipt provenance")
        if previous_binary and not exercise_reopen:
            check(old_reader != stored["reader_sha256"], "new native fingerprint did not change with validator source")
        check(mixed(port, "status", plan) == answer and mixed(port, "run", plan) == answer and
              claims() == before + [answer["job_id"]], "receipt review did not reproduce original result")
        mixed(port, "run", dict(plan, documents=[pdf, text, md]), status=409)
        mixed(port, "status", dict(plan, query="Budget"), status=409)

        if exercise_reopen:
            old_text_code = check_reopen(port, text_plan, old_text)
            pdf_code = check_reopen(port, pdf_plan, pure_pdf)
            mixed_code = check_reopen(port, plan, answer)
            for altered in (
                dict(mixed_code, receipt_sha256="0"*64),
                dict(mixed_code, receipt_sha256=old_text["receipt_sha256"]),
                dict(mixed_code, limit=4),
                dict(mixed_code, search_id="other-search"),
                dict(mixed_code, documents=[pdf, text, md]),
                dict(mixed_code, documents=[text, pdf]),
                dict(mixed_code, documents=[dict(text, format="markdown"), pdf, md]),
                dict(mixed_code, policy_revision=revision-1),
                dict(mixed_code, job_id="unknown-search"),
            ):
                reopen(port, altered, status=(403,404,409))
            reopen(port, mixed_code, token=peer_token, status=(403,404,409))
            reopen(port, mixed_code, token=partial_token, status=403)
            reopen(port, mixed_code, token=reviewer_token, status=403)
            check(claims() == before + [answer["job_id"]] and receipt.read_bytes() == raw,
                  "reopen unexpectedly executed a new job or changed original receipt")

        document_exports = {}
        if exercise_document_exports:
            export_claims = claims()
            for label, export_plan, export_result, key in (
                ("text", text_plan, old_text, "1"*32),
                ("pdf", pdf_plan, pure_pdf, "2"*32),
                ("mixed", plan, answer, "3"*32),
            ):
                document_exports[label] = approve_export(port, export_plan, export_result, key, adverse=label == "mixed")
            check(claims() == export_claims, "document approval submitted another native search job")
            formula_plan = dict(text_plan, search_id="formula-export", documents=[formula], query="budget", limit=1)
            formula_view = post(port, "document-search/run", formula_plan)
            document_exports["formula"] = approve_export(port, formula_plan, formula_view, "4"*32)
            formula_rows = list(csv.reader(io.StringIO(document_exports["formula"]["artifact"]["files"][0]["content"])))
            check(formula_rows[-1][-1] == 'text:=SUM(1,2) budget "literal"', "formula-like quotation remained inert and exact")
            short = report_export(port, "request", dict(locator=locator(text_plan, old_text), approval_key="6"*32, ttl_seconds=2))
            short_lookup = dict(SCOPE, sources=[d["source"] for d in text_plan["documents"]],
                approval_id=short["approval"]["id"], expected_document_receipt_sha256=old_text["receipt_sha256"])
            time.sleep(max(0, short["approval"]["expires_ms"]/1000 - time.time()) + .05)
            report_export(port, "review", short_lookup, token=approver_token, status=403, error="authorization_denied")
            report_export(port, "status", short_lookup, status=403, error="authorization_denied")
            check(export_consumptions(short_lookup["approval_id"]) == 0, "expired approval consumed")
            cancelled_export_plan = dict(plan, search_id="cancelled-after-report", limit=1)
            cancelled_view = mixed(port, "run", cancelled_export_plan)
            _, proposed, cancel_lookup = request_export(port, cancelled_export_plan, cancelled_view, "5"*32)
            report_export(port, "approve", dict(lookup=cancel_lookup, action_sha256=proposed["approval"]["action_sha256"]), token=approver_token)
            hidden(mixed(port, "cancel", cancelled_export_plan), "cancelled")
            report_export(port, "release", cancel_lookup, status=409)
            report_export(port, "review", cancel_lookup, token=approver_token, status=409)
            check(export_consumptions(cancel_lookup["approval_id"]) == 0, "cancelled search approval consumed")

        followups = {}
        for identifier, docs, query, limit in (
            ("zero-pdf-quota", [text, pdf, md], "budget", 1),
            ("zero-text-quota", [pdf, text, md], "budget", 1),
            ("mixed-hebrew", [text, pdf, md], "תקציב", 64),
            ("mixed-no-match", [text, blank, md], "NO_MATCH", 64),
        ):
            next_plan = dict(plan, search_id=identifier, documents=docs, query=query, limit=limit)
            view = mixed(port, "run", next_plan)
            independent_report(view["result"], next_plan, fixtures)
            check(mixed(port, "status", next_plan) == view, "zero-quota or bilingual mixed receipt review")
            followups[identifier] = dict(receipt_sha256=view["receipt_sha256"],
                matching_lines=view["result"]["matching_lines"], occurrences=view["result"]["occurrences"],
                text_passages=len(view["result"]["text"]["passages"]), pdf_passages=len(view["result"]["pdf"]["passages"]))
            if identifier == "mixed-hebrew":
                hebrew_plan, hebrew_view = next_plan, view
            if identifier == "zero-pdf-quota":
                same_query_plan, same_query_view = next_plan, view
            if identifier == "mixed-no-match":
                empty_plan, empty_view = next_plan, view
                if exercise_reopen:
                    empty_code = check_reopen(port, next_plan, view)
        comparison_result = None
        if exercise_comparison_exports:
            comparison_export(port, "request", dict(locators=[locator(plan, answer), locator(same_query_plan, same_query_view)],
                approval_key="9"*32, ttl_seconds=120), status=409)
            comparison_result = approve_comparison(port, [plan, hebrew_plan], [answer, hebrew_view], "7"*32)
            # Cancel just the second original investigation after approval;
            # the first remains an independently valid completed search.
            second_cancel = dict(hebrew_plan, search_id="comparison-cancel-second")
            second_view = mixed(port, "run", second_cancel)
            _, proposed, cancel_lookup = request_comparison(port, [plan, second_cancel], [answer, second_view], "8"*32)
            comparison_export(port, "approve", dict(lookup=cancel_lookup, action_sha256=proposed["approval"]["action_sha256"]), token=approver_token)
            hidden(mixed(port, "cancel", second_cancel), "cancelled")
            comparison_export(port, "release", cancel_lookup, status=409)
            comparison_export(port, "review", cancel_lookup, token=approver_token, status=409)
            check(export_consumptions(cancel_lookup["approval_id"]) == 0 and
                  mixed(port, "status", plan) == answer, "cancelled second original must fence the paired release")
            # The selected blank PDF contributes no witnesses to either
            # search, but its exact bytes must remain current before release.
            blank_comparison_plan = dict(empty_plan, search_id="comparison-blank-scope", query="budget")
            blank_comparison_view = mixed(port, "run", blank_comparison_plan)
            independent_report(blank_comparison_view["result"], blank_comparison_plan, fixtures)
            _, proposed, blank_lookup = request_comparison(port, [empty_plan, blank_comparison_plan],
                [empty_view, blank_comparison_view], "a"*32)
            comparison_export(port, "approve", dict(lookup=blank_lookup, action_sha256=proposed["approval"]["action_sha256"]), token=approver_token)
        impossible = dict(plan, search_id="invalid-late-pdf", documents=[text, md, bad])
        mixed(port, "run", impossible, status=409, error="document_unverified")
        hidden(mixed(port, "status", impossible), "failed")
        cancelled = dict(plan, search_id="cancelled-before-start")
        hidden(mixed(port, "cancel", cancelled), "cancelled")
        hidden(mixed(port, "status", cancelled), "cancelled")
        mixed(port, "run", cancelled, status=409)

        def running(port, request, future):
            deadline = time.monotonic() + 7
            while True:
                check(not future.done() and time.monotonic() < deadline, "live mixed job not observed")
                state = mixed(port, "status", request)
                if state["state"] == "running":
                    return state
                time.sleep(0.005)

        live = dict(plan, search_id="live-cancel", documents=[slow, text])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(mixed, port, "run", live, status=(403,409,503))
            running(port, live, future)
            if exercise_format_detection:
                detect(port, dict(detection_request, sources=[text["source"]]), status=503)
            hidden(mixed(port, "cancel", live), "cancelled")
            future.result(timeout=20)
        hidden(mixed(port, "status", live), "cancelled")
        previous_claims = claims()

    with serve(binary, home, config, runtime, observer, allow_warning=True, standalone_digest=standalone_digest) as port:
        check(mixed(port, "status", plan) == answer and mixed(port, "run", plan) == answer and
              claims() == previous_claims and receipt.read_bytes() == raw, "mixed receipt restart replay")
        check(post(port, "document-search/status", text_plan) == old_text and
              post(port, "pdf-search/status", pdf_plan) == pure_pdf, "homogeneous endpoints changed")
        if exercise_reopen:
            check_reopen(port, text_plan, old_text)
            check_reopen(port, pdf_plan, pure_pdf)
            check_reopen(port, plan, answer)
            check(claims() == previous_claims, "reopen after native restart submitted another job")
        if exercise_document_exports:
            for export in document_exports.values():
                check(report_export(port, "recover", export["recovery"]) == export["released"], "native restart exact delivery recovery")
                check(export_consumptions(export["lookup"]["approval_id"]) == 1, "restart duplicated approval consumption")
            check(claims() == previous_claims, "report recovery after restart resubmitted search")
        if exercise_comparison_exports:
            check(comparison_export(port, "recover", comparison_result["recovery"]) == comparison_result["released"],
                  "comparison native restart exact recovery")
            check(export_consumptions(comparison_result["lookup"]["approval_id"]) == 1 and claims() == previous_claims,
                  "comparison restart reexecuted search or consumption")
        receipt.write_bytes(raw+b"\n")
        mixed(port, "status", plan, status=409, error="source_unverified")
        if exercise_reopen:
            reopen(port, mixed_code, status=409, error="source_unverified")
        if exercise_document_exports:
            report_export(port, "recover", document_exports["mixed"]["recovery"], status=409, error="source_unverified")
        if exercise_comparison_exports:
            comparison_export(port, "recover", comparison_result["recovery"], status=409, error="source_unverified")
        receipt.write_bytes(raw)
        check(mixed(port, "status", plan) == answer, "restored mixed receipt")
        if exercise_reopen:
            check_reopen(port, plan, answer)
        blank_path = home / "objects" / blank["source"]["version"]
        blank_path.chmod(0o600)
        blank_path.write_bytes(make_pdf([["changed blank source"]]))
        blank_path.chmod(0o400)
        mixed(port, "status", empty_plan, status=409, error="source_unverified")
        if exercise_reopen:
            reopen(port, empty_code, status=409, error="source_unverified")
        if exercise_comparison_exports:
            comparison_export(port, "release", blank_lookup, status=409, error="source_unverified")
            comparison_export(port, "review", blank_lookup, token=approver_token, status=409, error="source_unverified")
            check(export_consumptions(blank_lookup["approval_id"]) == 0, "altered selected unquoted PDF was released")

        # The first source alone consumes the quote quota. Revocation of a
        # later selected source fences the whole active and previous search.
        blocked = dict(plan, search_id="live-revoke-unquoted", documents=[slow, md, text], limit=1)
        current = admin("source_acl_status", **SCOPE, source_id=md["source"]["id"])
        now = int(time.time())
        snapshot = dict(expected_source=current["source"], expected_policy_revision=current["policy_revision"],
                        observed_at=now, valid_until=now+300, complete=True, grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(mixed, port, "run", blocked, status=(403,409,503))
            job = running(port, blocked, future)["job_id"]
            admin("source_acl_snapshot", **SCOPE, snapshot=snapshot)
            future.result(timeout=20)
        mixed(port, "status", blocked, status=403)
        mixed(port, "status", plan, status=403)
        if exercise_reopen:
            reopen(port, mixed_code, status=403)
            reopen(port, old_text_code, status=403)
        if exercise_document_exports:
            report_export(port, "status", document_exports["mixed"]["lookup"], status=403)
            report_export(port, "recover", document_exports["mixed"]["recovery"], status=403)
            report_export(port, "review", document_exports["mixed"]["lookup"], token=approver_token, status=403)
        if exercise_comparison_exports:
            comparison_export(port, "status", comparison_result["lookup"], status=403)
            comparison_export(port, "recover", comparison_result["recovery"], status=403)
            comparison_export(port, "review", comparison_result["lookup"], token=approver_token, status=403)
        if exercise_format_detection:
            detect(port, dict(detection_request, sources=[text["source"], md["source"]]), status=403)
        check(not any(event["kind"] == "completed" and event["resource"] == job for event in events()),
              "revoked mixed search completed")
    print("MIXED_DOCUMENT_SEARCH_EVIDENCE=" + json.dumps(dict(
        fixtures={name:dict(sha256=hashlib.sha256(data).hexdigest(),bytes=len(data)) for name,(data,_) in fixtures.items()},
        plan=plan,receipt_sha256=answer["receipt_sha256"],result=answer["result"],
        old_text_receipt=old_text["receipt_sha256"],old_reader_sha256=old_reader,
        pure_pdf_receipt=pure_pdf["receipt_sha256"],new_reader_sha256=stored["reader_sha256"],
        pdf_runtime_sha256=stored["runtime_sha256"],followups=followups,
        prior_binary=bool(previous_binary),single_job=True,single_receipt=True,no_partial_result=True,
        restart=True,receipt_tamper_refused=True,unquoted_source_revoke_refused=True,
        live_cancel_refused_completion=True,previous_receipts_preserved=True,
        exact_search_reopen=dict(historical_formats=len(historical)+1, current_formats=3,
            query_free_locator=True, previous_receipt_bytes_unchanged=True, native_restart=True,
            no_new_job=True, altered_locator_refused=9, peer_refused=True, partial_refused=True,
            reviewer_refused=True, receipt_tamper_refused=True, zero_match_source_change_refused=True,
            revoke_refused=True) if exercise_reopen else None,
        document_report_exports=dict(artifacts={label:{key:export[key] for key in ("artifact_sha256","files","receipt_sha256")}
            for label,export in document_exports.items()}, exact_current_three=True, formula_inert=True, parent_cancel_refused=True,
            no_new_search_jobs=True, different_peer_refused=True, partial_reviewer_refused=True,
            self_approval_refused=True, wrong_order_scope_receipt_refused=True, artifact_tamper_refused_before_consumption=True,
            independent_actual_approval=True, restart_recovery=True, duplicate_release_refused=True,
            exactly_one_consumption_per_release=True, expired_review_and_status_refused=True,
            receipt_tamper_refused=True, unquoted_source_revoke_refused=True) if exercise_document_exports else None,
        document_comparison_exports=dict(artifact={key:comparison_result[key] for key in ("artifact_sha256","files","receipt_sha256","rows")},
            independent_actual_approval=True, exact_both_original_evidence=True, exact_ordered_count_csv=True,
            no_new_search_jobs=True, peer_and_partial_refused=True, self_approval_refused=True,
            wrong_order_scope_receipt_refused=True, overlapping_single_route_refused=True,
            artifact_and_both_original_receipt_tamper_refused=True, second_parent_cancel_refused=True,
            same_query_pair_refused=True, selected_unquoted_pdf_change_refused=True,
            restart_recovery=True, duplicate_release_refused=True, exactly_one_consumption=True,
            selected_source_revoke_refused=True) if exercise_comparison_exports else None,
        document_format_detection=dict(hints=detection["documents"], no_job_or_receipt=True,
            partial_and_reviewer_refused=True, duplicate_stale_wrong_version_refused=True,
            changed_after_prefix_refused=True, restored_same_hints=True, full_search_invalid_tail_refused=True,
            busy_worker_refused=True, withdrawn_source_refused=True) if exercise_format_detection else None),ensure_ascii=False,separators=(",",":")))
    print("Verified mixed text/PDF/Markdown scope, shared quotation quota, immutable receipt and restart, independent line/page counts, old endpoint receipts, cancellation and cross-source revocation.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--previous-binary", type=Path)
    parser.add_argument("--standalone-digest", help="independently approved standalone manifest SHA-256")
    parser.add_argument("--document-search-reopen", action="store_true", help="verify migration-free exact reopening")
    parser.add_argument("--document-report-exports", action="store_true", help="verify independently approved document report release")
    parser.add_argument("--document-comparison-exports", action="store_true", help="verify independently approved paired document comparison release")
    parser.add_argument("--document-format-detection", action="store_true", help="verify exact authorized format hints")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-mixed-search-") as temporary:
        exercise(args.binary.resolve(), args.runtime.resolve(), Path(temporary).resolve(),
                 args.previous_binary.resolve() if args.previous_binary else None, args.standalone_digest,
                 args.document_search_reopen, args.document_report_exports, args.document_format_detection,
                 args.document_comparison_exports)
