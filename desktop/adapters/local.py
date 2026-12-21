"""One owned, egress-restricted Ollama instance. No daemon adoption, pulls or redirection."""
import hashlib, http.client, json, os, pathlib, resource, socket, subprocess, sys, tempfile, time
from contextlib import contextmanager

P = pathlib.Path
OLLAMA = P("/opt/homebrew/bin/ollama")
MODELS = P.home() / ".ollama/models"
MODEL = "gemma4:12b"
PIN = "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b"
BINARY = "7a5af6d99326bc535752cf9690f743f096f1320847e5ae653cabf5a77bf23bfb"


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def identity(full=True):
    mf = MODELS / "manifests/registry.ollama.ai/library/gemma4/12b"
    require(not mf.is_symlink() and digest(mf) == PIN, "model pin mismatch")
    require(digest(OLLAMA) == BINARY, "runtime pin mismatch")
    m = json.loads(mf.read_bytes())
    blobs = [m["config"], *m["layers"]]
    for b in blobs:
        f = MODELS / "blobs" / b["digest"].replace(":", "-")
        require(
            not f.is_symlink() and f.stat().st_size == b["size"],
            "weight extent mismatch",
        )
        if full:
            require(digest(f) == b["digest"][7:], "weight hash mismatch")
    return {
        "model": MODEL,
        "digest": PIN,
        "binary": BINARY,
        "runtime": "0.30.10",
        "blobs": [i["digest"][7:] for i in blobs],
        "embedded_tokenizer_weight": next(
            b["digest"][7:] for b in blobs if b["mediaType"].endswith(".model")
        ),
    }


def pressure():
    return int(
        subprocess.check_output(
            ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"]
        )
    )


def api(port, path, data=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
    c.request(
        "POST" if data is not None else "GET",
        path,
        json.dumps(data).encode() if data is not None else None,
        {"Content-Type": "application/json", "Connection": "close"},
    )
    r = c.getresponse()
    require(r.status == 200, "Ollama refused local request (%s)" % r.status)
    return r


PROFILE = """(version 1)
(allow default)
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket) (remote unix-socket))
(deny file-read* file-write* (subpath (param "PROJECT")) (subpath (param "PRIVATE")))
(deny file-read* file-write* (subpath (param "STATE")))
(deny file-write* (subpath (param "MODELS")))
(deny file-read* (subpath (param "SECRETS")))
"""


@contextmanager
def runtime():
    identity()
    require(pressure() == 1, "Memory pressure elevated. Dedicated model load paused.")
    with tempfile.TemporaryDirectory(prefix="local-") as home:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = dict(
            HOME=home,
            TMPDIR=home,
            PATH="/usr/bin:/bin:/opt/homebrew/bin",
            OLLAMA_MODELS=str(MODELS),
            OLLAMA_HOST=f"127.0.0.1:{port}",
            OLLAMA_NO_CLOUD="1",
            OLLAMA_NUM_PARALLEL="1",
            OLLAMA_MAX_LOADED_MODELS="1",
            OLLAMA_CONTEXT_LENGTH="8192",
            OLLAMA_KEEP_ALIVE="5m",
            OLLAMA_DEBUG="0",
        )
        proc = subprocess.Popen(
            [
                "/usr/bin/sandbox-exec",
                "-D",
                "PROJECT=" + str(P(__file__).resolve().parents[2]),
                "-D",
                "PRIVATE=" + str(P.home() / ".codex"),
                "-D",
                "STATE=" + str(P.home() / ".souldex"),
                "-D",
                "MODELS=" + str(MODELS),
                "-D",
                "SECRETS=" + str(P.home() / ".ssh"),
                "-p",
                PROFILE,
                str(OLLAMA),
                "serve",
            ],
            cwd=home,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            for _ in range(100):
                require(proc.poll() is None, "sandboxed server failed to start")
                try:
                    version = json.load(api(port, "/api/version"))["version"]
                    break
                except ConnectionRefusedError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("server start timeout")
            require(version == "0.30.10", "unsupported runtime")
            models = json.load(api(port, "/api/tags"))["models"]
            require(
                any(m["name"] == MODEL and m["digest"] == PIN for m in models),
                "local model unavailable",
            )
            info = json.load(api(port, "/api/show", {"model": MODEL, "verbose": False}))
            for meta in (info, info.get("details", {})):
                require(
                    not meta.get("remote_model") and not meta.get("remote_host"),
                    "remote model refused",
                )
            require(
                info["details"]["quantization_level"] == "Q4_K_M",
                "quantization changed",
            )
            yield port, proc
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def generate(port, proc, q):
    start = time.monotonic()
    require(
        proc.poll() is None and q["model"] == MODEL and q["digest"] == PIN,
        "model pin or process changed",
    )
    require(0 < q["max_output"] <= 2048 and 0 < q["max_input"] <= 8192, "context limit")
    args = {
        "model": MODEL,
        "messages": [{"role": "user", "content": q["prompt"]}],
        "think": False,
        "stream": True,
        "format": q["schema"],
        "keep_alive": "5m",
        "options": {
            "num_ctx": 8192,
            "num_predict": q["max_output"],
            "seed": q["seed"],
            "temperature": 0.2,
            "top_k": 64,
            "top_p": 0.95,
            "repeat_penalty": 1.1,
        },
    }
    with api(port, "/api/chat", args) as stream:
        parts = []
        first = None
        size = 0
        while True:
            line = stream.readline(131073)
            require(0 < len(line) <= 131072, "incomplete model stream")
            obj = json.loads(line)
            msg = obj.get("message", {})
            require(
                not obj.get("error")
                and not msg.get("tool_calls")
                and not msg.get("thinking"),
                "unexpected model event",
            )
            text = msg.get("content", "")
            if text and first is None:
                first = time.monotonic() - start
            size += len(text.encode())
            require(size <= 65536, "model payload limit")
            parts.append(text)
            if obj.get("done"):
                break
    require(proc.poll() is None and first is not None, "empty or disconnected stream")
    return {
        "text": "".join(parts),
        "first_ms": round(first * 1000),
        "input": obj["prompt_eval_count"],
        "output": obj["eval_count"],
        "finish": obj["done_reason"],
        "load_ns": obj.get("load_duration", 0),
        "prefill_ns": obj["prompt_eval_duration"],
        "decode_ns": obj["eval_duration"],
        "wall_ms": round(1000 * (time.monotonic() - start)),
    }


def main():
    if sys.argv[1:] == ["identity"]:
        print(json.dumps(identity()))
        return
    if sys.argv[1:] == ["check-sandbox"]:
        with tempfile.TemporaryDirectory() as d:
            d = P(d).resolve()
            project = d / "project"
            state = d / ".souldex"
            project.mkdir(mode=0o700)
            state.mkdir(mode=0o700)
            probes = [project / "canary", state / "canary"]
            for probe in probes:
                probe.write_bytes(os.urandom(32))
            allowed = d / "allowed"
            allowed.write_bytes(b"allowed")
            cmd = [
                "/usr/bin/sandbox-exec",
                "-D",
                "PROJECT=" + str(project),
                "-D",
                "PRIVATE=" + str(project),
                "-D",
                "STATE=" + str(state),
                "-D",
                "MODELS=" + str(project),
                "-D",
                "SECRETS=" + str(project),
                "-p",
                PROFILE,
            ]
            test = """import sys
for path in sys.argv[2:]:
    for mode in ["rb", "wb"]:
        try: open(path, mode)
        except PermissionError: continue
        raise RuntimeError("sandbox denial missing")
with open(sys.argv[1], 'rb') as stream:
    assert stream.read() == b'allowed'"""
            subprocess.run(
                [*cmd, sys.executable, "-IB", "-c", test, str(allowed), *map(str, probes)],
                env={},
                cwd="/tmp",
                check=True,
                timeout=5,
            )
        return
    q = json.load(sys.stdin)
    # Charge this independent token audit as non-model orchestration.
    sys.path.insert(0, str(P(__file__).resolve().parents[1] / "evaluation"))
    import tokencheck

    expected = tokencheck.prompt_tokens(q["prompt"])
    if expected > q["max_input"]:
        print(json.dumps({"no_allowance": True, "required": expected}))
        return
    with runtime() as (port, proc):
        t = time.monotonic_ns()
        obj = json.load(
            api(
                port,
                "/api/generate",
                {
                    "model": MODEL,
                    "stream": False,
                    "keep_alive": "5m",
                    "options": {"num_ctx": 8192},
                },
            )
        )
        require(
            obj.get("done")
            and obj.get("done_reason") == "load"
            and not obj.get("response"),
            "preload failed",
        )
        cold_ns = time.monotonic_ns() - t
        slots = json.load(api(port, "/api/ps"))["models"]
        require(
            len(slots) == 1
            and slots[0]["digest"] == PIN
            and slots[0]["context_length"] == 8192,
            "allocation drift",
        )
        result = generate(port, proc, q)
        result.update(
            cold_ns=cold_ns,
            accelerator_bytes=slots[0]["size_vram"],
            runtime_bytes=slots[0]["size"],
            digest=PIN,
            seed=q["seed"],
            prompt_sha256=hashlib.sha256(q["prompt"].encode()).hexdigest(),
            output_sha256=hashlib.sha256(result["text"].encode()).hexdigest(),
        )
    result["rendered_input"] = expected
    result["output_audit"] = tokencheck.audit_output(
        result["text"], result["output"], result["finish"]
    )
    u = resource.getrusage(resource.RUSAGE_CHILDREN)
    result.update(
        model_cpu_ms=round(1000 * (u.ru_utime + u.ru_stime)),
        model_peak_bytes=u.ru_maxrss,
    )
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(
            json.dumps(
                {"error": str(e) if type(e) is RuntimeError else type(e).__name__}
            ),
            flush=True,
        )
        sys.exit(1)
