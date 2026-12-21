"""Actual customer-operated source snapshot HTTPS API and governed gateway."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0,str(Path(__file__).resolve().parent))
from browser_http import certificates, listening
from finance_http import FIELDS, csv_body, definition, oracle
from gateway_http import ISSUER, WORKSPACE, check, encoded, issuer, server
from quality_http import Observe, RUNTIME, serve

SCOPE=dict(tenant="connector-tenant",workspace=WORKSPACE)
SIBLING=dict(tenant="connector-sibling",workspace=WORKSPACE)
OWNER="private-source-connector-owner"
REVIEWER="private-source-connector-reviewer"
PEER="private-source-connector-peer"
DISABLED="private-source-connector-disabled"
UNGRANTED="private-source-connector-ungranted"
UNKNOWN="private-source-connector-unknown"
SECRET="private-source-connector-bearer"
MARKER="private-source-connector-cell"
REMOTE_LEDGER="remote-private-ledger"
REMOTE_LARGE="remote-private-large"
REMOTE_DELETED="remote-private-deleted"
SCHEMA="souldex-source-snapshot-v1"
MARKERS=(b"private-source-connector-",b"remote-private-",SECRET.encode(),ISSUER.encode(),b"Bearer ")


def hidden(raw):
    check(all(marker not in raw for marker in MARKERS),"connector leaked private identity, endpoint or content")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def grant(subject,analyze=True,export=False):
    return dict(subject=subject,read=True,analyze=analyze,export=export)


def header_digest(header,grants):
    # Independent binary canonicalization, never derived from the response
    # or gateway. Ordering, escaping and non-ASCII subject bytes are exact.
    digest=hashlib.sha256(SCHEMA.encode())
    def frame(value):
        value=value.encode("utf-8")
        digest.update(len(value).to_bytes(8,"big"));digest.update(value)
    frame(header["remote_source_id"]);frame(header["issuer"])
    digest.update(header["generation"].to_bytes(8,"big"));frame(header["state"])
    frame(header["version"] or "")
    digest.update((header["bytes"] or 0).to_bytes(8,"big"))
    digest.update(header["total_grants"].to_bytes(8,"big"))
    for row in sorted(grants,key=lambda row:row["subject"].encode("utf-8")):
        frame(row["subject"]);digest.update(bytes([row["read"],row["analyze"],row["export"]]))
    return digest.hexdigest()


def remote(remote_id,generation,data,grants,*,version=None,bytes_count=None,deleted=False):
    if deleted:
        version=None;bytes_count=None;grants=[]
    else:
        version=version or sha(data);bytes_count=len(data) if bytes_count is None else bytes_count
    header=dict(schema=SCHEMA,remote_source_id=remote_id,issuer=ISSUER,generation=generation,
                state="deleted" if deleted else "active",version=version,bytes=bytes_count,complete=True,total_grants=len(grants))
    header["snapshot_sha256"]=header_digest(header,grants)
    return dict(header=header,grants=deepcopy(grants),data=data)


class Provider(ThreadingHTTPServer):
    daemon_threads=True

    def __init__(self,tls):
        super().__init__(("127.0.0.1",0),Handler)
        self.socket=tls.wrap_socket(self.socket,server_side=True)
        self.base=f"https://127.0.0.1:{self.server_port}/api/v1"
        self.lock=threading.Lock()
        self.records={}
        self.mode="normal"
        self.observation=0
        self.calls=[]
        self.entered=threading.Event()
        self.release=threading.Event()

    def set(self,record=None,mode="normal"):
        with self.lock:
            if record is not None:
                self.records[record["header"]["remote_source_id"]]=record
            self.mode=mode;self.observation=0;self.calls=[]
            self.entered.clear();self.release.clear()

    def handle_error(self,request,address):
        if not isinstance(sys.exc_info()[1],OSError):
            super().handle_error(request,address)


class Handler(BaseHTTPRequestHandler):
    protocol_version="HTTP/1.1"
    timeout=20

    def log_message(self,*args):
        pass

    def reply(self,status,body=None,mime="application/json",headers=None):
        raw=body if isinstance(body,bytes) else encoded(body or {})
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(raw)))
        for key,value in (headers or {}).items():self.send_header(key,value)
        self.end_headers()
        try:self.wfile.write(raw)
        except OSError:pass

    def do_GET(self):
        provider=self.server
        url=urlsplit(self.path);parts=url.path.split("/");query=parse_qs(url.query,strict_parsing=True)
        if self.headers.get("Authorization")!="Bearer "+SECRET:
            return self.reply(401)
        if len(parts)!=6 or parts[:4]!=["","api","v1","sources"] or parts[4] not in provider.records or parts[5] not in ("snapshot","content"):
            with provider.lock:provider.calls.append(("unexpected",url.path))
            return self.reply(404)
        remote_id,kind=parts[4:]
        if any(len(value)!=1 for value in query.values()):
            return self.reply(400)
        with provider.lock:
            record=deepcopy(provider.records[remote_id]);mode=provider.mode
            if kind=="snapshot":
                if set(query)!={"start_index","limit"} or query["limit"]!=["2"]:return self.reply(400)
                start=int(query["start_index"][0])
                if start==0:provider.observation+=1
                provider.calls.append(("snapshot",remote_id,start,provider.observation))
            else:
                provider.calls.append(("content",remote_id))
            observation=provider.observation
        header,grants,data=record["header"],record["grants"],record["data"]
        if mode=="redirect":
            return self.reply(302,headers={"Location":provider.base+"/trap"})
        if kind=="content":
            if (self.headers.get("Accept")!="application/octet-stream" or
                query!={"generation":[str(header["generation"])],"version":[header["version"]]}):
                return self.reply(400)
            if data is None:return self.reply(503) # Sparse legacy object is reused locally.
            response_headers={"ETag":'"'+header["version"]+'"',"X-Souldex-Snapshot-Sha256":header["snapshot_sha256"]}
            if mode=="wrong-etag":response_headers["ETag"]='"'+("f"*64)+'"'
            if mode=="wrong-content-snapshot":response_headers["X-Souldex-Snapshot-Sha256"]="f"*64
            if mode=="bad-content":data=b"!" + data[1:]
            if mode=="short-content":data=data[:-1]
            return self.reply(200,data,"application/octet-stream",response_headers)
        if self.headers.get("Accept")!="application/json":
            return self.reply(400)
        if mode=="http-error":return self.reply(503)
        if mode=="unknown-subject":
            grants.append(grant(UNKNOWN));header["total_grants"]=len(grants)
        if mode=="read-false":
            grants[0].update(read=False,analyze=False,export=False)
        if mode=="foreign-issuer":header["issuer"]="https://foreign.example.invalid"
        if mode=="foreign-source":header["remote_source_id"]="another-remote-source"
        if mode=="changed" and observation==2:
            grants[0]["export"]=not grants[0]["export"]
            header["generation"]+=1
        header["snapshot_sha256"]=header_digest(header,grants)
        if mode=="bad-digest":header["snapshot_sha256"]="0"*64
        if mode=="no-complete":header["complete"]=False
        if mode=="reordered" and observation==2:grants.reverse()
        page=deepcopy(grants[start:start+2])
        answer=dict(snapshot=header,start_index=start,grants=page)
        if mode=="partial" and start==2:answer["grants"]=[]
        if mode=="changed-total" and start==2:header["total_grants"]+=1
        if mode=="wrong-index" and start==2:answer["start_index"]=1
        if mode=="duplicate" and start==2:answer["grants"][0]=deepcopy(grants[0])
        if mode=="gate" and observation==2 and start+len(page)==len(grants):
            provider.entered.set()
            if not provider.release.wait(15):return self.reply(503)
        return self.reply(200,answer)

    def do_POST(self):
        with self.server.lock:self.server.calls.append(("unexpected-write",))
        return self.reply(405)


def exercise(binary,runtime,directory,previous_binary=None):
    identity,sign=issuer(directory)
    service=directory/"service"
    tls_dir=directory/"tls";tls_dir.mkdir()
    tls,_=certificates(tls_dir)
    bearer=directory/"connector.token";bearer.write_text(SECRET+"\n");bearer.chmod(0o600)
    old_binary=previous_binary or binary

    def admin(operation,*,reject=False,use_binary=None,**fields):
        child=subprocess.run([use_binary or binary,"admin",service],input=encoded(dict(operation=operation,**fields)),
                             capture_output=True,timeout=20)
        hidden(child.stdout+child.stderr)
        if reject:
            check(child.returncode!=0 and not child.stdout.strip(),f"unexpected manual {operation} authority")
            return None
        check(child.returncode==0,f"admin {operation} failed")
        return json.loads(child.stdout)

    def account(subject,roles,scope=SCOPE,enabled=True):
        actor=admin("account",tenant=scope["tenant"],issuer=ISSUER,subject=subject,enabled=enabled,use_binary=old_binary)["actor"]
        owner=dict(scope,actor=actor)
        for role in roles:
            admin("role",scope=owner,role=role,enabled=True,use_binary=old_binary)
        return owner,sign(subject)

    owner,owner_token=account(OWNER,["member","auditor"])
    reviewer,reviewer_token=account(REVIEWER,["approver","metric_reviewer"])
    peer,peer_token=account(PEER,["member"])
    inactive,inactive_token=account(DISABLED,["member"],enabled=False)
    ungranted,ungranted_token=account(UNGRANTED,["member"])
    sibling,sibling_token=account(OWNER,["member"],SIBLING)
    # An existing source from the previous signed release occupies no real
    # payload blocks. The connector will independently verify and adopt it.
    chunk=bytes(1024*1024)
    digest=hashlib.sha256()
    for _ in range(512):digest.update(chunk)
    large_version=digest.hexdigest()
    large=dict(id="legacy-sparse",version=large_version,acl_revision=1)
    with (service/"objects"/large_version).open("wb") as file:file.truncate(512*len(chunk))
    sibling_data=b"independent tenant source\n"
    sibling_source=dict(id="sibling-source",version=sha(sibling_data),acl_revision=1)
    (service/"objects"/sibling_source["version"]).write_bytes(sibling_data)
    for scope,item,actors in ((SCOPE,large,[owner,peer]),(SIBLING,sibling_source,[sibling])):
        admin("source",**scope,source=item,valid_until=int(time.time())+600,use_binary=old_binary)
        for actor in actors:admin("grant",scope=actor,source=item,read=True,analyze=True,export=False,use_binary=old_binary)

    def post(port,route,body,token=owner_token,statuses=(200,)):
        connection=http.client.HTTPConnection("127.0.0.1",port,timeout=60)
        try:
            connection.request("POST","/v1/"+route,encoded(body),{"Content-Type":"application/json","Authorization":"Bearer "+token})
            reply=connection.getresponse();raw=reply.read(512*1024+1)
            hidden(raw)
            check(reply.status in statuses and len(raw)<=512*1024,
                  f"{route} expected {statuses}, got {reply.status}: {raw[:100]!r}")
            result=json.loads(raw)
            if reply.status!=200:check(set(result)=={"error"},"denied source disclosed content")
            return result
        finally:connection.close()

    def integrity_lookup(scope,item,job):return dict(scope,source=item,job_id=job)
    legacy=integrity_lookup(SCOPE,large,"legacy-integrity")
    independent=integrity_lookup(SIBLING,sibling_source,"independent-integrity")
    with server(old_binary,service,identity) as port:
        legacy_view=post(port,"jobs/verify-source",dict(legacy,idempotency_key=legacy["job_id"]))
        sibling_view=post(port,"jobs/verify-source",dict(independent,idempotency_key=independent["job_id"]),sibling_token)
        check(legacy_view["verified_sha256"]==large_version and sibling_view["verified_sha256"]==sibling_source["version"],"legacy source receipts")

    rows=[("one","15.250000000001","ILS","2025",MARKER),("two","-2.5","ILS","2025",MARKER)]
    body=csv_body(rows)
    original_grants=[grant(OWNER,True,True),grant(REVIEWER,False),grant(PEER),grant(DISABLED)]
    initial=remote(REMOTE_LEDGER,1,body,original_grants)
    large_record=remote(REMOTE_LARGE,1,None,[grant(OWNER),grant(PEER)],version=large_version,bytes_count=512*len(chunk))
    def status(source_id="ledger"):
        return admin("source_connector_status",**SCOPE,source_id=source_id)
    def source_objects():
        return set(path.name for path in (service/"objects").iterdir() if path.is_file())

    with Provider(tls) as provider,listening(provider):
        provider.set(initial)
        base=dict(SCOPE,source_id="ledger",remote_source_id=REMOTE_LEDGER,issuer=ISSUER,base_url=provider.base,
                  ca_certificate_file=str(tls_dir/"trusted.crt"),bearer_token_file=str(bearer),page_size=2,
                  freshness_seconds=300,max_source_bytes=1024**3)

        def sync_process(config,reject=False):
            with tempfile.NamedTemporaryFile(dir=directory,mode="wb",suffix=".json") as file:
                file.write(encoded(config));file.flush()
                result=subprocess.run([binary,"sync-source",service,file.name],capture_output=True,timeout=100)
            hidden(result.stdout+result.stderr)
            if reject:
                check(result.returncode!=0 and not result.stdout.strip() and len(result.stderr)<1024,
                      "invalid source observation published")
                return None
            check(result.returncode==0,f"connector failed: {result.stderr[:120]!r}")
            return json.loads(result.stdout)
        def sync(record=None,mode="normal",reject=False,**changes):
            provider.set(record,mode)
            return sync_process(dict(base,**changes),reject)

        preflight=status()
        sync(reject=True,ca_certificate_file=str(tls_dir/"unrelated.crt"));check(not provider.calls,"untrusted TLS reached source")
        sync(reject=True,base_url=provider.base.replace("https:","http:"));check(not provider.calls,"cleartext source request")
        link=directory/"token-link";link.symlink_to(bearer)
        sync(reject=True,bearer_token_file=str(link));check(not provider.calls,"symlink secret accepted")
        bearer.chmod(0o644);sync(reject=True);check(not provider.calls,"public credential accepted");bearer.chmod(0o600)
        sync(mode="redirect",reject=True);check(len(provider.calls)==1,"connector followed redirect")
        check(status()==preflight,"failed preflight changed source policy")

        with serve(binary,service,identity,runtime,Observe(),allow_warning=True) as port:
            check(post(port,"jobs/status",legacy)==legacy_view and post(port,"jobs/status",independent,sibling_token)==sibling_view,
                  "previous signed job receipts survived upgrade")
            imported=sync(initial,mode="reordered")
            active=imported["status"];source=active["source"]["source"]
            check(source==dict(id="ledger",version=sha(body),acl_revision=1) and imported["object_published"] and
                  active["connector"]["provider_generation"]==1 and active["source"]["grants"]==4 and imported["added"]==4,
                  "complete source/content import")
            check((service/"objects"/source["version"]).read_bytes()==body and
                  provider.calls==[("snapshot",REMOTE_LEDGER,0,1),("snapshot",REMOTE_LEDGER,2,1),("content",REMOTE_LEDGER),
                                   ("snapshot",REMOTE_LEDGER,0,2),("snapshot",REMOTE_LEDGER,2,2)],
                  "actual pinned bytes and independently paginated ACL")

            def sources(token):
                workspaces=post(port,"session/workspaces",{"limit":20},token)["memberships"]
                item=next((item for item in workspaces if item["tenant"]==SCOPE["tenant"]),None)
                if item is None:return []
                return post(port,"session/sources",dict(SCOPE,expected_revision=item["policy_revision"],limit=20),token)["sources"]
            def has_ledger(token):
                return next((item for item in sources(token) if item["source"]["id"]=="ledger"),None)
            check(set(has_ledger(owner_token)["actions"])=={"read","analyze","export","submit_job"},"owner's authoritative ACL")
            check(set(has_ledger(reviewer_token)["actions"])=={"approve_operation","approve_metric"},"reviewer source scope")
            check(has_ledger(peer_token) is not None and has_ledger(inactive_token) is None and has_ledger(ungranted_token) is None,
                  "exact active subject and independent role gates")

            metric=post(port,"metrics/propose",dict(SCOPE,id="connected-spend",expected_version=None,
                        definition=definition(source,name="Connector verified spending")))
            approved=post(port,"metrics/approve",dict(SCOPE,source=source,id=metric["id"],version=1,
                          definition_sha256=metric["definition_sha256"]),reviewer_token)
            finance_lookup=dict(SCOPE,source=source,metric_id=approved["id"],metric_version=1,period="2025",job_id="connector-finance")
            finance=post(port,"metrics/run",dict(finance_lookup,idempotency_key="connector-finance"))
            check(finance["result"]==oracle(rows,source,"2025","ILS","major"),"actual governed connector financial result")
            proposal=post(port,"approvals/request-finance",dict(lookup=finance_lookup,approval_key="a"*32,ttl_seconds=120))["approval"]
            approval_lookup=dict(SCOPE,source=source,approval_id=proposal["id"])
            post(port,"approvals/approve-finance",dict(approval_lookup,action_sha256=proposal["action_sha256"]),reviewer_token)

            # Malformed/partial or contradictory observations preserve the
            # entire old content/ACL generation and original deadline.
            valid_next=remote(REMOTE_LEDGER,2,body,[grant(OWNER),grant(REVIEWER,False),grant(DISABLED)])
            saved_objects=source_objects()
            for mode in ("partial","changed-total","wrong-index","duplicate","bad-digest","no-complete","unknown-subject",
                         "read-false","foreign-issuer","foreign-source","changed","http-error"):
                sync(valid_next,mode,reject=True)
                check(status()==active and source_objects()==saved_objects,f"{mode} changed prior authority or objects")
            # Same generation must never contradict previously applied data.
            sync(remote(REMOTE_LEDGER,1,body,valid_next["grants"]),reject=True)
            check(status()==active,"same-generation contradiction")
            sync(valid_next,reject=True,remote_source_id="different-remote")
            check(not provider.calls,"immutable connector binding allowed rebind")

            updated=sync(valid_next)
            revised=updated["status"]["source"]["source"]
            check(revised["version"]==source["version"] and revised["acl_revision"]==2 and not updated["object_published"] and
                  updated["removed"]==1 and updated["changed"]==1 and not any(call[0]=="content" for call in provider.calls),
                  "ACL-only source renewal reuses verified exact content")
            check(has_ledger(peer_token) is None and "export" not in has_ledger(owner_token)["actions"],"revoked grant hidden before use")
            post(port,"metrics/status",finance_lookup,statuses=(403,409))
            post(port,"approvals/release-finance",approval_lookup,statuses=(403,409))
            admin("grant",reject=True,scope=owner,source=revised,read=True,analyze=True,export=True)
            admin("source",reject=True,**SCOPE,source=revised,valid_until=int(time.time())+600)
            admin("source_acl_snapshot",reject=True,**SCOPE,snapshot=dict(expected_source=revised,
                  expected_policy_revision=updated["status"]["policy_revision"],observed_at=int(time.time()),
                  valid_until=int(time.time())+300,complete=True,grants=[]))
            lookup=integrity_lookup(SCOPE,revised,"acl-only-verification")
            check(post(port,"jobs/verify-source",dict(lookup,idempotency_key=lookup["job_id"]))["verified_sha256"]==source["version"],
                  "retained read/analysis continued")

            changed_rows=[("three","21.25","ILS","2025",MARKER),("four","4.5","ILS","2024",MARKER)]
            changed_body=csv_body(changed_rows)
            content_update=remote(REMOTE_LEDGER,3,changed_body,[grant(OWNER,True,True),grant(REVIEWER,False),grant(DISABLED)])
            prior=status();saved_objects=source_objects()
            for mode in ("bad-content","wrong-etag","wrong-content-snapshot","short-content","changed"):
                sync(content_update,mode,reject=True)
                check(status()==prior and source_objects()==saved_objects,f"{mode} published unverified object")
            changed=sync(content_update)
            new_source=changed["status"]["source"]["source"]
            check(changed["object_published"] and new_source["version"]==sha(changed_body) and new_source["acl_revision"]==3 and
                  (service/"objects"/new_source["version"]).read_bytes()==changed_body,"new immutable source version")
            post(port,"jobs/status",lookup,statuses=(403,409))
            new_lookup=integrity_lookup(SCOPE,new_source,"new-content-verification")
            check(post(port,"jobs/verify-source",dict(new_lookup,idempotency_key=new_lookup["job_id"]))["verified_sha256"]==new_source["version"],
                  "changed source data executes")

            # CAS failure when another operator changes policy after the
            # connector's second observation has begun.
            provider.set(content_update,"gate")
            before=status()
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending=pool.submit(sync_process,base,True)
                check(provider.entered.wait(10),"source connector CAS gate")
                admin("role",scope=peer,role="auditor",enabled=True)
                current=status()
                provider.release.set();pending.result(timeout=15)
            check(status()==current and before["connector"]==current["connector"] and
                  before["source"]["source"]==current["source"]["source"] and current["policy_revision"]>before["policy_revision"],
                  "stale observation did not overwrite concurrent policy")
            print("Verified HTTPS source ingestion, exact governed finance/approval, ACL-only/content replacement, malformed observation rejection and transactional policy race.",flush=True)

            # Existing source's exact content digest is independently
            # rehashed during adoption; no network transfer is needed.
            adopted=sync(large_record,source_id=large["id"],remote_source_id=REMOTE_LARGE)
            large_ref=adopted["status"]["source"]["source"]
            check(large_ref==large and not adopted["object_published"] and
                  not any(call[0]=="content" for call in provider.calls),"legacy source exact adoption")
            revoke=remote(REMOTE_LARGE,2,None,[grant(PEER)],version=large_version,bytes_count=512*len(chunk))
            provider.set(revoke,"gate")
            config=dict(base,source_id=large["id"],remote_source_id=REMOTE_LARGE)
            live_lookup=integrity_lookup(SCOPE,large_ref,"live-connector-revocation")
            with ThreadPoolExecutor(max_workers=2) as pool:
                replacing=pool.submit(sync_process,config)
                check(provider.entered.wait(60),"live connector revocation gate")
                running=pool.submit(post,port,"jobs/verify-source",dict(live_lookup,idempotency_key=live_lookup["job_id"]),
                                    owner_token,(403,409))
                deadline=time.monotonic()+5
                while time.monotonic()<deadline:
                    live=post(port,"jobs/status",live_lookup,owner_token,(200,403))
                    if live.get("state")=="running":break
                    time.sleep(.005)
                check(live.get("state")=="running" and not running.done(),"native worker not observed")
                provider.release.set();result=replacing.result(timeout=20);running.result(timeout=10)
            check(result["removed"]==1 and result["status"]["source"]["source"]["acl_revision"]==2,
                  "live source ACL revocation committed")
            windows=admin("audit",scope=owner,after=0,limit=1000)["events"]
            check(not any(event["kind"]=="completed" and event["resource"]==live_lookup["job_id"] for event in windows),
                  "revoked native worker published evidence")

            # A deletion is a complete provider tombstone, followed by
            # monotonic restoration of known immutable content.
            deleted=remote(REMOTE_LEDGER,4,None,[],deleted=True)
            tombstone=sync(deleted)
            check(tombstone["status"]["connector"]["deleted"] and not tombstone["status"]["source"]["active"] and
                  tombstone["status"]["source"]["grants"]==0 and tombstone["status"]["source"]["source"]["acl_revision"]==4 and
                  has_ledger(owner_token) is None,"authoritative deletion revokes complete source")
            sync(content_update,reject=True)
            check(status()==tombstone["status"],"provider generation rollback after deletion")
            restored_record=remote(REMOTE_LEDGER,5,changed_body,content_update["grants"])
            restored=sync(restored_record)
            check(not restored["object_published"] and restored["status"]["source"]["source"]["acl_revision"]==5 and
                  has_ledger(owner_token) is not None,"monotonic source restoration")
            new_deleted=sync(remote(REMOTE_DELETED,8,None,[],deleted=True),source_id="new-deleted",remote_source_id=REMOTE_DELETED)
            check(new_deleted["status"]["source"] is None and new_deleted["status"]["connector"]["deleted"],"initial tombstone highwater")

            expiry=sync(restored_record,freshness_seconds=3)["status"]
            sync(restored_record,mode="http-error",reject=True)
            check(status()==expiry,"failed source refresh extended prior lease")
            time.sleep(max(0,expiry["source"]["valid_until"]-time.time())+.05)
            check(not status()["source"]["active"] and has_ledger(owner_token) is None,"source freshness expiry without provider")
            check(post(port,"jobs/status",independent,sibling_token)==sibling_view,"independent tenant receipt survived source sync")

        final=status()
        with server(binary,service,identity) as port:
            check(status()==final and post(port,"jobs/status",independent,sibling_token)==sibling_view,"connector state and legacy receipt survive restart")
        for file in service.glob("enterprise.sqlite*"):hidden(file.read_bytes())
        check(not any(call[0].startswith("unexpected") for call in provider.calls),"connector issued unapproved HTTP request")
    print("Verified actual HTTPS source/content and authoritative ACL synchronization: full canonical pagination, native finance, exact bytes, prior release compatibility, ACL-only renewal, denied/changed observations, live worker/release revocation, tombstone/restore, expiry and restart.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,required=True)
    parser.add_argument("--runtime",type=Path,default=RUNTIME)
    parser.add_argument("--previous-binary",type=Path)
    args=parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-source-connector-") as tmp:
        exercise(args.binary.resolve(),args.runtime.resolve(),Path(tmp).resolve(),
                 args.previous_binary.resolve() if args.previous_binary else None)
