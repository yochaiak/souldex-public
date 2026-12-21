"""Verify that a rejected standalone runtime preserves a stopped service."""

import argparse
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile

from gateway_http import DEFAULT, check, encoded, issuer, server


def record_tasks(db_path, source):
    owner = dict(tenant="fixture-tenant", actor="fixture-actor", workspace="fixture-workspace")
    info = source.stat()
    identity = dict(dev=info.st_dev, ino=info.st_ino, bytes=info.st_size,
                    mtime=info.st_mtime_ns // 10**9, mtime_ns=info.st_mtime_ns % 10**9,
                    ctime=info.st_ctime_ns // 10**9, ctime_ns=info.st_ctime_ns % 10**9)
    source_ref = dict(id="fixture-ledger", version=source.name, acl_revision=1)
    with closing(sqlite3.connect(db_path)) as db, db:
        # Insert the persisted representation of two accepted tasks so no
        # managed runtime or concurrent worker is needed to stop mid-task.
        for state, attempts in (("queued", 0), ("running", 1)):
            request = dict(tenant=owner["tenant"], workspace=owner["workspace"], source=source_ref,
                           policy_revision=1, investigation_id=state,
                           plan=dict(kind="compare_metric", metric_id="fixture-metric",
                                     metric_version=1, periods=["2024", "2025"]))
            internal_id = "fixture-" + state
            spec = encoded(dict(owner=owner, policy_store_id="fixture-store", request=request,
                                investigation_id=internal_id, original_key_lease=None,
                                original_dynamic=False, definition_sha256="a" * 64,
                                runtime_sha256="b" * 64, object=identity))
            db.execute(
                "INSERT INTO enterprise_saved_comparisons (tenant,actor,workspace,task_id,"
                "source_id,source_version,acl_revision,policy_revision,investigation_id,spec_json,"
                "spec_sha256,original_key_lease,original_dynamic,state,generation,attempts,"
                "created_ms,updated_ms,reason,report_sha256) "
                "VALUES (?,?,?,?,?,?,1,1,?,?,?,NULL,0,?,1,?,1,1,NULL,NULL)",
                (owner["tenant"], owner["actor"], owner["workspace"], state, source_ref["id"],
                 source.name, internal_id, spec.decode(), sha256(spec).hexdigest(), state, attempts),
            )


def stopped_state(root):
    files = {
        path.relative_to(root).as_posix(): sha256(path.read_bytes()).hexdigest()
        for path in root.rglob("*") if path.is_file()
    }
    # Read a copy so even SQLite's WAL bookkeeping cannot alter the fixture.
    with tempfile.TemporaryDirectory() as scratch:
        copy = Path(scratch) / "enterprise.sqlite"
        for name in (copy.name, copy.name + "-wal"):
            if name in files:
                shutil.copyfile(root / name, copy.parent / name)
        with closing(sqlite3.connect(copy.as_uri() + "?mode=ro", uri=True)) as db:
            tasks = db.execute(
                "SELECT task_id,state,generation,attempts,reason "
                "FROM enterprise_saved_comparisons ORDER BY task_id"
            ).fetchall()
            audit = db.execute("SELECT count(*) FROM enterprise_audit").fetchone()[0]
    return dict(tasks=tasks, audit_events=audit, files=files)


def rejected_startup(binary, root, config, unavailable):
    result = subprocess.run(
        [binary, "serve-standalone", root, config, "0", unavailable, "0" * 64],
        stdin=subprocess.DEVNULL, capture_output=True, timeout=10,
    )
    check(result.returncode == 1 and result.stdout == b"" and b"gateway startup failed" in result.stderr,
          f"expected a runtime refusal before listening, got {result!r}")


def exercise(binary, directory):
    root = directory / "service"
    config, _ = issuer(directory)
    with server(binary, root, config):
        pass
    body = b"year,amount\n2024,17\n2025,24\n"
    source = root / "objects" / sha256(body).hexdigest()
    source.write_bytes(body)
    source.chmod(0o600)
    record_tasks(root / "enterprise.sqlite", source)
    before = stopped_state(root)
    check(before["tasks"] == [("queued", "queued", 1, 0, None), ("running", "running", 1, 1, None)],
          "expected both durable pre-restart states")
    unavailable = directory / "unavailable-worker"
    rejected_startup(binary, root, config, unavailable)
    after = stopped_state(root)

    # A valid startup must still recover the same tasks in the usual way.
    with server(binary, root, config):
        pass
    recovered = stopped_state(root)
    check(recovered["tasks"] == [
        ("queued", "interrupted", 2, 0, "service_interrupted"),
        ("running", "interrupted", 2, 1, "service_interrupted"),
    ], "valid startup did not recover both saved tasks")
    check(recovered["audit_events"] == before["audit_events"] + 2, "expected two recovery audit events")
    check(before == after, json.dumps(dict(before=before, after=after), sort_keys=True))

    fresh = directory / "fresh-service"
    rejected_startup(binary, fresh, config, unavailable)
    check({entry.name for entry in fresh.iterdir()} == {"gateway.lock"},
          "refused first startup initialized service data")
    return dict(before=before, rejected=after, after_valid_restart=recovered)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", nargs="?", type=Path, default=DEFAULT)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="souldex-startup-state-") as scratch:
        print(json.dumps(exercise(args.binary.resolve(), Path(scratch)), sort_keys=True))


if __name__ == "__main__":
    main()
