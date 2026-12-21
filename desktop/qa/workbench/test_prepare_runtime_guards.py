"""Exercise the actual runtime preparation entrypoints without installing anything."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
TOOLS = (("prepare-data", "data-1", "data-requirements.txt"),
         ("prepare-office", "office-1", "office-requirements.txt"))


class PreparationGuards(unittest.TestCase):
    def make_checkout(self, parent, script, requirements):
        root = parent / "Checkout With Spaces"
        (root / "tools").mkdir(parents=True, mode=0o700)
        shutil.copy2(ROOT / "tools" / script, root / "tools" / script)
        req = root / "apps/desktop/scripts" / requirements
        req.parent.mkdir(parents=True, mode=0o700)
        shutil.copy2(ROOT / "apps/desktop/scripts" / requirements, req)
        return root, req

    def execute(self, root, script, fake_bin):
        env = os.environ.copy()
        env["PATH"] = str(fake_bin) + os.pathsep + env.get("PATH", "")
        env["UV_MARKER"] = str(fake_bin.parent / "invoked")
        return subprocess.run([sys.executable, "-IBS", str(root / "tools" / script)],
                              env=env, capture_output=True, text=True)

    def test_refuse_untrusted_paths_before_install_or_import(self):
        for script, runtime, requirements in TOOLS:
            for scenario in ("shared_checkout", "requirements_symlink", "private_symlink",
                             "private_shared", "private_file", "destination_symlink",
                             "destination_dangling_symlink", "destination_shared",
                             "destination_file", "child_symlink", "child_hardlink",
                             "child_writable", "shared_lock_contents"):
                with self.subTest(script=script, scenario=scenario), tempfile.TemporaryDirectory() as tmp:
                    parent = Path(tmp).resolve()
                    root, req = self.make_checkout(parent, script, requirements)
                    fake = parent / "fake"
                    fake.mkdir(mode=0o700)
                    uv = fake / "uv"
                    uv.write_text('#!/bin/sh\n: > "$UV_MARKER"\nexit 99\n')
                    uv.chmod(0o700)
                    outside = parent / "outside"
                    outside.mkdir(mode=0o700)
                    sentinel = outside / "unchanged"
                    sentinel.write_text("existing outside data")
                    sentinel.chmod(0o600)
                    private = root / ".private"
                    target = private / runtime
                    if scenario == "shared_checkout":
                        root.chmod(0o777)
                    elif scenario == "requirements_symlink":
                        req.unlink()
                        req.symlink_to(sentinel)
                    elif scenario == "private_symlink":
                        private.symlink_to(outside, target_is_directory=True)
                    elif scenario == "private_shared":
                        private.mkdir(mode=0o700)
                        private.chmod(0o755)
                    elif scenario == "private_file":
                        private.write_text("not a directory")
                    else:
                        private.mkdir(mode=0o700)
                        if scenario == "destination_symlink":
                            target.symlink_to(outside, target_is_directory=True)
                        elif scenario == "destination_dangling_symlink":
                            target.symlink_to(outside / "missing", target_is_directory=True)
                        elif scenario == "destination_shared":
                            target.mkdir(mode=0o700)
                            target.chmod(0o755)
                        elif scenario == "destination_file":
                            target.write_text("not a runtime")
                        else:
                            target.mkdir(mode=0o700)
                            if scenario == "child_symlink":
                                (target / "package").symlink_to(outside, target_is_directory=True)
                            elif scenario == "child_hardlink":
                                os.link(sentinel, target / "payload")
                            elif scenario == "child_writable":
                                payload = target / "payload"
                                payload.write_text("untrusted")
                                payload.chmod(0o666)
                            else:
                                lock = target / ".lock"
                                lock.write_text("unexpected lock contents")
                                lock.chmod(0o666)
                    result = self.execute(root, script, fake)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse((parent / "invoked").exists(), result.stderr)
                    self.assertNotIn("ModuleNotFoundError", result.stderr)
                    self.assertIn("must be" if scenario in ("private_shared", "private_symlink",
                                                           "private_file", "destination_shared",
                                                           "destination_symlink",
                                                           "destination_dangling_symlink",
                                                           "destination_file") else
                                  "protected" if scenario in ("shared_checkout", "child_writable",
                                                             "shared_lock_contents") else
                                  "requirements" if scenario == "requirements_symlink" else
                                  "link", result.stderr)
                    self.assertEqual(sentinel.read_text(), "existing outside data")
                    self.assertEqual(sorted(p.name for p in outside.iterdir()), ["unchanged"])

    def test_reject_untrusted_staged_tree_before_import_or_placement(self):
        for script, runtime, requirements in TOOLS:
            with self.subTest(script=script), tempfile.TemporaryDirectory() as tmp:
                parent = Path(tmp).resolve()
                root, _ = self.make_checkout(parent, script, requirements)
                fake = parent / "fake"
                fake.mkdir(mode=0o700)
                uv = fake / "uv"
                uv.write_text('#!/bin/sh\n: > "$UV_MARKER"\n'
                              'while [ "$1" != "--target" ]; do shift; done\n'
                              'shift\nln -s /dev/null "$1/unsafe"\n')
                uv.chmod(0o700)
                result = self.execute(root, script, fake)
                self.assertTrue((parent / "invoked").exists())
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("link", result.stderr)
                self.assertEqual(list((root / ".private").iterdir()), [])
                self.assertEqual((root / ".private").stat().st_mode & 0o777, 0o700)
                self.assertFalse((root / ".private" / runtime).exists())


if __name__ == "__main__":
    unittest.main()
