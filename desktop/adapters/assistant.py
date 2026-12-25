"""Embedded private local chat worker. JSON lines only, one generation at a time."""
import ctypes
from dataclasses import dataclass, replace
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time


HOME = Path(pwd.getpwuid(os.getuid()).pw_dir)
STORE = HOME / ".ollama/models"
STATE = Path(os.environ.get("SOULDEX_PRIVATE_STATE", str(HOME / ".souldex")))
HOMEBREW = next((Path(p) for p in ("/opt/homebrew/bin/ollama", "/usr/local/bin/ollama")
                 if Path(p).is_file()), Path("/opt/homebrew/bin/ollama"))
BINARY = "7a5af6d99326bc535752cf9690f743f096f1320847e5ae653cabf5a77bf23bfb"
# The setup kit puts this Ollama into the app, so nobody has to install the right version.
# tools/setup-kit/tools/ollama_runtime.py has the same table.
OWN_FILES = {
    "ollama": BINARY,
    "lib/ollama/llama-server": "31d4fbcbaf9d02d5e74426df9eb49b23b7109e0b37b70a2afdb99ce5b46675cf",
    "LICENSE": "5934ed2ce0d15154bcdb9c85203210abac0da4314af34081e36df4599f90b226",
}
# Only the native code names the folder, as the one argument of this program. No page,
# request or environment variable can. A build without the kit has no such folder and
# uses Homebrew's program. A damaged copy is refused, and nothing else takes its place.
OWN = Path(sys.argv[1]) if sys.argv[0] == "-c" and len(sys.argv) == 2 and os.path.lexists(sys.argv[1]) else None
OLLAMA = OWN / "ollama" if OWN else HOMEBREW
# Preserve the original manifest checks for previous installations. Other
# local models are validated below and bound to a digest for this session.
PINS = {
    "gemma4:12b": "6114515d63c17436a7c0417d82820ac65ad643e2806c5a3c89cb62846436ed0b",
    "qwen3:14b": "bdbd181c33f2ed1b31c972991882db3cf4d192569092138a7d29e973cd9debe8",
    "qwen3:4b-instruct": "0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0",
}
# A bounded CPU query-expansion route was verified on this exact pack
# and Apple silicon hardware. Ordinary chat and other packs keep their
# existing admission policy.
CPU_LIBRARY_TERMS_PIN = PINS["gemma4:12b"]
LIBRARY_PURPOSES = ("library_terms", "library_answer")
PROFILE = """(version 1)
(allow default)
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket) (remote unix-socket))
(deny file-read* file-write* (subpath (param "HOME")))
(deny file-read* file-write* (subpath (param "STATE")))
(allow file-read* (subpath (param "STORE")))
(deny file-write* (subpath (param "STORE")))
"""
# The installed app lies inside the account's home, which the lines above close.
OWN_PROFILE = """(allow file-read* (subpath (param "OWN")))
(deny file-write* (subpath (param "OWN")))
"""


def model_sandbox_command():
    # The native broker supplies the resolved private root. Keep the real
    # account-home restriction even for an isolated launcher home.
    own = ["-D", f"OWN={OWN}", "-p", PROFILE + OWN_PROFILE] if OWN else ["-p", PROFILE]
    return ["/usr/bin/sandbox-exec", "-D", f"HOME={HOME}", "-D", f"STORE={STORE}",
            "-D", f"STATE={STATE}", *own]


def program_folder():
    """Where Ollama keeps its own key and files.

    The sandbox closes the account's home. The setup kit gives the app a temporary
    folder inside that home, and there Ollama ends right after its start.
    """
    usual = Path(tempfile.gettempdir()).resolve()
    closed = any(usual.is_relative_to(Path(place).resolve()) for place in (HOME, STATE))
    return "/private/tmp" if closed else str(usual)


CONTEXT = 8192
LIMIT = 512 * 1024
PREDICT = {"chat": 4096, "writing": 3584, "route": 384, "build": 6144, "repair": 6144,
           "style": 6144, "logic": 6144, "project_plan": 384, "project_probe": 384, "project_edit": 3072,
           "project_roadmap": 1600, "project_manifest": 2000, "project_blueprint": 2000, "project_file": 4000, "project_dependencies": 800,
           "project_patch": 1200, "project_extend": 1200, "project_css": 1200, "project_replan": 750,
           "illustration": 4608, "data_plan": 1152, "data_select": 96, "data_review": 1152,
           "data_terms": 256, "data_step": 1792, "data_conclude": 1152, "orchestrate": 480, "public_terms": 112,
           "library_terms": 256, "library_answer": 1024}
APP = ("title", "summary", "html", "css", "js")
SCOPES = {"style": ("summary", "css"), "logic": ("summary", "js")}


def record(**fields):
    return dict(type="object", properties=fields, additionalProperties=False, required=list(fields))


STRING = {"type": "string"}

ORCHESTRATE = record(
    steps={"type": "array", "minItems": 1, "maxItems": 7, "items": record(
        tool={"type": "string", "enum": ["research", "photo", "draw", "math", "project", "build",
                                          "writing", "inspect", "chat", "read", "recall", "data"]},
        argument=STRING)},
    format={"type": "string", "enum": ["none", "pdf", "docx", "xlsx", "pptx"]},
    scope={"type": "string", "enum": ["style", "structure", "logic"]})


def bounded_string(length):
    return {"type": "string", "minLength": 1, "maxLength": length}


def integer_between(low, high):
    return {"type": "integer", "minimum": low, "maximum": high}


def enum(*names):
    return {"type": "string", "enum": list(names)}


DATA_PLAN = record(
    kind=enum("query", "search", "summary", "overview", "investigate", "clarify"), table=STRING,
    join=STRING, left=STRING, right=STRING,
    filters={"type": "array", "maxItems": 16, "items": record(
        column=STRING, op=enum("=", "!=", "<", ">", "<=", ">=", "contains", "is_null", "not_null"),
        value=STRING)},
    group={"type": "array", "maxItems": 10, "items": STRING},
    metrics={"type": "array", "maxItems": 12, "items": record(
        op=enum("sum", "count", "distinct", "avg", "min", "max", "median", "stddev", "missing",
                "sum_expr", "calculate", "correlation", "forecast", "t_test", "quantile", "variance", "regression"), column=STRING, other=STRING)},
    sort=STRING, descending={"type": "boolean"}, limit=integer_between(0, 100),
    terms=STRING, explain={"type":"boolean"}, format=enum("none", "docx", "pdf", "xlsx", "pptx"))


DATA_STEP = record(
    action=enum("explore", "finish", "clarify"),
    title=bounded_string(180), sql=STRING, program=STRING, terms=STRING)

DATA_CONCLUDE = record(
    findings={"type": "array", "minItems": 1, "maxItems": 6, "items": record(
        text=bounded_string(460), steps={"type": "array", "maxItems": 48,
                                        "items": {"type": "integer", "minimum": 1}},
        ids={"type": "array", "maxItems": 12, "items": integer_between(1, 48)})})


COLOR = {"type": "string", "pattern": "^#[0-9A-Fa-f]{6}$"}
ILLUSTRATION = record(
    title=bounded_string(90), description=bounded_string(300),
    aspect={"type": "string", "enum": ["square", "landscape", "portrait", "wide"]},
    finish={"type": "string", "enum": ["flat", "paper", "luminous", "cutout"]},
    background=COLOR, horizon=COLOR,
    layers={"type": "array", "minItems": 3, "maxItems": 96, "items": record(
        shape={"type": "string", "enum": ["ellipse", "rect", "polygon", "curve", "line",
                                          "stroke", "brush", "glow", "spray", "rays", "star"]},
        color=COLOR, opacity=integer_between(1, 100),
        data={"type": "array", "minItems": 4, "maxItems": 72, "items": integer_between(-1800, 2400)})},
    labels={"type": "array", "minItems": 0, "maxItems": 8, "items": record(
        text=bounded_string(64), color=COLOR, x=integer_between(0, 1600),
        y=integer_between(0, 1600), size=integer_between(10, 180))})
PLAN = record(action={"type": "string", "enum": ["answer", "edit", "check"]},
              plan=STRING, search=STRING)
# Match the browser worker at decoding time. Stored checks use a separate
# normalized representation so replays never need another model request.
CONTROL = {"type": "string", "minLength": 1, "maxLength": 160}
KEYS = ["Enter", "Escape", "Tab", "Space", "Backspace", "Delete", "ArrowDown",
        "ArrowLeft", "ArrowRight", "ArrowUp", "Home", "End", "PageUp", "PageDown"]
STEP = {"anyOf": [
    record(action={"type": "string", "enum": ["click"]}, target=CONTROL),
    record(action={"type": "string", "enum": ["fill", "select"]},
           target=CONTROL, value={"type": "string", "minLength": 1, "maxLength": 600}),
    record(action={"type": "string", "enum": ["press"]},
           target=CONTROL, value={"type": "string", "enum": KEYS}),
    record(action={"type": "string", "enum": ["see", "gone"]},
           expectedText={"type": "string", "minLength": 2, "maxLength": 160}),
    record(action={"type": "string", "enum": ["reload", "restart"]}),
]}
EXECUTION = record(kind={"type": "string", "enum": ["server", "static", "command", "library"]},
                   command={"type": "array", "items": STRING, "maxItems": 14},
                   usesModel={"type": "boolean"},
                   steps={"type": "array", "items": STEP, "maxItems": 24})
PATCH = record(edits={"type":"array","minItems":0,"maxItems":6,"items":record(find=STRING,content=STRING)})
# Large existing files are referenced by a small literal anchor. An
# insertion pays for the new code once, never for a copy of the old body.
EXTENSION = record(edits={"type": "array", "minItems": 1, "maxItems": 6,
                          "items": record(
                              op={"type": "string", "enum": ["insert_after", "insert_before", "append", "replace"]},
                              find={"type": "string", "maxLength": 300}, content=STRING)})
REPLAN = record(path=STRING, purpose=STRING)
ROADMAP = record(
    architecture=STRING, design=STRING,
    milestones={"type": "array", "minItems": 2, "maxItems": 12, "items": record(
        title=STRING, objective=STRING, proof=STRING,
        requirements={"type": "array", "minItems": 1, "maxItems": 64,
                      "items": {"type": "integer", "minimum": 1, "maximum": 64}})})
DEPENDENCIES = record(packages={"type": "array", "maxItems": 32,
                                "items": record(name=STRING, specifier=STRING)})
MANIFEST = record(summary=STRING, execution=EXECUTION, files={
    "type": "array", "minItems": 1, "maxItems": 32,
    "items": record(path=STRING, purpose=STRING)
})
BLUEPRINT = record(**MANIFEST["properties"], connections={
    "type": "array", "maxItems": 32,
    "items": record(caller=STRING, provider=STRING, contract=STRING)
})
EDIT = record(summary=STRING, edits={
    "type": "array", "minItems": 1, "maxItems": 16,
    "items": record(path=STRING,
                    op={"type": "string", "enum": ["replace", "insert_before", "insert_after", "append", "create", "write", "delete", "move", "read"]},
                    find=STRING, content=STRING)
})


class Failure(Exception):
    """Only fixed public failure reasons may be relayed to the caller."""


class EmptyOutput(Failure):
    """A completed request can consume tokens without returning usable text."""
    def __init__(self, terminal, elapsed):
        super().__init__("empty_model_output")
        self.cost = {"elapsedMs": elapsed, "truncated": terminal.get("done_reason") == "length"}
        for source, key in (("prompt_eval_count", "inputTokens"), ("eval_count", "outputTokens")):
            n = terminal.get(source)
            if type(n) is int and n >= 0:
                self.cost[key] = n


class BrokenOutput(Failure):
    """The model wrote half a character, and the local server dropped the whole
    answer because of it. A second try writes other words."""
    def __init__(self):
        super().__init__("broken_model_output")


def require(ok, reason="Local model unavailable"):
    if not ok:
        raise Failure(reason)


GIB = 1 << 30
# People can download two packs. The larger one writes the better Hebrew and
# needs this much memory. Below it, only the user can choose that pack.
SMALL_PACK, LARGE_PACK = "qwen3:4b-instruct", "gemma4:12b"
LARGE_PACK_MEMORY = 24 * GIB
# This pack contains a helper model that guesses the next words. In Hebrew most
# guesses are wrong, and writing takes half as long again as without it.
PACK_OPTIONS = {PINS[LARGE_PACK]: {"draft_num_predict": 0}}
# The time limits below were set with the small pack. Every word of a larger
# model takes longer, in proportion to the weights that have to be read for it.
PACED_BYTES = 2_500_000_000


def suggested_pack(memory, hebrew):
    return LARGE_PACK if hebrew and memory >= LARGE_PACK_MEMORY else SMALL_PACK


def unprompted(name, memory):
    """Whether this model may be suggested or chosen without the user."""
    return name != LARGE_PACK or memory >= LARGE_PACK_MEMORY


PART = r"[a-z0-9][a-z0-9_.-]{0,63}"
TAG = re.compile(rf"(?:{PART}/)?{PART}:{PART}", re.ASCII)
MEDIA = "application/vnd.ollama.image."


def sysctl(key):
    if sys.platform != "darwin":
        return None
    try:
        value = ctypes.c_uint64()
        size = ctypes.c_size_t(ctypes.sizeof(value))
        if ctypes.CDLL(None).sysctlbyname(key, ctypes.byref(value), ctypes.byref(size), None, 0) == 0:
            return value.value
    except (OSError, AttributeError):
        pass


@dataclass(frozen=True)
class Hardware:
    memory: int
    cores: int
    pressure: int

    @classmethod
    def current(cls):
        memory = sysctl(b"hw.memsize")
        if not memory:
            try:
                memory = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
            except (ValueError, OSError, AttributeError):
                memory = 0
        return cls(memory, sysctl(b"hw.perflevel0.physicalcpu") or os.cpu_count() or 2,
                   sysctl(b"kern.memorystatus_vm_pressure_level") or 0)

    def capacity(self, size):
        # Budget for resident weights, the OS and other open apps before
        # growing KV storage. These are ceilings, not model context claims.
        room = self.memory - size - max(3 * GIB, self.memory // 5)
        if self.pressure >= 4 or self.memory and room < 2 * GIB:
            return 4096
        if self.pressure >= 2 or room < 6 * GIB:
            return CONTEXT
        return 16384 if room < 20 * GIB else 32768


@dataclass(frozen=True)
class Model:
    name: str
    digest: str
    size: int
    quant: str
    files: tuple


def file_identity(meta):
    return (meta.st_dev, meta.st_ino, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns)


def local_file(path, size=None):
    # Never let manifest content choose a filesystem path. Reject symlinked
    # parents, devices, directories and partially downloaded weights.
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode) and (size is None or meta.st_size == size))
    return file_identity(meta)


def runtime_files():
    """The programs that may run a model, each with its fixed digest."""
    if not OWN:
        return {OLLAMA.resolve(strict=True): BINARY}
    # An added file, a missing one or a link refuses the whole copy.
    found = {str(p.relative_to(OWN)) for p in OWN.rglob("*") if p.is_symlink() or not p.is_dir()}
    require(stat.S_ISDIR(OWN.lstat().st_mode) and found == set(OWN_FILES), "Local runtime changed")
    return {OWN / name: digest for name, digest in OWN_FILES.items()}


def blob(layer):
    digest, size = layer["digest"], layer["size"]
    require(type(size) is int and size >= 0 and re.fullmatch(r"sha256:[a-f0-9]{64}", digest))
    path = STORE / "blobs" / digest.replace(":", "-")
    return path, local_file(path, size)


def manifest_path(name):
    canonical = name if "/" in name else "library/" + name
    return STORE / "manifests/registry.ollama.ai" / canonical.replace(":", "/")


def list_entry(name):
    """The original entry of a model in Ollama's list, and the digest of the file that holds it.

    Since version 0.40, Ollama writes the entry with one more layer, which names the original entry.
    Everything else has to be equal, so this never leads to other files.
    """
    raw = manifest_path(name).read_bytes()
    listed = hashlib.sha256(raw).hexdigest()
    doc = json.loads(raw)
    require(doc["layers"])
    if doc["layers"][-1]["mediaType"] == "application/vnd.docker.distribution.manifest.v2+json":
        require(json.dumps(doc, separators=(",", ":")).encode() == raw)
        path, info = blob(doc["layers"].pop())
        require(info[2] <= 65536)
        raw = path.read_bytes()
        require("sha256-" + hashlib.sha256(raw).hexdigest() == path.name and json.loads(raw) == doc)
    return raw, doc, listed


def local_model(name):
    if type(name) is not str or not TAG.fullmatch(name) or "cloud" in name or name.startswith("library/"):
        return None
    path = manifest_path(name)
    try:
        require(path.resolve(strict=True) == path and (STORE / "blobs").resolve(strict=True) == STORE / "blobs")
        identity = local_file(path)
        require(identity[2] <= 65536)
        raw, doc, _ = list_entry(name)
        digest = hashlib.sha256(raw).hexdigest()
        require(name not in PINS or PINS[name] == digest)
        require(doc["schemaVersion"] == 2 and 1 <= len(doc["layers"]) <= 32)
        config, meta = blob(doc["config"])
        require(meta[2] <= 262144)
        payload = config.read_bytes()
        require(hashlib.sha256(payload).hexdigest() == doc["config"]["digest"][7:])
        cfg = json.loads(payload)
        for src in (doc, cfg):
            require(not any(src.get(k) for k in ("remote_host", "remote_model", "remote", "cloud")))
        require(cfg["model_format"] == "gguf" and doc.get("runner", "llamacpp") == "llamacpp")
        require(not re.search(r"embed|bert|rerank|clip", cfg["model_family"], re.I))
        require(re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", cfg["file_type"]))
        files, weights = [identity, meta], 0
        for layer in doc["layers"]:
            # No built-in system prompt, stored conversations, adapters,
            # custom executables or embedded external service configuration.
            kind = layer["mediaType"].removeprefix(MEDIA)
            require(layer["mediaType"].startswith(MEDIA) and kind in (
                "model", "projector", "draft", "license", "template", "params"))
            file, info = blob(layer)
            files.append(info)
            if kind == "model":
                with file.open("rb") as stream:
                    require(stream.read(4) == b"GGUF")
                weights += 1
            if kind in ("template", "params"):
                require(info[2] <= 262144)
                require(hashlib.sha256(file.read_bytes()).hexdigest() == layer["digest"][7:])
        require(weights == 1)
        return Model(name, digest, len(raw) + sum(item[2] for item in files[1:]), cfg["file_type"], tuple(files))
    except (Failure, AttributeError, KeyError, OSError, TypeError, ValueError, RuntimeError):
        return None


def same_package(old, new):
    return replace(new, files=()) == replace(old, files=()) and len(new.files) == len(old.files)


def same_content(old, new):
    """Whether files with a new identity still hold what this session has accepted.

    Fetching a package again gives its files new times or new inodes. Every
    such file is read once and compared with the digest that the unchanged
    manifest pins for it. A file that changes meanwhile is refused.
    """
    try:
        require(same_package(old, new))
        path = manifest_path(new.name)
        raw, doc, listed = list_entry(new.name)
        require(hashlib.sha256(raw).hexdigest() == new.digest)
        parts = [(path, listed)] + [
            (STORE / "blobs" / part["digest"].replace(":", "-"), part["digest"][7:])
            for part in (doc["config"], *doc["layers"])]
        require(len(parts) == len(new.files))
        for (path, digest), before, now in zip(parts, old.files, new.files):
            if before == now:
                continue
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
                require(file_identity(os.fstat(stream.fileno())) == now)
                require(hashlib.file_digest(stream, "sha256").hexdigest() == digest)
                require(file_identity(os.fstat(stream.fileno())) == now)
        return local_model(new.name) == new
    except (Failure, AttributeError, KeyError, OSError, TypeError, ValueError):
        return False


def installed(model):
    return local_model(model) is not None


@dataclass(frozen=True)
class Generation:
    model: str
    purpose: str
    messages: list
    ceiling: int
    schema: object
    temperature: float
    seed: object
    data_recovery: bool = False


def library_answer_schema(messages):
    # A dedicated one-question input. The native library binds the notes to
    # the reader and rechecks them on save. Tokens and IDs stay out of the prompt.
    invalid = "Invalid library question"
    require([m["role"] for m in messages] == ["system", "user"] and messages[0]["content"].strip(), invalid)

    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), invalid)
        return obj

    try:
        data = json.loads(messages[1]["content"], object_pairs_hook=unique)
        require(type(data) is dict and set(data) == {"question", "notes"} and
                type(data["question"]) is str and data["question"].strip(), invalid)
        notes = data["notes"]
        require(type(notes) is list and 1 <= len(notes) <= 6, invalid)
        for index, note in enumerate(notes, 1):
            require(type(note) is dict and set(note) == {"source", "title", "body"} and
                    type(note["source"]) is int and note["source"] == index and
                    type(note["title"]) is str and 0 < len(note["title"].encode()) <= 256 and
                    type(note["body"]) is str and 0 < len(note["body"].encode()) <= 4096, invalid)
    except (ValueError, RecursionError):
        raise Failure(invalid) from None
    return record(body=bounded_string(1024), evidence={
        "type": "array", "minItems": 1, "maxItems": len(notes),
        "items": record(source=integer_between(1, len(notes)), quote=bounded_string(1024))})


def generation(q):
    """Validate the product protocol and decide output constraints independently of the backend."""
    fields = {"op", "id", "model", "purpose", "messages"}
    # The same start value would write the same broken character again.
    again = q.get("retry") is True and q.get("op") == "generate" and q.get("purpose") in ("chat", "writing")
    if again:
        q = {key: value for key, value in q.items() if key != "retry"}
    require(set(q) == fields or
            (set(q) == fields | {"chatBudget"} and q["purpose"] == "chat"
             and q["chatBudget"] in ("compact", "recover")) or
            (set(q) == fields | {"dataRecovery"} and q["op"] == "generate"
             and type(q["purpose"]) is str and q["purpose"].startswith("data_")
             and q["dataRecovery"] is True), "Invalid request")
    purpose, messages, model = q["purpose"], q["messages"], q["model"]
    require(type(model) is str and TAG.fullmatch(model) and type(purpose) is str and purpose in PREDICT,
            "Unsupported local model or task")
    require(type(messages) is list and 1 <= len(messages) <= 128 and all(
        type(m) is dict and set(m) == {"role", "content"} and
        m["role"] in ("system", "user", "assistant") and type(m["content"]) is str and
        "\x00" not in m["content"] for m in messages) and messages[-1]["content"].strip(),
        "Invalid conversation")
    require(sum(len(m["content"].encode()) for m in messages) <= 256 * 1024,
            "Conversation too long")
    schema = None
    seed = None if purpose in ("chat", "route") else 42
    temperature = {"chat": .5, "route": 0., "writing": .18, "illustration": .4, "orchestrate": 0.}.get(purpose, .2)
    if purpose.startswith("project_"):
        temperature = 0.
        if purpose not in ("project_file", "project_css"):
            schema = {"project_plan": PLAN, "project_probe": "json",
                      "project_edit": EDIT, "project_manifest": MANIFEST, "project_blueprint": BLUEPRINT, "project_roadmap": ROADMAP,
                      "project_patch": PATCH, "project_extend": EXTENSION, "project_replan": REPLAN,
                      "project_dependencies": DEPENDENCIES}[purpose]
    elif purpose == "illustration":
        schema = ILLUSTRATION
    elif purpose == "public_terms":
        schema = record(query=bounded_string(105), subject=bounded_string(64))
        temperature, seed = 0., 42
    elif purpose == "library_terms":
        # Only lexical candidates leave the isolated question prompt.
        schema = record(queries={"type": "array", "maxItems": 2, "items": bounded_string(256)})
        temperature, seed = 0., 42
    elif purpose == "library_answer":
        schema = library_answer_schema(messages)
        temperature, seed = 0., 42
    elif purpose == "data_terms":
        # The model only binds untrusted documents to operands. The client
        # validates them against sources and performs exact pricing.
        def optional(t):
            return {"type": [t, "null"]}
        schema = record(demand=optional("integer"), periods=optional("integer"),
                        pack=optional("integer"), price=optional("number"),
                        limit=optional("integer"), currency=optional("string"),
                        deadline=optional("string"))
        temperature, seed = 0., 42
    elif purpose in ("data_review", "data_select"):
        ids = {"type": "array", "maxItems": 2 if purpose == "data_select" else 12,
               "items": integer_between(1, 48)}
        schema = record(ids=ids) if purpose == "data_select" else record(
            findings={"type": "array", "minItems": 1, "maxItems": 6,
                      "items": record(text=bounded_string(460), ids=ids)})
        temperature, seed = 0., 42
    elif purpose in ("data_plan", "data_step", "data_conclude"):
        schema = {"data_plan": DATA_PLAN, "data_step": DATA_STEP, "data_conclude": DATA_CONCLUDE}[purpose]
        temperature, seed = 0., 42
    elif purpose == "orchestrate":
        schema = ORCHESTRATE
    elif purpose == "route":
        schema = "json"
    elif purpose not in ("chat", "writing"):
        schema = record(**{k: STRING for k in SCOPES.get(purpose, APP)})
    if again and seed is not None:
        seed += 1
    ceiling = PREDICT[purpose]
    # A load recommendation can select only a bounded chat profile. Long
    # prompts and structured work keep their normal output allowance.
    if q.get("chatBudget") == "recover":
        ceiling = 5120
    elif (q.get("chatBudget") == "compact" and messages[-1]["role"] == "user"
          and len(messages[-1]["content"].encode()) <= 512 and prompt_cost(messages) < 3000):
        ceiling = 2048
    return Generation(model, purpose, messages, ceiling, schema, temperature, seed,
                      data_recovery=q.get("dataRecovery", False))


def prompt_cost(messages):
    # A conservative sizing estimate, never billed as observed token usage.
    # Non-ASCII scripts and dense source code need more room per character.
    return 96 + sum(12 + (len(m["content"].encode()) + 2) // 3 for m in messages)


def pressure_error(analysis):
    return "data_model_pressure" if analysis else "model_pressure"


class OllamaAdapter:
    """Private backend policy. The product request carries no URL or provider options."""

    def __init__(self):
        self.pins = {}
        self.contexts = {}
        self.active = None
        self.batch = 0
        self.binary = None

    def trust_runtime(self):
        files = runtime_files()
        identity = [local_file(path) for path in files]
        if self.binary != identity:
            for path, digest in files.items():
                with path.open("rb") as stream:
                    require(hashlib.file_digest(stream, "sha256").hexdigest() == digest,
                            "Local runtime changed")
            self.binary = identity

    def resolve(self, name):
        profile = local_model(name)
        if profile is not None:
            known = self.pins.setdefault(name, profile)
            if known != profile and same_content(known, profile):
                known = self.pins[name] = profile
        require(profile is not None and known == profile, "Local model files missing or changed")
        return profile

    def listed(self, name):
        # Discovery stays cheap. A package that was fetched again is listed,
        # and resolve() reads its new files before anything runs with them.
        profile = local_model(name)
        require(profile is not None and same_package(self.pins.setdefault(name, profile), profile))
        return profile

    def discover(self, *, for_probe=False, hebrew=False):
        # No daemon, weight loads, prompts, user preferences or external
        # provider credentials are needed to inventory the local library.
        root = STORE / "manifests/registry.ollama.ai"
        device = Hardware.current()
        found = []
        try:
            self.trust_runtime()
            require(root.resolve(strict=True) == root)
            for publisher in root.iterdir():
                if publisher.is_symlink() or not publisher.is_dir():
                    continue
                prefix = "" if publisher.name == "library" else publisher.name + "/"
                for folder in publisher.iterdir():
                    if folder.is_symlink() or not folder.is_dir():
                        continue
                    for tag in folder.iterdir():
                        try:
                            item = self.listed(prefix + folder.name + ":" + tag.name)
                        except Failure:
                            continue
                        if not device.memory or item.size <= device.memory * 4 // 5:
                            found.append(item)
        except (OSError, Failure, RuntimeError):
            return []

        best = suggested_pack(device.memory, hebrew)

        def priority(model):
            # The pack for this Mac and language leads at every pressure level.
            # Otherwise a new chat could get another model than the last one,
            # only because memory was tight for a moment.
            lead = (not unprompted(model.name, device.memory), model.name != best)
            if device.pressure >= 2:
                return (*lead, model.size, model.name)
            # Inventory checks files without loading them. On constrained
            # hosts, suggest a compact pinned model for an explicit reply
            # test first. Keep normal chat discovery and selection stable.
            target = min(12 * GIB, device.memory // 3) if device.memory else 6 * GIB
            large_probe = (for_probe and device.pressure == 1 and
                           0 < device.memory <= 24 * GIB and
                           model.name in PINS and model.size * 4 >= device.memory)
            return (*lead, device.capacity(model.size) < CONTEXT, model.name not in PINS,
                    large_probe, abs(model.size - target), model.name)
        return [dict(name=model.name, bytes=model.size, automatic=unprompted(model.name, device.memory),
                     recommended=index == 0 and unprompted(model.name, device.memory),
                     maxContext=min(device.capacity(model.size), self.contexts.get(model.name, 32768)),
                     provider="ollama-local")
                for index, model in enumerate(sorted(found, key=priority)[:128])]

    def prepare(self, request, device=None):
        device = device or Hardware.current()
        analysis = request.purpose.startswith("data_")
        require(device.pressure < 4, pressure_error(analysis))
        profile = self.resolve(request.model)
        require(not device.memory or profile.size <= device.memory * 4 // 5,
                "Local model exceeds the available memory budget")
        maximum = min(device.capacity(profile.size), self.contexts.get(profile.name, 32768))
        estimate = prompt_cost(request.messages)
        ceiling = request.ceiling
        if request.purpose in ("chat", "writing"):
            if device.pressure >= 2:
                ceiling = min(ceiling, 2048)
            elif maximum >= 16384 and estimate >= 3000 and ceiling == PREDICT[request.purpose]:
                ceiling = min(6144, ceiling + 1024)
        # Keep the loaded model's context high-water mark for successive
        # requests so short follow-ups can reuse its resident prefix cache.
        previous = self.active[1] if self.active and self.active[0] == profile.name else 0
        # A large model can push a 24 GiB Mac into critical pressure during
        # its first load, before the OS has signalled a warning. Size the KV
        # cache for this structured call instead of a previous chat's peak.
        library = request.purpose in LIBRARY_PURPOSES
        answer = request.purpose == "library_answer"
        # A cold, short structured project-planning call need not reserve the
        # ordinary chat context on a constrained local host. Only select the
        # smaller profile when the complete prompt and requested output fit.
        project_planning = request.purpose in (
            "project_plan", "project_probe", "project_dependencies", "project_replan")
        cold_project = (project_planning and not previous and device.pressure == 1
                        and 0 < device.memory <= profile.size * 4
                        and estimate + max(129, ceiling) <= maximum)
        sized = analysis or library or cold_project
        tight = sized and device.memory > 0 and profile.size * 4 >= device.memory
        cpu_terms = (library and tight and
                     request.model == profile.name == "gemma4:12b" and
                     profile.digest == CPU_LIBRARY_TERMS_PIN and
                     sys.platform == "darwin" and os.uname().machine == "arm64" and
                     device.memory >= 24 * GIB and
                     (sysctl(b"hw.perflevel0.physicalcpu") or 0) >= 6)
        if cpu_terms:
            require(device.pressure == 1, "model_pressure")
            ceiling = min(ceiling, 256)
        compact = sized and (tight or device.pressure >= 2)
        # Short constraint extraction is often the first cold load. It can
        # use the same strict prompt sizing as a retry on constrained hosts.
        strict = (request.data_recovery or cold_project or
                  (compact and (library or request.purpose == "data_terms")))
        if strict:
            # Allocate in 512-token increments with the full output budget.
            needed = estimate + max(129, ceiling)
            require(needed <= maximum, "context_limit")
            context = min(maximum, max(2048, ((needed + 511) // 512) * 512))
        else:
            target = max(4096 if compact else max(CONTEXT, previous), estimate + ceiling)
            context = min(maximum, 1 << (target - 1).bit_length())
        require(estimate + 128 < context, "context_limit")
        batch = 32 if device.pressure >= 2 or device.cores < 4 else (
            128 if device.cores >= 8 and maximum >= 16384 else 64)
        if self.active == (profile.name, context):
            # Another batch size makes the runner load all weights again. A
            # large model raises the pressure itself, so every answer would.
            batch = max(batch, self.batch)
        keep = "30s" if device.pressure >= 2 else "5m"
        if strict:
            batch = 8 if device.pressure >= 2 or device.cores < 6 else 16
            keep = 0 if request.data_recovery or device.pressure >= 2 else "10s"
        elif compact:
            # Allow quick follow-up steps to reuse weights only in normal
            # conditions. Do not pin them through a long analytical scan.
            batch = 16 if device.cores < 6 else 32
            keep = 0 if device.pressure >= 2 else "10s"
        preserve = analysis or strict or answer
        if preserve:
            # Keep the requested output allowance alongside the evidence.
            # A full analytical result must not depend on silent trimming
            # after either hardware sizing or model discovery.
            require(estimate + ceiling <= context, "context_limit")
        if answer:
            # Do not retain a note-bearing prefix after the call.
            keep = 0
        options = dict(num_ctx=context, num_batch=batch,
                       num_predict=min(ceiling, context - estimate), temperature=request.temperature,
                       **PACK_OPTIONS.get(profile.digest, {}))
        if cpu_terms:
            # Avoid another cold Metal/draft allocation for this short task.
            # Admit only the measured context and a normal initial pressure.
            require(strict and context == 2048 and ceiling == 256, "context_limit")
            options["num_batch"] = 16
            options.update(num_gpu=0, use_mmap=True, draft_num_predict=0, num_thread=4)
            keep = 0
        if request.seed is not None:
            options["seed"] = request.seed
        data = dict(model=profile.name, messages=request.messages, stream=True,
                    think=False, keep_alive=keep, options=options)
        if preserve:
            # The runner has the actual model tokenizer. Reject an oversized
            # prompt instead of silently removing evidence or shifting context.
            data.update(truncate=False, shift=False)
        if request.schema is not None:
            data["format"] = request.schema
        return data

    def confirm(self, profile, tags, details):
        raw, _, listed = list_entry(profile.name)
        require(hashlib.sha256(raw).hexdigest() == profile.digest)
        require(any(m["name"] == profile.name and m["digest"] == listed for m in tags))
        for src in (details, details["details"]):
            require(not src.get("remote_host") and not src.get("remote_model"))
        require(details["details"]["quantization_level"] == profile.quant)
        require("completion" in details["capabilities"], "Local model cannot generate text")
        info = details.get("model_info", {})
        capacity = info.get(str(info.get("general.architecture")) + ".context_length")
        if type(capacity) is int and capacity > 0:
            self.contexts[profile.name] = capacity

    def fit(self, data):
        name = data["model"]
        opts = data["options"]
        context = min(opts["num_ctx"], self.contexts.get(name, opts["num_ctx"]))
        room = context - prompt_cost(data["messages"])
        require(room > 128, "context_limit")
        if data.get("truncate") is False:
            # /api/show can reveal a lower model ceiling after prepare().
            require(room >= opts["num_predict"], "context_limit")
        opts.update(num_ctx=context, num_predict=min(room, opts["num_predict"]))
        self.active = None if data.get("keep_alive") == 0 else (name, context)
        self.batch = opts.get("num_batch", 0)


def body(q):
    """Standalone compatibility entry point for existing protocol callers."""
    return OllamaAdapter().prepare(generation(q))


def emit(ident, kind, **values):
    print(json.dumps(dict(id=ident, type=kind, **values), ensure_ascii=False,
                     separators=(",", ":")), flush=True)


def silence_before_text(size, tokens):
    # Loading the weights and reading the prompt happen without a sign of life.
    # An M4 Pro reads 250 tokens per second with 8 GB of weights, a Mac with a
    # quarter of its memory bandwidth about 60. Allow half of that.
    return min(900, 180 + tokens * size // 240_000_000_000)


# Loading a large model can push a Mac with other programs open to critical
# pressure until macOS has made room. On a full 24 GB Mac that took up to 5.4
# seconds. It is no reason to end a request. Critical pressure that stays is.
CRITICAL_SECONDS = 15


class Job:
    def __init__(self, ident, purpose="chat", data_recovery=False):
        self.id = ident
        self.analysis = purpose.startswith("data_")
        self.library = purpose in LIBRARY_PURPOSES
        self.cpu_terms = False
        self.cpu_group = None
        self.data_recovery = data_recovery
        self.cancelled = threading.Event()
        self.failure = None
        self.socket = None
        # Set for each generation, see Runtime.generate().
        self.pace = 1.0
        self.silence = 180

    def check(self):
        require(not self.cancelled.is_set(), "Stopped")
        if self.failure:
            raise Failure(self.failure)

    def check_pressure(self):
        """Wait for a peak to pass. Critical pressure that stays refuses the request."""
        self.check()
        end = time.monotonic() + (0 if self.cpu_terms else CRITICAL_SECONDS)
        while (pressure := Hardware.current().pressure) >= 4 or (
                self.cpu_terms and pressure not in (1, 2)):
            if time.monotonic() >= end:
                self.interrupt(pressure_error(self.analysis))
                self.check()
            self.cancelled.wait(.25)
            self.check()

    def stop(self):
        self.cancelled.set()
        self.interrupt()

    def interrupt(self, failure=None):
        if failure:
            self.failure = failure
        sock = self.socket
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


# Darwin RUSAGE_INFO_V0 includes the private physical footprint. File-backed
# resident pages and the footprint overlap, so bound the two totals separately.
class TermsUsage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [
        (name, ctypes.c_uint64) for name in (
            "user", "system", "idle", "interrupt", "pageins", "wired",
            "resident_size", "phys_footprint", "start", "end")]


def terms_usage(group):
    # PROC_PGRP_ONLY enumerates this dedicated session without reading argv
    # or running subprocesses. Reject partial lists and missing live counters.
    require(group > 1 and group != os.getpgrp(), "library_terms_resources")
    lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    lib.proc_listpids.argtypes = (ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_int)
    lib.proc_pid_rusage.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_void_p)
    ids = (ctypes.c_int * 128)()
    n = lib.proc_listpids(2, group, ids, ctypes.sizeof(ids))
    width = ctypes.sizeof(ctypes.c_int)
    require(0 < n < ctypes.sizeof(ids) and n % width == 0, "library_terms_resources")
    members = ids[:n // width]
    require(group in members and len(set(members)) == len(members), "library_terms_resources")
    rss = footprint = 0
    for pid in members:
        require(pid > 0, "library_terms_resources")
        info = TermsUsage()
        try:
            require(os.getpgid(pid) == group, "library_terms_resources")
            ok = lib.proc_pid_rusage(pid, 0, ctypes.byref(info)) == 0
            require(os.getpgid(pid) == group, "library_terms_resources")
        except ProcessLookupError:
            # A short-lived discovery helper may already have exited.
            require(pid != group, "library_terms_resources")
            continue
        require(ok and info.resident_size and info.phys_footprint, "library_terms_resources")
        rss += info.resident_size
        footprint += info.phys_footprint
    return rss, footprint


def terms_resources(group):
    try:
        if shutil.disk_usage(STORE).free < 20 * GIB:
            return "library_terms_storage"
        if group is not None:
            rss, footprint = terms_usage(group)
            if not (0 < rss <= 16 * GIB and 0 < footprint <= 16 * GIB):
                return "model_pressure"
    except (AttributeError, OSError, ValueError, TypeError, ctypes.ArgumentError, Failure):
        return "library_terms_resources"


def close_terms_group(proc):
    # start_new_session gives this single call its own process group. The
    # server may already have exited while its llama-server child is alive.
    require(proc.pid > 1 and proc.pid != os.getpgrp(), "library_terms_cleanup")
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            proc.poll()
            return
        except PermissionError:
            # Darwin can report EPERM during the transition to a zombie.
            pass
        deadline = time.monotonic() + 0.65
        while time.monotonic() < deadline:
            proc.poll()
            try:
                os.killpg(proc.pid, 0)
            except ProcessLookupError:
                return
            except PermissionError:
                pass
            time.sleep(0.02)
    raise Failure("library_terms_cleanup")


class DataProgress:
    """Stop local inference when critical pressure stays; also bound data progress."""
    interval = 0.25

    def __init__(self, job):
        self.job = job
        self.start = time.monotonic()
        self.last = None
        self.pieces = 0
        self.critical = None
        self.finished = threading.Event()
        self.thread = threading.Thread(target=self.monitor, daemon=True)

    def expired(self, now, device):
        if device.pressure < 4:
            self.critical = None
        elif self.critical is None:
            self.critical = now
        if self.critical is not None and now - self.critical >= CRITICAL_SECONDS:
            return pressure_error(self.job.analysis)
        if self.job.cpu_terms:
            if device.pressure not in (1, 2):
                return "model_pressure"
            if now - self.start >= 95 or (self.last is not None and now - self.last >= 30):
                return "library_terms_stalled"
            return terms_resources(self.job.cpu_group)
        if not self.job.analysis:
            return None
        warning = device.pressure >= 2
        slow = device.cores < 6 or 0 < device.memory <= 12 * GIB
        if warning:
            first, gap, total = (60, 18, 180) if slow else (40, 12, 120)
            # Cold weights and smaller prefill batches can push a healthy
            # retry past 40 s. Keep the gap and absolute deadlines intact.
            if self.job.data_recovery:
                first = 60
        else:
            first, gap, total = (120, 45, 300) if slow else (90, 30, 240)
        first, gap, total = (limit * self.job.pace for limit in (first, gap, total))
        elapsed, last = now - self.start, self.last
        # An answer that still grows by a piece of text per second may go on.
        # The output budget ends it. Slower than that counts as hanging.
        crawling = elapsed >= total and self.pieces < elapsed
        if crawling or (elapsed >= first if last is None else now - last >= gap):
            return "data_model_pressure" if warning else "data_model_stalled"

    def check_terms(self, starting=False):
        self.job.check()
        device = Hardware.current()
        if starting:
            require(device.pressure == 1, "model_pressure")
        failure = self.expired(time.monotonic(), device)
        if failure:
            self.job.interrupt(failure)
        self.job.check()

    def monitor(self):
        while not self.finished.wait(self.interval):
            if self.job.cancelled.is_set():
                return
            failure = self.expired(time.monotonic(), Hardware.current())
            if failure and not self.finished.is_set():
                self.job.interrupt(failure)
                return

    def close(self):
        self.finished.set()
        self.thread.join(timeout=0.5)


class Runtime:
    def __init__(self, home, adapter=None):
        self.home = home
        self.adapter = adapter or OllamaAdapter()
        self.proc = None
        self.port = None
        self.verified = set()
        self.lifecycle = threading.Lock()
        self.terms_only = False

    def close(self):
        with self.lifecycle:
            proc, self.proc = self.proc, None
            self.verified.clear()
            self.adapter.active = None
            if self.terms_only:
                self.terms_only = False
                close_terms_group(proc)
                return
        if proc is None or proc.poll() is not None:
            return
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(proc.pid, sig)
            except ProcessLookupError:
                pass
            try:
                proc.wait(timeout=0.75)
                break
            except subprocess.TimeoutExpired:
                continue

    def info(self, job, path, data=None, wait=30):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=wait)
        try:
            job.check()
            conn.connect()
            job.socket = conn.sock
            job.check()
            conn.request("GET" if data is None else "POST", path,
                         None if data is None else json.dumps(data),
                         {"Content-Type": "application/json"})
            with conn.getresponse() as res:
                require(res.status == 200)
                return json.loads(res.read(2**20))
        finally:
            job.socket = None
            conn.close()

    def start(self, job):
        self.adapter.trust_runtime()
        # In an app that stays open, macOS deletes the empty folder in /private/tmp after three days.
        try:
            os.mkdir(self.home, 0o700)
        except FileExistsError:
            folder = os.lstat(self.home)
            require(stat.S_ISDIR(folder.st_mode) and folder.st_uid == os.getuid(), "Local runtime failed to start")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        job.check()
        # The app's own copy never looks for a helper in Homebrew's folder.
        env = dict(HOME=self.home, TMPDIR=self.home, PATH="/usr/bin:/bin" + ("" if OWN else ":/opt/homebrew/bin"),
                   OLLAMA_MODELS=str(STORE), OLLAMA_HOST=f"127.0.0.1:{self.port}",
                   # Without this Ollama deletes empty folders in its list of models, and ends if it may not.
                   OLLAMA_NOPRUNE="1",
                   OLLAMA_NO_CLOUD="1", OLLAMA_NUM_PARALLEL="1", OLLAMA_MAX_LOADED_MODELS="1",
                   OLLAMA_CONTEXT_LENGTH=str(CONTEXT), OLLAMA_KEEP_ALIVE="5m", OLLAMA_DEBUG="0")
        # Serialize publishing the child with EOF shutdown. A cancelled call
        # cannot create a new group after the command reader closed the old one.
        with self.lifecycle:
            job.check()
            self.proc = subprocess.Popen(
                [*model_sandbox_command(), str(OLLAMA), "serve"],
                cwd=self.home, env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if job.cpu_terms:
                self.terms_only = True
                job.cpu_group = self.proc.pid
        for _ in range(100):
            job.check()
            require(self.proc.poll() is None, "Local runtime failed to start")
            try:
                # The socket can bind before GPU discovery finishes.
                # The pressure monitor still interrupts this bounded wait.
                info = self.info(job, "/api/version", wait=35)
            except ConnectionRefusedError:
                job.cancelled.wait(.05)
                continue
            require(info["version"] == "0.30.10" and self.proc.poll() is None)
            return
        raise Failure("Local runtime start timed out")

    def ensure(self, job, model):
        profile = self.adapter.resolve(model)
        if self.proc is None or self.proc.poll() is not None:
            self.close()
            try:
                self.start(job)
            except Exception:
                self.close()
                raise
        if model not in self.verified:
            job.check()
            tags = self.info(job, "/api/tags")["models"]
            info = self.info(job, "/api/show", {"model": model})
            self.adapter.confirm(profile, tags, info)
            self.verified.add(model)
        job.check()
        require(self.proc.poll() is None)

    def generate(self, job, data, receive=None):
        # Only prepare() supplies hardware options. Never inherit a previous
        # GPU session or let a later ordinary call reuse this CPU-only runner.
        job.cpu_terms = job.library and data.get("options", {}).get("num_gpu") == 0
        profile = self.adapter.pins.get(data.get("model"))
        if profile is not None:
            job.pace = min(4., max(1., profile.size / PACED_BYTES))
            job.silence = silence_before_text(profile.size, prompt_cost(data.get("messages", ())))
        watch = DataProgress(job)
        watch.thread.start()
        try:
            try:
                if job.cpu_terms:
                    self.close()
                    watch.check_terms(starting=True)
                return self._generate(job, data, receive, watch)
            finally:
                watch.close()
                if job.cpu_terms:
                    self.close()
                    job.cpu_group = None
                # EOF caused by the watchdog must retain its recovery code.
                job.check()
        except EmptyOutput:
            raise
        except Exception as exc:
            if not job.analysis:
                if not job.cpu_terms and job.failure == "model_pressure":
                    self.close()
                raise
            # Never reuse a stalled runner or leave it consuming memory in
            # parallel with the next database operation.
            self.close()
            if isinstance(exc, TimeoutError) or (
                    isinstance(exc, Failure) and str(exc) == "Local runtime start timed out"):
                raise Failure("data_model_stalled") from None
            if (isinstance(exc, (OSError, ValueError, http.client.HTTPException)) or
                    isinstance(exc, Failure) and str(exc) in (
                        "Local generation request failed", "Local stream interrupted",
                        "Local generation failed", "broken_model_output", "Local inference interrupted",
                        "Local runtime failed to start")):
                raise Failure("data_model_interrupted") from None
            raise

    def _generate(self, job, data, receive, watch):
        start = time.monotonic()
        job.check_pressure()
        self.ensure(job, data["model"])
        if "options" in data:
            self.adapter.fit(data)
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.connect()
            job.socket = conn.sock
            conn.sock.settimeout(job.silence)
            job.check_pressure()
            if job.cpu_terms:
                require(data["options"]["num_ctx"] == 2048, "context_limit")
                require(job.cpu_group is not None, "library_terms_resources")
                watch.check_terms(starting=True)
            conn.request("POST", "/api/chat", json.dumps(data, ensure_ascii=False).encode(),
                         {"Content-Type": "application/json"})
            with conn.getresponse() as res:
                if res.status == 400 and data.get("truncate") is False:
                    require(b"context length" not in res.read(4096), "context_limit")
                require(res.status == 200, "Local generation request failed")
                first, size = None, 0
                while True:
                    job.check()
                    line = res.readline(131073)
                    if first is None and job.socket is not None:
                        # The model is loaded and has read the prompt. From
                        # now on a pause of this length is no slow Mac.
                        job.socket.settimeout(180)
                    require(0 < len(line) <= 131072, "Local stream interrupted")
                    obj = json.loads(line)
                    message = obj.get("message", {})
                    if "unparsed" in str(obj.get("error") or "").lower():
                        raise BrokenOutput()
                    require(not obj.get("error") and not message.get("tool_calls"),
                            "Local generation failed")
                    text = message.get("content", "")
                    require(type(text) is str)
                    if text:
                        if text.strip():
                            now = time.monotonic()
                            if job.cpu_terms and watch.last is not None and now - watch.last >= 30:
                                raise Failure("library_terms_stalled")
                            watch.last = now
                            watch.pieces += 1
                        size += len(text.encode())
                        require(size <= 256 * 1024, "Local response too long")
                        if first is None:
                            first = round(1000 * (time.monotonic() - start))
                        job.check()
                        if receive is None:
                            emit(job.id, "delta", text=text)
                        else:
                            receive(text)
                    if obj.get("done") is True:
                        job.check()
                        if job.cpu_terms:
                            job.check_pressure()
                            watch.check_terms()
                        require(self.proc.poll() is None, "Local inference interrupted")
                        if first is None:
                            raise EmptyOutput(obj, round(1000 * (time.monotonic() - start)))
                        return dict(inputTokens=obj["prompt_eval_count"], outputTokens=obj["eval_count"],
                                    firstMs=first, elapsedMs=round(1000*(time.monotonic()-start)),
                                    truncated=obj.get("done_reason") == "length")
        finally:
            job.socket = None
            conn.close()


class Server:
    def __init__(self, runtime, adapter=None):
        self.runtime = runtime
        self.adapter = adapter or OllamaAdapter()
        self.lock = threading.Lock()
        self.job = None
        self.thread = None
        self.lease = None

    def generate(self, job, data):
        try:
            if isinstance(data, Generation):
                job.check_pressure()
                data = self.adapter.prepare(data)
                job.check()
            values = self.runtime.generate(job, data)
            kind = "done"
        except EmptyOutput as exc:
            values = dict(error=str(exc), **exc.cost)
            kind = "error"
        except Exception as exc:
            if isinstance(exc, Failure) and str(exc) == pressure_error(job.analysis):
                self.runtime.close()
            fallback = "data_model_interrupted" if job.analysis else "Local inference interrupted"
            values = dict(error=str(exc) if isinstance(exc, Failure) else fallback)
            kind = "error"
        with self.lock:
            self.job = None
        if job.cancelled.is_set():
            emit(job.id, "stopped")
        else:
            emit(job.id, kind, **values)

    def command(self, q):
        ident = q.get("id") if type(q) is dict else None
        require(type(ident) is str and 1 <= len(ident) <= 128 and ident.isprintable(),
                "Invalid request ID")
        if q.get("op") == "models" and set(q) in ({"id", "op"}, {"id", "op", "locale"}):
            require(q.get("locale", "en") in ("he", "en"), "Unknown operation")
            profiles = self.adapter.discover(hebrew=q.get("locale") == "he")
            # The first entry is the choice for someone who never made one.
            chosen = profiles[0]["name"] if profiles and profiles[0]["automatic"] else ""
            emit(ident, "models", models=[item["name"] for item in profiles], profiles=profiles, default=chosen)
        elif q.get("op") == "lend" and set(q) == {"id", "op", "model"}:
            require(not self.job and not self.lease)
            self.lease = InferenceLease(self.runtime, ident, q["model"], self.adapter)
            # Consumed by the native broker. Never include this capability
            # in the renderer response, chat journal or usage counters.
            emit(ident, "leased", port=self.lease.server.server_port, key=self.lease.key)
        elif q.get("op") == "release" and set(q) == {"id", "op"}:
            require(self.lease and self.lease.ident == ident)
            calls = self.lease.close()
            self.lease = None
            emit(ident, "released", calls=calls)
        elif q.get("op") == "stop" and set(q) == {"id", "op"}:
            with self.lock:
                if self.job and self.job.id == ident:
                    self.job.stop()
        else:
            require(q.get("op") == "generate", "Unknown operation")
            request = generation(q)
            with self.lock:
                require(self.job is None and not self.lease, "Local model busy")
                self.job = Job(ident, request.purpose, request.data_recovery)
                # Keep the command reader free to receive stop even during
                # model inventory validation or a slow first response.
                self.thread = threading.Thread(target=self.generate, args=(self.job, request), daemon=True)
                self.thread.start()

    def serve(self):
        try:
            for line in iter(lambda: sys.stdin.buffer.readline(LIMIT+1), b""):
                if len(line) > LIMIT:
                    emit("", "error", error="Request too large")
                    break
                q = None
                try:
                    q = json.loads(line)
                    self.command(q)
                except Exception as exc:
                    k = q.get("id") if type(q) is dict else None
                    emit(k if type(k) is str and len(k) <= 128 and k.isprintable() else "", "error",
                         error=str(exc) if isinstance(exc, Failure) else "Invalid request")
        finally:
            with self.lock:
                if self.job:
                    self.job.stop()
            if self.lease:
                self.lease.close()
            self.runtime.close()
            if self.thread:
                self.thread.join(timeout=1)


"""A short-lived, generation-only localhost API over the same verified worker.
Loaded in the trusted worker process. No request is forwarded verbatim.
"""
from http.server import BaseHTTPRequestHandler, HTTPServer


# Observe answer structure only. The model's wire reply, transport receipt
# and accounting must never depend on optional JSON diagnostics.
def response_shape(text):
    def unique(pairs):
        if len({name for name, _ in pairs}) != len(pairs):
            raise ValueError
        return {}

    def finite(token):
        if not math.isfinite(float(token)):
            raise ValueError
        return 0

    try:
        if len(text) > 16384 or len(text.encode("utf-8")) > 16384:
            return None
        if not text.strip(" \t\r\n"):
            return "empty"
        # Bound nesting before entering the recursive decoder. A bracket
        # inside a string can only cause abstention, never a positive signal.
        if text.count("[") + text.count("{") > 256:
            return None
        parsed = json.loads(text, object_pairs_hook=unique, parse_constant=finite,
                            parse_float=finite, parse_int=lambda token: 0)
        return "object" if type(parsed) is dict else "array" if type(parsed) is list else "scalar"
    except json.JSONDecodeError:
        return "non_json"
    except ValueError:
        # Duplicate names, extensions and numeric overflow may be accepted
        # by the application's decoder. Avoid attributing a parsing failure.
        return None
    except Exception:
        # Resource failures or an unavailable decoder give no evidence.
        return None


class InferenceLease:
    def __init__(self, runtime, ident, model, adapter=None):
        self.runtime, self.ident, self.model = runtime, ident, model
        self.adapter = adapter or OllamaAdapter()
        self.digest = self.adapter.resolve(model).digest
        self.key = secrets.token_hex(16)
        self.opened = time.monotonic()
        self.calls = []
        self.job = Job(ident)
        self.server = HTTPServer(("127.0.0.1", 0), InferenceRequest)
        self.server.lease = self
        self.server.timeout = 0.1
        self.client = None
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()

    def serve(self):
        while not self.job.cancelled.is_set():
            self.server.handle_request()

    def close(self):
        self.job.stop()
        # A client can hold the request reader open before generation has
        # even started. Wake both sides and never wait on an unbounded join.
        client = self.client
        if client:
            try:
                client.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self.thread.join(timeout=1)
        self.server.server_close()
        if self.thread.is_alive() and isinstance(self.runtime, Runtime):
            self.runtime.close()
        return self.calls

    def reply(self, path, data, deliver):
        require(path in ("/api/chat", "/api/generate", "/v1/chat/completions"))
        require(type(data) is dict and data.get("model") == self.model and len(self.calls) < 6)
        openai = path == "/v1/chat/completions"
        stream = data.get("stream", not openai)
        # Ollama defaults to NDJSON. The compatibility route supports only a
        # single JSON response. Reject unsupported formats before spending tokens.
        require(type(stream) is bool and not (openai and stream))
        messages = data.get("messages")
        if path == "/api/generate":
            messages = [{"role": "user", "content": data["prompt"]}]
            if data.get("system"):
                messages.insert(0, {"role": "system", "content": data["system"]})
        call = generation(dict(id=self.ident, op="generate", purpose="chat",
                               model=self.model, messages=messages))
        opts = data.get("options", {})
        require(type(opts) is dict)
        limit = data.get("max_tokens", opts.get("num_predict", 2048))
        require(type(limit) is int)
        # Apply lease limits before compiling the request. A client cannot
        # smuggle in provider options or raise the local hardware ceiling.
        call = replace(call, ceiling=min(3072, max(1, limit)), temperature=0., seed=42,
                       schema="json" if data.get("format") == "json" else None)
        try:
            self.job.check_pressure()
            request = self.adapter.prepare(call)
        except Failure as exc:
            if str(exc) == "model_pressure":
                self.job.interrupt("model_pressure")
                self.runtime.close()
            raise
        self.job.check()
        parts = []

        def item(text, done):
            result = dict(model=self.model, done=done)
            if path == "/api/generate":
                result["response"] = text
            else:
                result["message"] = dict(role="assistant", content=text)
            return result

        def receive(text):
            if stream:
                deliver(item(text, False), True)
            else:
                parts.append(text)

        start = time.monotonic()
        # Match the browser worker's UTC milliseconds without retaining any
        # application prompts or output. Duration still uses a monotonic clock.
        row = dict(status="failed", delivered=False, startedAt=time.time_ns() // 1_000_000)
        self.calls.append(row)
        try:
            counters = self.runtime.generate(self.job, request, receive)
            row.update(counters, status="done")
            incoming, outgoing = counters["inputTokens"], counters["outputTokens"]
            reason = "length" if counters["truncated"] else "stop"
            # Streaming clients have already received the text. Only the
            # terminal record carries the complete counters.
            text = "".join(parts)
            result = item(text, True)
            if openai:
                result = dict(id="local", object="chat.completion", model=self.model, created=int(time.time()),
                              choices=[dict(index=0, message=result["message"], finish_reason=reason)],
                              usage=dict(prompt_tokens=incoming, completion_tokens=outgoing, total_tokens=incoming+outgoing))
            else:
                result.update(prompt_eval_count=incoming, eval_count=outgoing, done_reason=reason)
            self.job.check()
            if deliver(result, stream) is False:
                return
            # Transport receipt only. The browser still has to verify behavior.
            row["deliveredAt"] = time.time_ns() // 1_000_000
            row["delivered"] = True
            if not stream and counters["truncated"] is False and type(outgoing) is int and outgoing > 0:
                shape = response_shape(text)
                if shape is not None:
                    row.update(formatRequested=call.schema == "json", responseShape=shape)
        except EmptyOutput as exc:
            row.update(exc.cost)
            raise
        finally:
            row["wallMs"] = round((time.monotonic()-start)*1000)


class InferenceRequest(BaseHTTPRequestHandler):
    timeout = 3
    started = False

    def log_message(self, *_):
        pass

    def handle(self):
        lease = self.server.lease
        lease.client = self.connection
        try:
            if not lease.job.cancelled.is_set():
                super().handle()
        finally:
            lease.client = None

    def route(self):
        first, sep, rest = self.path.removeprefix("/").partition("/")
        if (not sep or not first.isascii() or not secrets.compare_digest(first, self.server.lease.key)
                or not self.path.startswith("/") or self.requestline.split()[1] != self.path
                or len(self.headers.get_all("Host", [])) != 1
                or self.headers.get("Host") not in {f"{host}:{self.server.server_port}" for host in ("127.0.0.1", "localhost")}
                or "Origin" in self.headers or "Transfer-Encoding" in self.headers
                or time.monotonic()-self.server.lease.opened >= 1200):
            return None
        return "/" + rest

    def peer_open(self):
        # A local socket can accept a buffered write after the application
        # timed out. Peek without consuming data or waiting. A half-close
        # is ambiguous, so still serve the response but withhold credit.
        timeout = self.connection.gettimeout()
        try:
            self.connection.setblocking(False)
            return bool(self.connection.recv(1, socket.MSG_PEEK))
        except BlockingIOError:
            return True
        except OSError:
            return False
        finally:
            self.connection.settimeout(timeout)

    def deliver(self, result, stream):
        # Only the terminal record can create a transport receipt.
        open_before_reply = not result.get("done", True) or self.peer_open()
        if not stream:
            self.respond(200, result)
            return open_before_reply
        if not self.started:
            self.started = True
            self.close_connection = True
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Connection", "close")
            self.end_headers()
        self.wfile.write(json.dumps(result, ensure_ascii=False).encode() + b"\n")
        self.wfile.flush()
        return open_before_reply

    def respond(self, status, result):
        payload = json.dumps(result,ensure_ascii=False).encode()+b"\n"
        self.started = True
        self.send_response(status)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
        self.wfile.flush()

    def do_GET(self):
        path = self.route()
        model = self.server.lease.model
        if path == "/api/tags":
            return self.respond(200, {"models":[{"name":model,"model":model,"digest":self.server.lease.digest}]})
        if path == "/v1/models":
            return self.respond(200, {"object":"list","data":[{"id":model,"object":"model","owned_by":"local"}]})
        self.respond(403, {"error":"Only the selected local model is available"})

    def do_POST(self):
        path = self.route()
        if not path:
            return self.respond(403, {"error":"Local service unavailable"})
        try:
            require(len(self.headers.get_all("Content-Length", [])) == 1)
            n = int(self.headers["Content-Length"])
            require(0 < n <= 65536)
            payload = self.rfile.read(n)
            require(len(payload) == n)
            self.server.lease.reply(path, json.loads(payload), self.deliver)
        except Exception as exc:
            if self.started:
                # A broken stream ends without a completion record. Do not
                # write a second HTTP status line into a partial response.
                self.close_connection = True
                return
            if isinstance(exc, Failure) and str(exc) == "model_pressure":
                return self.respond(503, {"error":"model_pressure"})
            return self.respond(400, {"error":"Invalid or unavailable local generation request"})


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with tempfile.TemporaryDirectory(prefix="souldex-chat-", dir=program_folder()) as tmp:
        backend = OllamaAdapter()
        Server(Runtime(tmp, backend), backend).serve()
