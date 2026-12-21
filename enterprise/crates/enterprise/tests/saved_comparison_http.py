"""Durable confirmed saved comparisons, actual signed worker, private HTTPS OAuth and browser."""
import argparse
import hashlib
import http.client
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parent))
from browser_http import Fixture,SCOPE,SUBJECT,REVIEWER,HOST,TLSProxy,certificates,listening
from finance_http import csv_body,definition,oracle,FIELDS
from gateway_http import ISSUER,check,encoded

SOURCE="saved-comparison-ledger"
METRIC="saved-expenditure"
NAME="Saved Actual expenditure"
ROWS=[("private-key-A","9007199254740993.123456789012","ILS","2025","private-row-marker"),
      ("private-key-B","-7.123456789013","ILS","2025",""),
      ("private-key-C","1000","USD","2025",""),("private-key-D","90.125","ILS","2024","")]
PERIODS=["2024","2025"]


def exercise(binary,runtime,previous,directory,browser=False):
    tmp=directory/"fixture";tmp.mkdir()
    tls,client=certificates(tmp)
    fixture=Fixture(tmp,previous or binary,runtime,choose_account=True)
    fixture.provider.choose_account=False
    selected=fixture.source(SOURCE,csv_body(ROWS),True)
    reviewer_actor=fixture.admin("account",tenant=SCOPE["tenant"],issuer=ISSUER,subject=REVIEWER,enabled=True)["actor"]
    fixture.admin("grant",scope=dict(SCOPE,actor=reviewer_actor),source=selected,read=True,analyze=False,export=False)
    peer_actor=fixture.admin("account",tenant=SCOPE["tenant"],issuer=ISSUER,subject="saved-peer",enabled=True)["actor"]
    fixture.admin("role",scope=dict(SCOPE,actor=peer_actor),role="member",enabled=True)
    fixture.admin("grant",scope=dict(SCOPE,actor=peer_actor),source=selected,read=True,analyze=True,export=False)
    outsider_actor=fixture.admin("account",tenant=SCOPE["tenant"],issuer=ISSUER,subject="saved-outsider",enabled=True)["actor"]
    fixture.admin("role",scope=dict(SCOPE,actor=outsider_actor),role="member",enabled=True)
    fixture.admin("grant",scope=dict(SCOPE,actor=outsider_actor),source=selected,read=True,analyze=False,export=False)
    member=fixture.sign(SUBJECT);reviewer=fixture.sign(REVIEWER);peer=fixture.sign("saved-peer");outsider=fixture.sign("saved-outsider")
    root=fixture.root;db_path=root/"enterprise.sqlite"
    # A real bounded CSV with wide ignored annotations gives the native SHA
    # scan a deterministic interruption window without allocating it in RAM.
    count=100000
    staging=directory/"slow.csv"
    with staging.open("wb") as stream:
        stream.write((",".join(FIELDS)+"\n").encode())
        pad="x"*2000
        for i in range(count):
            stream.write(f"row-{i},1.125,ILS,{2024+i%2},{pad}\n".encode())
    with staging.open("rb") as stream:version=hashlib.file_digest(stream,"sha256").hexdigest()
    slow={"id":"saved-slow-ledger","version":version,"acl_revision":1}
    staging.rename(root/"objects"/version)
    fixture.admin("source",**SCOPE,source=slow,valid_until=int(time.time())+780)
    for actor,analyze in ((fixture.actor,True),(reviewer_actor,False)):
        fixture.admin("grant",scope=dict(SCOPE,actor=actor),source=slow,read=True,analyze=analyze,export=False)

    def post(route,body,auth=member,status=200):
        if isinstance(auth,dict):
            # Actual TLS gateway preserving OAuth cookie, CSRF and private CA.
            response,raw=fixture.gateway("POST","/v1/"+route,status,headers={"Content-Type":"application/json",**auth},body=encoded(body))
        else:
            connection=http.client.HTTPConnection("127.0.0.1",fixture.port,timeout=60)
            headers={"Content-Type":"application/json"}
            if auth is not None:headers["Authorization"]="Bearer "+auth
            try:
                connection.request("POST","/v1/"+route,encoded(body),headers);response=connection.getresponse();raw=response.read()
                check(response.status==status,f"{route} expected {status}, got {response.status}")
            finally:connection.close()
        check(b"private-key-A" not in raw and b"private-row-marker" not in raw,"private row leakage")
        return json.loads(raw)
    def revision(auth=member):
        page=post("session/workspaces",{"limit":10},auth)
        return next(row["policy_revision"] for row in page["memberships"] if row["tenant"]==SCOPE["tenant"])
    def new(source=selected,id=None,metric=METRIC,periods=PERIODS):
        return dict(SCOPE,source=source,policy_revision=revision(),investigation_id=id or uuid.uuid4().hex,
                    plan=dict(kind="compare_metric",metric_id=metric,metric_version=1,periods=periods))
    def lookup(request):return dict(SCOPE,source=request["source"],policy_revision=request["policy_revision"],task_id=request["investigation_id"])
    def submit(request,auth=member,status=200):return post("comparison-tasks/submit",request,auth,status)
    def status(request,auth=member,expected=200):return post("comparison-tasks/status",lookup(request),auth,expected)
    def report(request,auth=member,expected=200):return post("comparison-tasks/report",lookup(request),auth,expected)
    def wait(request,state,auth=member,timeout=50):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            result=status(request,auth)
            if result["task"]["state"]==state:return result
            if result["task"]["state"] in ("failed","cancelled","interrupted") and state=="completed":
                raise AssertionError(f"task did not complete: {result['task']['state']} {result['task']['reason']}")
            time.sleep(.05)
        raise AssertionError(f"timed out waiting for saved task {state}: {result}")
    def sql(query,args=()):
        with sqlite3.connect(db_path,timeout=10) as db:return db.execute(query,args).fetchall()
    def row(request):return sql("SELECT state,investigation_id,attempts,report_sha256 FROM enterprise_saved_comparisons WHERE task_id=?",(request["investigation_id"],))[0]
    def child_id(request):
        internal=row(request)[1]
        # The child is recorded as a request-bound job in the audit chain;
        # derive the same canonical SHA using the task's exact stored plan.
        body=dict(request,investigation_id=internal)
        ordered={key:body[key] for key in ("tenant","workspace","source","policy_revision","investigation_id","plan")}
        ordered["source"]={key:body["source"][key] for key in ("id","version","acl_revision")}
        ordered["plan"]={key:body["plan"][key] for key in ("kind","metric_id","metric_version","periods")}
        return "inv-"+hashlib.sha256(json.dumps(["investigation_step_v1",ordered,len(body["plan"]["periods"])],ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
    def claims(request):return sql("SELECT count(*) FROM enterprise_audit WHERE resource=? AND kind='claimed'",(child_id(request),))[0][0]
    def publications(request):return sql("SELECT count(*) FROM enterprise_audit WHERE resource=? AND reason LIKE 'comparison_report_%'",(request["investigation_id"],))[0][0]
    def wait_claim(request,timeout=20):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            if claims(request)>0:return
            time.sleep(.004)
        raise AssertionError("comparison child never claimed")
    def approved(source,id,name):
        draft=post("metrics/propose",dict(SCOPE,id=id,expected_version=None,definition=definition(source,name=name)))
        return post("metrics/approve",dict(SCOPE,source=source,id=id,version=1,definition_sha256=draft["definition_sha256"]),reviewer)
    def validate_report(request,result,expected):
        check(result["task"]["request"]==request and result["task"]["state"]=="completed" and result["task"]["report_sha256"]==result["report_sha256"],"saved report binding")
        views=result["investigation"]["finance"]
        check(result["investigation"]["investigation_id"]==request["investigation_id"] and [view["result"] for view in views]==expected,
              "saved report exact independent comparison")
        check(all(view["receipt_sha256"]==result["child_receipt_sha256"] for view in views),"child receipt evidence")
        receipt_path=root/"receipts"/(result["report_sha256"]+".json")
        stored=receipt_path.read_bytes();check(hashlib.sha256(stored).hexdigest()==result["report_sha256"],"content-addressed parent report")
        value=json.loads(stored)
        check(value["reports"]==expected and value["child_receipt_sha256"]==result["child_receipt_sha256"] and value["request"]==request and
              value["spec_sha256"]==result["task"]["spec_sha256"] and value["definition_sha256"]==result["task"]["definition_sha256"],"parent report coverage/provenance")
        return receipt_path,stored

    with fixture.provider as provider,ThreadingHTTPServer((HOST,0),TLSProxy) as proxy:
        proxy.backend_port=fixture.port
        for listener in (proxy,provider):listener.socket=tls.wrap_socket(listener.socket,server_side=True)
        fixture.public_port=proxy.server_port;fixture.origin=f"https://{HOST}:{proxy.server_port}";fixture.client_tls=client;fixture.prefix="__Host-"
        provider.origin=f"https://{HOST}:{provider.server_port}";provider.callback=fixture.origin+"/auth/callback"
        config=json.loads(fixture.config.read_bytes());config.update(public_origin=fixture.origin,allow_loopback_http=False,
            authorization_endpoint=provider.origin+"/authorize",token_endpoint=provider.origin+"/token",ca_certificate_file=str(tmp/"trusted.crt"))
        fixture.config.write_bytes(encoded(config))
        with listening(provider),listening(proxy):
            with fixture.service():
                approved(selected,METRIC,NAME);approved(slow,"saved-slow-metric","Saved slow comparison")
                legacy=new();old=post("investigations/run",legacy)
            fixture.binary=binary
            expected=[oracle(ROWS,selected,period,"ILS","major") for period in PERIODS]
            with fixture.service():
                check(post("investigations/run",legacy)==old,"signed predecessor investigation changed")
                auth=fixture.login();check(post("session/workspaces",{"limit":10},auth)["capabilities"]["saved_comparison_tasks"],"saved comparison capability")
                req=new();submit(req,outsider,status=403)
                first=submit(req,auth);retry=submit(req,auth)
                check(first["spec_sha256"]==retry["spec_sha256"],"duplicate submission changed durable binding")
                changed=dict(req,plan=dict(req["plan"],periods=["2025","2024"]))
                submit(changed,status=409)
                wait(req,"completed",auth);saved=report(req,auth);path,stored=validate_report(req,saved,expected)
                check(claims(req)==1 and publications(req)==1,"duplicate child or report publication")
                check(post("comparison-tasks/list",dict(SCOPE,source=selected,policy_revision=revision(),limit=10),peer)["tasks"]==[],"peer task enumeration")
                status(req,peer,403);report(req,outsider,403)
                # Tampering must fail read-only replay without silently recomputing.
                path.write_bytes(stored+b"\n");report(req,expected=409);path.write_bytes(stored)
                child_path=root/"receipts"/(saved["child_receipt_sha256"]+".json");child_bytes=child_path.read_bytes()
                child_path.write_bytes(child_bytes+b"\n");report(req,expected=409);child_path.write_bytes(child_bytes)
                check(report(req,auth)==saved and claims(req)==1 and publications(req)==1,"tampered receipt caused recomputation")
                # A committed child with interrupted parent publication is the
                # decisive no-duplicate recovery case. Inject a one-task SQLite
                # commit failure in the disposable private fixture.
                interrupted=new();tid=interrupted["investigation_id"]
                with sqlite3.connect(db_path) as db:
                    db.execute(f"CREATE TRIGGER fixture_report_fault BEFORE UPDATE ON enterprise_saved_comparisons WHEN NEW.task_id='{tid}' AND NEW.state='completed' BEGIN SELECT RAISE(ABORT,'fixture_report_fault'); END")
                submit(interrupted,auth);detail=wait(interrupted,"interrupted",auth)
                check(detail["child_state"]=="completed" and detail["task"]["report_sha256"] is None and claims(interrupted)==1 and publications(interrupted)==0,
                      "partial parent published or lost verified child")
                report(interrupted,expected=409)
            with sqlite3.connect(db_path) as db:db.execute("DROP TRIGGER fixture_report_fault")
            with fixture.service():
                auth=fixture.login();check(report(req,auth)==saved and claims(req)==1 and publications(req)==1,"durable complete replay after restart")
                check(status(interrupted,auth)["task"]["state"]=="interrupted","interrupted task not durable")
                post("comparison-tasks/resume",lookup(interrupted),auth);wait(interrupted,"completed",auth)
                recovered=report(interrupted,auth);validate_report(interrupted,recovered,expected)
                check(claims(interrupted)==1 and publications(interrupted)==1,"completed child duplicated after report retry")
                if browser:
                    subprocess.run(["node",str(Path(__file__).with_name("saved_comparison_browser.mjs")),fixture.origin,SOURCE,NAME],check=True,timeout=90)
                # Live cancellation fences the child and withholds all report data.
                cancelled=new(slow,metric="saved-slow-metric");submit(cancelled,auth);wait_claim(cancelled)
                post("comparison-tasks/cancel",lookup(cancelled),auth);check(status(cancelled,auth)["task"]["state"]=="cancelled","live cancellation")
                report(cancelled,expected=409);check(publications(cancelled)==0,"cancelled task published report")
                # Allow the supervised cancelled scan to exit before the crash case.
                time.sleep(.6)
            # Terminate the actual gateway after the durable child claim while
            # scanning a large real CSV. No credential survives in the DB.
            with fixture.service() as child:
                crashed=new(slow,metric="saved-slow-metric");submit(crashed);wait_claim(crashed);child.kill();child.wait(5)
                check(row(crashed)[3] is None,"interrupted gateway already published report")
            with fixture.service():
                auth=fixture.login();check(status(crashed,auth)["task"]["state"]=="interrupted","restart did not recover in-flight task")
                report(crashed,expected=409);post("comparison-tasks/resume",lookup(crashed),auth)
                wait(crashed,"completed",auth,timeout=70)
                slow_expected=[dict(version=slow["version"],period=period,currency="ILS",scale="major",total=str(count),distinct_keys=str(count),
                    matched=str(count//2),excluded=str(count//2),present=str(count//2),missing="0",sum="56250.000000000000") for period in PERIODS]
                validate_report(crashed,report(crashed,auth),slow_expected)
                check(claims(crashed) in (1,2) and publications(crashed)==1,"restart repeated completed calculation or report publication")
                revoked=new(slow,metric="saved-slow-metric");submit(revoked,auth);wait_claim(revoked)
                fixture.admin("revoke",**SCOPE,id=slow["id"])
                deadline=time.monotonic()+10
                while time.monotonic()<deadline and row(revoked)[0] in ("queued","running"):time.sleep(.05)
                check(row(revoked)[0] in ("failed","interrupted") and row(revoked)[3] is None and publications(revoked)==0,
                      "live ACL revoke allowed a saved report publication")
                status(revoked,expected=403);report(revoked,expected=403)
                # Current policy changes fence even previously completed saved reports.
                fixture.admin("revoke",**SCOPE,id=selected["id"])
                status(req,expected=403);report(req,expected=403)
                check(not sql("SELECT spec_json FROM enterprise_saved_comparisons WHERE spec_json LIKE '%private-row-marker%'"),"row contents persisted in task spec")
                for path in root.glob("enterprise.sqlite*"):
                    check(member.encode() not in path.read_bytes(),"token persisted in task database")
    print("Verified saved comparison queue, exact report/child receipt, TLS owner isolation, cancelled task, interrupted publication and process restart, no duplicate completed child or report, tamper and ACL revocation.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--binary",required=True,type=Path);parser.add_argument("--runtime",required=True,type=Path)
    parser.add_argument("--previous-binary",type=Path);parser.add_argument("--browser",action="store_true");args=parser.parse_args();os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-saved-comparison-") as tmp:
        exercise(args.binary.resolve(),args.runtime.resolve(),args.previous_binary.resolve() if args.previous_binary else None,Path(tmp).resolve(),args.browser)
