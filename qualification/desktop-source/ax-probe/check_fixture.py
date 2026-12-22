"""Use the same real UI selectors against a tiny independent macOS WKWebView."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import time


if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or sys.platform != "darwin":
    sys.exit("Run the synthetic AX diagnostic only on a hosted macOS runner.")

folder = Path(__file__).resolve().parent
selector = folder.parent / "desktop_ui.applescript"
with tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"], prefix="webkit-ax-fixture-") as scratch:
    area = Path(scratch).resolve()
    source = area / "fixture.csv"
    proof = area / "selection.txt"
    ready = area / "picker-ready"
    binary = area / "WebKitAXFixture"
    source.write_text("key,minor\nA102,25\n")
    subprocess.run(["/usr/bin/xcrun", "swiftc", "-swift-version", "5", folder / "WebKitFixture.swift",
                    "-o", binary], check=True, timeout=120)
    child = subprocess.Popen([binary, source, proof])
    def action(verb, name=None, seconds=20):
        command = ["/usr/bin/osascript", selector, str(child.pid), verb]
        if verb == "choose-path":
            target = Path(name)
            if not (str(target.parent).isascii() and target.name.isascii()):
                raise RuntimeError("Expected the known synthetic ASCII fixture path.")
            command.extend((str(target.parent), target.name))
        elif name is not None:
            command.append(name)
        end = time.monotonic() + seconds
        while True:
            result = subprocess.run(command, capture_output=True, text=True, timeout=15)
            if result.returncode == 0:
                if verb in ("inventory", "choose-path"):
                    print(result.stdout.strip(), flush=True)
                return
            if time.monotonic() >= end:
                raise RuntimeError(verb + " failed: " + result.stderr.strip())
            time.sleep(.4)
    try:
        for verb, label in [("window", None), ("inventory", None), ("press", "Analyze data"),
                            ("press", "Choose files or folders"), ("choose-path", str(source))]:
            print("Fixture phase " + verb + (" " + label if label and "/" not in label else ""), flush=True)
            if verb == "choose-path":
                for _ in range(60):
                    if ready.is_file():
                        break
                    time.sleep(.25)
                if not ready.is_file() or ready.read_text() != "picker-visible\n":
                    raise RuntimeError("The real modal did not announce ready before keyboard navigation.")
                print("Real native picker is visible and has entered its modal loop.", flush=True)
            action(verb, label)
        for _ in range(40):
            if proof.is_file():
                break
            time.sleep(.25)
        if not proof.is_file() or proof.read_text() != "selected-fixture\n":
            raise RuntimeError("The native picker did not return the exact synthetic fixture.")
        print("Independent WebKit controls and real native file picker verified.", flush=True)
    finally:
        child.terminate()
        child.wait(timeout=10)
