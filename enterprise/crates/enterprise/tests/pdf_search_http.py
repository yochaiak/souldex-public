"""Strict pinned PDF text-layer search with independent page/line witnesses."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer
from pdf_fixture import make_pdf
from quality_http import Observe, serve

SCOPE=dict(tenant="pdf-retrieval-tenant",workspace=WORKSPACE)
MARKER=b"private-pdf-unmatched-line"


def oracle(result,plan,fixtures):
    query=plan["query"].encode()
    remaining=plan["limit"]
    expected_sources=[];expected_passages=[]
    for index,(document,(data,pages)) in enumerate(zip(plan["documents"],fixtures)):
        coverage=[]
        for number,lines in enumerate(pages,1):
            raw="\n".join(lines).encode()
            hits=[(line_number,line.encode(),line.encode().count(query)) for line_number,line in enumerate(lines,1) if query in line.encode()]
            selected=hits[:remaining]
            page=dict(page=number,text_sha256=hashlib.sha256(raw).hexdigest(),has_text=bool(raw.strip()),extracted_bytes=len(raw),
                      lines=len(lines),matching_lines=len(hits),occurrences=sum(item[2] for item in hits),returned_passages=len(selected))
            coverage.append(page)
            expected_passages.extend((index,number,line,b,occurrences) for line,b,occurrences in selected)
            remaining-=len(selected)
        source=dict(document=document,bytes=len(data),page_count=len(pages),pages=coverage,
                    extracted_bytes=sum(item["extracted_bytes"] for item in coverage),text_pages=sum(item["has_text"] for item in coverage),
                    pages_without_text=sum(not item["has_text"] for item in coverage),lines=sum(item["lines"] for item in coverage),
                    matching_lines=sum(item["matching_lines"] for item in coverage),occurrences=sum(item["occurrences"] for item in coverage),
                    returned_passages=sum(item["returned_passages"] for item in coverage))
        expected_sources.append(source)
    expected=dict(query=plan["query"],sources=expected_sources,total_bytes=sum(s["bytes"] for s in expected_sources),
                  total_pages=sum(s["page_count"] for s in expected_sources),text_pages=sum(s["text_pages"] for s in expected_sources),
                  pages_without_text=sum(s["pages_without_text"] for s in expected_sources),extracted_bytes=sum(s["extracted_bytes"] for s in expected_sources),
                  total_lines=sum(s["lines"] for s in expected_sources),matching_lines=sum(s["matching_lines"] for s in expected_sources),
                  occurrences=sum(s["occurrences"] for s in expected_sources),complete=True)
    expected["truncated"]=expected["matching_lines"]>len(expected_passages)
    check({key:result[key] for key in expected}==expected and len(result["passages"])==len(expected_passages),
          "independent exact PDF page/text-layer coverage")
    for witness,(index,page,line,raw,occurrences) in zip(result["passages"],expected_passages):
        value=witness["passage"];quote=value["quote"].encode();start=value["quote_start_byte"]
        check(witness["source_index"]==index and value["page"]==page and value["line"]==line and value["line_bytes"]==len(raw) and
              value["match_start_byte"]==raw.find(query) and value["line_occurrences"]==occurrences and
              raw[start:start+len(quote)]==quote and query in quote and len(quote)<=1024,"independent PDF page and extracted-line witness")


def exercise(binary,runtime,directory,upgraded_runtime=None):
    config,sign=issuer(directory);home=directory/"service";observer=Observe()
    sensitive=[str(home).encode(),MARKER]

    def admin(operation,**fields):
        raw=command(binary,"admin",home,data=encoded(dict(operation=operation,**fields)))
        check(all(marker not in raw for marker in sensitive),"private admin output")
        return json.loads(raw)

    def account(subject,role):
        actor=admin("account",tenant=SCOPE["tenant"],issuer=ISSUER,subject=subject,enabled=True)["actor"]
        scope=dict(SCOPE,actor=actor)
        admin("role",scope=scope,role=role,enabled=True)
        token=sign(subject);sensitive.append(token.encode())
        return scope,token

    owner,owner_token=account("pdf-owner","member")
    reviewer,reviewer_token=account("pdf-reviewer","metric_reviewer")
    peer,peer_token=account("pdf-partial","member")

    def register(name,data):
        version=hashlib.sha256(data).hexdigest();path=home/"objects"/version
        if not path.exists():path.write_bytes(data)
        path.chmod(0o400)
        source=dict(id=name,version=version,acl_revision=1)
        admin("source",**SCOPE,source=source,valid_until=int(time.time())+600)
        for scope in (owner,reviewer):admin("grant",scope=scope,source=source,read=True,analyze=scope==owner,export=False)
        return dict(source=source,format="pdf")

    left_pages=[["budget review","budget budget"],[],["תקציב",MARKER.decode()]]
    right_pages=[["Budget uppercase","budget follow-up"],["תקציב","budget end"],["é"*700+"budget"+"é"*700]]
    blank_pages=[[]]
    left_data,right_data,blank_data=map(make_pdf,(left_pages,right_pages,blank_pages))
    left=register("budget-policy",left_data)
    right=register("finance-guidance",right_data)
    blank=register("no-text-page",blank_data)
    corrupt=register("corrupt-document",b"%PDF-1.4\ninvalid xref and trailer")
    # Preserve xref offsets but require a font encoding the reader cannot
    # interpret reliably. A recovering warning cannot produce coverage.
    unsupported=register("unsupported-font-encoding",left_data.replace(b"/WinAnsiEncoding",b"/BadAnsiEncoding"))
    excessive=register("too-many-pages",make_pdf([[] for _ in range(257)]))
    # Genuine password-protected PDF; no password is provided to the worker.
    sys.path.insert(0,str(runtime/".private/data-1"))
    from pypdf import PdfWriter
    writer=PdfWriter();writer.add_blank_page(width=612,height=792);writer.encrypt("disposable-password")
    encrypted_bytes=io.BytesIO();writer.write(encrypted_bytes)
    encrypted=register("encrypted-document",encrypted_bytes.getvalue())
    slow=register("large-document",make_pdf([["budget evidence and implementation conditions"]*128 for _ in range(192)]))
    admin("grant",scope=peer,source=left["source"],read=True,analyze=True,export=False)
    admin("grant",scope=peer,source=right["source"],read=True,analyze=False,export=False)

    def post(port,route,body,token=owner_token,status=200,error=None):
        connection=http.client.HTTPConnection("127.0.0.1",port,timeout=90)
        try:
            connection.request("POST","/v1/"+route,encoded(body),{"Content-Type":"application/json","Authorization":"Bearer "+token})
            reply=connection.getresponse();raw=reply.read(512*1024+1)
            check(reply.status in (status if isinstance(status,tuple) else (status,)) and len(raw)<=512*1024 and all(value not in raw for value in sensitive),
                  f"{route} expected {status}, got {reply.status}: {raw[:120]!r}")
            result=json.loads(raw)
            if reply.status!=200:
                check(set(result)=={"error"},"unsafe PDF error")
                if error is not None:check(result["error"]==error,f"unexpected PDF error {result}")
            return result
        finally:connection.close()

    def submit(port,action,body,**kwargs):return post(port,"pdf-search/"+action,body,**kwargs)
    def audit():return admin("audit",scope=owner,after=0,limit=1000)["events"]
    def claims():return [event["resource"] for event in audit() if event["kind"]=="claimed"]
    def hidden(view,state):check(view["state"]==state and view["result"] is None and view["receipt_sha256"] is None,"unverified PDF result disclosed")
    fixtures=[(left_data,left_pages),(right_data,right_pages),(blank_data,blank_pages)]

    with serve(binary,home,config,runtime,observer,allow_warning=True) as port:
        workspace=post(port,"session/workspaces",{"limit":10})
        check(workspace["capabilities"]["pdf_search"] is True,"pinned PDF capability unavailable")
        plan=dict(SCOPE,search_id="pdf-budget",policy_revision=workspace["memberships"][0]["policy_revision"],documents=[left,right,blank],query="budget",limit=3)
        hidden(submit(port,"status",plan),"not_started")
        before=claims()
        submit(port,"run",dict(plan,documents=[left,right]),token=peer_token,status=403)
        submit(port,"run",plan,token=reviewer_token,status=403)
        submit(port,"run",dict(plan,documents=[left,left]),status=400)
        submit(port,"run",dict(plan,query="two\nlines"),status=400)
        submit(port,"run",dict(plan,policy_revision=plan["policy_revision"]-1),status=409,error="policy_stale")
        check(claims()==before,"rejected PDF plan admitted work")
        answer=submit(port,"run",plan)
        check(answer["state"]=="completed" and re.fullmatch("[a-f0-9]{64}",answer["receipt_sha256"]),"complete PDF receipt")
        oracle(answer["result"],plan,fixtures)
        check(answer["result"]["truncated"] and claims()==before+[answer["job_id"]],"one exact multi-PDF job")
        receipt=home/"receipts"/(answer["receipt_sha256"]+".json")
        raw=receipt.read_bytes();stored=json.loads(raw)
        check(hashlib.sha256(raw).hexdigest()==answer["receipt_sha256"] and stored["report"]==answer["result"] and len(stored["objects"])==3 and
              re.fullmatch("[a-f0-9]{64}",stored["runtime_sha256"]),"immutable PDF provenance receipt")
        check(submit(port,"status",plan)==answer and submit(port,"run",plan)==answer and claims()==before+[answer["job_id"]],"exact witness review and replay without claims")
        submit(port,"run",dict(plan,query="Budget"),status=409)

        for query,identifier in (("תקציב","pdf-hebrew"),("NO_MATCH","pdf-no-match"),("budget","pdf-full-excerpts")):
            next_plan=dict(plan,query=query,search_id=identifier,limit=64)
            view=submit(port,"run",next_plan)
            oracle(view["result"],next_plan,fixtures)
        for identifier,bad in (("invalid-pdf",corrupt),("unsupported-pdf",unsupported),("over-page-limit",excessive),("encrypted-pdf",encrypted)):
            impossible=dict(plan,search_id=identifier,documents=[left,bad])
            submit(port,"run",impossible,status=409,error="document_unverified")
            hidden(submit(port,"status",impossible),"failed")
        cancelled=dict(plan,search_id="pdf-cancelled-before-run")
        hidden(submit(port,"cancel",cancelled),"cancelled")
        hidden(submit(port,"status",cancelled),"cancelled")
        submit(port,"run",cancelled,status=409)

        live=dict(plan,search_id="pdf-live-cancellation",documents=[slow,right])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",live,status=(403,409,503))
            deadline=time.monotonic()+7
            while True:
                check(not future.done() and time.monotonic()<deadline,"PDF worker not observed")
                state=submit(port,"status",live)
                if state["state"]=="running":break
                time.sleep(0.005)
            hidden(submit(port,"cancel",live),"cancelled")
            future.result(timeout=20)
        hidden(submit(port,"status",live),"cancelled")
        previous_claims=claims()

    with serve(binary,home,config,upgraded_runtime or runtime,observer,allow_warning=True) as port:
        check(submit(port,"run",plan)==answer and claims()==previous_claims and receipt.read_bytes()==raw,
              "runtime upgrade preserved PDF page witnesses and receipt")
        fresh=dict(plan,search_id="fresh-pdf-search")
        fresh_result=submit(port,"run",fresh)
        oracle(fresh_result["result"],fresh,fixtures)
        fresh_stored=json.loads((home/"receipts"/(fresh_result["receipt_sha256"]+".json")).read_bytes())
        if upgraded_runtime:check(fresh_stored["runtime_sha256"]!=stored["runtime_sha256"],"fresh PDF runtime fingerprint")
        receipt.write_bytes(raw+b"\n")
        submit(port,"status",plan,status=409,error="source_unverified")
        receipt.write_bytes(raw)
        check(submit(port,"status",plan)==answer,"restored valid PDF receipt")

        # A changed PDF without any matching text still invalidates complete coverage.
        blank_path=home/"objects"/blank["source"]["version"]
        blank_path.chmod(0o600);blank_path.write_bytes(make_pdf([["changed document"]]));blank_path.chmod(0o400)
        submit(port,"status",plan,status=409,error="source_unverified")

        blocked=dict(plan,search_id="revoke-other-pdf",documents=[slow,right])
        current=admin("source_acl_status",**SCOPE,source_id=right["source"]["id"])
        now=int(time.time())
        snapshot=dict(expected_source=current["source"],expected_policy_revision=current["policy_revision"],observed_at=now,valid_until=now+300,complete=True,grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",blocked,status=(403,409,503))
            deadline=time.monotonic()+7
            while True:
                check(not future.done() and time.monotonic()<deadline,"PDF worker not observed during source revocation")
                state=submit(port,"status",blocked)
                if state["state"]=="running":break
                time.sleep(0.005)
            job=state["job_id"]
            admin("source_acl_snapshot",**SCOPE,snapshot=snapshot)
            future.result(timeout=20)
        submit(port,"status",blocked,status=403)
        submit(port,"status",plan,status=403)
        check(not any(event["kind"]=="completed" and event["resource"]==job for event in audit()),"revoked PDF search published evidence")
    print("Passed governed PDF text-layer search: strict complete page coverage, exact bilingual page/line quotes, blank pages, bounded passages, encrypted/corrupt/oversized scope rejection, verified replay, cancellation and cross-source revocation.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,required=True)
    parser.add_argument("--runtime",type=Path,required=True)
    parser.add_argument("--upgraded-runtime",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-pdf-search-") as temporary:
        exercise(args.binary.resolve(),args.runtime.resolve(),Path(temporary).resolve(),args.upgraded_runtime.resolve() if args.upgraded_runtime else None)
