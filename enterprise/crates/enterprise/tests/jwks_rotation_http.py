"""Actual private-HTTPS JWKS rotation, durable key leases and browser sessions."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from browser_http import Fixture, certificates, listening
from finance_http import FIELDS, csv_body, definition, oracle
from gateway_http import AUDIENCE, ISSUER, WORKSPACE, check, encoded, issuer
from quality_http import Observe, RUNTIME, serve

SCOPE = dict(tenant="jwks-rotation-tenant", workspace=WORKSPACE)
OWNER = "synthetic-jwks-owner"
REVIEWER = "synthetic-jwks-reviewer"
PRIVATE_KID = "private-jwks-key-"
MARKER = "private-jwks-ledger-row"


class SigningKey:
    def __init__(self, directory, kid):
        directory.mkdir()
        self.config, self.signer = issuer(directory)
        self.kid = kid
        self.jwk = json.loads(self.config.read_bytes())["jwks"]["keys"][0]
        self.jwk["kid"] = kid

    def sign(self, subject, **claims):
        return self.signer(subject, kid=self.kid, **claims)


class Provider(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, tls, keys):
        super().__init__(("127.0.0.1", 0), Handler)
        self.socket = tls.wrap_socket(self.socket, server_side=True)
        self.uri = f"https://127.0.0.1:{self.server_port}/jwks.json"
        self.condition = threading.Condition()
        self.keys = [key.jwk for key in keys]
        self.mode = "normal"
        self.requests = 0
        self.completed = 0
        self.inflight = 0
        self.traps = 0
        self.entered = threading.Event()
        self.release = threading.Event()

    def set(self, keys=None, mode="normal"):
        with self.condition:
            check(self.condition.wait_for(lambda: self.inflight == 0, timeout=20), "previous JWKS request did not finish")
            if keys is not None:
                self.keys = [key.jwk for key in keys]
            self.mode = mode
            self.entered.clear()
            self.release.clear()
            return self.completed

    def wait_completed(self, count):
        with self.condition:
            check(self.condition.wait_for(lambda: self.completed >= count, timeout=10), "JWKS scheduled refresh not observed")

    def handle_error(self, request, address):
        # An intentional oversized response makes the bounded client close
        # the TLS connection while the fixture's HTTP handler is still alive.
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request,address)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15

    def log_message(self, *args):
        pass

    def do_GET(self):
        provider = self.server
        with provider.condition:
            provider.requests += 1
            provider.inflight += 1
            keys, mode = deepcopy(provider.keys), provider.mode
        try:
            if self.path != "/jwks.json":
                provider.traps += 1
                status, raw, mime = 404, b"{}", "application/json"
            elif self.headers.get("Authorization") is not None:
                status, raw, mime = 403, b"{}", "application/json"
            else:
                if mode == "hold":
                    provider.entered.set()
                    if not provider.release.wait(10):
                        mode = "error"
                status, mime = 200, "application/jwk-set+json"
                if mode == "duplicate":
                    keys.append(deepcopy(keys[0]))
                if mode == "invalid-rsa":
                    keys[0]["e"] = "AQ"
                raw = encoded({"keys": keys})
                if mode == "partial":
                    status = 206
                elif mode == "malformed":
                    raw = b'{"keys": ['
                elif mode == "wrong-media":
                    mime = "text/html"
                elif mode == "oversize":
                    raw = b"x" * (1024 * 1024 + 1)
                elif mode == "redirect":
                    status = 302
                elif mode == "error":
                    status = 503
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(raw)))
            if status == 302:
                self.send_header("Location", provider.uri.replace("jwks.json", "trap"))
            self.end_headers()
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with provider.condition:
                provider.completed += 1
                provider.inflight -= 1
                provider.condition.notify_all()


def configuration(provider, ca, freshness):
    return dict(issuer=ISSUER, audience=AUDIENCE, max_token_lifetime_seconds=600,
                jwks_refresh=dict(jwks_uri=provider.uri, ca_certificate_file=str(ca),
                                  refresh_interval_seconds=1, freshness_seconds=freshness))


def protected_output(raw):
    check(all(marker not in raw for marker in (PRIVATE_KID.encode(), MARKER.encode(), b"Bearer ", OWNER.encode(), REVIEWER.encode())),
          "private token or key identifier exposed")


def admin(binary, service, operation, **fields):
    process = subprocess.run([binary, "admin", service], input=encoded(dict(operation=operation, **fields)),
                             capture_output=True, timeout=15)
    protected_output(process.stdout + process.stderr)
    check(process.returncode == 0, f"admin {operation} failed")
    return json.loads(process.stdout)


def key_status(binary, service):
    return admin(binary, service, "identity_keys_status")


def wait_status(binary, service, predicate, seconds=10):
    deadline = time.monotonic() + seconds
    while time.monotonic()<deadline:
        status = key_status(binary, service)
        if status and predicate(status):
            return status
        time.sleep(.06)
    raise AssertionError("JWKS observation not installed")


def post(port, route, body, token, statuses=(200,)):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        connection.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
        reply = connection.getresponse()
        raw = reply.read(512*1024 + 1)
        protected_output(raw)
        check(reply.status in statuses and len(raw)<=512*1024,
              f"{route} expected {statuses}, got {reply.status}: {raw[:120]!r}")
        result = json.loads(raw)
        if reply.status!=200:
            check(set(result)=={"error"}, "rejected identity disclosed evidence")
        return result
    finally:
        connection.close()


def managed_exercise(binary, runtime, directory, provider, ca, old, retained, replacement, added):
    directory.mkdir()
    config = directory / "dynamic.json"
    config.write_bytes(encoded(configuration(provider,ca,45)))
    service = directory / "service"

    def operation(name, **fields):
        return admin(binary, service, name, **fields)

    def account(subject, roles):
        scope = dict(SCOPE, actor=operation("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"])
        for role in roles:
            operation("role", scope=scope, role=role, enabled=True)
        return scope

    owner = account(OWNER, ["member"])
    reviewer = account(REVIEWER, ["approver", "metric_reviewer"])
    rows = [("first", "12.25", "ILS", "2025", MARKER), ("second", "3.50", "ILS", "2025", MARKER)]
    body = csv_body(rows)
    source = dict(id="signed-metric-data", version=hashlib.sha256(body).hexdigest(), acl_revision=1)
    (service/"objects"/source["version"]).write_bytes(body)
    chunk = bytes(1024*1024)
    digest = hashlib.sha256()
    for _ in range(1024):
        digest.update(chunk)
    large = dict(id="signed-large-source",version=digest.hexdigest(),acl_revision=1)
    (service/"objects"/large["version"]).touch()
    with (service/"objects"/large["version"]).open("r+b") as file:
        file.truncate(1024*len(chunk))
    for item in (source,large):
        operation("source",**SCOPE,source=item,valid_until=int(time.time())+600)
        operation("grant",scope=owner,source=item,read=True,analyze=True,export=True)
        operation("grant",scope=reviewer,source=item,read=True,analyze=False,export=False)

    old_owner, old_reviewer = old.sign(OWNER), old.sign(REVIEWER)
    keep_owner, keep_reviewer = retained.sign(OWNER), retained.sign(REVIEWER)
    replacement_owner, added_owner = replacement.sign(OWNER), added.sign(OWNER)
    unknown = retained.signer(OWNER,kid=PRIVATE_KID+"unlisted")
    provider.set([old,retained])
    observer = Observe()

    def discovery(port, token, expected=200):
        value=post(port,"session/workspaces",{"limit":8},token,(expected,))
        if expected==200:
            check(len(value["memberships"])==1,"authorized actor membership")
        return value

    def lookup(record):
        return dict(SCOPE,source=source,approval_id=record["id"])

    def decide(port,kind,record,token,statuses=(200,)):
        return post(port,f"approvals/approve-{kind}",dict(lookup(record),action_sha256=record["action_sha256"]),token,statuses)

    with serve(binary,service,config,runtime,observer,allow_warning=True) as port:
        start=key_status(binary,service)
        check(start["dynamic"] and start["keys"]==2 and start["active"],"initial fetched keyset")
        discovery(port,old_owner);discovery(port,keep_owner);discovery(port,added_owner,401)

        # An unknown token cannot cause a request even while the single
        # configured background poll is deliberately paused.
        provider.set(mode="hold")
        check(provider.entered.wait(8),"scheduled JWKS refresh gate")
        with provider.condition:
            count=provider.requests
        for _ in range(12):
            discovery(port,unknown,401)
        with provider.condition:
            check(provider.requests==count and provider.inflight==1,"token-triggered external key lookup")
        provider.release.set()
        provider.wait_completed(count)
        provider.set([retained,old,added])
        wait_status(binary,service,lambda status:status["keys"]==3)
        discovery(port,old_owner);discovery(port,keep_owner);discovery(port,added_owner)

        quality_lookup=dict(SCOPE,source=source,job_id="verified-quality",header=True,fields=FIELDS)
        quality=post(port,"jobs/quality-csv",dict(quality_lookup,idempotency_key=quality_lookup["job_id"]),old_owner)
        check(quality["state"]=="completed","pre-rotation verified quality receipt")
        metric=post(port,"metrics/propose",dict(SCOPE,id="identity-metric",expected_version=None,
                    definition=definition(source,name="Approved spending")),keep_owner)
        approved_metric=post(port,"metrics/approve",dict(SCOPE,source=source,id=metric["id"],version=1,
                            definition_sha256=metric["definition_sha256"]),keep_reviewer)
        finance_lookup=dict(SCOPE,source=source,metric_id=approved_metric["id"],metric_version=1,period="2025",job_id="verified-finance")
        finance=post(port,"metrics/run",dict(finance_lookup,idempotency_key=finance_lookup["job_id"]),keep_owner)
        check(finance["result"]==oracle(rows,source,"2025","ILS","major"),"finance receipt before rotation")

        def quality_proposal(key, token):
            return post(port,"approvals/request-quality",dict(quality_lookup,approval_key=key*32,ttl_seconds=120),token)["approval"]
        def finance_proposal(key):
            return post(port,"approvals/request-finance",dict(lookup=finance_lookup,approval_key=key*32,ttl_seconds=120),keep_owner)["approval"]
        revoked_request=quality_proposal("1",old_owner)
        revoked_decision=quality_proposal("2",keep_owner)
        decide(port,"quality",revoked_decision,old_reviewer)
        valid_request=quality_proposal("3",keep_owner)
        valid_approved=decide(port,"quality",valid_request,keep_reviewer)
        revoked_finance=finance_proposal("4")
        decide(port,"finance",revoked_finance,old_reviewer)
        valid_finance=finance_proposal("5")
        valid_finance_approval=decide(port,"finance",valid_finance,keep_reviewer)
        before=key_status(binary,service)

        # Hold the next key withdrawal while a real native integrity worker
        # acquires its lease, then release the complete replacement set.
        provider.set([retained,added],mode="hold")
        check(provider.entered.wait(8),"key withdrawal gate")
        running_lookup=dict(SCOPE,source=large,job_id="live-signing-key-withdrawal")
        with ThreadPoolExecutor(max_workers=1) as pool:
            running=pool.submit(post,port,"jobs/verify-source",dict(running_lookup,idempotency_key=running_lookup["job_id"]),
                                old_owner,(403,409))
            deadline=time.monotonic()+5
            while time.monotonic()<deadline:
                state=post(port,"jobs/status",running_lookup,old_owner,(200,403))
                if state.get("state")=="running":
                    break
                time.sleep(.005)
            check(state.get("state")=="running" and state["verified_sha256"] is None and not running.done(),
                  "actual active native worker not observed")
            provider.release.set()
            removed=wait_status(binary,service,lambda status:status["keys"]==2 and status["keyset_sha256"]!=before["keyset_sha256"])
            running.result(timeout=10)
        discovery(port,old_owner,401);discovery(port,old_reviewer,401)
        discovery(port,keep_owner);discovery(port,added_owner)
        audit=operation("audit",scope=owner,after=0,limit=1000)["events"]
        check(not any(event["kind"]=="completed" and event["resource"]==running_lookup["job_id"] for event in audit),
              "withdrawn key published active worker result")
        check(post(port,"jobs/quality-csv/status",quality_lookup,keep_owner)==quality,"completed receipt remains available to current key")
        post(port,"approvals/status-quality",lookup(revoked_request),keep_owner,(403,409))
        decide(port,"quality",revoked_request,keep_reviewer,(403,409))
        post(port,"approvals/release-quality",lookup(revoked_decision),keep_owner,(403,409))
        post(port,"approvals/release-finance",lookup(revoked_finance),keep_owner,(403,409))
        pending=post(port,"approvals/review-pending",dict(SCOPE,source=source,after=None,limit=20),keep_reviewer)
        check(revoked_request["id"] not in [item["id"] for item in pending["items"]],"withdrawn key left proposal in inbox")
        ok=post(port,"approvals/release-quality",lookup(valid_request),keep_owner)
        check(ok["report"]==quality["result"] and ok["consumption"]["action_sha256"]==valid_approved["action_sha256"],
              "still-identical signing key retains quality approval")
        files=post(port,"approvals/release-finance",lookup(valid_finance),keep_owner)
        artifact=json.loads(files["artifact_json"])
        evidence=json.loads(artifact["files"][1]["content"])
        check(evidence["report"]==finance["result"] and files["consumption"]["action_sha256"]==valid_finance_approval["action_sha256"],
              "retained signing key retains exact editable release")

        # Same kid, different mathematical key. Re-importing the original
        # key later must never resurrect its previously withdrawn approvals.
        provider.set([retained,added,replacement])
        replaced=wait_status(binary,service,lambda status:status["keys"]==3 and status["keyset_sha256"]!=removed["keyset_sha256"])
        discovery(port,replacement_owner);discovery(port,old_owner,401)
        provider.set([retained,added,old])
        reintroduced=wait_status(binary,service,lambda status:status["keyset_sha256"]!=replaced["keyset_sha256"] and status["keys"]==3)
        discovery(port,old_owner,401);discovery(port,replacement_owner,401)
        renewed_old=old.sign(OWNER)
        discovery(port,renewed_old)
        post(port,"approvals/release-quality",lookup(revoked_decision),keep_owner,(403,409))
        post(port,"approvals/status-quality",lookup(revoked_request),renewed_old,(403,409))

        # Every failed or partial observation retains precisely the last
        # complete keyset and original deadline, with no automatic retry.
        for mode in ("duplicate","invalid-rsa","malformed","partial","wrong-media","oversize","redirect","error"):
            count=provider.set(mode=mode)
            provider.wait_completed(count+1)
            previous=key_status(binary,service)
            provider.wait_completed(count+2)
            check(key_status(binary,service)==previous, f"{mode} changed trusted keys or expiry")
            discovery(port,keep_owner)
        check(provider.traps==0,"JWKS redirect followed")
        provider.set([retained,added,old])
        wait_status(binary,service,lambda status:status["generation"]>previous["generation"])
        # Capture one still-valid approval to verify continuity across a
        # fresh boot observation of the unchanged retained mathematical key.
        restart_approval=quality_proposal("6",keep_owner)
        restart_approved=decide(port,"quality",restart_approval,keep_reviewer)
        final=key_status(binary,service)

    provider.set([retained,added])
    with serve(binary,service,config,runtime,observer,allow_warning=True) as port:
        restarted=key_status(binary,service)
        check(restarted["generation"]>final["generation"] and restarted["keys"]==2,"fresh complete startup keyset")
        discovery(port,keep_owner);discovery(port,old_owner,401)
        check(post(port,"approvals/status-quality",lookup(restart_approval),keep_owner)==restart_approved,
              "retained durable approval key continuity after restart")
        check(post(port,"approvals/release-quality",lookup(restart_approval),keep_owner)["report"]==quality["result"],"restart release")
        post(port,"approvals/release-finance",lookup(revoked_finance),keep_owner,(403,409))
    for file in service.glob("enterprise.sqlite*"):
        protected_output(file.read_bytes())
    with sqlite3.connect(service/"enterprise.sqlite") as db:
        check(db.execute("SELECT COUNT(*) FROM enterprise_identity_key_leases WHERE active=0").fetchone()[0]>=2,
              "withdrawn key lease history missing")
        check(db.execute("SELECT COUNT(*) FROM enterprise_approval_signing_keys").fetchone()[0]>=8,
              "durable approval signing-key bindings missing")
    print("Verified private HTTPS JWKS addition, withdrawal, same-kid replacement, inactive lease non-revival, failed refresh preservation, live worker and formal finance/quality release fencing, and restart.")


def browser_exercise(binary,directory,provider,ca,old,retained):
    directory.mkdir()
    fixture=Fixture(directory,binary,"-")
    fixture.identity.write_bytes(encoded(configuration(provider,ca,5)))
    provider.set([old,retained])
    with fixture.provider, listening(fixture.provider), fixture.service():
        fixture.provider.sign=old.sign
        old_session=fixture.login()
        fixture.provider.sign=retained.sign
        kept_session=fixture.login()
        first_deadline=fixture.session(kept_session["Cookie"])["valid_until"]
        time.sleep(max(0,first_deadline-time.time())+.15)
        current=fixture.session(kept_session["Cookie"])
        check(current["authenticated"] and current["valid_until"]>first_deadline,"continuous same-key refresh expired a browser session")
        fixture.workspace(kept_session)
        provider.set([retained])
        wait_status(binary,fixture.root,lambda status:status["keys"]==1)
        check(fixture.session(old_session["Cookie"])=={"authenticated":False},"removed browser signing key remained authenticated")
        fixture.workspace(old_session,401)
        check(fixture.session(kept_session["Cookie"])["authenticated"],"retained key lost browser session")
        fixture.workspace(kept_session)

        # Unavailable refresh cannot extend a lease. Let the last observation
        # expire, then restore identical key material and test old cookies.
        count=provider.set(mode="error")
        provider.wait_completed(count+1)
        before=key_status(binary,fixture.root)
        time.sleep(max(0,before["valid_until"]-time.time())+.15)
        expired=key_status(binary,fixture.root)
        check(expired["valid_until"]==before["valid_until"] and expired["generation"]==before["generation"] and not expired["active"],
              "failed refresh renewed expired trust")
        check(fixture.session(kept_session["Cookie"])=={"authenticated":False},"expired browser signing lease survived")
        fixture.workspace(kept_session,401)
        provider.set([retained])
        wait_status(binary,fixture.root,lambda status:status["active"] and status["generation"]>before["generation"])
        check(fixture.session(kept_session["Cookie"])=={"authenticated":False},"expired browser key lease revived")
        fresh=fixture.login()
        fixture.workspace(fresh)
        # A complete explicitly empty set is an authoritative key withdrawal.
        provider.set([])
        wait_status(binary,fixture.root,lambda status:status["keys"]==0)
        check(fixture.session(fresh["Cookie"])=={"authenticated":False},"empty keyset failed to withdraw browser session")
        fixture.workspace(fresh,401)
    print("Verified actual OAuth browser cookies survive continuous renewal of the same key, and are denied on withdrawal, failed-refresh expiry, re-addition and empty keyset.")


def exercise(binary,runtime,directory):
    tls_dir=directory/"tls";tls_dir.mkdir()
    tls,_=certificates(tls_dir)
    ca=tls_dir/"trusted.crt"
    old=SigningKey(directory/"old",PRIVATE_KID+"old")
    retained=SigningKey(directory/"retained",PRIVATE_KID+"retained")
    replacement=SigningKey(directory/"replacement",PRIVATE_KID+"old")
    added=SigningKey(directory/"added",PRIVATE_KID+"new")
    with Provider(tls,[old,retained]) as provider,listening(provider):
        invalid=configuration(provider,tls_dir/"unrelated.crt",10)
        config=directory/"invalid.json"
        config.write_bytes(encoded(invalid))
        failed=subprocess.run([binary,"serve",directory/"denied-service",config,"0"],capture_output=True,timeout=20)
        protected_output(failed.stdout+failed.stderr)
        check(failed.returncode!=0 and not failed.stdout.strip() and provider.requests==0,"untrusted JWKS TLS startup accepted")
        invalid=configuration(provider,ca,10)
        invalid["jwks_refresh"]["jwks_uri"]=provider.uri.replace("https:","http:")
        config.write_bytes(encoded(invalid))
        failed=subprocess.run([binary,"serve",directory/"denied-service",config,"0"],capture_output=True,timeout=20)
        check(failed.returncode!=0 and not failed.stdout.strip() and provider.requests==0,"cleartext JWKS endpoint accepted")
        managed_exercise(binary,runtime,directory/"managed",provider,ca,old,retained,replacement,added)
        browser_exercise(binary,directory/"browser",provider,ca,old,retained)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary",type=Path,required=True)
    parser.add_argument("--runtime",type=Path,default=RUNTIME)
    args=parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-jwks-rotation-") as tmp:
        exercise(args.binary.resolve(),args.runtime.resolve(),Path(tmp).resolve())
