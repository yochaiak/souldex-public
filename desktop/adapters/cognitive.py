"""Replay verified editing outcomes through the original native SOUL law.

The Harness owns project/version binding, permission, expiry, verification
and routing. It provides ordered Boolean outcomes. The adapter selects the
requested scope, encodes success as +4/3 and failure as -4/3, and supplies
one fresh driver per event. The actual outgoing driver strikes a second
resident without decoding. The two resident spins persist across events.

This adapter interprets the common signed component as support. Opposing
signs and zero withhold support. A latest failure vetoes narrowing. The
native kernel receives only spins. No task semantics or prompts enter it.
"""
from fractions import Fraction as F
from hashlib import sha256
import json
from pathlib import Path
import sys
from types import ModuleType


VERSION = "weak.local.contact/1/edit-scope/1"
SCOPES = ("style", "logic", "structure")
PINS = {
    "native_math.py": "8834942ebe4454a0b628f0a40fa83289961acaf68eac5cc279cf09410933e064",
    "native/weak.c": "204ba3293f020c704d0e4183dea06fc43adf9687c162412af4e940a7437a89b1",
    "native/pyweak.c": "a752ccc895189115fdd74992eb2288de274cadc4a10815ab0cd3a18bd56ec90a",
    "native/_weak.dylib": "0961ef098204980f8c18b2aed19eb3a8c952b3121e4c48706cd6f733eee7ce68",
    "native/_pyweak.cpython-314-darwin.so": "4e37ec4990f0aef0246cfe8753c609b71b2a5461b49174705bbf5e568cbc519c",
}


def kernel():
    if sys.version_info[:2] != (3, 14) or not sys.flags.isolated:
        raise RuntimeError
    root = Path.cwd().parent / "soul-acquired-operators/local_soul"
    for name, pin in PINS.items():
        path = root / name
        if path.resolve() != path or path.stat().st_size > 1024*1024:
            raise RuntimeError
        raw = path.read_bytes()
        if sha256(raw).hexdigest() != pin:
            raise RuntimeError
        if name == "native_math.py":
            source = raw
    # Execute only authenticated bytes, bypassing sibling import paths and
    # cached .pyc files. The named native library must already be installed.
    module = ModuleType("souldex_pinned_weak")
    module.__file__ = str(root / "native_math.py")
    exec(compile(source, module.__file__, "exec"), vars(module))
    details = module.backend_details()
    if not (details["native"] and details["binary_bridge"] and not details["approximate"]):
        raise RuntimeError
    return module


def replay(request):
    if (type(request) is not dict or set(request) != {"scope", "observations"}
            or request["scope"] not in SCOPES):
        raise ValueError
    scope, events = request["scope"], request["observations"]
    if (type(events) is not list or len(events) > 16 or any(
            type(e) is not dict or set(e) != {"scope", "ok"} or e["scope"] not in SCOPES
            or type(e["ok"]) is not bool for e in events)):
        raise ValueError
    core = kernel()
    first = second = heat = supplied = discarded = F(0)
    count, latest = 0, None
    for event in events:
        if event["scope"] != scope:
            continue
        count += 1
        latest = event["ok"]
        drive = F(4 if latest else -4, 3)
        carrier, first, h1 = core.contact(drive, first)
        spent, second, h2 = core.contact(carrier, second)
        heat += h1+h2
        supplied += drive*drive/2
        discarded += spent*spent/2
    remaining = (first*first + second*second)/2
    if heat < 0 or supplied != remaining + heat + discarded:
        raise ArithmeticError
    signal = (min(first, second) if min(first, second) > 0 else
              max(first, second) if max(first, second) < 0 else F(0))
    state = dict(scope=scope, observations=count, latest=latest, contacts=2*count,
                 first=str(first), second=str(second), signal=str(signal),
                 heat=str(heat), supplied=str(supplied), discarded=str(discarded),
                 remaining=str(remaining))
    return dict(ok=True, active=scope != "structure" and latest is True and signal > 0,
                state=state, backend=core.backend_name(), version=VERSION)


if __name__ == "__main__":
    try:
        payload = sys.stdin.buffer.read(8193)
        if len(payload) > 8192:
            raise ValueError
        result = replay(json.loads(payload))
    except Exception:
        result = dict(ok=False, active=False)
    print(json.dumps(result, separators=(",", ":")))
