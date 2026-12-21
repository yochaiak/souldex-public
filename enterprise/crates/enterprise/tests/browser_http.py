"""Offline browser session acceptance using an ephemeral loopback OAuth provider.

Run with python3 -IBS crates/enterprise/tests/browser_http.py --binary GATEWAY.
The acceptance pass includes a private CA, HTTPS token exchange, and a
loopback TLS proxy. Neither the OS trust store nor an external IdP is used.
For a separate browser test, add --serve-browser-fixture. That opt-in mode
prints a local workspace URL and stops on SIGTERM or after ten minutes.
It automatically consents as a synthetic member unless --choose-account is
given for independent member/reviewer flows. No passwords or external services.
With --managed-spill and --runtime, the browser fixture can also configure a
private, initially empty temporary-storage root with a 1 GiB per-job budget.
With --directory-memberships and --choose-account, both identities obtain
workspace roles exclusively from a synthetic operator directory snapshot.
"""
import argparse
import base64
from contextlib import contextmanager
import hashlib
import hmac
import http.client
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qsl, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import DEFAULT, ISSUER, b64, check, command, encoded, issuer
from pdf_fixture import make_pdf

HOST = "127.0.0.1"
CLIENT = "local-browser-fixture"
SUBJECT = "synthetic-browser-member"
REVIEWER = "synthetic-browser-reviewer"
SCOPE = dict(tenant="north", workspace="research")
DIRECTORY = "fixture-directory"
MEMBER_GROUP = "fixture-members"
REVIEWER_GROUP = "fixture-reviewers"
SESSION = "/v1/browser/session"
WORKSPACES = "/v1/session/workspaces"
PENDING = "souldex-login"
COOKIE = "souldex-browser"
CSRF = "X-Souldex-CSRF"


def fields(query):
    pairs = parse_qsl(query, strict_parsing=True, keep_blank_values=True, max_num_fields=16)
    check(len(dict(pairs)) == len(pairs), "duplicate OAuth parameter")
    return dict(pairs)


class Provider(ThreadingHTTPServer):
    """Exactly two test endpoints. Never log HTTP paths, tokens or secrets."""
    def __init__(self, origin, secret, sign, choose_account):
        super().__init__((HOST, 0), OAuth)
        self.origin = f"http://{HOST}:{self.server_port}"
        self.callback = origin + "/auth/callback"
        self.basic = "Basic " + base64.b64encode(f"{CLIENT}:{secret}".encode()).decode()
        self.sign = sign
        self.secrets = [secret.encode(), self.basic.encode()]
        self.mode = "success"
        self.choose_account = choose_account
        self.choices = {}
        self.codes = {}
        self.lock = threading.Lock()
        self.exchanges = self.attempts = self.redirects = 0
        self.failed = False

    def handle_error(self, request, client_address):
        # Suppress tracebacks from the HTTP layer that could print a URL.
        self.failed = True


class OAuth(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def reply(self, status, body=b"", location=None, html=False):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "text/html; charset=utf-8" if html else "application/json")
        self.send_header("Referrer-Policy", "same-origin" if html else "no-referrer")
        if location is not None:
            self.send_header("Location", location)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path != "/authorize":
            if url.path == "/redirect-trap":
                self.server.redirects += 1
            return self.reply(404)
        p = fields(url.query)
        check(set(p) == {"response_type", "client_id", "scope", "redirect_uri", "state",
                         "code_challenge_method", "code_challenge"}, "unrecognized authorization request")
        check(p["response_type"] == "code" and p["client_id"] == CLIENT and
              p["scope"] == "workspace" and p["redirect_uri"] == self.server.callback, "client binding")
        check(p["code_challenge_method"] == "S256" and
              re.fullmatch("[A-Za-z0-9_-]{43}", p["code_challenge"]), "expected S256 challenge")
        check(re.fullmatch("[A-Za-z0-9_-]{43}", p["state"]), "OAuth state")
        if self.server.choose_account:
            nonce = secrets.token_urlsafe(32)
            with self.server.lock:
                self.server.choices[nonce] = p
            return self.reply(200, f"""<!doctype html><html lang="en">
                <title>Local test accounts</title>
                <h1>Choose a synthetic test account</h1>
                <form method="post" action="/choose">
                  <input type="hidden" name="nonce" value="{nonce}">
                  <button name="account" value="member">Sign in as member</button>
                  <button name="account" value="reviewer">Sign in as reviewer</button>
                </form></html>""".encode(), html=True)
        self.authorize(p, SUBJECT)

    def authorize(self, p, subject):
        code = secrets.token_urlsafe(32)
        with self.server.lock:
            self.server.codes[code] = (p["code_challenge"], self.server.mode, subject)
        query = urlencode(dict(state=p["state"], code=code, iss=ISSUER))
        self.reply(303, location=self.server.callback + "?" + query)

    def do_POST(self):
        provider = self.server
        if self.path == "/choose" and provider.choose_account:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Origin") != provider.origin or not 0 < size <= 256:
                return self.reply(403)
            form = fields(self.rfile.read(size).decode("ascii"))
            with provider.lock:
                pending = provider.choices.pop(form.get("nonce"), None)
            subject = {"member": SUBJECT, "reviewer": REVIEWER}.get(form.get("account"))
            if pending is None or subject is None:
                return self.reply(403)
            return self.authorize(pending, subject)
        if self.path == "/redirect-trap":
            provider.redirects += 1
            return self.reply(403)
        if self.path != "/token":
            return self.reply(404)
        provider.attempts += 1
        check(self.headers.get_content_type() == "application/x-www-form-urlencoded", "token media type")
        check(hmac.compare_digest(self.headers.get("Authorization", ""), provider.basic), "client Basic auth")
        length = int(self.headers.get("Content-Length", "0"))
        check(0 < length <= 8192, "token request bound")
        p = fields(self.rfile.read(length).decode("ascii"))
        check(p.get("grant_type") == "authorization_code" and p["redirect_uri"] == provider.callback
              and p.get("client_id", CLIENT) == CLIENT and "client_secret" not in p, "grant binding")
        with provider.lock:
            binding = provider.codes.pop(p["code"], None)
        if binding is None:
            return self.reply(400, encoded({"error": "invalid_grant"}))
        challenge, mode, subject = binding
        verifier = p["code_verifier"]
        check(re.fullmatch(r"[a-zA-Z0-9._~-]{43,128}", verifier) and
              hmac.compare_digest(challenge, b64(hashlib.sha256(verifier.encode()).digest())), "PKCE verifier")
        provider.exchanges += 1
        provider.secrets.append(verifier.encode())
        if mode == "redirect":
            return self.reply(307, location=provider.origin + "/redirect-trap")
        overrides = {"issuer": {"iss": "https://wrong.example.invalid"},
                     "audience": {"aud": "another-resource"}}
        client = "different-client" if mode == "client" else CLIENT
        token = provider.sign(subject, client_id=client, **overrides.get(mode, {}))
        provider.secrets.append(token.encode())
        body = dict(access_token=token, token_type="Bearer", expires_in=120)
        if mode == "oversize":
            # Still valid JSON with a valid token if the size guard is missing.
            body["ignored"] = "x" * 65536
        try:
            self.reply(200, encoded(body))
        except (BrokenPipeError, ConnectionResetError):
            if mode != "oversize":
                raise


def exchange(port, method, path, status, headers=None, body=None, tls=None):
    client = (http.client.HTTPSConnection(HOST, port, timeout=20, context=tls)
              if tls else http.client.HTTPConnection(HOST, port, timeout=20))
    try:
        client.request(method, path, body=body, headers=headers or {})
        response = client.getresponse()
        check(response.status == status, f"{method} {path.split('?')[0]} expected {status}, got {response.status}")
        payload = response.read(65537)
        check(len(payload) <= 65536, "unbounded browser response")
        return response.headers, payload
    finally:
        client.close()


def cookie(headers, name, same_site, cleared=False):
    values = []
    for header in headers.get_all("Set-Cookie", []):
        parsed = SimpleCookie(header)
        if name in parsed:
            values.append(parsed[name])
    check(len(values) == 1, f"expected one {name} cookie")
    value = values[0]
    check(value["httponly"] and value["path"] == "/" and not value["domain"] and
          value["samesite"].lower() == same_site.lower(), f"unsafe {name} cookie")
    if name.startswith("__Host-"):
        check(value["secure"], "HTTPS cookie lacks Secure")
    if cleared:
        check(value["max-age"] == "0" and not value.value, f"{name} was not cleared")
    else:
        check(0 < int(value["max-age"]) <= 3600 and re.fullmatch("[a-zA-Z0-9_-]{43}", value.value),
              f"invalid {name} cookie")
    return value.OutputString(attrs=[])


class Fixture:
    def __init__(self, directory, binary, runtime, choose_account=False, managed_spill=False,
                 directory_memberships=False, reference_sources=False, reconciliations=False, document_search=False, pdf_search=False,
                 standalone_digest=None, grouped_reconciliations=False, jsonl_schema=False,
                 jsonl_schema_comparison=False):
        self.binary = binary
        self.runtime = runtime
        self.standalone_digest = standalone_digest
        self.root = directory / "service"
        self.source_directory = directory / "selected-sources" if reference_sources else None
        if self.source_directory is not None:
            self.source_directory.mkdir(mode=0o700)
        self.identity, self.sign = issuer(directory)
        with socket.socket() as listener:
            listener.bind((HOST, 0))
            self.port = listener.getsockname()[1]
        self.origin = f"http://{HOST}:{self.port}"
        self.public_port = self.port
        self.client_tls = None
        self.prefix = ""
        secret = secrets.token_hex(32)
        secret_file = directory / "secret"
        secret_file.write_text(secret)
        self.provider = Provider(self.origin, secret, self.sign, choose_account)
        self.config = directory / "browser.json"
        self.config.write_bytes(encoded(dict(
            public_origin=self.origin, issuer=ISSUER, authorization_endpoint=self.provider.origin + "/authorize",
            token_endpoint=self.provider.origin + "/token", client_id=CLIENT, client_secret_file=str(secret_file),
            scopes=["workspace"], allow_loopback_http=True)))
        self.spill_config = None
        self.planner_config = None
        self.directory_fixture = None
        if managed_spill:
            check(runtime != "-", "managed spill fixture requires the signed runtime")
            scratch = directory / "spill"
            scratch.mkdir(mode=0o700)
            check(not any(scratch.iterdir()), "managed spill fixture must start empty")
            self.spill_config = directory / "spill.json"
            self.spill_config.write_bytes(encoded(dict(root=str(scratch.resolve(strict=True)),
                                                       max_job_bytes=1024**3)))
            self.spill_config.chmod(0o600)
        self.actor = self.admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=SUBJECT, enabled=True)["actor"]
        if not directory_memberships:
            self.role(True)
        self.item = self.source("supplies", b"Item,Quantity\nCoffee,12\nTea,\nMilk,5\n", choose_account)
        if choose_account:
            if not directory_memberships:
                self.admin("role", scope=dict(SCOPE, actor=self.actor), role="auditor", enabled=True)
            ledger = self.source("ledger", b"Entry,Amount,Currency,Period\n"
                                 b"row-A,15.25,ILS,2025\nrow-B,-2.50,ILS,2025\n"
                                 b"row-C,700,USD,2025\nrow-D,90,ILS,2024\n", True)
            budget = self.source("budget", b"Entry,Amount,Currency,Period\n"
                                 b"row-A,20.00,ILS,2025\nbudget-B,10.00,ILS,2025\n"
                                 b"budget-C,100,USD,2025\nbudget-D,80,ILS,2024\n", True) if reconciliations else None
            grouped = self.source("child-entries", b"Entry,Amount,Currency,Period,Parent\n"
                                  b"child-A,15.25,ILS,2025,row-A\nchild-B,4.75,ILS,2025,row-A\n"
                                  b"child-C,-2.50,ILS,2025,orphan\nchild-D,4.50,ILS,2025,orphan\n"
                                  b"child-E,700,USD,2025,budget-C\nchild-F,90,ILS,2024,budget-D\n", True) if grouped_reconciliations else None
            notes = [self.source("knowledge-note", b"budget review\r\nbudget budget\nOther wording\n", True, "txt"),
                     self.source("knowledge-policy", "# מדיניות\nתקציב budget\nBudget\nbudget end".encode(), True, "md")] if document_search else []
            if pdf_search:
                notes.extend([self.source("pdf-note", make_pdf([["budget review", "budget budget"], [], ["תקציב"]]), True, "pdf"),
                              self.source("pdf-policy", make_pdf([["Budget uppercase", "budget follow-up"], ["תקציב", "budget end"]]), True, "pdf")])
            if jsonl_schema:
                records = (
                    '{"id":"A","a.b":null,"a":{"b":1},"tags":[{"x":1}],"active":true,"":0}\r\n'
                    '  \n'
                    '{"id":2,"a.b":"text","a":{"b":null},"active":null}\n'
                    '{"id":"C","a":false,"a/b":{"~key":"תקציב"},"tags":[],"שם":"C"}'
                ).encode("utf-8")
                notes.append(self.source("schema-jsonl-demo", records, True, "jsonl"))
            if jsonl_schema_comparison:
                changed_records = (
                    '{"id":10,"a":{"b":"changed","c":true},"tags":null,"new":true,"שם":"B"}\n'
                    '{"id":11,"a.b":4,"a":null,"new":[1],"a/b":{"~key":null}}\n'
                ).encode("utf-8")
                notes.append(self.source("schema-jsonl-revised", changed_records, True, "jsonl"))
            reviewer = self.admin("account", tenant=SCOPE["tenant"], issuer=ISSUER,
                                  subject=REVIEWER, enabled=True)["actor"]
            scope = dict(SCOPE, actor=reviewer)
            if not directory_memberships:
                for role in ("approver", "metric_reviewer"):
                    self.admin("role", scope=scope, role=role, enabled=True)
            for item in (self.item, ledger, *([budget] if budget else []), *([grouped] if grouped else []), *notes):
                self.admin("grant", scope=scope, source=item, read=True, analyze=False, export=False)
        if directory_memberships:
            self.configure_directory()

    def configure_directory(self):
        tenant = SCOPE["tenant"]
        config = dict(directory_id=DIRECTORY, issuer=ISSUER, enabled=True)
        configured = self.admin("directory_configure", tenant=tenant, config=config)
        check(configured["enabled"] and configured["generation"] == 0, "fresh directory configuration")
        for group, roles in ((MEMBER_GROUP, ("member", "auditor")),
                             (REVIEWER_GROUP, ("approver", "metric_reviewer"))):
            for role in roles:
                result = self.admin("directory_role_mapping", tenant=tenant,
                                    mapping=dict(directory_id=DIRECTORY, group_id=group,
                                                 workspace=SCOPE["workspace"], role=role, enabled=True))
                check(result["changed"] and result["role"] == role and result["enabled"], "directory role mapping")
        now = int(time.time())
        snapshot = dict(directory_id=DIRECTORY, issuer=ISSUER, generation=1,
                        observed_at=now, valid_until=now + 300, complete=True,
                        members=[dict(subject=SUBJECT, groups=[MEMBER_GROUP]),
                                 dict(subject=REVIEWER, groups=[REVIEWER_GROUP])])
        result = self.admin("directory_snapshot", tenant=tenant, snapshot=snapshot)
        status = result["directory"]
        check(status["active"] and status["generation"] == 1 and status["subjects"] == 2
              and status["memberships"] == 2 and status["valid_until"] == snapshot["valid_until"]
              and result["added"] == 2 and result["removed"] == 0 and not result["replayed"],
              "authoritative directory snapshot")
        # Only the test harness receives this disposable operator root via
        # stdout. No HTTP response or browser page contains the path or snapshot.
        self.directory_fixture = dict(service_dir=str(self.root), **SCOPE, snapshot=snapshot,
                                      policy_revision=status["policy_revision"])

    def source(self, name, data, export, suffix="csv"):
        item = dict(id=name, version=hashlib.sha256(data).hexdigest(), acl_revision=1)
        if self.source_directory is None:
            (self.root / "objects" / item["version"]).write_bytes(data)
            self.admin("source", **SCOPE, source=item, valid_until=int(time.time()) + 780)
        else:
            path = self.source_directory / (name + "." + suffix)
            path.write_bytes(data)
            imported = self.admin("import_reference", **SCOPE, source_id=name, path=str(path), acl_revision=1,
                                  valid_until=int(time.time()) + 780)
            check(imported["source"] == item and imported["storage"] == "reference" and
                  not (self.root / "objects" / item["version"]).exists(), "source was not imported in place")
        self.admin("grant", scope=dict(SCOPE, actor=self.actor), source=item,
                   read=True, analyze=True, export=export)
        return item

    def admin(self, operation, **fields):
        row = json.loads(command(self.binary, "admin", self.root, data=encoded(dict(operation=operation, **fields))))
        check(operation in ("account", "directory_configure", "directory_role_mapping", "directory_snapshot", "import_reference")
              or row == {"ok": True}, operation)
        return row

    def role(self, enabled):
        self.admin("role", scope=dict(SCOPE, actor=self.actor), role="member", enabled=enabled)

    @contextmanager
    def service(self):
        args = [self.binary, "serve-standalone" if self.standalone_digest is not None else "serve",
                self.root, self.identity, str(self.port), self.runtime]
        if self.standalone_digest is not None:
            args.append(self.standalone_digest)
        args.extend(["120", self.config])
        if self.spill_config is not None:
            args.append(self.spill_config)
        if self.planner_config is not None:
            if self.spill_config is None:
                args.append("-")
            args.append(self.planner_config)
        with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as child:
            try:
                check(select.select([child.stdout], [], [], 15)[0], "browser gateway startup timeout")
                check(child.stdout.readline(128).strip() == f"{HOST}:{self.port}".encode(), "no loopback gateway")
                yield child
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(3)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(3)

    def gateway(self, method, path, status=200, headers=None, body=None):
        reply, raw = exchange(self.public_port, method, path, status, headers, body, self.client_tls)
        wire = reply.as_bytes() + raw
        check(all(secret not in wire for secret in self.provider.secrets), "server credential leaked to browser")
        check(not self.provider.failed, "OAuth fixture contract violated")
        if status >= 400:
            error = json.loads(raw)
            check(set(error) == {"error"} and re.fullmatch("[a-z_]{1,64}", error["error"]),
                  "unsafe browser error")
            check(not reply.get_all("Set-Cookie"), "failed request issued a cookie")
        else:
            check(reply.get("Cache-Control") == "no-store", "cacheable browser response")
        return reply, raw

    def session(self, browser_cookie=None):
        headers = {"Cookie": browser_cookie} if browser_cookie else {}
        _, raw = self.gateway("GET", SESSION, headers=headers)
        return json.loads(raw)

    def begin(self, mode="success"):
        self.provider.mode = mode
        reply, _ = self.gateway("POST", "/auth/login", 303, {"Origin": self.origin})
        pending = cookie(reply, self.prefix + PENDING, "Lax")
        url = urlsplit(reply["Location"])
        check(url.scheme + "://" + url.netloc == self.provider.origin and url.path == "/authorize",
              "unexpected provider redirect")
        dest, _ = exchange(self.provider.server_port, "GET", "/authorize?" + url.query, 303, tls=self.client_tls)
        callback = urlsplit(dest["Location"])
        check(callback.scheme + "://" + callback.netloc == self.origin and callback.path == "/auth/callback",
              "unexpected callback redirect")
        return callback.path + "?" + callback.query, pending

    def login(self):
        attempts = self.provider.attempts
        callback, pending = self.begin()
        result, _ = self.gateway("GET", callback, 303, {"Cookie": pending})
        check(result["Location"] == "/workspace", "untrusted post-login navigation")
        cookie(result, self.prefix + PENDING, "Lax", True)
        session = cookie(result, self.prefix + COOKIE, "Strict")
        self.gateway("GET", callback, 403, {"Cookie": pending})
        check(self.provider.attempts == attempts+1, "successful callback exchanged twice")
        info = self.session(session)
        check(set(info) == {"authenticated", "actor", "valid_until", "csrf_token"} and
              info["authenticated"] is True and info["actor"] == self.actor and
              re.fullmatch("[A-Za-z0-9_-]{43}", info["csrf_token"]) and
              int(time.time()) < info["valid_until"] <= int(time.time()) + 120, "session metadata")
        check(session.partition("=")[2].encode() not in encoded(info), "opaque cookie exposed in JSON")
        return {"Cookie": session, "Origin": self.origin, CSRF: info["csrf_token"]}

    def workspace(self, headers, status=200):
        _, body = self.gateway("POST", WORKSPACES, status, {"Content-Type": "application/json", **headers},
                               encoded({"limit": 8}))
        return json.loads(body)

    def exercise(self):
        anonymous = {"authenticated": False}
        with self.service():
            check(self.session() == anonymous, "anonymous session")
            self.workspace({"Origin": self.origin}, 401)
            page, _ = self.gateway("GET", "/workspace")
            policy = page.get("Content-Security-Policy", "")
            check("frame-ancestors 'none'" in policy and "connect-src 'self'" in policy
                  and self.provider.origin in policy and page.get("Referrer-Policy") == "same-origin",
                  "browser isolation headers")
            self.gateway("POST", "/auth/login", 403)
            self.gateway("POST", "/auth/login", 403, {"Origin": self.provider.origin})
            self.gateway("POST", "/auth/login", 403, {"Origin": self.origin, "Sec-Fetch-Site": "cross-site"})
            self.gateway("GET", SESSION, 403, {"Host": "other.invalid"})
            self.gateway("GET", SESSION, 403, {"Origin": self.provider.origin})

            callback, pending = self.begin()
            _, unrelated = self.begin()
            query = fields(urlsplit(callback).query)
            self.gateway("GET", callback, 403)
            self.gateway("GET", callback, 403, {"Cookie": unrelated})
            for change in (dict(state=secrets.token_urlsafe(32)), dict(iss="https://other.example.invalid")):
                path = "/auth/callback?" + urlencode({**query, **change})
                self.gateway("GET", path, 403, {"Cookie": pending})
            self.gateway("GET", callback + "&state=second", 400, {"Cookie": pending})
            check(self.provider.attempts == 0, "invalid state or cookie reached the token endpoint")

            for mode in ("client", "issuer", "audience", "redirect", "oversize"):
                before = self.provider.attempts
                bad, key = self.begin(mode)
                self.gateway("GET", bad, 403, {"Cookie": key})
                self.gateway("GET", bad, 403, {"Cookie": key})
                check(self.provider.attempts == before+1 and self.provider.redirects == 0,
                      "token redirect followed or failed code replayed")
                check(self.session() == anonymous, "failed callback created a session")

            headers = self.login()
            page = self.workspace(headers)
            check(page["actor"] == self.actor and len(page["memberships"]) == 1, "wrong browser actor")
            member = page["memberships"][0]
            check(member["roles"] == ["member"] and all(member[k] == v for k, v in SCOPE.items()),
                  "wrong scoped role")
            for missing in ("Origin", CSRF):
                incomplete = {k: v for k, v in headers.items() if k != missing}
                self.workspace(incomplete, 403)
                self.gateway("POST", "/auth/logout", 403, incomplete)
            self.workspace({**headers, CSRF: secrets.token_urlsafe(32)}, 403)
            self.workspace(dict(headers, Origin=self.provider.origin), 403)
            self.workspace({**headers, "Sec-Fetch-Site": "cross-site"}, 403)
            self.workspace(dict(headers, Cookie=headers["Cookie"] + "; " + headers["Cookie"]), 400)
            # Bearer authentication remains separate from browser identity.
            valid = "Bearer " + self.sign(SUBJECT)
            forged = "Bearer " + self.sign("synthetic-peer").rsplit(".", 1)[0] + "." + valid.rsplit(".", 1)[1]
            self.workspace({"Authorization": forged}, 401)
            check(self.workspace({"Authorization": valid})["actor"] == self.actor, "explicit bearer changed")
            for authorization in (valid, forged):
                self.workspace(dict(headers, Authorization=authorization), 403)
                self.gateway("GET", SESSION, 403, {"Authorization": authorization})
            self.workspace({"Authorization": valid, CSRF: headers[CSRF]}, 403)
            self.workspace({"Authorization": valid, "Cookie": headers["Cookie"]}, 403)
            cleared, body = self.gateway("POST", "/auth/logout", headers=headers)
            check(json.loads(body) == {"ok": True}, "logout response")
            cookie(cleared, COOKIE, "Strict", True)
            cookie(cleared, PENDING, "Lax", True)
            check(self.session(headers["Cookie"]) == anonymous, "logged-out cookie still active")
            self.workspace(headers, 401)
            old = self.login()
            renewed = self.workspace(old)["memberships"]
            check(len(renewed) == 1 and all(renewed[0][k] == member[k] for k in
                  ("tenant", "workspace", "roles", "policy_revision")), "relogin roles changed")

        with self.service():
            check(self.session(old["Cookie"]) == anonymous, "session survived restart")
            self.workspace(old, 401)
            active = self.login()
            self.workspace({**active, CSRF: old[CSRF]}, 403)
            current = self.workspace(active)["memberships"][0]
            query = encoded(dict(SCOPE, expected_revision=current["policy_revision"], limit=8))
            content = {"Content-Type": "application/json", **active}
            route = "/v1/session/sources"
            _, body = self.gateway("POST", route, headers=content, body=query)
            sources = json.loads(body)["sources"]
            check([r["source"] for r in sources] == [self.item], "wrong visible data sources")
            self.role(False)
            check(self.workspace(active)["memberships"] == [], "stale session roles after revocation")
            self.gateway("POST", route, 403, content, query)
            check(self.provider.attempts == self.provider.exchanges and not self.provider.redirects,
                  "token endpoint accepted a replay or redirected")
        print("Passed confidential OAuth code exchange, S256, callback binding, token failures, "
              "browser isolation, CSRF, logout, restart and live membership revocation")

    def serve_browser(self):
        stop = threading.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: stop.set())
        with self.service() as child:
            configuration = dict(origin=self.origin, workspace_url=self.origin + "/workspace")
            if self.directory_fixture is not None:
                configuration["directory_fixture"] = self.directory_fixture
            print(json.dumps(configuration), flush=True)
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline and not stop.wait(1):
                check(child.poll() is None and not self.provider.failed, "fixture stopped unexpectedly")


@contextmanager
def listening(server):
    thread = threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True)
    thread.start()
    try:
        yield
    finally:
        server.shutdown()
        thread.join(3)


class TLSProxy(BaseHTTPRequestHandler):
    """Only forward to this test's loopback gateway, preserving the browser Host."""
    timeout = 5

    def log_message(self, *args):
        pass

    def forward(self):
        size = int(self.headers.get("Content-Length", 0))
        if not 0 <= size <= 8192 or not self.path.startswith("/") or "Transfer-Encoding" in self.headers:
            return self.send_error(400)
        headers = {k: self.headers[k] for k in
                   ("Host", "Origin", "Cookie", "Content-Type", CSRF) if k in self.headers}
        upstream = http.client.HTTPConnection(HOST, self.server.backend_port, timeout=18)
        try:
            upstream.request(self.command, self.path, self.rfile.read(size), headers)
            response = upstream.getresponse()
            limit = 512 * 1024 if self.path == "/workspace/workspace.js" else 65536
            content = response.read(limit + 1)
            check(len(content) <= limit, "proxy response bound")
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() in ("content-type", "cache-control", "set-cookie", "location", "content-security-policy", "referrer-policy", "x-content-type-options"):
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        finally:
            upstream.close()

    do_GET = do_POST = forward


def certificates(directory):
    """Generate ephemeral IP-SAN certificates with OpenSSL or LibreSSL."""
    openssl = shutil.which("openssl")
    check(openssl, "OpenSSL required")
    config = directory / "extensions.cnf"
    config.write_text("""[req]
distinguished_name=dn
[dn]
[root]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
[server]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1
authorityKeyIdentifier=keyid
""")
    for label in ("trusted", "unrelated"):
        command(openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "1",
                "-config", config, "-extensions", "root", "-subj", "/CN=Fixture-" + label,
                "-keyout", directory / (label + ".key"), "-out", directory / (label + ".crt"))
    ca = directory / "trusted.crt"
    key, cert, csr = (directory / ("server." + suffix) for suffix in ("key", "crt", "csr"))
    command(openssl, "req", "-new", "-newkey", "rsa:2048", "-nodes", "-config", config,
            "-subj", "/CN=Loopback", "-keyout", key, "-out", csr)
    command(openssl, "x509", "-req", "-in", csr, "-CA", ca, "-CAkey", directory / "trusted.key",
            "-set_serial", "2", "-sha256", "-days", "1", "-extfile", config,
            "-extensions", "server", "-out", cert)
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key)
    client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client.load_verify_locations(cafile=str(ca))
    return server, client


def exercise_https(directory, binary):
    server, client = certificates(directory)
    fixture = Fixture(directory, binary, "-")
    with fixture.provider as provider, ThreadingHTTPServer((HOST, 0), TLSProxy) as proxy:
        proxy.backend_port = fixture.port
        for listener in (proxy, provider):
            listener.socket = server.wrap_socket(listener.socket, server_side=True)
        fixture.public_port = proxy.server_port
        fixture.origin = f"https://{HOST}:{proxy.server_port}"
        fixture.client_tls = client
        fixture.prefix = "__Host-"
        provider.origin = f"https://{HOST}:{provider.server_port}"
        provider.callback = fixture.origin + "/auth/callback"
        config = json.loads(fixture.config.read_bytes())
        config.update(public_origin=fixture.origin, allow_loopback_http=False,
                      authorization_endpoint=provider.origin + "/authorize", token_endpoint=provider.origin + "/token")
        with listening(provider), listening(proxy):
            # The browser still trusts the front end while the gateway trusts
            # an unrelated CA. The provider must see no token POST or secret.
            fixture.config.write_bytes(encoded(dict(config, ca_certificate_file=str(directory / "unrelated.crt"))))
            with fixture.service():
                callback, pending = fixture.begin()
                fixture.gateway("GET", callback, 503, {"Cookie": pending})
                check(provider.attempts == 0 and fixture.session() == {"authenticated": False},
                      "gateway trusted an unrelated certificate authority")
            fixture.config.write_bytes(encoded(dict(config, ca_certificate_file=str(directory / "trusted.crt"))))
            with fixture.service():
                fixture.gateway("GET", SESSION, 403, {"Host": f"{HOST}:{fixture.port}"})
                headers = fixture.login()
                page = fixture.workspace(headers)
                check(page["actor"] == fixture.actor and page["memberships"][0]["roles"] == ["member"]
                      and provider.attempts == provider.exchanges == 1, "HTTPS role or exchange")
                cleared, _ = fixture.gateway("POST", "/auth/logout", headers=headers)
                cookie(cleared, fixture.prefix + COOKIE, "Strict", True)
                cookie(cleared, fixture.prefix + PENDING, "Lax", True)
                fixture.workspace(headers, 401)
    print("Passed HTTPS provider and proxy, trusted and unrelated CA checks, exact Host and Secure __Host cookies")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=DEFAULT)
    parser.add_argument("--runtime", type=Path, help="optional signed DataRuntime; default integrity-only mode")
    parser.add_argument("--standalone-digest", help="independently approved standalone manifest SHA-256")
    parser.add_argument("--serve-browser-fixture", action="store_true")
    parser.add_argument("--choose-account", action="store_true", help="offer a member and independent reviewer")
    parser.add_argument("--managed-spill", action="store_true", help="configure private 1 GiB temporary storage for browser fixture mode")
    parser.add_argument("--directory-memberships", action="store_true",
                        help="derive both fixture identities' roles from a private, complete directory snapshot")
    parser.add_argument("--reference-sources", action="store_true", help="use actual operator-imported read-in-place sources")
    parser.add_argument("--reconciliations", action="store_true", help="provision a second comparable financial source")
    parser.add_argument("--grouped-reconciliations", action="store_true", help="provision an explicit many-to-one child ledger")
    parser.add_argument("--document-search", action="store_true", help="provision authorized UTF-8 text and Markdown documents")
    parser.add_argument("--pdf-search", action="store_true", help="provision authorized PDFs with English/Hebrew text layers and empty pages")
    parser.add_argument("--jsonl-schema", action="store_true", help="provision a complete authorized nested JSON Lines source")
    parser.add_argument("--jsonl-schema-comparison", action="store_true", help="provision a second complete structured source")
    args = parser.parse_args()
    if args.standalone_digest is not None and (args.runtime is None or not args.serve_browser_fixture):
        parser.error("--standalone-digest requires --runtime and --serve-browser-fixture")
    if args.choose_account and not args.serve_browser_fixture:
        parser.error("--choose-account requires --serve-browser-fixture")
    if args.managed_spill and (not args.serve_browser_fixture or args.runtime is None):
        parser.error("--managed-spill requires --serve-browser-fixture and --runtime")
    if args.directory_memberships and (not args.serve_browser_fixture or not args.choose_account):
        parser.error("--directory-memberships requires --serve-browser-fixture and --choose-account")
    if args.reference_sources and not args.serve_browser_fixture:
        parser.error("--reference-sources requires --serve-browser-fixture")
    if args.reconciliations and (not args.serve_browser_fixture or not args.choose_account):
        parser.error("--reconciliations requires --serve-browser-fixture and --choose-account")
    if args.grouped_reconciliations and not args.reconciliations:
        parser.error("--grouped-reconciliations requires --reconciliations")
    if args.document_search and (not args.serve_browser_fixture or not args.choose_account):
        parser.error("--document-search requires --serve-browser-fixture and --choose-account")
    if args.jsonl_schema and (not args.serve_browser_fixture or not args.choose_account):
        parser.error("--jsonl-schema requires --serve-browser-fixture and --choose-account")
    if args.jsonl_schema_comparison and not args.jsonl_schema:
        parser.error("--jsonl-schema-comparison requires --jsonl-schema")
    if args.pdf_search and (not args.serve_browser_fixture or not args.choose_account or args.runtime is None):
        parser.error("--pdf-search requires --serve-browser-fixture, --choose-account and --runtime")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="souldex-browser-") as tmp:
        fixture = Fixture(Path(tmp).resolve(strict=True), args.binary.resolve(strict=True),
                          args.runtime.resolve(strict=True) if args.runtime else "-", args.choose_account,
                          args.managed_spill, args.directory_memberships, args.reference_sources, args.reconciliations, args.document_search, args.pdf_search,
                          args.standalone_digest, args.grouped_reconciliations, args.jsonl_schema, args.jsonl_schema_comparison)
        with fixture.provider, listening(fixture.provider):
            if args.serve_browser_fixture:
                fixture.serve_browser()
            else:
                fixture.exercise()
        if not args.serve_browser_fixture:
            tls = Path(tmp).resolve(strict=True) / "tls"
            tls.mkdir()
            exercise_https(tls, fixture.binary)
