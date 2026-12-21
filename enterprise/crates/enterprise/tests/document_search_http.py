"""Actual native document retrieval, exact byte witnesses and source ACL fencing."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, ISSUER, WORKSPACE, check, command, encoded, issuer, server

SCOPE = dict(tenant="knowledge-tenant", workspace=WORKSPACE)
PRIVATE = b"private-nonmatching-source-line"


def physical_lines(data):
    offset = 0
    number = 0
    while offset < len(data):
        end = data.find(b"\n", offset)
        following = len(data) if end < 0 else end+1
        stop = len(data) if end < 0 else end
        if end >= 0 and stop > offset and data[stop-1:stop] == b"\r":
            stop -= 1
        number += 1
        yield number, offset, data[offset:stop]
        offset = following


def verify_report(result, plan, sources):
    query = plan["query"].encode()
    passages = []
    expected_coverage = []
    remaining = plan["limit"]
    for index, (doc, data) in enumerate(zip(plan["documents"], sources)):
        lines = list(physical_lines(data))
        matched = [(n, start, line, line.count(query)) for n, start, line in lines if query in line]
        returned = matched[:remaining]
        expected_coverage.append(dict(document=doc,bytes=len(data),lines=len(lines),matching_lines=len(matched),
                                      occurrences=sum(item[3] for item in matched),returned_passages=len(returned)))
        passages.extend((index,n,start,line,occurrences) for n,start,line,occurrences in returned)
        remaining -= len(returned)
    expected = dict(query=plan["query"],sources=expected_coverage,total_bytes=sum(len(data) for data in sources),
                    total_lines=sum(item["lines"] for item in expected_coverage),matching_lines=sum(item["matching_lines"] for item in expected_coverage),
                    occurrences=sum(item["occurrences"] for item in expected_coverage),complete=True)
    expected["truncated"] = expected["matching_lines"] > len(passages)
    check({key: result[key] for key in expected} == expected and len(result["passages"]) == len(passages),"complete independent scope counts")
    for witness, (index,n,start,line,occurrences) in zip(result["passages"],passages):
        quote = witness["quote"].encode()
        quote_start = witness["quote_start_byte"]-start
        check(witness["source_index"]==index and witness["line"]==n and witness["line_start_byte"]==start and
              witness["line_bytes"]==len(line) and witness["line_occurrences"]==occurrences and
              witness["match_start_byte"]==start+line.find(query) and 0<=quote_start and len(quote)<=1024 and
              line[quote_start:quote_start+len(quote)]==quote and query in quote,"independent byte and physical line witness")


def exercise(binary, directory, previous_binary=None):
    root = directory / "service"
    config, sign = issuer(directory)
    prohibited = [str(root).encode(), PRIVATE]

    def admin(operation, **fields):
        raw = command(binary,"admin",root,data=encoded(dict(operation=operation,**fields)))
        check(all(value not in raw for value in prohibited),"private administrative disclosure")
        return json.loads(raw)

    def account(subject, role, tenant=SCOPE["tenant"]):
        actor = admin("account",tenant=tenant,issuer=ISSUER,subject=subject,enabled=True)["actor"]
        scope=dict(tenant=tenant,workspace=WORKSPACE,actor=actor)
        admin("role",scope=scope,role=role,enabled=True)
        token=sign(subject)
        prohibited.append(token.encode())
        return scope,token

    owner, owner_token=account("knowledge-owner","member")
    partial, partial_token=account("knowledge-partial","member")
    outsider, outsider_token=account("knowledge-other-tenant","member","other-knowledge-tenant")

    def register(name,data,tenant=SCOPE["tenant"]):
        version=hashlib.sha256(data).hexdigest()
        path=root/"objects"/version
        if not path.exists(): path.write_bytes(data)
        path.chmod(0o400)
        source=dict(id=name,version=version,acl_revision=1)
        admin("source",tenant=tenant,workspace=WORKSPACE,source=source,valid_until=int(time.time())+600)
        return source

    def grant(scope,source,analyze=True):
        admin("grant",scope=scope,source=source,read=True,analyze=analyze,export=False)

    one_data=b"budget budget\r\n"+PRIVATE+b"\nBudget\n"+"תקציב budget\r\nlast budget".encode()
    two_data=("# תקציב\n"+"é"*700+"budget budget"+"ה"*700+"\n\nend budget\n").encode()
    one=register("note",one_data)
    two=register("policy",two_data)
    empty=register("empty",b"")
    invalid=register("invalid",b"budget then invalid\n\xff\n")
    long=register("too-long",b"budget"+b"x"*65536)
    for source in (one,two,empty,invalid,long): grant(owner,source)
    grant(partial,one)
    grant(partial,two,analyze=False)
    other=register("policy",two_data,"other-knowledge-tenant")
    grant(outsider,other)

    # A disposable streamed file with millions of short UTF-8 lines gives a
    # real cancellation/revocation window without model inference or indexing.
    chunk=b"budget\n"*4096
    sha=hashlib.sha256()
    parts=2304
    for _ in range(parts): sha.update(chunk)
    slow=dict(id="large-notes",version=sha.hexdigest(),acl_revision=1)
    path=root/"objects"/slow["version"]
    with path.open("xb") as output:
        for _ in range(parts): output.write(chunk)
    path.chmod(0o400)
    admin("source",**SCOPE,source=slow,valid_until=int(time.time())+600)
    grant(owner,slow)

    def post(port,route,body,token=owner_token,status=200,error=None):
        client=http.client.HTTPConnection("127.0.0.1",port,timeout=60)
        try:
            client.request("POST","/v1/"+route,encoded(body),{"Content-Type":"application/json","Authorization":"Bearer "+token})
            reply=client.getresponse()
            raw=reply.read(512*1024+1)
            check(reply.status in (status if isinstance(status,tuple) else (status,)) and len(raw)<=512*1024 and all(v not in raw for v in prohibited),
                  f"{route} expected {status}, received {reply.status}: {raw[:100]!r}")
            result=json.loads(raw)
            if reply.status!=200:
                check(set(result)=={"error"},"unsafe document error")
                if error is not None: check(result["error"]==error,f"unexpected document error {result}")
            return result
        finally: client.close()

    def submit(port,action,body,**kwargs): return post(port,"document-search/"+action,body,**kwargs)
    def document(source,format="text"): return dict(source=source,format=format)
    def audit(): return admin("audit",scope=owner,after=0,limit=1000)["events"]
    def claims(): return [event["resource"] for event in audit() if event["kind"]=="claimed"]
    def hidden(view,state):
        check(view["state"]==state and view["result"] is None and view["receipt_sha256"] is None,"partial search disclosure")

    with server(previous_binary or binary,root,config) as port:
        page=post(port,"session/workspaces",{"limit":10})
        check(page["capabilities"]["document_search"] is True and not page["capabilities"]["runtime_configured"],"native capability advertised without managed runtime")
        revision=page["memberships"][0]["policy_revision"]
        plan=dict(SCOPE,policy_revision=revision,search_id="exact-budget-search",documents=[document(one),document(two,"markdown"),document(empty)],query="budget",limit=4)
        hidden(submit(port,"status",plan),"not_started")
        before=claims()
        submit(port,"run",dict(plan,documents=[document(one),document(two)]),token=partial_token,status=403)
        submit(port,"run",dict(plan,documents=[document(one),document(one)]),status=400)
        submit(port,"run",dict(plan,query="two\nlines"),status=400)
        submit(port,"run",dict(plan,limit=65),status=400)
        submit(port,"run",dict(plan,policy_revision=revision-1),status=409,error="policy_stale")
        check(claims()==before,"invalid or unauthorized search claimed work")
        answer=submit(port,"run",plan)
        check(answer["state"]=="completed" and answer["search_id"]==plan["search_id"] and answer["policy_revision"]==revision and
              re.fullmatch("[a-f0-9]{64}",answer["receipt_sha256"]),"document receipt binding")
        verify_report(answer["result"],plan,[one_data,two_data,b""])
        check(answer["result"]["truncated"] and claims()==before+[answer["job_id"]],"one job and bounded passages")
        receipt=root/"receipts"/(answer["receipt_sha256"]+".json")
        receipt_bytes=receipt.read_bytes()
        stored=json.loads(receipt_bytes)
        check(hashlib.sha256(receipt_bytes).hexdigest()==answer["receipt_sha256"] and stored["report"]==answer["result"] and
              len(stored["objects"])==3 and re.fullmatch("[a-f0-9]{64}",stored["reader_sha256"]),"private verified receipt")
        check(submit(port,"status",plan)==answer and submit(port,"run",plan)==answer and claims()==before+[answer["job_id"]],"exact witness replay without scan claims")
        submit(port,"run",dict(plan,query="Budget"),status=409)

        for query,label in (("תקציב","hebrew"),("BUDGET","no-match"),("budget budget","phrase")):
            next_plan=dict(plan,query=query,search_id=label,limit=64)
            view=submit(port,"run",next_plan)
            verify_report(view["result"],next_plan,[one_data,two_data,b""])
        folded=dict(plan,search_id="tenant-isolation",documents=[document(other,"markdown")],tenant="other-knowledge-tenant",policy_revision=1)
        submit(port,"run",folded,token=owner_token,status=403)
        for name,source in (("invalid-utf8",invalid),("oversized-line",long)):
            bad=dict(plan,search_id=name,documents=[document(one),document(source)])
            submit(port,"run",bad,status=409,error="document_unverified")
            hidden(submit(port,"status",bad),"failed")

        cancelled=dict(plan,search_id="cancel-before-start")
        hidden(submit(port,"cancel",cancelled),"cancelled")
        hidden(submit(port,"status",cancelled),"cancelled")
        submit(port,"run",cancelled,status=409)
        live=dict(plan,search_id="cancel-live-search",documents=[document(slow),document(two)])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",live,status=(403,409,503))
            deadline=time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline,"live document reader was not observed")
                state=submit(port,"status",live)
                if state["state"]=="running": break
                time.sleep(0.005)
            hidden(submit(port,"cancel",live),"cancelled")
            future.result(timeout=15)
        hidden(submit(port,"status",live),"cancelled")
        claims_before_restart=claims()

    with server(binary,root,config) as port:
        check(submit(port,"run",plan)==answer and claims()==claims_before_restart and receipt.read_bytes()==receipt_bytes,"restart replay immutable witnesses")
        receipt.write_bytes(receipt_bytes+b"\n")
        submit(port,"status",plan,status=409,error="source_unverified")
        receipt.write_bytes(receipt_bytes)
        check(submit(port,"status",plan)==answer,"restored verified receipt")
        # Alter even a source with no passages, which must invalidate the complete scope.
        empty_path=root/"objects"/empty["version"]
        empty_path.chmod(0o600);empty_path.write_bytes(b"changed empty document");empty_path.chmod(0o400)
        submit(port,"status",plan,status=409,error="source_unverified")

        revoked_plan=dict(plan,search_id="revoke-other-source",documents=[document(slow),document(two)])
        current=admin("source_acl_status",**SCOPE,source_id=two["id"])
        now=int(time.time())
        snapshot=dict(expected_source=current["source"],expected_policy_revision=current["policy_revision"],observed_at=now,valid_until=now+300,complete=True,grants=[])
        with ThreadPoolExecutor(max_workers=1) as pool:
            future=pool.submit(submit,port,"run",revoked_plan,status=(403,409,503))
            deadline=time.monotonic()+5
            while True:
                check(not future.done() and time.monotonic()<deadline,"did not observe search before other-source revocation")
                state=submit(port,"status",revoked_plan)
                if state["state"]=="running": break
                time.sleep(0.005)
            job=state["job_id"]
            admin("source_acl_snapshot",**SCOPE,snapshot=snapshot)
            future.result(timeout=15)
        submit(port,"status",revoked_plan,status=403)
        submit(port,"status",plan,status=403)
        check(not any(event["kind"]=="completed" and event["resource"]==job for event in audit()),"revoked multi-source search completed")
    print("Passed governed document retrieval: exact bilingual phrase and byte witnesses, full selected scope, bounded excerpts, no match, invalid text rejection, one durable receipt, restart, tamper and live cross-source fencing.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,default=DEFAULT)
    parser.add_argument("--previous-binary",type=Path,help="create original text/Markdown receipts using a prior signed gateway")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-document-search-") as temporary:
        exercise(args.binary.resolve(),Path(temporary).resolve(),args.previous_binary.resolve() if args.previous_binary else None)
