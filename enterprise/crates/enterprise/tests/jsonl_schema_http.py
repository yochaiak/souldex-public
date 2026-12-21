"""Native complete JSON Lines schema evidence through the authorized gateway."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import ISSUER, WORKSPACE, check, command, encoded, issuer, server
from quality_http import Observe, serve

SCOPE = dict(tenant="jsonl-knowledge", workspace=WORKSPACE)
PRIVATE = "private-jsonl-value-forbidden-in-schema"
TYPES = ("null", "boolean", "number", "string", "array", "object")


def expected_report(data):
    """Independent Python oracle on valid fixture input, no native field data."""
    coverage = {}
    lines = data.split(b"\n")
    if lines[-1] == b"":
        lines.pop()
    rows, blanks = 0, 0

    def visit(obj, prefix=()):
        for key, value in obj.items():
            path = prefix + (key,)
            counts = coverage.setdefault(path, dict.fromkeys(TYPES, 0))
            if value is None:
                kind = "null"
            elif isinstance(value, bool):
                kind = "boolean"
            elif isinstance(value, (int, float)):
                kind = "number"
            elif isinstance(value, str):
                kind = "string"
            elif isinstance(value, list):
                kind = "array"
            else:
                kind = "object"
            counts[kind] += 1
            if kind == "object":
                visit(value, path)

    for line in lines:
        if not line.strip(b" \t\r"):
            blanks += 1
        else:
            value = json.loads(line.decode("utf-8"))
            check(isinstance(value, dict), "fixture expected a JSON object")
            rows += 1
            visit(value)
    fields = []
    for path, counts in sorted(coverage.items(), key=lambda pair: tuple(key.encode("utf-8") for key in pair[0])):
        present = sum(counts.values())
        fields.append(dict(path=list(path), present=present, missing=rows-present, types=counts))
    return dict(version=hashlib.sha256(data).hexdigest(), bytes=len(data), physical_lines=len(lines),
                rows=rows, blank_lines=blanks, complete=True, fields=fields)


def exercise(binary, directory, runtime, standalone_digest=None, previous=None):
    home = directory / "service"
    config, sign = issuer(directory)
    ban = [PRIVATE.encode(), str(home).encode()]

    def admin(operation, **fields):
        raw = command(binary, "admin", home, data=encoded(dict(operation=operation, **fields)))
        check(all(marker not in raw for marker in ban), "sensitive admin output")
        return json.loads(raw)

    def account(subject, role):
        actor = admin("account", tenant=SCOPE["tenant"], issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(SCOPE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        token = sign(subject)
        ban.append(token.encode())
        return scope, token

    owner, owner_token = account("jsonl-owner", "member")
    peer, peer_token = account("jsonl-peer", "member")
    reader, reader_token = account("jsonl-reader", "member")
    reviewer, reviewer_token = account("jsonl-reviewer", "metric_reviewer")

    def source(identifier, body):
        version = hashlib.sha256(body).hexdigest()
        path = home / "objects" / version
        if not path.exists():
            path.write_bytes(body)
        path.chmod(0o400)
        ref = dict(id=identifier, version=version, acl_revision=1)
        admin("source", **SCOPE, source=ref, valid_until=int(time.time()) + 600)
        for scope in (owner, peer, reader, reviewer):
            admin("grant", scope=scope, source=ref, read=True, analyze=scope in (owner, peer), export=False)
        return ref

    def line(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    # Distinct literal keys "a.b" vs nested ["a","b"], empty and escaped
    # keys, object/null/missing and all scalar types. Array elements do not
    # become schema paths, even though nested object keys are checked.
    rows = [
        {"a.b": "literal", "a": {"b": 5, "": None, "slash/~": PRIVATE}, "m": True,
         "empty": {}, "arr": [{"hidden-array-key": PRIVATE}, None, 2, [False]], "עברית": "ערך"},
        {"a": None, "m": 3.14, "arr": "not-array", "עברית": False, "": PRIVATE, "empty": {}},
        {"a": {"b": False, "slash/~": {}, "nested": {"🙂": None}}, "m": None, "a.b": [1, 2],
         "arr": [], "string-key": PRIVATE, "control\nkey": 3, "עברית": {"child": 8}},
    ]
    mixed_data = b" \t\r\n" + line(rows[0]) + b"\r\n" + line(rows[1]) + b"\n\n" + line(rows[2])
    mixed = source("mixed-jsonl", mixed_data)
    empty_data = b""
    empty = source("empty-jsonl", empty_data)
    blanks_data = b" \t\n\n\t  \r\n "
    blanks = source("blank-jsonl", blanks_data)
    empty_rows_data = b"{}\r\n\t{}\n{}"
    empty_rows = source("empty-object-rows", empty_rows_data)
    boundary_data = b'{"pad":"' + b'x' * (65536 - len(b'{"pad":""}')) + b'"}\r\n'
    boundary = source("bounded-line", boundary_data)

    # Hard limits are explicit: none can silently produce partial evidence.
    wide_fields = line({f"k{i}": i for i in range(257)})
    too_many_path_bytes = {("field-%03d-" % i) + "x" * 110: 1 for i in range(90)}
    for depth in range(7):
        too_many_path_bytes = {str(depth) + "k" * 127: too_many_path_bytes}
    aggregate_overflow = line(too_many_path_bytes)
    check(len(aggregate_overflow) <= 65536, "aggregate limit fixture must fit line limit")
    nested_too_deep = {}
    for i in range(8):
        nested_too_deep = {f"d{i}": nested_too_deep}
    bad_cases = {
        "duplicate-root": b'{"x":1,"x":2}\n',
        "duplicate-nested": b'{"root":{"y":1,"y":2}}\n',
        "duplicate-array": b'{"items":[{"x":null},[{"y":1,"y":2}]]}\n',
        "duplicate-escaped": b'{"x":1,"\\u0078":2}\n',
        "malformed": b'{"good":1}\n{"bad":}\n',
        "second-object": b'{"a":1} {"b":2}\n',
        "array-root": b'[{"a":1}]\n',
        "scalar-root": b'null\n',
        "invalid-utf8": b'{"key":"\xff"}\n',
        "number-overflow": b'{"key":1e999}\n',
        "line-limit": b'{"pad":"' + b'x' * (65537 - len(b'{"pad":""}')) + b'"}\n',
        "path-count": wide_fields,
        "path-bytes": aggregate_overflow,
        "key-limit": line({"é" * 65: 1}),
        "nesting-limit": line(nested_too_deep),
        "array-nesting-limit": b'{"array":' + b'[' * 8 + b'null' + b']' * 8 + b'}',
    }
    bad_refs = {name: source(name, body) for name, body in bad_cases.items()}
    tamper_before = source("tamper-before", b'{"tampered":1}\n')
    cancel_source = source("cancel-stream", b'{}\n' * 3_000_000)
    revoked_data = b'{"other":1}\n{"other":2}\n'
    revoked = source("source-revoke", revoked_data)
    csv_ref = source("previous-csv", b"Name,Amount\nAlice,12.5\nBob,8.75\n")
    fixtures = [(mixed, mixed_data), (empty, empty_data), (blanks, blanks_data),
                (empty_rows, empty_rows_data), (boundary, boundary_data), (revoked, revoked_data)]

    def post(port, route, body, token=owner_token, status=200, error=None):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
        try:
            client.request("POST", "/v1/" + route, encoded(body),
                           {"Content-Type": "application/json", "Authorization": "Bearer " + token})
            reply = client.getresponse()
            raw = reply.read(512 * 1024 + 1)
            accepted = status if isinstance(status, tuple) else (status,)
            check(reply.status in accepted and len(raw) <= 512 * 1024 and
                  all(marker not in raw for marker in ban),
                  f"{route} expected {status}, received {reply.status}: {raw[:100]!r}")
            payload = json.loads(raw)
            if reply.status != 200:
                check(set(payload) == {"error"}, "unsafe non-success response")
                if error:
                    check(payload["error"] == error, f"{route} unexpected error {payload}")
            return payload
        finally:
            client.close()

    def lookup(ref, job):
        return dict(SCOPE, source=ref, job_id=job)

    def submit(port, query, *, key=None, **kwargs):
        return post(port, "jobs/schema-jsonl", dict(query, idempotency_key=key or query["job_id"]), **kwargs)

    def status(port, query, **kwargs):
        return post(port, "jobs/schema-jsonl/status", query, **kwargs)

    def audit():
        return admin("audit", scope=owner, after=0, limit=1000)["events"]

    def claims():
        return [event["resource"] for event in audit() if event["kind"] == "claimed"]

    def assert_view(view, source_bytes):
        expected = expected_report(source_bytes)
        check(view["kind"] == "jsonl_schema_job" and view["state"] == "completed" and
              view["result"] == expected and view["retryable"] is False and
              len(view["receipt_sha256"]) == 64, "complete exact JSONL schema")
        path = home / "receipts" / (view["receipt_sha256"] + ".json")
        raw = path.read_bytes()
        stored = json.loads(raw)
        check(hashlib.sha256(raw).hexdigest() == view["receipt_sha256"] and
              stored["report"] == expected and len(stored["reader_sha256"]) == 64 and
              stored["object"]["bytes"] == len(source_bytes) and
              all(marker not in raw for marker in ban), "exact receipt schema and no data values")
        return path, raw

    observer = Observe()
    old_csv = None
    csv_query = lookup(csv_ref, "csv-schema-unchanged")
    if previous is not None:
        with serve(previous, home, config, runtime, observer, allow_warning=True,
                   standalone_digest=standalone_digest) as port:
            old_csv = post(port, "jobs/schema-csv", dict(csv_query, idempotency_key=csv_query["job_id"]))
            check(old_csv["state"] == "completed" and old_csv["kind"] == "schema_job", "baseline CSV schema")
            csv_path = home / "receipts" / (old_csv["receipt_sha256"] + ".json")
            csv_raw = csv_path.read_bytes()

    # Run native JSONL discovery without any managed data worker/runtime
    # configured. No model, Python reader or DuckDB is part of this path.
    accepted = {}
    with server(binary, home, config) as port:
        caps = post(port, "session/workspaces", {"limit": 10})["capabilities"]
        check(caps["jsonl_schema_discovery"] is True and caps["csv_schema_discovery"] is False,
              "JSONL schema capability depends on managed CSV reader")
        mixed_query = lookup(mixed, "mixed-schema")
        for token in (reader_token, reviewer_token):
            submit(port, mixed_query, token=token, status=403)
        submit(port, dict(mixed_query, source=dict(mixed, version="0"*64)), status=(403,409))
        initial_claims = claims()
        for ref, body in fixtures:
            query = mixed_query if ref == mixed else lookup(ref, ref["id"] + "-schema")
            view = submit(port, query)
            path, raw = assert_view(view, body)
            check(status(port, query) == view and submit(port, query) == view,
                  "JSONL status and exact completed replay")
            accepted[ref["id"]] = (query, view, path, raw)
        check(claims() == initial_claims + [query["job_id"] for query, _, _, _ in accepted.values()],
              "JSONL completed replay submitted another native job")
        status(port, mixed_query, token=peer_token, status=403)
        status(port, mixed_query, token=reviewer_token, status=403)
        submit(port, dict(mixed_query, job_id="different-job"), key=mixed_query["job_id"], status=409)
        submit(port, dict(mixed_query, source=empty), status=409)
        post(port, "jobs/schema-csv/status", mixed_query, status=(403,503))
        check("hidden-array-key" not in json.dumps(accepted["mixed-jsonl"][1]["result"]),
              "array contents leaked as field paths")

        for name, ref in bad_refs.items():
            query = lookup(ref, name)
            submit(port, query, status=409, error="document_unverified")
            failed = status(port, query)
            check(failed["state"] == "failed" and failed["retryable"] is False and
                  failed["result"] is None and failed["receipt_sha256"] is None,
                  f"{name} published partial schema")

        changed_path = home / "objects" / tamper_before["version"]
        changed_path.chmod(0o600)
        changed_path.write_bytes(b'{"tampered":2}\n')
        changed_path.chmod(0o400)
        query = lookup(tamper_before, "digest-mismatch")
        submit(port, query, status=409, error="source_unverified")
        failed = status(port, query)
        check(failed["state"] == "failed" and failed["receipt_sha256"] is None,
              "valid JSON under wrong digest published schema")

        cancel_query = lookup(cancel_source, "cancel-stream")
        with ThreadPoolExecutor(max_workers=1) as pool:
            worker = pool.submit(submit, port, cancel_query, status=(403,409))
            deadline = time.monotonic() + 10
            while True:
                check(not worker.done() and time.monotonic() < deadline, "native JSONL stream did not remain live")
                view = status(port, cancel_query, status=(200,403))
                if view.get("state") == "running":
                    break
                time.sleep(.005)
            cancelled = post(port, "jobs/cancel", cancel_query)
            check(cancelled["state"] == "cancelled", "native JSONL cancellation")
            worker.result(timeout=20)
        cancelled = status(port, cancel_query)
        check(cancelled["state"] == "cancelled" and cancelled["result"] is None and
              cancelled["receipt_sha256"] is None and not any(
                  event["resource"] == cancel_query["job_id"] and event["kind"] == "completed" for event in audit()),
              "cancelled stream published schema")
        previous_claims = claims()

    with serve(binary, home, config, runtime, observer, allow_warning=True,
               standalone_digest=standalone_digest) as port:
        caps = post(port, "session/workspaces", {"limit": 10})["capabilities"]
        check(caps["jsonl_schema_discovery"] is True and caps["csv_schema_discovery"] is True,
              "managed CSV or native JSONL capability unexpectedly missing")
        for query, view, path, raw in accepted.values():
            check(status(port, query) == view and submit(port, query) == view and path.read_bytes() == raw,
                  "native JSONL receipt restart changed")
        check(claims() == previous_claims, "native JSONL restart reran a completed source")
        query, view, path, raw = accepted["mixed-jsonl"]
        path.write_bytes(raw + b"\n")
        status(port, query, status=409, error="source_unverified")
        submit(port, query, status=409, error="source_unverified")
        path.write_bytes(raw)
        check(status(port, query) == view, "restored exact JSONL receipt body")
        # Existing CSV schema endpoint still operates and old receipts retain
        # exact bytes, including if a preceding gateway created them.
        csv_view = post(port, "jobs/schema-csv", dict(csv_query, idempotency_key=csv_query["job_id"]))
        check(csv_view["state"] == "completed" and csv_view["kind"] == "schema_job" and
              csv_view["result"]["fields"] == [{"name":"Name","kind":"text"}, {"name":"Amount","kind":"decimal"}] and
              post(port, "jobs/schema-csv/status", csv_query) == csv_view, "CSV schema behavior changed")
        if old_csv is not None:
            check(csv_view == old_csv and csv_path.read_bytes() == csv_raw, "old CSV schema receipt changed")
        status(port, csv_query, status=403)
        submit(port, csv_query, status=409)
        # Completed JSONL receipts never authorize mutated selected contents,
        # even if the changed byte sequence still forms valid objects.
        object_path = home / "objects" / mixed["version"]
        object_path.chmod(0o600)
        object_path.write_bytes(mixed_data.replace(b'"a.b":"literal"', b'"a.b":"altered"'))
        object_path.chmod(0o400)
        status(port, query, status=409, error="source_unverified")
        submit(port, query, status=409, error="source_unverified")
        revoked_query, _, _, _ = accepted[revoked["id"]]
        admin("revoke", **SCOPE, id=revoked["id"])
        status(port, revoked_query, status=403)
        submit(port, revoked_query, status=403)

    print("JSONL_SCHEMA_EVIDENCE=" + json.dumps(dict(
        reports={name: view for name, (_, view, _, _) in accepted.items()},
        hard_refusals=sorted(bad_refs), exact_schema_oracle=True, no_values=True,
        authorization=True, archived_csv_unchanged=old_csv is not None,
        csv_regression=True, receipt_tamper=True, original_same_size_tamper=True,
        digest_mismatch=True, idempotency=True, no_worker_runtime=True,
        restart=True, cancel_live_no_receipt=True, revoke=True),
        ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--standalone-digest")
    parser.add_argument("--previous-binary", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-jsonl-schema-") as temp:
        exercise(args.binary.resolve(), Path(temp).resolve(), args.runtime.resolve(),
                 args.standalone_digest, args.previous_binary.resolve() if args.previous_binary else None)
