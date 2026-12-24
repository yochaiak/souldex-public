"""Compare a stopped E037 restore with an independently approved authorization checkpoint."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

FORMAT = "souldex-e037-restore-authorization-v1"
GATEWAY_VERSION = "0.28.0"
DATABASE = "enterprise.sqlite"
DATABASE_FILES = (DATABASE, DATABASE + "-wal", DATABASE + "-shm", DATABASE + "-journal")
PAGE = 1000
RESPONSE_LIMIT = 2 * 1024 * 1024
EVENT_KEYS = {"sequence", "tenant", "revision", "time_ms", "operator_uid", "operator_euid", "mutation"}
IDENTITY_KEYS = {"generation", "trust_sha256", "keyset_sha256", "dynamic", "observed_at", "valid_until",
                 "keys", "added", "retained", "removed", "active"}
CHECKPOINT_KEYS = {"format", "gateway_version", "gateway_sha256", "identity_config_sha256",
                   "identity_key_state", "tenants"}


class Refused(ValueError):
    pass


def require(test, message):
    if not test:
        raise Refused(message)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode()


def reject_duplicate_keys(items):
    result = dict(items)
    require(len(result) == len(items), "duplicate keys in authorization metadata")
    return result


def parse(body):
    return json.loads(body, object_pairs_hook=reject_duplicate_keys)


def digest_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def tenant_id(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value) is not None


def integer(value, minimum=0):
    return type(value) is int and minimum <= value <= 2**63 - 1


def protected_directory(path):
    metadata = path.lstat()
    require(path.is_absolute() and path.resolve(strict=True) == path and stat.S_ISDIR(metadata.st_mode)
            and metadata.st_uid in (0, os.geteuid()) and metadata.st_mode & 0o077 == 0,
            "require an absolute, protected, non-linked service directory")


def read_file(path, *, copy_to=None, limit=None, contents=False, private=False):
    require(path.is_absolute() and path.resolve(strict=True) == path, "linked input refused")
    initial = path.lstat()
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        forbidden_mode = 0o077 if private else 0o022
        require(os.path.samestat(initial, info) and stat.S_ISREG(info.st_mode)
                and info.st_uid in (0, os.geteuid()) and info.st_mode & forbidden_mode == 0,
                "protected administrator-owned regular files are required")
        require(limit is None or info.st_size <= limit, "authorization metadata exceeds input limit")
        digest = sha256()
        data = bytearray() if contents else None
        size = 0
        while block := stream.read(1024 * 1024):
            size += len(block)
            require(limit is None or size <= limit, "authorization metadata grew beyond input limit")
            digest.update(block)
            if copy_to is not None:
                copy_to.write(block)
            if data is not None:
                data.extend(block)
        final = os.fstat(stream.fileno())
        require(size == info.st_size and (final.st_mtime_ns, final.st_ctime_ns) == (info.st_mtime_ns, info.st_ctime_ns),
                "input changed during read; stop all writers and retry")
    return digest.hexdigest(), bytes(data) if data is not None else None


def database_snapshot(root, target=None):
    files = {}
    for name in DATABASE_FILES:
        path = root / name
        try:
            path.lstat()
        except FileNotFoundError:
            require(name != DATABASE, "missing existing Enterprise database")
            continue
        if target is None:
            files[name], _ = read_file(path, private=True)
        else:
            with (target / name).open("xb") as output:
                files[name], _ = read_file(path, copy_to=output, private=True)
    return files


class GatewayReader:
    def __init__(self, binary, service):
        self.binary = binary
        self.service = service

    def version(self):
        result = subprocess.run([self.binary, "--version"], stdin=subprocess.DEVNULL,
                                capture_output=True, check=False, timeout=8)
        require(result.returncode == 0 and result.stdout.decode().strip() == GATEWAY_VERSION,
                f"checkpoint adapter requires the reviewed Enterprise {GATEWAY_VERSION} admin contract")
        return GATEWAY_VERSION

    def __call__(self, operation, **fields):
        result = subprocess.run([self.binary, "admin", self.service], input=canonical(dict(operation=operation, **fields)),
                                capture_output=True, check=False, timeout=10)
        require(result.returncode == 0 and len(result.stdout) <= RESPONSE_LIMIT,
                f"bounded local gateway reader failed for {operation}")
        return parse(result.stdout)


def identity_observation(admin):
    status = admin("identity_keys_status")
    require(isinstance(status, dict) and set(status) == IDENTITY_KEYS and status["active"] is True
            and type(status["dynamic"]) is bool and digest_id(status["trust_sha256"]) and digest_id(status["keyset_sha256"])
            and all(integer(status[key]) for key in ("generation", "observed_at", "valid_until", "keys",
                                                     "added", "retained", "removed"))
            and status["generation"] > 0 and status["keys"] > 0 and status["valid_until"] > status["observed_at"],
            "a current active persisted gateway identity keyset is required")
    return status


def tenant_history(admin, tenant, expected_count=None):
    after, count = 0, 0
    history = sha256()
    while True:
        limit = PAGE if expected_count is None else min(PAGE, expected_count + 1 - count)
        response = admin("policy_audit", tenant=tenant, after=after, limit=limit)
        require(isinstance(response, dict) and set(response) == {"events"} and isinstance(response["events"], list)
                and len(response["events"]) <= limit, "unexpected tenant policy audit page")
        for event in response["events"]:
            count += 1
            require(expected_count is None or count <= expected_count, "restore policy is newer than the approved checkpoint")
            require(isinstance(event, dict) and set(event) == EVENT_KEYS and event["tenant"] == tenant
                    and integer(event["sequence"], after + 1) and integer(event["revision"], 2)
                    and event["revision"] == count + 1
                    and all(integer(event[key]) for key in ("time_ms", "operator_uid", "operator_euid"))
                    and isinstance(event["mutation"], dict) and isinstance(event["mutation"].get("kind"), str),
                    "missing, malformed or out-of-order authorization history")
            after = event["sequence"]
            history.update(canonical(event))
            history.update(b"\n")
        if len(response["events"]) < limit:
            break
    require(count > 0, "tenant missing reviewed authorization history")
    return {"events": count, "revision": count + 1, "last_sequence": after, "history_sha256": history.hexdigest()}


def inspected_inputs(binary, service, identity, binary_sha256, identity_sha256, tenants, expected=None, *, inspect_gateway=None):
    protected_directory(service)
    protected_directory(service / "objects")
    protected_directory(service / "receipts")
    binary_pin, _ = read_file(binary)
    identity_pin, _ = read_file(identity, limit=1024 * 1024)
    require(binary_pin == binary_sha256, "gateway executable differs from independently approved bytes")
    require(identity_pin == identity_sha256, "identity configuration differs from the independently approved current file")
    require(not identity.is_relative_to(service), "current identity configuration must come from outside the restored state")
    with tempfile.TemporaryDirectory(prefix="e040-restore-inspection-") as scratch:
        stage = Path(scratch).resolve()
        files = database_snapshot(service, stage)
        reader = GatewayReader(binary, stage)
        version = reader.version()
        key_state = identity_observation(reader)
        if expected is not None:
            require(key_state == expected["identity_key_state"], "restore has a different identity key observation")
        histories = {}
        for tenant in tenants:
            reviewed = None if expected is None else expected["tenants"][tenant]
            observed = tenant_history(reader, tenant, None if reviewed is None else reviewed["events"])
            require(reviewed is None or observed == reviewed, "restore policy differs from the approved current checkpoint")
            histories[tenant] = observed
        if inspect_gateway is not None:
            inspect_gateway(reader)
        require(database_snapshot(service) == files and read_file(identity, limit=1024 * 1024)[0] == identity_pin
                and read_file(binary)[0] == binary_pin, "an inspected input changed; no approval can be issued")
    result = dict(format=FORMAT, gateway_version=version, gateway_sha256=binary_pin, identity_config_sha256=identity_pin,
                  identity_key_state=key_state, tenants=histories)
    return result, sha256(canonical(files)).hexdigest()


def load_checkpoint(path, expected):
    require(digest_id(expected), "supply an independently approved checkpoint SHA-256")
    actual, raw = read_file(path, limit=RESPONSE_LIMIT, contents=True)
    require(actual == expected, "checkpoint bytes differ from the independent approval")
    checkpoint = parse(raw)
    require(isinstance(checkpoint, dict) and set(checkpoint) == CHECKPOINT_KEYS and checkpoint["format"] == FORMAT
            and checkpoint["gateway_version"] == GATEWAY_VERSION and digest_id(checkpoint["gateway_sha256"])
            and digest_id(checkpoint["identity_config_sha256"]) and isinstance(checkpoint["identity_key_state"], dict)
            and isinstance(checkpoint["tenants"], dict) and checkpoint["tenants"], "invalid checkpoint schema")
    for tenant, row in checkpoint["tenants"].items():
        require(tenant_id(tenant) and isinstance(row, dict) and set(row) == {"events", "revision", "last_sequence", "history_sha256"}
                and integer(row["events"], 1) and row["revision"] == row["events"] + 1
                and integer(row["last_sequence"], row["events"]) and digest_id(row["history_sha256"]), "invalid tenant checkpoint")
    return checkpoint


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--binary", type=Path, required=True)
    common.add_argument("--state", type=Path, required=True)
    common.add_argument("--identity", type=Path, required=True)
    common.add_argument("--checkpoint", type=Path, required=True)
    modes = parser.add_subparsers(dest="mode", required=True)
    capture = modes.add_parser("capture", parents=[common])
    capture.add_argument("--binary-sha256", required=True)
    capture.add_argument("--identity-sha256", required=True)
    capture.add_argument("--tenant", action="append", required=True, help="repeat for every tenant in the approved roster")
    verify = modes.add_parser("verify", parents=[common])
    verify.add_argument("--approved-checkpoint-sha256", required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        require(args.checkpoint.is_absolute() and args.checkpoint.parent.resolve(strict=True) == args.checkpoint.parent
                and not args.checkpoint.is_relative_to(args.state), "keep authorization checkpoints outside the service state")
        if args.mode == "capture":
            tenants = sorted(set(args.tenant))
            require(len(tenants) == len(args.tenant) and all(tenant_id(tenant) for tenant in tenants), "invalid or repeated tenant")
            require(not args.checkpoint.exists() and not args.checkpoint.is_symlink(), "use a fresh checkpoint output file")
            observed, _ = inspected_inputs(args.binary, args.state, args.identity, args.binary_sha256,
                                            args.identity_sha256, tenants)
            raw = canonical(observed) + b"\n"
            with args.checkpoint.open("xb") as output:
                output.write(raw)
            result = dict(state="checkpoint_awaits_independent_approval", checkpoint_sha256=sha256(raw).hexdigest(),
                          tenants=len(tenants))
        else:
            approved = load_checkpoint(args.checkpoint, args.approved_checkpoint_sha256)
            observed, storage_digest = inspected_inputs(args.binary, args.state, args.identity, approved["gateway_sha256"],
                                                        approved["identity_config_sha256"], sorted(approved["tenants"]), approved)
            require(observed == approved, "restored state does not match the approved checkpoint")
            result = dict(state="current_authorization_checkpoint_matched", checkpoint_sha256=args.approved_checkpoint_sha256,
                          inspected_store_files_sha256=storage_digest, gateway_sha256=observed["gateway_sha256"],
                          identity_config_sha256=observed["identity_config_sha256"], tenants=len(observed["tenants"]))
        print(canonical(result).decode())
        return 0
    except (Refused, OSError, json.JSONDecodeError, subprocess.TimeoutExpired, UnicodeError) as error:
        # External inputs can include key config and private paths. Report only the bounded stage.
        message = str(error) if isinstance(error, Refused) else "could not inspect protected restore inputs"
        print("Restore preflight refused: " + message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
