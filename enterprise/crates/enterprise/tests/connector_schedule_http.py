"""Durable scheduled SCIM/source refresh against actual private TLS providers."""
import argparse
from copy import deepcopy
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0,str(Path(__file__).resolve().parent))
from browser_http import (Fixture, certificates, listening, SCOPE, DIRECTORY, MEMBER_GROUP, REVIEWER_GROUP,
                          SUBJECT, REVIEWER, CSRF)
from gateway_http import ISSUER, check, encoded, request
import scim_directory_http as scim
import source_connector_http as source

LOCAL_SOURCE="scheduled-notes"
REMOTE_SOURCE="scheduled-remote-notes"
DIR_SCHEDULE="scheduled-directory"
SOURCE_SCHEDULE="scheduled-source"
UNRELATED_SCHEDULE="private-unrelated-schedule"
INTERVAL=5
FRESHNESS=13
BODY=b"Approved scheduling fixture\n"


class Monitor:
    def __init__(self):
        self.lock=threading.Lock();self.active=0;self.peak=0;self.calls=[]
    def enter(self,kind):
        with self.lock:
            self.active+=1;self.peak=max(self.peak,self.active);self.calls.append(kind)
    def leave(self):
        with self.lock:self.active-=1
    def count(self,kind=None):
        with self.lock:return len(self.calls) if kind is None else self.calls.count(kind)


class DirectoryProvider(scim.Provider):
    def resources(self,kind,observation,mode):
        entries=[("scim-fixture-member",SUBJECT,True,[MEMBER_GROUP]),
                 ("scim-fixture-reviewer",REVIEWER,True,[REVIEWER_GROUP]),
                 ("scim-fixture-inactive","synthetic-scheduler-inactive",False,[MEMBER_GROUP])]
        groups=[MEMBER_GROUP,REVIEWER_GROUP,"fixture-empty-group"]
        if kind=="Users":
            return [dict(schemas=[scim.USER],id=uid,externalId=subject,active=active,
                         groups=[{"value":group,"type":"direct"} for group in membership])
                    for uid,subject,active,membership in entries]
        return [dict(schemas=[scim.GROUP],id=group,members=[{"value":uid,"type":"User"} for uid,_,_,membership in entries if group in membership])
                for group in groups]


def tracked_handler(base,monitor,kind):
    class Handler(base):
        def do_GET(self):
            monitor.enter(kind)
            try:super().do_GET()
            finally:monitor.leave()
    return Handler


def exercise(binary,previous,directory,browser_check=False):
    tls_dir=directory/"tls";tls_dir.mkdir()
    tls,_=certificates(tls_dir)
    ca=tls_dir/"trusted.crt"
    scim_token=directory/"dir-token";scim_token.write_text(scim.SECRET+"\n");scim_token.chmod(0o600)
    source_token=directory/"src-token";source_token.write_text(source.SECRET+"\n");source_token.chmod(0o600)
    fixture_dir=directory/"browser";fixture_dir.mkdir()
    fixture=Fixture(fixture_dir,previous or binary,"-",choose_account=True,directory_memberships=True)
    # The fixture provisions independent user/reviewer groups, then automatic
    # synthetic member consent permits ordinary OAuth browser login.
    fixture.provider.choose_account=False
    service=fixture.root
    monitor=Monitor()
    with DirectoryProvider(tls) as directory_provider,source.Provider(tls) as source_provider,fixture.provider:
        directory_provider.RequestHandlerClass=tracked_handler(scim.Handler,monitor,"scim")
        source_provider.RequestHandlerClass=tracked_handler(source.Handler,monitor,"source")
        source_provider.set(source.remote(REMOTE_SOURCE,1,BODY,[source.grant(SUBJECT,True,True),source.grant(REVIEWER,False)]))
        with listening(directory_provider),listening(source_provider),listening(fixture.provider):
            dir_path=directory/"directory.json"
            dir_path.write_bytes(encoded(dict(tenant=SCOPE["tenant"],directory_id=DIRECTORY,issuer=ISSUER,
                base_url=directory_provider.base,ca_certificate_file=str(ca),bearer_token_file=str(scim_token),
                subject_attribute="external_id",page_size=2,freshness_seconds=FRESHNESS)))
            src_path=directory/"source.json"
            src_bytes=encoded(dict(SCOPE,source_id=LOCAL_SOURCE,remote_source_id=REMOTE_SOURCE,issuer=ISSUER,
                base_url=source_provider.base,ca_certificate_file=str(ca),bearer_token_file=str(source_token),
                page_size=2,freshness_seconds=FRESHNESS,max_source_bytes=1024*1024))
            src_path.write_bytes(src_bytes)
            hidden_markers=(str(directory).encode(),scim.SECRET.encode(),source.SECRET.encode(),UNRELATED_SCHEDULE.encode(),
                            directory_provider.base.encode(),source_provider.base.encode())

            def admin(operation,*,reject=False,using=None,**fields):
                child=subprocess.run([using or binary,"admin",service],input=encoded(dict(operation=operation,**fields)),
                                     capture_output=True,timeout=15)
                # Unrelated schedule ID is permitted in trusted admin status;
                # credential, file path and endpoint must never escape.
                check(all(marker not in child.stdout+child.stderr for marker in hidden_markers if marker!=UNRELATED_SCHEDULE.encode()),
                      "admin connector schedule exposed private configuration")
                if reject:
                    check(child.returncode!=0 and not child.stdout.strip(),"invalid schedule accepted")
                    return None
                check(child.returncode==0,f"schedule admin {operation} failed: {child.stderr[:100]!r}")
                return json.loads(child.stdout)

            def manual(kind,path,*,using=None,reject=False):
                child=subprocess.run([using or binary,"sync-"+kind,service,path],capture_output=True,timeout=25)
                if reject:
                    check(child.returncode!=0 and not child.stdout.strip(),"overlapping connector operation admitted")
                    return None
                check(child.returncode==0,f"manual connector {kind} failed: {child.stderr[:100]!r}")
                return json.loads(child.stdout)

            def configure(id,kind,path,enabled=True,interval=INTERVAL,retry=1,reject=False):
                return admin("connector_schedule_configure",reject=reject,schedule=dict(id=id,kind=kind,config_file=str(path),
                    interval_seconds=interval,retry_seconds=retry,enabled=enabled))

            def overview():
                return {row["id"]:row for row in admin("connector_schedule_status",after=None,limit=100)["schedules"]}
            def status(id):
                return overview()[id]
            def wait(id,predicate,timeout=25):
                stop=time.monotonic()+timeout
                while time.monotonic()<stop:
                    row=status(id)
                    if predicate(row):return row
                    time.sleep(.09)
                row=status(id)
                raise AssertionError(f"schedule {id} did not reach requested state: {row.get('last_run')}")
            def complete(id,after=None):
                return wait(id,lambda row:row.get("last_run") and row["last_run"]["outcome"]=="succeeded" and
                    (after is None or row["last_run"]["id"]!=after))
            def history(id):
                return admin("connector_schedule_runs",id=id,after=None,limit=100)["runs"]
            def scim_status():
                return admin("directory_status",tenant=SCOPE["tenant"],directory_id=DIRECTORY)
            def src_status():
                return admin("source_connector_status",**SCOPE,source_id=LOCAL_SOURCE)
            def mark_directory():
                value=scim_status()
                return tuple(value[k] for k in ("generation","observed_at","valid_until","snapshot_sha256"))
            def mark_source():
                value=src_status()
                return (value["source"]["source"],value["source"]["valid_until"],value["connector"]["provider_generation"],
                        value["connector"]["provider_snapshot_sha256"],value["connector"]["observed_at"])

            # Old signed gateway imports both real provider observations and
            # commits an authorized integrity receipt before scheduling exists.
            old_directory=manual("scim",dir_path,using=previous or binary)["directory"]
            old_source=manual("source",src_path,using=previous or binary)["status"]["source"]["source"]
            lookup=dict(SCOPE,source=old_source,job_id="legacy-scheduled-integrity")
            bearer=fixture.sign(SUBJECT)
            with fixture.service():
                old_receipt=request(fixture.port,"verify-source",dict(lookup,idempotency_key=lookup["job_id"]),bearer)
                check(old_receipt["verified_sha256"]==hashlib.sha256(BODY).hexdigest(),"old signed source receipt")
            fixture.binary=binary
            with fixture.service():
                check(request(fixture.port,"status",lookup,bearer)==old_receipt,"existing 0.20 receipt survives scheduler upgrade")
                browser=fixture.login()
                check(overview()=={},"scheduler configured by default")

                def browse_sources():
                    for _ in range(15):
                        workspaces=fixture.workspace(browser)["memberships"]
                        membership=next((item for item in workspaces if item["tenant"]==SCOPE["tenant"]),None)
                        if membership is None:return None,[]
                        connection=http.client.HTTPConnection("127.0.0.1",fixture.port,timeout=5)
                        try:
                            connection.request("POST","/v1/session/sources",encoded(dict(SCOPE,expected_revision=membership["policy_revision"],limit=20)),
                                {"Content-Type":"application/json",**browser})
                            response=connection.getresponse();raw=response.read()
                        finally:connection.close()
                        if response.status==409:continue
                        check(response.status==200,"browser authorized source discovery")
                        check(all(marker not in raw for marker in hidden_markers),"browser exposed connector configuration or unrelated scope")
                        return membership,json.loads(raw)["sources"]
                    raise AssertionError("browser source policy never stabilized")

                # A configured schedule never leaks its private config path,
                # and conflicting target aliases/bad intervals are rejected.
                configure("invalid-freshness","source",src_path,interval=FRESHNESS,reject=True)
                directory_provider.reset("gate")
                directory_config=configure(DIR_SCHEDULE,"scim",dir_path)
                check(directory_config["enabled"] and directory_config["generation"]==1,"durable SCIM configuration")
                check(directory_provider.entered.wait(20),"scheduled directory refresh did not reach final page")
                before_dir=mark_directory()
                configure(SOURCE_SCHEDULE,"source",src_path)
                configure("duplicate-target","source",src_path,reject=True)
                count=monitor.count()
                manual("source",src_path,reject=True)
                manual("scim",dir_path,reject=True)
                time.sleep(1.2)
                check(monitor.count()==count and monitor.peak==1,"manual or second scheduler refresh overlapped")
                admin("connector_schedule_disable",id=DIR_SCHEDULE)
                directory_provider.release.set()
                interrupted=wait(DIR_SCHEDULE,lambda row:row["last_run"] and row["last_run"]["outcome"]=="superseded")
                check(not interrupted["enabled"] and mark_directory()==before_dir,"disable race committed scheduled observation")
                source_done=complete(SOURCE_SCHEDULE)
                check(source_done["authority"]["active"] and source_done["last_run"]["valid_until"]==src_status()["connector"]["valid_until"],
                      "source run success and authority committed together")

                directory_provider.reset("normal")
                configure(DIR_SCHEDULE,"scim",dir_path)
                directory_done=complete(DIR_SCHEDULE)
                check(directory_done["last_run"]["observed_at"]==scim_status()["observed_at"] and
                      directory_done["last_run"]["policy_revision"]>old_directory["policy_revision"],"directory refresh receipt")
                # An unrelated tenant can configure an inactive connector;
                # its status is visible to the operator only.
                admin("account",tenant="scheduler-unrelated",issuer=ISSUER,subject="unrelated-fixture-user",enabled=True)
                unrelated_path=directory/"unrelated.json"
                payload=json.loads(src_bytes);payload["tenant"]="scheduler-unrelated";unrelated_path.write_bytes(encoded(payload))
                configure(UNRELATED_SCHEDULE,"source",unrelated_path,enabled=False)
                membership,visible=browse_sources()
                check(membership and membership["directory_refresh"] and
                      membership["directory_refresh"][0]["state"] in ("succeeded","running"),"browser directory refresh evidence")
                connected=next(item for item in visible if item["source"]["id"]==LOCAL_SOURCE)
                check(connected["connector_refresh"]["enabled"] and connected["connector_refresh"]["authority"]["active"],"browser source refresh evidence")
                check(all(marker not in encoded(membership) for marker in hidden_markers),"browser directory metadata leaked")
                check(all(item["source"]["id"]!=UNRELATED_SCHEDULE for item in visible),"unrelated scope disclosed")
                if browser_check:
                    subprocess.run(["node",str(Path(__file__).with_name("connector_schedule_browser.mjs")),
                                    fixture.origin,LOCAL_SOURCE],check=True,timeout=45)

                # Changing bytes in a pinned config blocks all network work
                # for that schedule until its approved file bytes are restored.
                source_done=complete(SOURCE_SCHEDULE)
                count=monitor.count("source")
                src_path.write_bytes(src_bytes+b"\n")
                failed=wait(SOURCE_SCHEDULE,lambda row:row["last_run"] and row["last_run"]["reason"]=="configuration_changed")
                check(failed["last_run"]["outcome"]=="failed" and monitor.count("source")==count,
                      "changed connector configuration made network requests")
                src_path.write_bytes(src_bytes)
                complete(SOURCE_SCHEDULE,failed["last_run"]["id"])

                # A successful explicit manual refresh should defer the next
                # due scheduler fetch without fabricating a scheduled run.
                admin("connector_schedule_disable",id=DIR_SCHEDULE)
                dir_off=wait(DIR_SCHEDULE,lambda row:row["last_run"] is None or row["last_run"]["outcome"] is not None)
                recent=complete(SOURCE_SCHEDULE)
                if recent["next_due_at"]-int(time.time())<3:
                    recent=complete(SOURCE_SCHEDULE,recent["last_run"]["id"])
                time.sleep(1.1)
                manual_success=manual("source",src_path)
                desired_due=manual_success["status"]["connector"]["observed_at"]+INTERVAL
                deferred=wait(SOURCE_SCHEDULE,lambda row:row["next_due_at"]==desired_due and row["last_run"]["id"]==recent["last_run"]["id"])
                check(deferred["authority"]["observed_at"]==manual_success["status"]["connector"]["observed_at"],"manual refresh not respected")

                # An emergency local revoke stops automatic regranting.
                admin("revoke",**SCOPE,id=LOCAL_SOURCE)
                disabled=wait(SOURCE_SCHEDULE,lambda row:not row["enabled"])
                check(disabled["disabled_reason"]=="local_source_revoked","local revoke left schedule active")
                before=monitor.count("source");time.sleep(INTERVAL+1)
                check(monitor.count("source")==before and not src_status()["source"]["active"],"automatic connector undid emergency revoke")
                configure(SOURCE_SCHEDULE,"source",src_path)
                restored=complete(SOURCE_SCHEDULE,disabled["last_run"]["id"])
                check(restored["authority"]["active"],"explicit operator re-enable restores current provider authority")
                configure(DIR_SCHEDULE,"scim",dir_path)
                complete(DIR_SCHEDULE,dir_off["last_run"]["id"] if dir_off["last_run"] else None)

                # Both providers fail repeatedly. The exact preceding
                # authority expires without a grant renewal or network-on-use.
                directory_provider.reset("http-error")
                source_provider.set(mode="http-error")
                bad_dir=wait(DIR_SCHEDULE,lambda row:row["last_run"] and row["last_run"]["outcome"]=="failed")
                bad_source=wait(SOURCE_SCHEDULE,lambda row:row["last_run"] and row["last_run"]["outcome"]=="failed")
                prior_dir,prior_source=mark_directory(),mark_source()
                deadline=max(bad_dir["authority"]["valid_until"],bad_source["authority"]["valid_until"])
                time.sleep(max(0,deadline-time.time())+.15)
                check(mark_directory()==prior_dir and mark_source()==prior_source and
                      not status(DIR_SCHEDULE)["authority"]["active"] and not status(SOURCE_SCHEDULE)["authority"]["active"],
                      "failed refresh extended or modified authority")
                check(fixture.workspace(browser)["memberships"]==[],"browser retained expired directory membership")
                check(fixture.session(browser["Cookie"])["authenticated"],"membership expiry incorrectly logged out OAuth session")
                directory_provider.reset("normal");source_provider.set(mode="normal")
                complete(DIR_SCHEDULE,bad_dir["last_run"]["id"]);complete(SOURCE_SCHEDULE,bad_source["last_run"]["id"])
                membership,visible=browse_sources()
                check(membership and any(item["source"]["id"]==LOCAL_SOURCE for item in visible),"scheduled recovery failed to restore current scope")

                # Hold a new directory refresh at its final response and
                # stop the service. The durable unfinished claim is recovered.
                admin("connector_schedule_disable",id=SOURCE_SCHEDULE)
                wait(SOURCE_SCHEDULE,lambda row:row["last_run"] is None or row["last_run"]["outcome"] is not None)
                admin("connector_schedule_disable",id=DIR_SCHEDULE)
                wait(DIR_SCHEDULE,lambda row:row["last_run"] is None or row["last_run"]["outcome"] is not None)
                directory_provider.reset("gate")
                configure(DIR_SCHEDULE,"scim",dir_path)
                check(directory_provider.entered.wait(20),"restart interruption gate")
                unfinished=status(DIR_SCHEDULE)["last_run"]
                check(unfinished["outcome"] is None,"scheduled claim not durable")
                crash_dir=mark_directory()
            directory_provider.release.set()
            # The held response belongs to the stopped service. Neither
            # the interrupted observation nor a duplicate run can publish.
            time.sleep(.15)
            directory_provider.reset("normal")
            check(mark_directory()==crash_dir,"stopped service committed a held observation")
            dir_bytes=dir_path.read_bytes()
            dir_path.write_bytes(dir_bytes+b"\n")
            calls_before=monitor.count("scim")
            with fixture.service():
                wait(DIR_SCHEDULE,lambda row:any(run["id"]==unfinished["id"] and run["outcome"]=="interrupted"
                    for run in history(DIR_SCHEDULE)))
                stale_pin=wait(DIR_SCHEDULE,lambda row:row["last_run"] and row["last_run"]["reason"]=="configuration_changed")
                check(stale_pin["last_run"]["outcome"]=="failed" and mark_directory()==crash_dir and monitor.count("scim")==calls_before,
                      "restart lost protected configuration pin")
                dir_path.write_bytes(dir_bytes)
                new_run=complete(DIR_SCHEDULE,stale_pin["last_run"]["id"])
                check(new_run["last_run"]["id"]!=unfinished["id"] and new_run["last_run"]["outcome"]=="succeeded",
                      "interrupted run did not recover")
                last=new_run["last_run"]["id"];due=new_run["next_due_at"]
                # History paging is complete and durable without config paths.
                first=admin("connector_schedule_runs",id=DIR_SCHEDULE,after=None,limit=1)
                check(len(first["runs"])==1 and first["next_after"],"operator history pagination")
                next_page=admin("connector_schedule_runs",id=DIR_SCHEDULE,after=first["next_after"],limit=100)
                check(first["runs"]+next_page["runs"]==history(DIR_SCHEDULE),"stable scheduler history pages")
            # Fast restart before the durable due time cannot duplicate the
            # already committed successful refresh.
            prior_calls=monitor.count("scim")
            with fixture.service():
                if int(time.time())+1<due:
                    time.sleep(.2)
                    check(status(DIR_SCHEDULE)["last_run"]["id"]==last and monitor.count("scim")==prior_calls,
                          "successful refresh duplicated on restart")
                admin("directory_configure",tenant=SCOPE["tenant"],config=dict(directory_id=DIRECTORY,issuer=ISSUER,enabled=False))
                check(status(DIR_SCHEDULE)["disabled_reason"]=="local_directory_disabled" and not status(DIR_SCHEDULE)["enabled"],
                      "local directory disable left automatic refresh active")
            check(monitor.peak==1,"scheduled connector concurrency exceeded one")
            print("Verified durable scheduled SCIM/source HTTPS refresh, atomic success, generation disable fencing, protected config pins, shared manual lock/defer, scoped browser status, failure expiry/recovery, emergency revoke and restart history.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,required=True)
    parser.add_argument("--previous-binary",type=Path)
    parser.add_argument("--browser",action="store_true",help="Also exercise the production bilingual workspace in Chromium")
    args=parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-connector-schedule-") as tmp:
        exercise(args.binary.resolve(),args.previous_binary.resolve() if args.previous_binary else None,Path(tmp).resolve(),args.browser)
