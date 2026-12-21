"""Actual read-in-place operator ingestion and managed CSV workflows."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gateway_http import ISSUER, WORKSPACE, check, encoded, issuer, request
from quality_http import Observe, serve
from finance_http import FIELDS, csv_body, definition, oracle
from finance_upgrade import post


def exercise(binary, runtime, directory):
    config, sign = issuer(directory)
    home = directory / "service"
    sources = directory / "external-selection"
    sources.mkdir(mode=0o700)
    source_path = sources / "ledger.csv"
    rows = [["Entry1", "15.25", "ILS", "2025", "local-private-row-a"],
            ["Entry2", "-2.50", "ILS", "2025", "local-private-row-b"],
            ["Entry3", "100.00", "USD", "2025", "local-private-row-c"]]
    body = csv_body(rows)
    source_path.write_bytes(body)
    deadline = int(time.time())+600

    def admin(operation, reject=False, **fields):
        process = subprocess.run([binary, "admin", home], input=encoded(dict(operation=operation, **fields)),
                                 capture_output=True, timeout=30)
        check(str(sources).encode() not in process.stdout + process.stderr, "source path exposed")
        if reject:
            check(process.returncode != 0 and not process.stdout.strip(), "invalid import accepted")
            return None
        check(process.returncode == 0, f"{operation} failed: {process.stderr.decode(errors='replace')}")
        return json.loads(process.stdout)

    def account(tenant, subject, role):
        actor = admin("account", tenant=tenant, issuer=ISSUER, subject=subject, enabled=True)["actor"]
        scope = dict(tenant=tenant, workspace=WORKSPACE, actor=actor)
        admin("role", scope=scope, role=role, enabled=True)
        return scope

    owner = account("alpha", "owner", "member")
    reviewer = account("alpha", "reviewer", "metric_reviewer")
    account("beta", "outsider", "member")
    scope = dict(tenant="alpha", workspace=WORKSPACE)
    owner_token, reviewer_token, outsider = sign("owner"), sign("reviewer"), sign("outsider")

    def ingest(path=source_path, revision=1, restore=False, reject=False):
        return admin("import_reference", **scope, source_id="ledger", path=str(path),
                     acl_revision=revision, valid_until=deadline, restore=restore, reject=reject)

    def grant(source):
        admin("grant", scope=owner, source=source, read=True, analyze=True, export=False)
        admin("grant", scope=reviewer, source=source, read=True, analyze=False, export=False)

    before = source_path.stat()
    imported = ingest()
    source = imported["source"]
    check(source["version"] == hashlib.sha256(body).hexdigest() and imported["bytes"] == len(body)
          and imported["storage"] == "reference" and imported["reference_changed"] and imported["policy_changed"],
          "incorrect reference import")
    check(source_path.read_bytes() == body and source_path.stat().st_ino == before.st_ino
          and source_path.stat().st_mtime_ns == before.st_mtime_ns, "import changed original file")
    objects = home / "objects"
    descriptor = objects / (source["version"] + ".reference.json")
    check(list(objects.iterdir()) == [descriptor] and descriptor.stat().st_size < 65536,
          "source copied or reference unbounded")
    repeated = ingest()
    check(not repeated["reference_changed"] and not repeated["policy_changed"], "identical import not idempotent")
    symlink = sources / "alias.csv"
    symlink.symlink_to(source_path)
    ingest(symlink, reject=True)
    ingest(sources, reject=True)
    grant(source)
    observer = Observe()

    def job(ref, name):
        return dict(scope, source=ref, job_id=name)

    def submit(port, route, ref, name, status=200, **kwargs):
        return request(port, route, dict(job(ref,name), idempotency_key=name, **kwargs), owner_token, status=status)

    def quality(port, ref, name):
        answer = submit(port, "quality-csv", ref, name, header=True, fields=FIELDS)
        check(answer["state"] == "completed" and answer["result"]["rows"] == "3", "quality failed")
        return answer

    with serve(binary, home, config, runtime, observer, allow_warning=True) as port:
        integrity = submit(port,"verify-source",source,"integrity")
        check(integrity["verified_sha256"] == source["version"], "reference integrity failed")
        schema = submit(port,"schema-csv",source,"schema")
        check(schema["result"]["exact_header"] and [f["name"] for f in schema["result"]["fields"]] == FIELDS,
              "reader did not inspect referenced file")
        original_quality = quality(port,source,"quality")
        draft = post(port,"propose",dict(scope,id="spend",expected_version=None,definition=definition(source)),owner_token)
        approved = post(port,"approve",dict(scope,source=source,id="spend",version=1,
                        definition_sha256=draft["definition_sha256"]),reviewer_token)
        check(approved["active"], "approval failed")
        run_lookup = dict(job(source,"finance"),metric_id="spend",metric_version=1,period="2025")
        finance = post(port,"run",dict(run_lookup,idempotency_key="finance"),owner_token)
        check(finance["result"] == oracle(rows,source,"2025","ILS","major"), "reference finance mismatch")
        request(port,"verify-source",dict(job(source,"outsider"),idempotency_key="outsider"),outsider,status=403)

        # Replacing a file with identical bytes at a different physical location
        # requires explicit restoration. The service never follows a stale path.
        moved = sources / "moved.csv"
        moved.write_bytes(body)
        source_path.unlink()
        request(port,"status",job(source,"integrity"),owner_token,status=503)
        submit(port,"schema-csv",source,"missing",status=503)
        ingest(moved,reject=True)
        restored = ingest(moved,restore=True)
        check(restored["source"] == source and restored["reference_changed"] and restored["policy_changed"],
              "identical digest restoration did not advance policy")
        request(port,"quality-csv/status",dict(job(source,"quality"),header=True,fields=FIELDS),owner_token,status=403)
        check(submit(port,"verify-source",source,"restored-integrity")["verified_sha256"]==source["version"],
              "restored source could not be read")
        quality(port,source,"restored-quality")

        # Changed bytes are a new source version and must get a new ACL revision.
        modified = body.replace(b"15.25", b"17.25")
        moved.write_bytes(modified)
        submit(port,"verify-source",source,"changed",status=409)
        ingest(moved,revision=1,reject=True)
        check(len(list(objects.iterdir())) == 1, "stale import published metadata")
        new = ingest(moved,revision=2)["source"]
        check(new["version"]==hashlib.sha256(modified).hexdigest() and new["acl_revision"]==2,
              "new content version not registered")
        submit(port,"schema-csv",new,"before-grant",status=403)
        grant(new)
        request(port,"schema-csv/status",job(source,"schema"),owner_token,status=403)
        quality(port,new,"new-quality")
        check(len(list(objects.iterdir()))==2 and all(p.name.endswith(".reference.json") for p in objects.iterdir()),
              "managed storage contains copied data")

    # Restart preserves the durable reference and grants, without copying.
    with serve(binary,home,config,runtime,observer,allow_warning=True) as port:
        check(submit(port,"verify-source",new,"after-restart")["verified_sha256"]==new["version"],
              "reference lost on restart")
        admin("revoke",**scope,id="ledger")
        request(port,"status",job(new,"after-restart"),owner_token,status=403)
    audit = admin("policy_audit",tenant="alpha",after=0,limit=1000)["events"]
    check(sum(event["mutation"]["kind"]=="source_imported" for event in audit)==3,
          "import audit or idempotency mismatch")
    check("local-private-row-" not in json.dumps(audit),"source data leaked to policy audit")
    check(original_quality["receipt_sha256"]!=finance["receipt_sha256"],"receipt binding mismatch")
    print("Passed read-in-place imports: no duplicate data, exact reference analytics, finance, explicit restoration, version/ACL refresh, idempotency, tamper and revocation.")
    print(json.dumps(observer.summary()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--runtime", type=Path, required=True)
    args=parser.parse_args()
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="enterprise-reference-") as temp:
        exercise(args.binary.resolve(strict=True),args.runtime.resolve(strict=True),Path(temp).resolve())
