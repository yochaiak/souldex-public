"""Exact per-file WEAK recurrence for explicitly enabled context selection.

File access, hash lineage, retrieval cues, confidence, ranking and policy are
host decisions. The kernel sees only signed pulses. One pulse of q/8 (up to
±2) writes a resident. The actual outgoing spin then contacts its partner.
Read the second resident only when both support the same orientation. Each
channel starts cold and replays only its supplied chronological evidence.
"""
from fractions import Fraction as F
from functools import cache
from hashlib import sha256
import json
from pathlib import Path
import sys


VERSION = "weak.local.contact/1/context/1"
ADAPTER = "fe704f72f610ee115129fbe3b2333ce7aba621933120e9c56fd33e38e95d8819"


@cache
def native():
    # Reuse the authenticated native loader. Never import a project module
    # or a cached .pyc, and never build or change the original SOUL engine.
    path = Path.cwd() / "adapters/cognitive.py"
    if path.resolve() != path or path.stat().st_size > 65536:
        raise RuntimeError
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != ADAPTER:
        raise RuntimeError
    module = {"__name__": "souldex_verified_contact"}
    exec(compile(raw, str(path), "exec"), module)
    return module["kernel"]()


def replay(request):
    if type(request) is not dict or set(request) != {"channels"}:
        raise ValueError
    channels = request["channels"]
    if (type(channels) is not list or not 1 <= len(channels) <= 128
            or not all(type(row) is list and 1 <= len(row) <= 16 and all(
                type(n) is int and 1 <= abs(n) <= 16 for n in row) for row in channels)
            or sum(map(len, channels)) > 128):
        raise ValueError
    core = native()
    states = []
    nonlinear = contacts = 0
    for pulses in channels:
        first = second = heat = supplied = discarded = F(0)
        for q in pulses:
            drive = F(q, 8)
            nonlinear += abs(drive-first) > F(4, 3)
            carrier, first, a = core.contact(drive, first)
            nonlinear += abs(carrier-second) > F(4, 3)
            spent, second, b = core.contact(carrier, second)
            supplied += drive*drive/2
            heat += a+b
            discarded += spent*spent/2
            contacts += 2
        if heat < 0 or supplied != (first*first + second*second)/2 + heat + discarded:
            raise ArithmeticError
        signal = second/2 if first*second > 0 else F(0)
        states.append(dict(first=str(first), second=str(second), heat=str(heat), vote=float(signal)))
    return dict(ok=True, version=VERSION, backend=core.backend_name(), states=states,
                contacts=contacts, nonlinear=nonlinear)


def handle(raw):
    try:
        if len(raw) > 8192:
            raise ValueError
        return replay(json.loads(raw))
    except Exception:
        return dict(ok=False)


def stream():
    # Only the authenticated kernel survives across calls. Sequence IDs
    # are local to the transport and never enter a resident.
    while raw := sys.stdin.buffer.readline(16385):
        if len(raw) > 16384 or not raw.endswith(b"\n"):
            return
        frame = json.loads(raw)
        if (type(frame) is not dict or set(frame) != {"id", "observation"}
                or type(frame["id"]) is not int or not 0 <= frame["id"] < 2**64):
            return
        try:
            answer = replay(frame["observation"])
        except ValueError:
            answer = dict(ok=False)
        print(json.dumps(dict(id=frame["id"], result=answer), separators=(",", ":"),
                         allow_nan=False), flush=True)
        del frame, answer, raw


if __name__ == "__main__":
    if sys.argv[1:] == ["--stream"]:
        try:
            stream()
        except Exception:
            # A rejected frame invalidates this transport. No request bytes
            # or filesystem diagnostics are returned to the application.
            sys.exit(1)
    else:
        print(json.dumps(handle(sys.stdin.buffer.read(8193)), separators=(",", ":"), allow_nan=False))
