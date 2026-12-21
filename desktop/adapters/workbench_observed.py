"""One desktop request. Only fixed, single-byte phase markers leave on stderr."""
import json
import os
from pathlib import Path
import sys


def observe(worker, emit):
    """Wrap the existing worker for one call, including its original pressure read."""
    local, tokens = worker.local, worker.tokencheck
    count, identity, pressure = worker.count, local.identity, local.pressure
    api, audit = local.api, tokens.audit_output
    digest, prompt_tokens = local.digest, tokens.prompt_tokens
    generate = local.generate

    def before(marker, call):
        def wrapped(*args, **kwargs):
            emit(marker)
            return call(*args, **kwargs)
        return wrapped

    def checked_pressure():
        try:
            level = pressure()
        except Exception:
            emit(b"m")
            raise
        if type(level) is not int:
            emit(b"m" if level is None else b"u")
            raise RuntimeError
        emit({1: b"S", 2: b"w", 4: b"c"}.get(level, b"u"))
        return level  # local.runtime still decides whether loading is allowed.

    def request(port, path, data=None):
        marker = {"/api/generate": b"L", "/api/ps": b"P", "/api/chat": b"G"}.get(path)
        if marker:
            emit(marker)
        return api(port, path, data)

    def generated(*args, **kwargs):
        result = generate(*args, **kwargs)
        # The chat stream has closed. The runtime still has to release its server.
        emit(b"R")
        return result

    try:
        worker.count = before(b"T", count)
        local.identity = before(b"I", identity)
        local.pressure = checked_pressure
        local.api = request
        local.generate = generated
        tokens.audit_output = before(b"A", audit)
        worker.run()
    finally:
        worker.count, local.identity, local.pressure = count, identity, pressure
        local.api, tokens.audit_output = api, audit
        local.generate = generate
        local.digest, tokens.prompt_tokens = digest, prompt_tokens


def main(write):
    previous = sys.path[:]
    phase = b""

    def emit(marker):
        nonlocal phase
        write(marker)
        phase = marker

    try:
        # The original count() launches workbench.py's private tokenizer.
        # This entry point accepts no subcommands.
        if len(sys.argv) != 1:
            raise ValueError
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import workbench
        observe(workbench, emit)
        if phase == b"A":
            emit(b"D")
        return 0
    except Exception:
        reason = ("Memory pressure elevated. Dedicated model load paused."
                  if phase in (b"w", b"c") else "Local worker unavailable")
        print(json.dumps({"error": reason}), flush=True)
        return 1
    finally:
        sys.path[:] = previous


if __name__ == "__main__":
    os.umask(0o077)
    # Keep this channel out of child processes. In particular, sysctl may
    # write diagnostics on failure, and none belong in the phase protocol.
    channel = os.dup(2)
    with open(os.devnull, "wb") as sink:
        os.dup2(sink.fileno(), 2)
    sys.exit(main(lambda marker: os.write(channel, marker)))
