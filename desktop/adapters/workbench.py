"""Single-request desktop entry point for the pinned offline adapter.

Keep the original model identity, sampling, context, network sandbox and
audit. Changes to imported functions live only in this short-lived process.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "adapters"), str(ROOT / "evaluation")]
import local
import tokencheck

BATCH = 64
CONTEXT = 8192


def streaming_digest(path):
    # This descriptor is private. Every byte must still enter SHA-256.
    with path.open("rb", buffering=0) as f:
        if os.fstat(f.fileno()).st_size >= 32 * 1024**2:
            fcntl.fcntl(f.fileno(), fcntl.F_NOCACHE, 1)
        return hashlib.file_digest(f, "sha256").hexdigest()


def count(text):
    # Pass the prompt over stdin only. The tokenizer process has exited
    # by the time the runtime begins its identity check and model load.
    output = subprocess.check_output(
        [sys.executable, "-IBS", __file__, "tokens"],
        input=text.encode("utf-8"), timeout=15, stderr=subprocess.DEVNULL)
    n = int(output)
    local.require(n > 0, "Invalid rendered input count")
    return n


def bounded(api):
    def request(port, path, data=None):
        if path in ("/api/generate", "/api/chat"):
            local.require(data["options"].get("num_ctx") == CONTEXT and
                          data["model"] == local.MODEL, "Allocation drift")
            data = {**data, "options": {**data["options"], "num_batch": BATCH}}
        return api(port, path, data)
    return request


def run():
    if sys.argv[1:] == ["tokens"]:
        print(tokencheck.prompt_tokens(sys.stdin.buffer.read().decode("utf-8")))
        return
    local.require(len(sys.argv) == 1, "Unexpected adapter command")
    local.digest = streaming_digest
    local.api = bounded(local.api)
    tokencheck.prompt_tokens = count
    local.main()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        run()
    except Exception as error:
        # Never echo a request, response or file path on failure.
        print(json.dumps({"error": str(error) if type(error) is RuntimeError
                          else type(error).__name__}), flush=True)
        sys.exit(1)
