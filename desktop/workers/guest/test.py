"""Development-only conformance tests. No evaluated input or model is used."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time
import unittest

HERE = Path(__file__).resolve().parent


def runner(files, success=True, **limits):
    request = {"files": files, "entry": "check.ts", **limits}
    t = time.monotonic()
    run = subprocess.run(
        [HERE / "run"],
        input=json.dumps(request).encode(),
        capture_output=True,
        timeout=34,
    )
    elapsed = time.monotonic() - t
    print(f"wall={elapsed:.3f} {run.stderr.decode().strip()}", flush=True)
    metadata = json.loads(run.stderr)
    if not success:
        assert run.returncode != 0 and not run.stdout, run
        return metadata
    assert run.returncode == 0, run
    assert (
        metadata["guest_cpu_us"] > 0
        and metadata["guest_peak_kib"] > 0
        and metadata["wall_us"] > 0
    )
    assert len(run.stdout.splitlines()) == 1
    return json.loads(run.stdout)


class Guest(unittest.TestCase):
    def test_00_identity(self):
        digest = subprocess.check_output([HERE / "identity"]).decode().strip()
        self.assertEqual(
            digest,
            hashlib.sha256((HERE / ".local/identity.json").read_bytes()).hexdigest(),
        )
        wrong = subprocess.run(
            [HERE / "run"],
            input=b"",
            capture_output=True,
            env={"SDX_GUEST_DIGEST": "0" * 64},
        )
        self.assertNotEqual(wrong.returncode, 0)
        self.assertIn(b"unexpected guest version", wrong.stderr)

    def test_01_ts_and_isolation(self):
        result = runner(
            {
                "check.ts": """
import {sum} from './server/example.js'
import fs from 'node:fs'
const writeDenied = (path:string) => {
  try { fs.writeFileSync(path,'x'); return false } catch { return true }
}
const first = !fs.existsSync('/tmp/checkpoint')
fs.writeFileSync('/tmp/checkpoint','allowed')
console.log(JSON.stringify({
  n:sum(6,9),uid:process.getuid(),arch:process.arch,os:process.platform,version:process.version,
  input:writeDenied('/work/server/example.ts'),parent:writeDenied('/work/extraneous'),
  hosts:fs.existsSync('/Users'),config:fs.existsSync('/root/.config'),
  interfaces:fs.readFileSync('/proc/net/dev','utf8').split('\\n').slice(2).filter(Boolean).map(l=>l.split(':')[0].trim()),
  shares:fs.readFileSync('/proc/mounts','utf8').includes('virtiofs'),
  gated:fs.readFileSync('/proc/self/status','utf8').includes('NoNewPrivs:\\t1'),
  scratch:fs.readFileSync('/tmp/checkpoint','utf8'),first
}))
""",
                "server/example.ts": "export const sum=(a:number,b:number):number=>a+b",
            }
        )
        self.assertEqual(
            result,
            dict(
                n=15,
                uid=65534,
                arch="arm64",
                os="linux",
                version="v22.19.0",
                input=True,
                parent=True,
                hosts=False,
                config=False,
                interfaces=["lo"],
                shares=False,
                gated=True,
                scratch="allowed",
                first=True,
            ),
        )

    def test_02_fresh_environment(self):
        result = runner(
            {
                "check.ts": "import fs from 'node:fs'; console.log(JSON.stringify({n:fs.existsSync('/tmp/checkpoint')}))"
            }
        )
        self.assertEqual(result, {"n": False})

    def test_03_paths(self):
        result = runner(
            {"check.ts": "console.log(1)", "../x.ts": "console.log(42)"}, False
        )
        self.assertEqual(result.get("error"), "forbidden path")

    def test_04_cpu(self):
        result = runner({"check.ts": "while(true){}"}, False, cpu_ms=1800)
        self.assertIn(result.get("error"), ("cpu limit", "node: signal: killed"))

    def test_05_output_limit(self):
        result = runner(
            {"check.ts": "console.log(JSON.stringify('a'.repeat(512*1024)))"}, False
        )
        self.assertIn(result.get("error"), ("output limit", "invalid job output"))

    def test_06_forged_output(self):
        result = runner(
            {"check.ts": "console.log('true'); console.log('false')"}, False
        )
        self.assertEqual(result.get("error"), "invalid job output")

    def test_07_guest_failure(self):
        result = runner({"check.ts": "console.log('true');process.exit(12)"}, False)
        self.assertEqual(result.get("error"), "node: exit status 12")

    def test_08_roundtrip(self):
        result = runner(
            {
                "check.ts": "import fs from 'node:fs';console.log(fs.readFileSync('value.json','utf8'))",
                "value.json": json.dumps("שלום" * 4800),
                "lib/ignored.ts": " " * 800_000,
            }
        )
        self.assertEqual(result, "שלום" * 4800)

    def test_09_wall(self):
        result = runner(
            {"check.ts": "setTimeout(()=>console.log(1),30000)"}, False, wall_ms=3500
        )
        self.assertIn(
            result.get("error"), ("guest wall limit", "wall limit", "boot wall limit")
        )

    def test_10_invocation_visibility(self):
        # The module under test can read its invocation. Keep expected values,
        # labels, other cases and grading logic in a separate host process.
        result = runner(
            {
                "check.ts": """
                import {view} from './server/example.js'
                console.log(JSON.stringify(view()))
            """,
                "server/example.ts": """
                import fs from 'node:fs'
                export function view(){
                    let initReadable=true
                    try {fs.accessSync('/init',fs.constants.R_OK)}catch{initReadable=false}
                    return {
                        entry:fs.readFileSync('/work/check.ts','utf8').includes('view()'),
                        tsx:fs.existsSync('/node_modules/tsx/package.json'),
                        bootstrap:initReadable,
                        cwd:fs.readdirSync('/work').sort(),
                        hostWrapper:fs.existsSync('/work/run')
                    }
                }
            """,
            }
        )
        self.assertEqual(
            result,
            dict(
                entry=True,
                tsx=True,
                bootstrap=False,
                cwd=["check.ts", "package.json", "server"],
                hostWrapper=False,
            ),
        )


    def test_11_console_header(self):
        # The old binary length triggered hvc0 SysRq at these exact sizes.
        # Swift re-serializes compactly, retaining five wall deadline digits.
        limits = dict(cpu_ms=28000, wall_ms=56000)
        for size in (0x10F13, 0x1100F):
            with self.subTest(size=size):
                files = {"check.ts": "console.log(42)//"}
                packet = dict(files=files, entry="check.ts", **limits)
                compact = json.dumps(packet, separators=(",", ":")).encode()
                files["check.ts"] += "x" * (size - len(compact))
                self.assertEqual(runner(files, **limits), 42)


if __name__ == "__main__":
    unittest.main()
