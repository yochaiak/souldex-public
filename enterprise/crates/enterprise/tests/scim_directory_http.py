"""Actual private TLS SCIM synchronization and live authorization acceptance."""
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
from urllib.parse import parse_qs, quote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from browser_http import certificates, listening
from gateway_http import ISSUER, WORKSPACE, check, encoded, issuer, request, server

TENANT = "scim-connector-tenant"
DIRECTORY = "approved-scim"
STAFF = "private-scim-group-staff"
REVIEW = "private-scim-group-review"
EMPTY = "private-scim-group-empty"
ALICE = "private-scim-subject-alice"
BOB = "private-scim-subject-bob"
INACTIVE = "private-scim-subject-inactive"
UNKNOWN = "private-scim-subject-unknown"
NO_GROUP = "private-scim-subject-no-group"
RESOURCE_ALICE = "private-scim-resource-alice"
DISPLAY = "private-scim-display-misleading"
SECRET = "synthetic-scim-bearer-private-fixture"
LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse"
USER = "urn:ietf:params:scim:schemas:core:2.0:User"
GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group"
MARKERS = (b"private-scim-", SECRET.encode(), ISSUER.encode(), b"Bearer ")


def hidden(raw):
    check(all(marker not in raw for marker in MARKERS), "private SCIM values exposed")


class Provider(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, tls):
        super().__init__(("127.0.0.1", 0), Handler)
        self.socket = tls.wrap_socket(self.socket, server_side=True)
        self.base = f"https://127.0.0.1:{self.server_port}/scim/v2"
        self.lock = threading.Lock()
        self.entered = threading.Event()
        self.release = threading.Event()
        self.reset("normal")

    def reset(self, mode):
        with self.lock:
            self.mode = mode
            self.observation = 0
            self.calls = []
        self.entered.clear()
        self.release.clear()

    def resources(self, kind, observation, mode):
        if mode == "empty":
            return []
        rows = [
            (RESOURCE_ALICE, ALICE, True, [STAFF, REVIEW]),
            ("private-scim-resource-bob", BOB, True, [STAFF]),
            ("private-scim-resource-inactive", INACTIVE, False, [STAFF]),
            ("private-scim-resource-unknown", UNKNOWN, True, [REVIEW]),
            ("private-scim-resource-no-group", NO_GROUP, True, []),
        ]
        if mode in ("revoked", "revoked-gate") or (mode == "changed" and observation == 2):
            rows[0] = (RESOURCE_ALICE, ALICE, False, [STAFF, REVIEW])
        if mode == "duplicate-subject":
            rows[1] = (rows[1][0], ALICE, True, [STAFF])
        if kind == "Users":
            result = [
                dict(schemas=[USER], id=uid, externalId=subject, active=active, userName=DISPLAY,
                     groups=[{"value": gid, "type": "direct", "$ref": f"Groups/{quote(gid)}"} for gid in groups])
                for uid, subject, active, groups in rows
            ]
            if mode == "missing-active":
                del result[1]["active"]
            if mode == "missing-external-id":
                del result[1]["externalId"]
            if mode == "missing-user-groups":
                del result[-1]["groups"]
            if mode == "indirect":
                result[0]["groups"][0]["type"] = "indirect"
            if mode == "wrong-reference":
                result[0]["groups"][0]["$ref"] = self.base + "/Users/" + RESOURCE_ALICE
        else:
            result = [
                dict(schemas=[GROUP], id=gid, displayName=DISPLAY,
                     members=[{"value": uid, "type": "User", "$ref": self.base + f"/Users/{quote(uid)}"}
                              for uid, _, _, groups in rows if gid in groups])
                for gid in [STAFF, REVIEW, EMPTY]
            ]
            if mode == "missing-group-members":
                del result[-1]["members"]
            if mode == "one-sided":
                result[0]["members"].pop()
            if mode == "duplicate-membership":
                result[0]["members"].append(deepcopy(result[0]["members"][0]))
            if mode == "unknown-member":
                result[0]["members"].append({"value": "private-scim-resource-unlisted", "type": "User"})
            if mode == "nested":
                result[0]["members"].append({"value": REVIEW, "type": "Group"})
        # Every page in the second observation uses the same reversed order;
        # resource/page order is irrelevant to the canonical membership graph.
        if mode == "reordered" and observation == 2:
            result.reverse()
            for row in result:
                row.get("groups", row.get("members", [])).reverse()
        return result


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15

    def log_message(self, *args):
        pass

    def reply(self, status, body=None, location=None):
        raw = encoded(body or {})
        self.send_response(status)
        self.send_header("Content-Type", "application/scim+json")
        self.send_header("Content-Length", str(len(raw)))
        if location:
            self.send_header("Location", location)
        self.end_headers()
        try:
            self.wfile.write(raw)
        except OSError:
            pass

    def do_GET(self):
        provider = self.server
        url = urlsplit(self.path)
        kind = url.path.rsplit("/", 1)[-1]
        query = parse_qs(url.query)
        # The fixture only accepts scoped, read-only requests for the exact
        # connector resource attributes. It never logs the credential.
        if self.headers.get("Authorization") != "Bearer " + SECRET:
            return self.reply(401)
        if (self.headers.get("Accept") != "application/scim+json"
                or url.path not in ("/scim/v2/Users", "/scim/v2/Groups")
                or set(query) != {"startIndex", "count", "attributes"}
                or any(len(v) != 1 for v in query.values())):
            with provider.lock:
                provider.calls.append(("unexpected", 0, 0))
            return self.reply(400)
        start, count = int(query["startIndex"][0]), int(query["count"][0])
        valid_attributes = {"schemas,id,active,groups", "schemas,id,externalId,active,groups"} if kind == "Users" else {"schemas,id,members"}
        if start < 1 or count != 2 or query["attributes"][0] not in valid_attributes:
            return self.reply(400)
        with provider.lock:
            if kind == "Users" and start == 1:
                provider.observation += 1
            observation, mode = provider.observation, provider.mode
            provider.calls.append((kind, start, observation))
        if mode == "redirect":
            return self.reply(302, location=provider.base + "/unapproved")
        if mode == "http-error" and kind == "Groups":
            return self.reply(503)
        data = provider.resources(kind, observation, mode)
        page = deepcopy(data[start-1:start-1+count])
        answer = dict(schemas=[LIST], totalResults=len(data), startIndex=start, itemsPerPage=len(page), Resources=page)
        if mode == "empty":
            # RFC 7644 permits omitting Resources for totalResults=0.
            answer = dict(schemas=[LIST], totalResults=0)
        if mode == "partial" and kind == "Groups" and start == 3:
            answer.update(Resources=[], itemsPerPage=0)
        if mode == "changed-total" and kind == "Users" and start == 3:
            answer["totalResults"] += 1
        if mode == "wrong-index" and kind == "Users" and start == 3:
            answer["startIndex"] = 2
        if mode == "duplicate-id" and kind == "Users" and start == 3:
            answer["Resources"][0] = deepcopy(data[0])
        if mode == "schema-error":
            answer["schemas"] = ["unverified-list"]
        if mode in ("gate", "revoked-gate") and observation == 2 and kind == "Groups" and start == 3:
            provider.entered.set()
            if not provider.release.wait(10):
                return self.reply(503)
        return self.reply(200, answer)

    def do_POST(self):
        with self.server.lock:
            self.server.calls.append(("write", 0, 0))
        return self.reply(405)


def exercise(binary, directory, previous_binary=None):
    identity, sign = issuer(directory)
    service = directory / "service"
    tls_dir = directory / "tls"
    tls_dir.mkdir()
    tls, _ = certificates(tls_dir)
    bearer = directory / "connector.token"
    bearer.write_text(SECRET + "\n")
    bearer.chmod(0o600)

    def admin(operation, use_binary=None, **fields):
        process = subprocess.run([use_binary or binary, "admin", service], input=encoded(dict(operation=operation, **fields)),
                                 capture_output=True, timeout=20)
        hidden(process.stdout + process.stderr)
        check(process.returncode == 0, f"administrative {operation} failed")
        return json.loads(process.stdout)

    def account(tenant, subject, enabled=True):
        opaque = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=enabled)["actor"]
        return dict(tenant=tenant, workspace=WORKSPACE, actor=opaque)

    admin("directory_configure", tenant=TENANT, config=dict(directory_id=DIRECTORY, issuer=ISSUER, enabled=True))
    for group, role in ((STAFF, "member"), (REVIEW, "metric_reviewer")):
        admin("directory_role_mapping", tenant=TENANT, mapping=dict(directory_id=DIRECTORY, group_id=group,
              workspace=WORKSPACE, role=role, enabled=True))
    alice, bob, inactive, wrong_id, display, no_group = [account(TENANT, subject) for subject in
                                                        (ALICE, BOB, INACTIVE, RESOURCE_ALICE, DISPLAY, NO_GROUP)]
    manual = account(TENANT, "synthetic-manual-user")
    admin("role", scope=manual, role="member", enabled=True)
    chunk = bytes(1024**2)
    digest = hashlib.sha256()
    # A sparse data source keeps the actual streaming integrity job alive
    # long enough for the connector's final, fenced observation to commit.
    for _ in range(1024):
        digest.update(chunk)
    large = dict(id="approved-large-source", version=digest.hexdigest(), acl_revision=1)
    with (service / "objects" / large["version"]).open("wb") as stream:
        stream.truncate(1024 * len(chunk))
    small_data = b"sample authorized source\n"
    small = dict(id="approved-small-source", version=hashlib.sha256(small_data).hexdigest(), acl_revision=1)
    (service / "objects" / small["version"]).write_bytes(small_data)
    for source in (small, large):
        admin("source", tenant=TENANT, workspace=WORKSPACE, source=source, valid_until=int(time.time()) + 600)
        for scope in (alice, bob, inactive, wrong_id, display, no_group, manual):
            admin("grant", scope=scope, source=source, read=True, analyze=True, export=False)
    alternative = "scim-id-mode-tenant"
    admin("directory_configure", tenant=alternative, config=dict(directory_id=DIRECTORY, issuer=ISSUER, enabled=True))
    admin("directory_role_mapping", tenant=alternative, mapping=dict(directory_id=DIRECTORY, group_id=STAFF,
          workspace=WORKSPACE, role="member", enabled=True))
    account(alternative, RESOURCE_ALICE)
    previous_snapshot = admin("directory_snapshot", use_binary=previous_binary, tenant=alternative, snapshot=dict(
        directory_id=DIRECTORY, issuer=ISSUER, generation=7, observed_at=int(time.time()),
        valid_until=int(time.time()) + 300, complete=True,
        members=[dict(subject=RESOURCE_ALICE, groups=[STAFF])]))["directory"]

    def directory_status(tenant=TENANT):
        return admin("directory_status", tenant=tenant, directory_id=DIRECTORY)

    def memberships(port, subject, tenant=TENANT, token=None):
        token = token or sign(subject)
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        try:
            connection.request("POST", "/v1/session/workspaces", encoded({"limit": 10}),
                               {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            response = connection.getresponse()
            raw = response.read(128*1024 + 1)
            hidden(raw)
            check(response.status == 200 and len(raw) <= 128*1024, "workspace discovery failed")
            return next((member for member in json.loads(raw)["memberships"] if member["tenant"] == tenant), None)
        finally:
            connection.close()

    with Provider(tls) as provider, listening(provider):
        base = dict(tenant=TENANT, directory_id=DIRECTORY, issuer=ISSUER, base_url=provider.base,
                    ca_certificate_file=str(tls_dir / "trusted.crt"), bearer_token_file=str(bearer),
                    subject_attribute="external_id", page_size=2, freshness_seconds=300)

        def sync_process(config, reject=False):
            with tempfile.NamedTemporaryFile(dir=directory, mode="wb", suffix=".json") as file:
                file.write(encoded(config)); file.flush()
                process = subprocess.run([binary, "sync-scim", service, file.name], capture_output=True, timeout=40)
            hidden(process.stdout + process.stderr)
            if reject:
                check(process.returncode != 0 and not process.stdout.strip(), "incomplete SCIM observation was published")
                check(len(process.stderr) < 1024, "unsafe connector diagnostic")
                return None
            check(process.returncode == 0, f"SCIM synchronization failed: {process.stderr[:120]!r}")
            return json.loads(process.stdout)

        def sync(mode="normal", reject=False, **changes):
            provider.reset(mode)
            return sync_process(dict(base, **changes), reject)

        initial = directory_status()
        check(initial["generation"] == 0, "fresh connector directory")
        # A valid signed private CA and protected bearer are mandatory.
        sync(reject=True, ca_certificate_file=str(tls_dir / "unrelated.crt"))
        check(not provider.calls, "untrusted TLS delivered HTTP")
        sync(reject=True, base_url=provider.base.replace("https:", "http:"))
        check(not provider.calls, "cleartext connector request")
        link = directory / "token-link"
        link.symlink_to(bearer)
        sync(reject=True, bearer_token_file=str(link))
        check(not provider.calls, "symlink credential accepted")
        bearer.chmod(0o644)
        sync(reject=True)
        check(not provider.calls, "world-readable credential accepted")
        bearer.chmod(0o600)
        bearer.write_text("incorrect-synthetic-token\n")
        sync(reject=True)
        check(not provider.calls, "invalid bearer reached protected resources")
        bearer.write_text(SECRET + "\n")
        sync(reject=True, issuer="https://different-issuer.example.invalid")
        check(not provider.calls and directory_status() == initial, "unbound issuer contacted provider")
        sync("redirect", reject=True)
        check(provider.calls == [("Users", 1, 1)], "connector followed redirect or retried")

        with server(binary, service, identity) as port:
            check(memberships(port, ALICE) is None, "fresh directory grants role")
            first = sync("reordered")
            first_status = first["directory"]
            check(first["verified_observations"] == 2 and first["observed_users"] == 5 and first["inactive_users"] == 1 and
                  first["observed_groups"] == 3 and first["observed_direct_memberships"] == 5 and
                  first_status["generation"] == 1 and first_status["subjects"] == 4 and first_status["memberships"] == 4 and
                  first["added"] == 4 and first["removed"] == 0 and first_status["active"],
                  "complete two-view synchronized membership")
            expected_calls = [(kind, index, observation) for observation in (1, 2)
                              for kind, indexes in (("Users", (1, 3, 5)), ("Groups", (1, 3))) for index in indexes]
            check(provider.calls == expected_calls, "complete independent paginated observation")
            check(memberships(port, ALICE)["roles"] == ["member", "metric_reviewer"] and memberships(port, BOB)["roles"] == ["member"],
                  "exact OIDC subject membership and role mapping")
            for subject in (INACTIVE, UNKNOWN, RESOURCE_ALICE, DISPLAY, NO_GROUP):
                check(memberships(port, subject) is None, "inactive, unprovisioned or nonmatching subject gained access")
            check(memberships(port, "synthetic-manual-user")["roles"] == ["member"], "manual grant unaffected")
            lookup = dict(tenant=TENANT, workspace=WORKSPACE, source=small, job_id="pre-sync-integrity")
            verified = request(port, "verify-source", dict(lookup, idempotency_key=lookup["job_id"]), sign(ALICE))
            check(verified["state"] == "completed" and verified["verified_sha256"] == small["version"], "actual synced worker access")
            # All failed observations leave previous authority and its exact
            # original deadline untouched, including contradictory edges.
            for mode in ("partial", "changed-total", "wrong-index", "duplicate-id", "duplicate-subject",
                         "missing-active", "missing-external-id", "missing-user-groups", "missing-group-members",
                         "one-sided", "duplicate-membership", "unknown-member", "nested", "indirect", "wrong-reference",
                         "schema-error", "http-error", "changed"):
                sync(mode, reject=True)
                check(directory_status() == first_status, f"{mode} changed durable directory state")
                check(memberships(port, ALICE)["roles"] == ["member", "metric_reviewer"], "failed observation revoked or extended previous grant")

            # Two connector invocations or another operator mutation cannot
            # race a stale observation into the policy ledger.
            provider.reset("gate")
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(sync_process, base, True)
                check(provider.entered.wait(10), "connector did not reach final page")
                admin("directory_role_mapping", tenant=TENANT, mapping=dict(directory_id=DIRECTORY, group_id=EMPTY,
                      workspace=WORKSPACE, role="auditor", enabled=True))
                after_change = directory_status()
                provider.release.set()
                pending.result(timeout=15)
            check(after_change["generation"] == first_status["generation"] and directory_status() == after_change and
                  after_change["policy_revision"] > first_status["policy_revision"], "concurrent policy CAS fencing")
            refreshed = sync()
            check(refreshed["directory"]["generation"] == 2 and refreshed["added"] == refreshed["removed"] == 0 and
                  refreshed["directory"]["policy_revision"] > after_change["policy_revision"], "fresh renewal only after full observation")

            # Pause a changed observation at its final page, start the actual
            # native streaming job, then atomically remove Alice's membership.
            provider.reset("revoked-gate")
            lookup = dict(tenant=TENANT, workspace=WORKSPACE, source=large, job_id="live-scim-revocation")
            token = sign(ALICE)
            with ThreadPoolExecutor(max_workers=2) as pool:
                replacing = pool.submit(sync_process, base)
                check(provider.entered.wait(10), "revocation observation gate missing")
                job = pool.submit(request, port, "verify-source", dict(lookup, idempotency_key=lookup["job_id"]), token, (403, 409))
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    live = request(port, "status", lookup, token, (200, 403))
                    if live.get("state") == "running":
                        break
                    time.sleep(.005)
                check(live.get("state") == "running" and not job.done() and live["verified_sha256"] is None,
                      "did not observe active native worker")
                provider.release.set()
                removed = replacing.result(timeout=15)
                job.result(timeout=10)
            status = removed["directory"]
            check(status["generation"] == 3 and removed["removed"] == 2 and removed["inactive_users"] == 2 and
                  status["subjects"] == 3 and status["memberships"] == 2, "inactive member revoked from complete snapshot")
            check(memberships(port, ALICE, token=token) is None and memberships(port, BOB)["roles"] == ["member"],
                  "live connector revocation and unaffected peer")
            request(port, "status", lookup, token, 403, "authorization_denied")
            audit = admin("audit", scope=alice, after=0, limit=1000)["events"]
            check(not any(event["resource"] == lookup["job_id"] and event["kind"] == "completed" for event in audit),
                  "revoked leased job published evidence")

            # The distinct id-mapping mode must bind the resource id exactly,
            # independently of externalId and userName.
            check(directory_status(alternative) == previous_snapshot and memberships(port, RESOURCE_ALICE, alternative)["roles"] == ["member"],
                  "previous authoritative directory receipt survived")
            id_result = sync(tenant=alternative, subject_attribute="id")
            check(id_result["directory"]["tenant"] == alternative and id_result["directory"]["generation"] == 8 and
                  memberships(port, RESOURCE_ALICE, alternative)["roles"] == ["member"] and
                  memberships(port, ALICE, alternative) is None, "explicit SCIM-id OIDC subject mapping")

            short = sync(freshness_seconds=3)
            check(short["directory"]["generation"] == 4 and memberships(port, ALICE)["roles"] == ["member", "metric_reviewer"],
                  "new complete observation restores active membership")
            time.sleep(max(0, short["directory"]["valid_until"] - time.time()) + .05)
            check(not directory_status()["active"] and memberships(port, ALICE) is None and memberships(port, BOB) is None,
                  "connector lease expires without external provider")
            check(memberships(port, "synthetic-manual-user")["roles"] == ["member"], "connector expiry removed independent role")

            empty = sync("empty")
            check(empty["directory"]["generation"] == 5 and empty["directory"]["subjects"] == empty["directory"]["memberships"] == 0 and
                  empty["removed"] == 4 and empty["directory"]["active"] and memberships(port, ALICE) is None,
                  "verified empty authoritative directory")
        current = directory_status()
        with server(binary, service, identity) as port:
            check(directory_status() == current and memberships(port, ALICE) is None, "authoritative connector state survived restart")
        for path in service.glob("enterprise.sqlite*"):
            hidden(path.read_bytes())
        check(not any(call[0] in ("unexpected", "write") for call in provider.calls), "connector made unauthorized resource requests")
    print("Passed actual SCIM private TLS synchronization: exact subject mapping, full reciprocal pagination, double observation, incomplete/changed graph rejection, protected credentials, atomic CAS, live worker revocation and expiry/restart.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--previous-binary", type=Path, help="create a legacy manual directory snapshot before synchronizing it")
    args = parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-scim-") as tmp:
        exercise(args.binary.resolve(), Path(tmp).resolve(), args.previous_binary.resolve() if args.previous_binary else None)
