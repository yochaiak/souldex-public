"""Connect an approved restored Enterprise 0.25.0 service to a loopback listener."""
import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import restore_preflight as preflight


@contextmanager
def stopped_gateway(state):
    preflight.protected_directory(state)
    sidecar = state / "gateway.lock"
    before = sidecar.lstat()
    with os.fdopen(os.open(sidecar, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK), "rb+") as lock:
        current = os.fstat(lock.fileno())
        preflight.require(stat.S_ISREG(current.st_mode) and os.path.samestat(before, current)
                          and current.st_uid in (0, os.geteuid()) and current.st_mode & 0o077 == 0,
                          "preserve the stopped service's protected native lock file")
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise preflight.Refused("another gateway holds the restored service lock") from error
        yield


def require_disabled_schedules(reader):
    after = None
    while True:
        page = reader("connector_schedule_status", after=after, limit=100)
        preflight.require(isinstance(page, dict) and set(page) == {"schedules", "next_after"}
                          and isinstance(page["schedules"], list) and len(page["schedules"]) <= 100,
                          "invalid connector schedule inventory")
        previous = after or ""
        for schedule in page["schedules"]:
            preflight.require(isinstance(schedule, dict) and preflight.tenant_id(schedule.get("id"))
                              and schedule["id"] > previous and type(schedule.get("enabled")) is bool,
                              "invalid connector schedule status")
            preflight.require(not schedule["enabled"], "disable connector schedules in the authoritative offline policy before approval")
            previous = schedule["id"]
        if page["next_after"] is None:
            return
        preflight.require(len(page["schedules"]) == 100 and page["next_after"] == previous,
                          "invalid connector schedule cursor")
        after = previous


def command(args):
    preflight.require(0 <= args.port <= 65535, "invalid loopback port")
    if args.mode == "integrity":
        preflight.require(args.runtime is None and args.trusted_manifest_sha256 is None,
                          "integrity mode takes no managed worker arguments")
        return [str(args.binary), "serve", str(args.state), str(args.identity), str(args.port)]
    preflight.require(args.runtime is not None and preflight.digest_id(args.trusted_manifest_sha256),
                      "standalone mode requires a separately approved worker and manifest digest")
    preflight.protected_directory(args.runtime)
    preflight.require(not args.runtime.is_relative_to(args.state),
                      "the independently approved worker must be outside the restored state")
    return [str(args.binary), "serve-standalone", str(args.state), str(args.identity), str(args.port),
            str(args.runtime), args.trusted_manifest_sha256]


def authorize_reconnect(args):
    preflight.require(not args.checkpoint.is_relative_to(args.state),
                      "keep the independently approved checkpoint outside the restored state")
    approved = preflight.load_checkpoint(args.checkpoint, args.approved_checkpoint_sha256)
    identity_sha, raw = preflight.read_file(args.identity, limit=1024 * 1024, contents=True)
    preflight.require(identity_sha == approved["identity_config_sha256"],
                      "identity configuration differs from the independently approved current file")
    identity = preflight.parse(raw)
    preflight.require(isinstance(identity, dict) and identity.get("jwks_refresh") is None
                      and isinstance(identity.get("jwks"), dict) and preflight.integer(identity.get("keys_valid_until"), 1)
                      and approved["identity_key_state"].get("dynamic") is False,
                      "offline reconnect requires an independently approved static identity configuration")
    observed, storage_digest = preflight.inspected_inputs(
        args.binary, args.state, args.identity, approved["gateway_sha256"], identity_sha,
        sorted(approved["tenants"]), expected=approved, inspect_gateway=require_disabled_schedules,
    )
    preflight.require(observed == approved, "restored state does not match the approved checkpoint")
    return dict(state="current_authorization_checkpoint_matched", mode=args.mode, tenants=len(observed["tenants"]),
                checkpoint_sha256=args.approved_checkpoint_sha256, inspected_store_files_sha256=storage_digest,
                gateway_sha256=observed["gateway_sha256"], identity_config_sha256=identity_sha)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("binary", "state", "identity", "checkpoint"):
        parser.add_argument("--" + field, type=Path, required=True)
    parser.add_argument("--approved-checkpoint-sha256", required=True)
    parser.add_argument("--mode", choices=("integrity", "standalone"), required=True)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--runtime", type=Path)
    parser.add_argument("--trusted-manifest-sha256")
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        launch = command(args)
        with stopped_gateway(args.state):
            result = authorize_reconnect(args)
            print(preflight.canonical(result).decode(), file=sys.stderr, flush=True)
        # The gateway takes its native lock as it opens the state. The operator
        # keeps the service stopped and the policy freeze in place through this handoff.
        os.execv(launch[0], launch)
    except (preflight.Refused, OSError, json.JSONDecodeError, subprocess.TimeoutExpired, UnicodeError) as error:
        message = str(error) if isinstance(error, preflight.Refused) else "could not inspect or launch the protected restore"
        print("Restore reconnect refused: " + message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
