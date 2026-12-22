"""Exercise the packaged handoff using fixture admin responses and a captured exec call."""
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
import fcntl
from hashlib import sha256
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools"))
import restore_preflight as preflight
import serve_restored

FIXTURE_ADMIN = '''from pathlib import Path
import json
import sys

if sys.argv[1:] == ["--version"]:
    print("0.26.0")
    raise SystemExit(0)
assert sys.argv[1] == "admin" and len(sys.argv) == 3
root = Path(sys.argv[2])
assert root.name.startswith("e040-restore-inspection-")
request = json.load(sys.stdin)
state = json.loads((root / "enterprise.sqlite").read_text())
if request["operation"] == "identity_keys_status":
    print(json.dumps(state["keys"]))
elif request["operation"] == "policy_audit":
    matches = [event for event in state["events"] if event["tenant"] == request["tenant"]
               and event["sequence"] > request["after"]][:request["limit"]]
    print(json.dumps(dict(events=matches)))
elif request["operation"] == "connector_schedule_status":
    after = request["after"] or ""
    pending = [row for row in state["schedules"] if row["id"] > after]
    page = pending[:request["limit"]]
    print(json.dumps(dict(schedules=page, next_after=page[-1]["id"] if len(pending) > len(page) else None)))
else:
    raise AssertionError("unexpected gateway command")
'''


def private_write(path, raw):
    path.write_bytes(raw)
    path.chmod(0o600)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def event(seq, kind):
    return dict(sequence=seq, tenant="approved", revision=seq + 1, time_ms=100 + seq,
                operator_uid=501, operator_euid=501, mutation=dict(kind=kind, actor="a" * 64))


class RestoreHandoff(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="e041-handoff-fixture-")
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name).resolve()
        self.binary = self.directory / "fixture-gateway"
        private_write(self.binary, (f"#!{sys.executable}\n" + FIXTURE_ADMIN).encode())
        self.binary.chmod(0o700)
        self.config = self.directory / "identity.json"
        private_write(self.config, preflight.canonical(dict(jwks={"keys": [{"kid": "synthetic"}]}, keys_valid_until=400)))
        self.checkpoint = self.directory / "independently-reviewed-checkpoint.json"
        self.policy = dict(
            keys=dict(generation=4, trust_sha256="a" * 64, keyset_sha256="b" * 64, dynamic=False, observed_at=200,
                      valid_until=400, keys=1, added=0, retained=1, removed=0, active=True),
            events=[event(1, "account_enabled"), event(2, "source_grant_changed"), event(3, "source_access_revoked")],
            schedules=[],
        )
        self.authority = self.state("current-authority", self.policy)
        self.restore = self.state("staged-restore", self.policy)
        self.approved = self.capture(self.authority, self.checkpoint, self.config)

    def state(self, name, content):
        root = self.directory / name
        root.mkdir(mode=0o700)
        (root / "receipts").mkdir(mode=0o700)
        (root / "objects").mkdir(mode=0o700)
        private_write(root / "gateway.lock", b"")
        private_write(root / preflight.DATABASE, preflight.canonical(content))
        private_write(root / (preflight.DATABASE + "-wal"), b"synthetic sidecar")
        return root

    def capture(self, authority, checkpoint, config):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            code = preflight.main([
                "capture", "--binary", str(self.binary), "--binary-sha256", digest(self.binary),
                "--state", str(authority), "--identity", str(config), "--identity-sha256", digest(config),
                "--checkpoint", str(checkpoint), "--tenant", "approved",
            ])
        self.assertEqual(code, 0)
        return digest(checkpoint)

    def launch(self, state=None, *, mode="integrity", checkpoint=None, approved=None, config=None, extra=()):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err), patch.object(serve_restored.os, "execv") as exec_call:
            code = serve_restored.main([
                "--binary", str(self.binary), "--state", str(state or self.restore), "--mode", mode,
                "--identity", str(config or self.config), "--checkpoint", str(checkpoint or self.checkpoint),
                "--approved-checkpoint-sha256", approved or self.approved, *extra,
            ])
        self.assertEqual(out.getvalue(), "", "leave native listener stdout free")
        return code, err.getvalue(), exec_call.call_args

    def refused(self, outcome, reason):
        code, error, command = outcome
        self.assertEqual(code, 1)
        self.assertIsNone(command)
        self.assertIn(reason, error)

    def test_current_snapshot_hands_off_exact_integrity_command_without_writing_state(self):
        original = preflight.database_snapshot(self.restore)
        code, report, launch = self.launch(extra=["--port", "10190"])
        self.assertIsNone(code)
        self.assertEqual(json.loads(report)["state"], "current_authorization_checkpoint_matched")
        self.assertEqual(launch.args, (str(self.binary), [str(self.binary), "serve", str(self.restore),
                                                       str(self.config), "10190"]))
        self.assertEqual(original, preflight.database_snapshot(self.restore))
        self.assertEqual((self.restore / "gateway.lock").read_bytes(), b"")

    def test_earlier_history_is_refused_before_dispatch(self):
        earlier = deepcopy(self.policy)
        earlier["events"].pop()
        restore = self.state("earlier-restore", earlier)
        original = preflight.database_snapshot(restore)
        self.refused(self.launch(restore), "policy differs from the approved current checkpoint")
        self.assertEqual(original, preflight.database_snapshot(restore))

    def test_another_gateway_lock_refuses_before_dispatch(self):
        with (self.restore / "gateway.lock").open("rb+") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.refused(self.launch(), "another gateway holds the restored service lock")

    def test_active_schedule_on_second_page_refuses_even_under_the_current_policy(self):
        previous = deepcopy(self.policy)
        previous["schedules"] = [dict(id=f"paused-{i:03}", enabled=False) for i in range(100)]
        previous["schedules"].append(dict(id="running", enabled=True))
        self.refused(self.launch(self.state("network-work-queued", previous)), "disable connector schedules")

    def test_explicit_standalone_dispatch_uses_the_separate_worker_pin(self):
        worker = self.directory / "approved-worker"
        worker.mkdir(mode=0o700)
        code, report, launch = self.launch(mode="standalone", extra=[
            "--runtime", str(worker), "--trusted-manifest-sha256", "4" * 64,
        ])
        self.assertIsNone(code)
        self.assertEqual(json.loads(report)["mode"], "standalone")
        self.assertEqual(launch.args, (str(self.binary), [str(self.binary), "serve-standalone", str(self.restore),
                                                       str(self.config), "0", str(worker), "4" * 64]))
        self.refused(self.launch(mode="standalone", extra=["--runtime", str(worker)]), "separately approved worker")
        self.refused(self.launch(extra=["--runtime", str(worker)]), "integrity mode takes no managed worker")

    def test_previous_release_checkpoint_is_not_accepted_as_current(self):
        previous = json.loads(self.checkpoint.read_bytes())
        previous["gateway_version"] = "0.25.0"
        checkpoint = self.directory / "previous-release-checkpoint.json"
        private_write(checkpoint, preflight.canonical(previous))
        original = preflight.database_snapshot(self.restore)
        self.refused(self.launch(checkpoint=checkpoint, approved=digest(checkpoint)), "invalid checkpoint schema")
        self.assertEqual(original, preflight.database_snapshot(self.restore))

    def test_does_not_treat_a_checkpoint_as_its_own_approval(self):
        self.refused(self.launch(approved="0" * 64), "checkpoint bytes differ from the independent approval")

    def test_matching_remote_identity_is_still_outside_offline_scope(self):
        dynamic = deepcopy(self.policy)
        dynamic["keys"]["dynamic"] = True
        authority = self.state("dynamic-authority", dynamic)
        restore = self.state("dynamic-restore", dynamic)
        identity = self.directory / "synthetic-dynamic-issuer.json"
        private_write(identity, preflight.canonical(dict(jwks_refresh={"jwks_uri": "https://issuer.example.invalid/keys"})))
        checkpoint = self.directory / "dynamic-checkpoint.json"
        approval = self.capture(authority, checkpoint, identity)
        self.refused(self.launch(restore, checkpoint=checkpoint, approved=approval, config=identity),
                     "offline reconnect requires an independently approved static identity")


if __name__ == "__main__":
    unittest.main()
