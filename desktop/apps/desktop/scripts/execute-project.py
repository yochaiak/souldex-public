"""One trusted supervisor for one approved action, never imported by a project.

The desktop starts this with -IBS in a fresh, private scratch tree. The desktop
owns its process group. Only the supervisor speaks JSON to the desktop. The
project gets a separate pipe, no inherited sockets and no authority to approve
anything. Server leases last only while the parent holds stdin open.
"""
import ast
import ctypes
import json
import os
from pathlib import Path
import re
import resource
import select
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time


BASE = Path("/private/tmp")
ROOT = Path.cwd()
DEPS = ROOT / ".souldex-deps"
NODE = Path(os.environ.get("SOULDEX_NODE", "/opt/homebrew/bin/node")).resolve()
UV = Path("/opt/homebrew/bin/uv").resolve()
PYTHON = next((
    path.resolve() for tag in ("3.13", "3.14")
    if (path := Path(f"/opt/homebrew/opt/python@{tag}/Frameworks/Python.framework/Versions/{tag}")).is_dir()
), None)
INTERPRETER = PYTHON / "Resources/Python.app/Contents/MacOS/Python" if PYTHON else None
PUBLIC = frozenset("""
    aiofiles aiohttp anyio beautifulsoup4 click fastapi flask h11 httpx jinja2
    markdown markupsafe numpy openai orjson packaging pillow pydantic pydantic-core
    pytest python-dotenv python-multipart pyyaml requests rich sqlalchemy starlette
    typing-extensions uvicorn websockets werkzeug
""".split())
UTILS = {p.name: p for p in map(Path, (
    "/bin/ls", "/bin/cat", "/bin/pwd", "/usr/bin/wc", "/usr/bin/grep",
    "/usr/bin/head", "/usr/bin/tail", "/usr/bin/diff", "/usr/bin/sort",
    "/usr/bin/cut", "/usr/bin/sed", "/usr/bin/tr"
))}
OUTPUT_LIMIT = 64 * 1024
RSS_LIMIT = 512 * 1024 * 1024
PARENT = os.getppid()
STOP = False
START = time.monotonic()


class Refusal(Exception):
    """A safe reason for refusing a request before or during execution."""


def require(condition, reason):
    if not condition:
        raise Refusal(reason)


def reply(code, output, **fields):
    return dict(ok=code == 0, exitCode=code, output=output, **fields)


def emit(result):
    # Rust accepts a single 128 KiB line. Budget for escaped Unicode, retaining
    # the end of the traceback even when a command floods its output pipe.
    text = result["output"]
    # An exception or diagnostic may echo the full service URL. The native
    # receipt must not reveal the per-session capability to later callers.
    if os.environ.get("SOULDEX_LOCAL_PORT"):
        key = os.environ.get("SOULDEX_LOCAL_KEY", "")
        if re.fullmatch(r"[0-9a-f]{32}", key):
            text = re.sub(key, "<lease>", text, flags=re.IGNORECASE)
            result["output"] = text
    if len(text) > 8192:
        result.update(output=text[:1024] + "\n...\n" + text[-7100:], outputTruncated=True)
    result["elapsedMs"] = round((time.monotonic() - START) * 1000)
    print(json.dumps(result, separators=(",", ":")), flush=True)


def canceled(*_):
    global STOP
    STOP = True


def parameters(args):
    """Keep parameter order and calling convention, never literal defaults."""
    names = []
    positional = args.posonlyargs + args.args
    required = len(positional) - len(args.defaults)
    for i, arg in enumerate(positional):
        names.append(arg.arg + ("=..." if i >= required else ""))
        if i + 1 == len(args.posonlyargs):
            names.append("/")
    if args.vararg or args.kwonlyargs:
        names.append("*" + (args.vararg.arg if args.vararg else ""))
    for arg, default in zip(args.kwonlyargs, args.kw_defaults):
        names.append(arg.arg + ("=..." if default is not None else ""))
    if args.kwarg:
        names.append("**" + args.kwarg.arg)
    return ", ".join(names)


def wheel_text(source):
    # The diagnostic can only select a pre-existing, read-only wheel file
    # from the supervisor's own inventory. Never open a path from stderr.
    if not source[0].is_relative_to(DEPS):
        return None
    return _bounded_text(source)


def _bounded_text(source):
    path, before = source
    if (not path.is_relative_to(ROOT) or ".." in path.parts or path.suffix != ".py" or
            before.st_size > 256 * 1024 or not hasattr(os, "O_NOFOLLOW_ANY")):
        return None
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW_ANY | os.O_NONBLOCK | os.O_NOCTTY)
        with os.fdopen(fd, "rb") as f:
            now = os.fstat(fd)
            if not (stat.S_ISREG(now.st_mode) and now.st_nlink == 1 and
                    os.path.samestat(before, now) and now.st_size == before.st_size and
                    now.st_mtime_ns == before.st_mtime_ns and now.st_ctime_ns == before.st_ctime_ns):
                return None
            raw = f.read(before.st_size + 1)
            after = os.fstat(fd)
            if (after.st_nlink != 1 or after.st_size != before.st_size or
                    after.st_mtime_ns != before.st_mtime_ns or after.st_ctime_ns != before.st_ctime_ns):
                return None
        if len(raw) != before.st_size:
            return None
        # Explicit UTF-8 avoids package-specified codecs. Parsing never invokes
        # imports, annotations, decorators, defaults, or application functions.
        return raw.decode("utf-8-sig")
    except (OSError, ValueError):
        return None


def declaration(source, lineno, function):
    try:
        text = wheel_text(source)
        if text is None:
            return None
        module = ast.parse(text)
        for scope in [module, *(node for node in module.body if isinstance(node, ast.ClassDef))]:
            for node in scope.body:
                if (isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and
                        node.name == function and node.lineno <= lineno <= node.end_lineno):
                    owner = scope.name + "." if isinstance(scope, ast.ClassDef) else ""
                    return f"{owner}{node.name}({parameters(node.args)})"
    except (OSError, ValueError, SyntaxError, RecursionError, OverflowError):
        pass
    return None


FRAME = re.compile(r'^ *File "(?:\./)?([^"]{1,530}\.py)", line ([0-9]{1,8}), in ([\w.<>]{1,150})$')
EXCEPTION = re.compile(r"^([\w.]{0,100}(?:Error|Exception|Failure|Interrupt|Exit))(?::.*)?$")


# Direct failed lookups and argument binding errors need not enter the
# library at all. Keep the exception grammar narrow. Never parse a caller's
# displayed line or treat any pathname in a traceback as a file to inspect.
IDENT = r"[A-Za-z_]\w{0,63}"
MISSING_MEMBER = re.compile(
    rf"AttributeError: '([A-Z]\w{{1,63}})' object has no attribute '({IDENT})'"
    rf"(?:\. Did you mean: '{IDENT}'\?)?", re.ASCII)
MISSING_INPUT = re.compile(
    r"TypeError: ([A-Z]\w{1,63})\.__call__\(\) missing ([1-9][0-9]?) required positional "
    r"argument(s?): (.{1,320})", re.ASCII)


def api_request(error):
    match = MISSING_MEMBER.fullmatch(error)
    if match and not match[2].startswith("_"):
        return match[1], match[2], []
    match = MISSING_INPUT.fullmatch(error)
    if not match:
        return None
    klass, count, plural, text = match.groups()
    args = re.findall(rf"'({IDENT})'", text, re.ASCII)
    if len(args) != int(count) or bool(plural) != (len(args) > 1):
        return None
    quoted = [repr(arg) for arg in args]
    expected = quoted[0] if len(args) == 1 else (
        ", ".join(quoted[:-1]) + (", and " if len(args) > 2 else " and ") + quoted[-1])
    if expected == text:
        return klass, "__call__", args
    return None


def unique_class(sources, klass):
    # Unqualified exceptions do not establish runtime type identity. Only
    # display a unique matching declaration from a complete, bounded scan
    # of the launch-time wheel inventory. Never open project source.
    import unicodedata
    import warnings

    wheels = [(k, v) for k, v in sources.items() if v is not None]
    if len(wheels) > 1024 or sum(v[1].st_size for _, v in wheels) > 12 * 1024 * 1024:
        return None
    found = None
    deadline = time.monotonic() + 0.20
    budget = 1024 * 1024
    for name, source in wheels:
        path, meta = source
        if (time.monotonic() > deadline or name != str(path.relative_to(ROOT)) or
                not path.is_relative_to(DEPS)):
            return None
        text = wheel_text(source)
        if text is None:
            return None
        if "class" not in text or klass not in (text if text.isascii() else unicodedata.normalize("NFKC", text)):
            continue
        budget -= meta.st_size
        if budget < 0:
            return None
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", SyntaxWarning)
            module = ast.parse(text)
        for node in ast.walk(module):
            if not isinstance(node, ast.ClassDef) or node.name != klass:
                continue
            relative = path.relative_to(DEPS)
            package = relative.parts[0].removesuffix(".py")
            if (found or node not in module.body or node.decorator_list or node.keywords or
                    not re.fullmatch(r"(?:\w+/)*\w+\.py", str(relative), re.ASCII) or
                    any(src == package + ".py" or src.startswith(package + "/")
                        for src, wheel in sources.items() if wheel is None)):
                return None
            for item in ast.walk(module):
                if ((isinstance(item, ast.Name) and isinstance(item.ctx, (ast.Store, ast.Del))
                     and item.id == klass) or (isinstance(item, ast.alias) and
                     (item.asname or item.name.split(".")[0]) == klass)):
                    return None
            found = (str(relative), node)
    return found if time.monotonic() <= deadline else None


def class_api(sources, request, private, remaining):
    # Runtime dispatch, decorators and inheritance may change the interface.
    # Show only plain, direct method declarations, never defaults or bodies.
    from difflib import get_close_matches

    klass, attr, missing = request
    try:
        result = unique_class(sources, klass)
    except (OSError, ValueError, SyntaxError, RecursionError, OverflowError):
        return []
    if not result:
        return []
    module, node = result
    methods = {}
    for fn in node.body:
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if fn.name in ("__getattr__", "__getattribute__") or fn.name in methods:
            return []
        if fn.name == attr and not missing:
            return []
        if (fn.decorator_list or not re.fullmatch(IDENT, fn.name, re.ASCII) or
                (fn.name.startswith("_") and fn.name != "__call__")):
            continue
        methods[fn.name] = fn
        if len(methods) > 128:
            return []
    for item in ast.walk(node):
        if isinstance(item, (ast.Name, ast.Attribute)) and isinstance(item.ctx, (ast.Store, ast.Del)):
            key = item.id if isinstance(item, ast.Name) else item.attr
            if key == attr:
                return []
            methods.pop(key, None)
    if missing:
        if attr not in methods:
            return []
        args = methods[attr].args
        positional = args.posonlyargs + args.args
        required = [p.arg for p in positional[1:len(positional)-len(args.defaults)]]
        if missing != [key for key in required if key in missing]:
            return []
        names = [attr]
    else:
        names = get_close_matches(attr, sorted(methods), n=3, cutoff=0.35)
        if "__call__" in methods and "__call__" not in names:
            names.append("__call__")
        if not names:
            names = sorted(methods)[:3]
    header = f"Installed declaration matching {klass} in {module}:{node.lineno}"
    if private(header):
        return []
    lines = [header]
    remaining -= len(header.encode()) + 1
    for name in names:
        fn = methods[name]
        prefix = "async " if isinstance(fn, ast.AsyncFunctionDef) else ""
        text = f"{prefix}{klass}.{name}({parameters(fn.args)})"
        cost = len(text.encode()) + 1
        if cost > remaining or not text.isascii() or private(text):
            continue
        lines.append(text)
        remaining -= cost
    return lines if len(lines) > 1 else []


def dependency_trace(lines, sources, reason, private):
    # The last project-to-dependency boundary is usually far from the bottom
    # of the traceback. Ignore subsequent access logs and unrelated requests.
    caller, trace, failure = None, [], None
    marked = False
    for line in lines:
        if line.strip() == "Traceback (most recent call last):":
            caller, trace, failure = None, [], None
            marked = True
            continue
        frame = FRAME.fullmatch(line)
        if frame:
            name, number, func = frame.groups()
            if name not in sources:
                if caller:
                    marked = False
                continue
            if sources[name] is None:
                caller, trace = f'File "{name}", line {number}, in {func}', []
            elif caller:
                trace.append((name, int(number), func.split(".")[-1]))
        elif caller and EXCEPTION.fullmatch(line):
            request = api_request(line) if marked and not trace else None
            if trace or request:
                failure = (caller, trace, line, request)
            caller, trace = None, []
    if not failure:
        return None
    caller, trace, error, request = failure
    details = [caller]
    # Fit the real browser diagnostic budget. The immediate callee is more
    # useful than a dozen internal helpers; retain one deeper frame if possible.
    end = error[:220] + ("\n" + reason[:90] if reason else "")
    remaining = 1100 - len((caller + "\n" + end).encode())
    if request:
        details.extend(class_api(sources, request, private, remaining))
    for name, number, function in trace[:2]:
        if remaining < 40:
            break
        signature = declaration(sources[name], number, function)
        module = name.removeprefix(DEPS.name + "/")
        info = f"Installed {module}:{number} {signature or function}"
        if len(info.encode()) >= remaining:
            info = info.encode()[:remaining-4].decode("utf-8", "ignore") + "..."
        details.append(info)
        remaining -= len(info.encode()) + 1
    return "\n".join([*details, end])


def server_tail(log, reason, sources):
    """Redact whole sensitive lines before taking the tail, even across reads."""
    text = log.decode("utf-8", "replace").replace(str(ROOT), ".").replace(str(NODE), "node")
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", text)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", "", text)
    private = re.compile(
        r"(?i)(?:authorization|bearer\s|basic\s+[a-z0-9+/=]{8}|cookie|passw(?:or)?d|"
        r"secret|token|credential|api[_-]?key|access[_-]?key|private[_-]?key|"
        r"(?:prompt|messages?|content|user[_ -]?input)['\"]?\s*[:=]|"
        r"sk-[\w-]{8}|gh[pousr]_|xox[baprs]-|AKIA[A-Z0-9]{12}|eyJ\w+\.\w+\.|"
        r"[a-z][\w+.-]{0,15}://|(?:/|\\)(?:Users|home|private|Volumes|root|var|tmp|opt|Library|Applications)(?:/|\\)|"
        r"[?&]\w+=|-----BEGIN )"
    )
    key = os.environ.get("SOULDEX_LOCAL_KEY")

    def sensitive(line):
        return private.search(line) or (key and key.lower() in line.lower())

    lines = []
    for line in text.splitlines():
        if sensitive(line):
            error = EXCEPTION.fullmatch(line)
            lines.append((error[1] + ": " if error else "") + "[redacted]")
        else:
            lines.append(line)
    if sources:
        compact = dependency_trace(lines, sources, reason, sensitive)
        if compact:
            return compact
    return ("\n".join(lines) + "\n" + reason).strip()[-3000:]


def private_tree(root, sources=None):
    """Also reject aliases to files which a path-based sandbox cannot identify."""
    count = 0
    remaining = [root]
    while remaining:
        with os.scandir(remaining.pop()) as rows:
            for row in rows:
                count += 1
                require(count <= 40000, "Project has too many entries")
                meta = row.stat(follow_symlinks=False)
                if stat.S_ISDIR(meta.st_mode):
                    remaining.append(row.path)
                else:
                    require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1,
                            "Project contains a link or a special file")
                    if sources is not None and row.name.endswith(".py"):
                        path = Path(row.path)
                        name = str(path.relative_to(root))
                        # Record names only for project frames. Never read
                        # project source to resolve a diagnostic.
                        sources[name] = (path, meta) if path.is_relative_to(DEPS) else None


def requirements():
    """Do not let a model choose registry URLs, download paths, extras or options."""
    try:
        fd = os.open("requirements.txt", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return []
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 16384,
                "Expected a small regular requirements.txt")
        raw = stream.read(16385).decode("utf8")
    result = []
    for line, item in enumerate(raw.splitlines(), 1):
        item = item.split("#", 1)[0].strip()
        if not item:
            continue
        match = re.fullmatch(r"([A-Za-z0-9._-]{1,64})\s*((?:(?:==|~=|>=|<=|!=|<|>)\s*"
                             r"[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}\s*(?:,\s*|$)){0,4})", item)
        reason = f"requirements.txt line {line} requires a supported public package and numeric versions"
        require(match and not item.endswith(","), reason)
        name = re.sub(r"[-_.]+", "-", match[1].lower())
        require(name in PUBLIC, reason)
        result.append(name + "".join(match[2].split()))
    require(len(result) <= len(PUBLIC), "Too many requirements")
    return result


# Evidence for a failed launch only. Resolve no imports and retain no source
# supplied by the project after launch. Any uncertainty is an abstention.
def _public_root(name):
    if re.fullmatch(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)*", name, re.ASCII):
        dist = name.replace("_", "-")
        # Differently named import roots require separate evidence.
        if (dist in PUBLIC and name not in sys.stdlib_module_names and
                dist not in {"beautifulsoup4", "pillow", "python-dotenv", "python-multipart", "pyyaml"}):
            return dist


def _static_module(text):
    import warnings

    if not text or len(text) > 64 * 1024:
        return None
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        return ast.parse(text).body


def _entry_script(args, sources, wheel_roots):
    if not args:
        return None
    if args[0] != "-m":
        return args[0] if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,100}\.py", args[0]) else None
    if len(args) < 2 or not re.fullmatch(r"[A-Za-z_]\w{0,63}(?:\.[A-Za-z_]\w{0,63}){0,3}", args[1], re.ASCII):
        return None
    parts = args[1].split(".")
    stem = "/".join(parts)
    if parts[0].casefold() in wheel_roots or parts[0] in sys.stdlib_module_names:
        return None
    if stem + "/__main__.py" in sources:
        parts.append("__main__")
    # Namespace parents can be overtaken by regular packages on another
    # search root. Require a single local candidate at each level and
    # exclude alternate initializers, compiled modules and path collisions.
    for depth, part in enumerate(parts):
        parent = ROOT.joinpath(*parts[:depth])
        names, initializers = [], []
        with os.scandir(parent) as rows:
            for i, row in enumerate(rows):
                if i >= 1024:
                    return None
                key = row.name.split(".", 1)[0].casefold()
                if key == part.casefold():
                    names.append(row.name)
                if depth and key == "__init__":
                    initializers.append(row.name)
        if names != [part + ".py" if depth == len(parts)-1 else part]:
            return None
        if not initializers:
            continue
        if initializers != ["__init__.py"]:
            return None
        path = parent / "__init__.py"
        if sources.get(str(path.relative_to(ROOT)), False) is not None:
            return None
        inv = _bounded_text((path, path.lstat()))
        if inv is None or len(inv) > 4096:
            return None
        body = _static_module(inv) if inv else []
        if any(not isinstance(n, ast.Pass) and not (
                isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant) and
                isinstance(n.value.value, str)) for n in body):
            return None
    return "/".join(parts) + ".py"


def _line_marks(lines):
    # Retain no project source after launch. Compare the displayed source
    # lines only, without interpreter-added indentation or caret markers.
    from hashlib import sha256
    return tuple(sha256(line.strip().encode("utf8")).digest() for line in lines)


def launch_imports(args, sources):
    # Capture only once, before spawning the child, for a root script which
    # is already in the supervisor's launch inventory. No traceback paths.
    try:
        if not sources or not DEPS.is_dir():
            return None
        declared = {re.split(r"[=~<>!]", spec, maxsplit=1)[0] for spec in requirements()}
        if not declared:
            return None
        local, installed, wheel_roots = set(), set(), set()
        for root, names in ((ROOT, local), (DEPS, wheel_roots)):
            with os.scandir(root) as items:
                for i, row in enumerate(items):
                    if i >= 1024:
                        return None
                    names.add(row.name.split(".", 1)[0].casefold())
                    if root == DEPS and row.name.endswith(".dist-info"):
                        m = re.fullmatch(r"([A-Za-z0-9_.]+)-[0-9][A-Za-z0-9_.+!]*\.dist-info", row.name)
                        if not m or not row.is_dir(follow_symlinks=False):
                            return None
                        dist = re.sub(r"[-_.]+", "-", m[1].lower())
                        if dist in installed:
                            return None
                        installed.add(dist)
        entry = _entry_script(args, sources, wheel_roots)
        if not entry or sources.get(entry, False) is not None:
            return None
        path = ROOT / entry
        tree = _bounded_text((path, path.lstat()))
        body = _static_module(tree)
        if not body:
            return None
        lines = tree.splitlines()
        imports = {}
        for stmt in body:
            if isinstance(stmt, ast.Raise):
                break
            if isinstance(stmt, ast.Import) and len(stmt.names) == 1:
                module, symbol = stmt.names[0].name, None
            elif isinstance(stmt, ast.ImportFrom) and not stmt.level and len(stmt.names) == 1:
                module, symbol = stmt.module, stmt.names[0].name
                if symbol == "*":
                    continue
            else:
                continue
            root = module.split(".")[0]
            if root not in local and _public_root(root) in declared & installed:
                if stmt.lineno in imports or len(imports) >= 32:
                    return None
                if stmt.end_lineno - stmt.lineno >= 16:
                    return None
                marks = _line_marks(lines[stmt.lineno-1:stmt.end_lineno])
                imports[stmt.lineno] = module, symbol, marks
        if imports:
            # A separately installed transitive distribution may supply the
            # feature. A declaration alone or a local shadow is insufficient.
            available = {root for root in wheel_roots - local if _public_root(root) in installed}
            return entry, args[0] == "-m", imports, declared | installed, local | wheel_roots, available
    except (OSError, ValueError, SyntaxError, Refusal, RecursionError, OverflowError):
        pass


def _reexport(body, module, symbol, line, external):
    # One unique named re-export. A boundary crossing must be absolute
    # and backed by a different known public wheel in this launch tree.
    if not symbol:
        return None
    target = None
    for stmt in body:
        if (isinstance(stmt, ast.ImportFrom) and stmt.lineno == line and
                len(stmt.names) == 1 and stmt.module and stmt.level in (0, 1)):
            alias = stmt.names[0]
            if (alias.asname or alias.name) == symbol:
                name = module + "." + stmt.module if stmt.level else stmt.module
                sibling = module and name.startswith(module + ".")
                boundary = stmt.level == 0 and name.partition(".")[0] in external
                if target or not (sibling or boundary):
                    return None
                target = name
                continue
        for node in ast.walk(stmt):
            if (isinstance(node, ast.alias) and (node.name == "*" or
                    (node.asname or node.name.split(".")[0]) == symbol) or
                    isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)) and node.id == symbol or
                    isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and node.name == symbol or
                    isinstance(node, ast.MatchMapping) and node.rest == symbol or
                    isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == symbol):
                return None
    return target


def _guard(body, missing, line, raised):
    for node in body:
        # Only the exact first import can qualify. If it raised on its
        # own line, subsequent statements in the try suite never ran.
        if (not isinstance(node, ast.Try) or not node.body or len(node.handlers) != 1 or
                node.orelse or node.finalbody):
            continue
        stmt, handler = node.body[0], node.handlers[0]
        if (stmt.lineno != line or len(node.body) > 1 and node.body[1].lineno <= stmt.end_lineno or
                not isinstance(handler.type, ast.Name) or
                handler.type.id != "ImportError" or len(handler.body) != 1):
            continue
        if isinstance(stmt, ast.Import) and len(stmt.names) == 1:
            name = stmt.names[0].name
        elif isinstance(stmt, ast.ImportFrom) and not stmt.level:
            name = stmt.module
        else:
            continue
        failure = handler.body[0]
        if name != missing or not isinstance(failure, ast.Raise) or failure.lineno != raised:
            continue
        exc = failure.exc.func if isinstance(failure.exc, ast.Call) else failure.exc
        if isinstance(exc, ast.Name) and exc.id == "ImportError":
            return True
    return False


def launch_advisory(log, sources, snapshot):
    # Stderr is untrusted. It can only corroborate a pre-existing module
    # and exact source lines. It never supplies a path to read or an action.
    if not snapshot:
        return None
    try:
        entry, is_module, imports, present, occupied, available = snapshot
        text = log.decode("utf8")
        traces = text.strip().split("Traceback (most recent call last):\n")
        if len(traces) != 3 or any(EXCEPTION.fullmatch(s) for s in traces[0].splitlines()):
            return None
        first, second = (part.splitlines() for part in traces[1:])
        chain_link = ("The above exception was the direct cause of the following exception:",
                      "During handling of the above exception, another exception occurred:")
        if (len(first) < 5 or first[-2] not in chain_link or first[-3] or first[-1] or
                not second or not re.fullmatch(r"ImportError(?::.*)?", second[-1])):
            return None
        match = re.fullmatch(r"ModuleNotFoundError: No module named '([a-z][a-z0-9_]*)'", first[-4])
        if not match:
            return None
        missing = match[1]
        dist = _public_root(missing)
        if not dist or dist in present or missing in occupied:
            return None

        def frames(lines, via_module=False):
            rows = []
            for line in lines:
                if line.lstrip().startswith('File "'):
                    if len(rows) >= 5:
                        return []
                    rows.append((line.strip(), []))
                elif rows and line.startswith("    "):
                    if not re.fullmatch(r"[~^ ]+", line):
                        if len(rows[-1][1]) >= 16:
                            return []
                        rows[-1][1].append(line)
                else:
                    return []
            if via_module and rows and rows[0][0].startswith('File "<frozen runpy>"'):
                for func in ("_run_module_as_main", "_run_code"):
                    if not rows or rows[0][1] or not re.fullmatch(
                            r'File "<frozen runpy>", line [0-9]{1,5}, in ' + func, rows.pop(0)[0]):
                        return []
            parsed = []
            for row, quotes in rows:
                m = FRAME.fullmatch(row)
                if not m:
                    return []
                parsed.append((m[1].removeprefix(str(ROOT) + "/"), int(m[2]), m[3], _line_marks(quotes)))
            return parsed

        cause, chain = frames(first[:-4]), frames(second[:-1], is_module)
        if (len(cause) != 1 or len(chain) not in (2, 3) or chain[0][0] != entry or
                cause[0][0] != chain[-1][0] or any(f[2] != "<module>" for f in cause + chain)):
            return None
        module, symbol, marks = imports.get(chain[0][1], (None, None, ()))
        if not module or chain[0][3] != marks[:len(chain[0][3])]:
            return None
        owner = _public_root(module.split(".")[0])
        for i, (name, line, _, quotes) in enumerate(chain[1:], 1):
            if not module or not re.fullmatch(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,4}", module, re.ASCII):
                return None
            stem = DEPS.name + "/" + module.replace(".", "/")
            parent = DEPS.name
            for part in module.split(".")[:-1]:
                parent += "/" + part
                if not sources.get(parent + "/__init__.py") or sources.get(parent + ".py"):
                    return None
            candidates = [p for p in (stem + ".py", stem + "/__init__.py") if sources.get(p)]
            if candidates != [name]:
                return None
            wheel = wheel_text(sources[candidates[0]])
            body = _static_module(wheel)
            if not body:
                return None
            lines = wheel.splitlines()
            if quotes != _line_marks(lines[line-1:line-1+len(quotes)]):
                return None
            if i == len(chain)-1:
                _, start, _, quoted = cause[0]
                if (quoted == _line_marks(lines[start-1:start-1+len(quoted)]) and
                        _guard(body, missing, start, line)):
                    return {"provider": owner, "missing": dist}
            else:
                package = module if name.endswith("/__init__.py") else module.rpartition(".")[0]
                # Keep the declared distribution as the evidence provider.
                external = available - {module.partition(".")[0]}
                module = _reexport(body, package, symbol, line, external)
    except (OSError, ValueError, SyntaxError, IndexError, RecursionError, OverflowError):
        pass
    return None


def clean_env(folder):
    return dict(HOME=str(folder), TMPDIR=str(folder), PATH="/usr/bin:/bin",
                LC_ALL="en_US.UTF-8", NO_COLOR="1")


def installed():
    return sorted(path.name.removesuffix(".dist-info") for path in DEPS.glob("*.dist-info")
                  if path.is_dir() and path.name.isascii() and len(path.name) <= 120)[:128]


def discover(full, local_port):
    tools = {}
    for name, tool, flags in (("python", INTERPRETER, ["-IBS", "--version"]),
                              ("node", NODE, ["--version"]), ("uv", UV, ["--version"])):
        if tool and tool.is_file():
            result = subprocess.run([tool, *flags], env=clean_env(BASE), cwd="/",
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=3)
            if result.returncode == 0:
                tools[name] = result.stdout.decode().strip()[:80]
    if full:
        tools.update({name: "system" for name, p in UTILS.items() if p.is_file()})
    packages = sorted(PUBLIC) if "uv" in tools and "python" in tools else []
    return reply(0, ", ".join(f"{k} {v}" for k, v in tools.items()), tools=tools,
                 requirements=requirements(), installed=installed(), packages=packages,
                 inferencePort=local_port)


def install(command):
    require(command in ([], ["requirements.txt"]), "Use the project's requirements.txt")
    require(INTERPRETER and UV.is_file(), "Python wheel installer unavailable")
    specs = requirements()
    require(specs, "No supported dependencies declared in requirements.txt")
    require(not DEPS.exists(), "Install in a fresh copy")
    # uv is a trusted registry client. It never sees the project's files,
    # configuration, cache, credentials or environment. No source builds.
    with tempfile.TemporaryDirectory(prefix=".souldex-wheels-", dir=BASE) as folder:
        target = Path(folder) / "libs"
        args = [UV, "pip", "install", "--no-config", "--no-cache", "--no-progress",
                "--no-sources", "--only-binary", ":all:",
                "--no-managed-python", "--no-python-downloads", "--keyring-provider", "disabled",
                "--default-index", "https://pypi.org/simple", "--link-mode", "copy",
                "--python", INTERPRETER, "--target", target, "--", *specs]
        result = supervise(args, clean_env(folder), folder, timeout=75)
        result["output"] = result["output"].replace(folder, "<installer>")
        if result["ok"]:
            private_tree(target)
            target.rename(DEPS)
            result["installed"] = installed()
        return result


# Seatbelt denies network, child processes, signals to other processes,
# arbitrary executables, unrelated files, and unlisted system services.
PROFILE = r"""(version 1)
(deny default)
(allow process-exec (literal (param "EXEC")))
(allow file-read* (literal (param "EXEC")) (subpath (param "ROOT"))
    (subpath "/usr/lib") (subpath "/System/Library")
    (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-read-metadata (literal "/") (literal "/private") (literal "/private/tmp"))
(allow file-read-data (literal "/"))
(allow sysctl-read)
(allow process-info* (target self))
"""


def sandbox(tool, args, port, local_port, compiler_libraries=()):
    params = {"EXEC": tool, "ROOT": ROOT, "DEPS": DEPS}
    profile = PROFILE
    if compiler_libraries:
        # Only the fixed compiler can read these tool libraries. Its
        # scratch source tree is read-only, with two new output folders.
        for i, folder in enumerate(compiler_libraries):
            params[f"TSC{i}"] = folder
            profile += f'(allow file-read* (subpath (param "TSC{i}")))\n'
        params["DIST"], params["BUILD"] = ROOT / "dist", ROOT / "build"
        profile += '(allow file-write* (subpath (param "DIST")) (subpath (param "BUILD")) (literal "/dev/null"))\n'
    else:
        profile += '(allow file-write* (subpath (param "ROOT")) (literal "/dev/null"))\n'
        profile += '(deny file-write* (subpath (param "DEPS")))\n'
    if tool == INTERPRETER:
        params["PYTHON"] = PYTHON
        profile += '(allow file-read* (subpath (param "PYTHON")))\n'
        for i, name in enumerate(["sqlite", "openssl@3", "xz", "mpdecimal"]):
            folder = Path("/opt/homebrew/opt") / name / "lib"
            if folder.is_dir():
                params[f"LIB{i}"] = folder.resolve()
                profile += f'(allow file-read* (subpath (param "LIB{i}")))\n'
                profile += f'(allow file-read* (literal "{folder.parent}") (subpath "{folder}"))\n'
    if port:
        profile += f'(allow network-bind network-inbound (local ip "localhost:{port}"))\n'
    if local_port:
        profile += f'(allow network-outbound (remote ip "localhost:{local_port}"))\n'
    flags = [x for k, v in params.items() for x in ("-D", f"{k}={v}")]
    return ["/usr/bin/sandbox-exec", *flags, "-p", profile, tool, *args]


def limits():
    for kind, size in ((resource.RLIMIT_CPU, 35), (resource.RLIMIT_FSIZE, 32 << 20),
                       (resource.RLIMIT_NOFILE, 196), (resource.RLIMIT_CORE, 0)):
        resource.setrlimit(kind, (size, size))


def ready(pid, port):
    # A port alone doesn't prove that the child owns the listener.
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.07):
            pass
    except OSError:
        return False
    check = subprocess.run(["/usr/sbin/lsof", "-a", "-nP", "-p", str(pid),
                            "-iTCP@127.0.0.1:" + str(port), "-sTCP:LISTEN", "-Fp"],
                           env=clean_env(ROOT), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, timeout=2)
    return check.returncode == 0 and f"p{pid}".encode() in check.stdout.splitlines()


def supervise(cmd, env, cwd, timeout, port=None, sources=None, snapshot=None):
    info = ctypes.CDLL(None).proc_pidinfo
    # PROC_PIDTASKINFO starts with virtual size, then resident size, in bytes.
    sample = (ctypes.c_uint64 * 32)()
    output = bytearray()
    started = time.monotonic()
    peak = missed = 0
    announced = False
    finish_requested = False
    diagnostics = port and os.environ.get("SOULDEX_DIAGNOSTICS") == "1"
    requested = None
    child = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             preexec_fn=limits)

    def send_tail(terminal=False, reason=""):
        emit(dict(diagnostic=True, terminal=terminal, output=server_tail(output, reason, sources),
                  peakRssBytes=peak))

    def result(code, message="", evidence=None):
        if announced:
            # Only the native reader can see a premature exit. Keep the
            # failure available until the session is explicitly retired.
            if diagnostics and code != 130 and not STOP:
                send_tail(True, message or f"Server exited unexpectedly (code {code})")
            return None
        text = output.decode("utf8", "replace").replace(str(ROOT), ".").replace(str(NODE), "node")
        fields = {"importEvidence": evidence} if evidence else {}
        return reply(code, (text.strip() + "\n" + message).strip(), peakRssBytes=peak, **fields)

    try:
        fd = child.stdout.fileno()
        os.set_blocking(fd, False)
        while True:
            if STOP or os.getppid() != PARENT:
                return result(130, "Canceled")
            try:
                chunk = os.read(fd, 8192)
            except BlockingIOError:
                chunk = None
            if chunk:
                output.extend(chunk)
                if len(output) > OUTPUT_LIMIT:
                    return result(125, "Command output limit exceeded")
            elif chunk == b"" and child.poll() is not None:
                if port and not announced:
                    evidence = launch_advisory(output, sources, snapshot) if (
                        child.returncode == 1 and diagnostics and snapshot) else None
                    return result(child.returncode or 1, "Exited before opening the local port", evidence)
                return result(child.returncode)
            if time.monotonic() - started > timeout:
                return result(124, "Command timed out")
            if info(child.pid, 4, 0, ctypes.byref(sample), ctypes.sizeof(sample)) >= 16:
                missed = 0
                peak = max(peak, sample[1])
                if peak > RSS_LIMIT:
                    return result(125, "Command memory limit exceeded")
            else:
                missed += 1
                if missed > 8 and child.poll() is None:
                    return result(125, "Memory monitor unavailable")
            if port and not announced and ready(child.pid, port) and child.poll() is None:
                emit(reply(0, "", port=port, peakRssBytes=peak))
                announced = True
                output.clear()
                # Keep launch time bounded even if the model worker outlives it.
                timeout = 300 if "OLLAMA_HOST" in env else 90
            if requested is not None and (not chunk or time.monotonic() - requested > 0.15):
                send_tail()
                requested = None
            wait = [] if chunk == b"" else [fd]
            if port:
                wait.append(0)
            readable = select.select(wait, [], [], 0.04)[0]
            if 0 in readable:
                request = os.read(0, 1) if diagnostics and announced else b""
                if request != b"D":
                    finish_requested = request == b"F"
                    return result(130, "Server lease ended")
                requested = time.monotonic()
    finally:
        child.stdout.close()
        if child.poll() is None:
            child.terminate()
            try:
                status = child.wait(timeout=0.5)
                # Explicit native close only. A prior exit, forced kill or
                # cancellation must never attest to a controlled stop.
                if finish_requested and not STOP and status in (0, -signal.SIGTERM):
                    emit(dict(diagnostic=True, terminal=False, stopped=True, output=""))
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def check_script(script, extensions):
    path = Path(script)
    require(not script.startswith("-") and not path.is_absolute() and ".." not in path.parts
            and path.suffix in extensions and path.is_file(), "Expected a project entry file")


def run(command, full, port, local_port, sources, compiler=None):
    require(command, "Missing command")
    name, *args = command
    require((compiler is not None) == (name == "tsc"), "A resolved local compiler package script is required")
    compiler_libraries = []
    env = clean_env(ROOT)
    if port:
        env.update(HOST="127.0.0.1", PORT=str(port))
    if local_port:
        key = os.environ.get("SOULDEX_LOCAL_KEY", "")
        require(re.fullmatch(r"[0-9a-f]{32}", key), "Missing local service credential")
        endpoint = f"http://127.0.0.1:{local_port}/{key}"
        env.update(OLLAMA_HOST=endpoint, OLLAMA_BASE_URL=endpoint)
        if os.environ.get("SOULDEX_LOCAL_MODEL"):
            env["LOCAL_MODEL"] = os.environ["SOULDEX_LOCAL_MODEL"]
    if name in ("python", "python3") or (PYTHON and name == "python" + PYTHON.name):
        require(INTERPRETER and args, "Expected a Python script or module")
        if args[0] == "-m":
            require(len(args) > 1 and re.fullmatch(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", args[1]),
                    "Expected a Python module name")
        elif args != ["--version"]:
            check_script(args[0], (".py",))
        # No site hooks, .pth files, shell expansion or inherited PYTHONPATH.
        env["PYTHONPATH"] = os.pathsep.join((str(ROOT), str(DEPS)))
        tool, args = INTERPRETER, ["-BSu", *args]
    elif name == "tsc":
        require(not port and not local_port and type(compiler) is dict and compiler.keys() == {"helper", "libraries"},
                "Invalid compiler request")
        require(NODE.is_file() and (not args or len(args) == 2 and args[0] in ("-p", "--project")),
                "Unsupported compiler command")
        config = args[1] if args else "tsconfig.json"
        check_script(config, (".json",))
        helper = compiler["helper"]
        folders = compiler["libraries"]
        require(type(helper) is str and 1 <= len(helper) <= 32000 and type(folders) is list and len(folders) == 3
                and all(type(folder) is str for folder in folders), "Compiler runtime unavailable")
        compiler_libraries = [Path(folder) for folder in folders]
        require(all(folder.is_absolute() and folder.is_dir() and folder.resolve() == folder
                    for folder in compiler_libraries), "Compiler runtime unavailable")
        for folder in ("dist", "build"):
            (ROOT / folder).mkdir()
        flags = ["--permission", "--allow-fs-read=" + str(ROOT), "--no-warnings", "--no-addons",
                 "--max-old-space-size=192", "--max-semi-space-size=4", "--preserve-symlinks"]
        flags.extend("--allow-fs-read=" + str(folder) for folder in compiler_libraries)
        flags.extend("--allow-fs-write=" + str(ROOT / folder) for folder in ("dist", "build"))
        tool, args = NODE, [*flags, "--input-type=commonjs", "-e", helper,
                            *(str(folder) for folder in compiler_libraries), "package-build", config]
    elif name == "node":
        require(NODE.is_file() and args, "Expected a Node entry file or --test")
        flags = ["--permission", "--allow-fs-read=" + str(ROOT), "--allow-fs-write=" + str(ROOT),
                 "--no-warnings", "--no-addons", "--max-old-space-size=192"]
        if args[0] == "--experimental-transform-types":
            flags.append(args[0])
            args = args[1:]
            require(args, "Expected a Node entry file or --test")
        if args[0] == "--test":
            flags.extend(["--test", "--experimental-test-isolation=none", "--test-concurrency=1", "--test-reporter=tap"])
            args = args[1:]
        elif args[0] == "--check":
            flags.append("--check")
            args = args[1:]
            require(len(args) == 1, "Expected one Node entry file")
        elif args == ["--version"]:
            flags.extend(args)
            args = []
        if args:
            check_script(args[0], (".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"))
        tool, args = NODE, [*flags, "--", *args]
    elif full and not port and name in UTILS:
        tool = UTILS[name]
    else:
        raise Refusal("Unsupported command in this execution profile")
    cmd = sandbox(tool, args, port, local_port, compiler_libraries)
    # A local model may be cold. Waiting for its response consumes little
    # child CPU, so retain the same CPU, file, output and memory limits.
    timeout = 215 if local_port else (18 if port else 30)
    snapshot = launch_imports(args[1:], sources) if port and sources and tool == INTERPRETER else None
    return supervise(cmd, env, ROOT, timeout=timeout, port=port, sources=sources, snapshot=snapshot)


def main(request):
    require(ROOT.parent == BASE and ROOT.name.startswith(".souldex-") and
            ROOT.stat().st_uid == os.getuid() and ROOT.stat().st_mode & 0o077 == 0,
            "A private disposable execution directory is required")
    require(type(request) is dict and request.keys() <= {"op", "command", "port", "full", "compiler"},
            "Invalid execution request")
    op = request.get("op")
    full = request.get("full", False)
    command = request.get("command", [])
    require(type(full) is bool and type(command) is list and len(command) <= 32 and all(
        type(arg) is str and 1 <= len(arg) <= 500 and arg.isprintable() for arg in command),
        "Invalid command arguments")
    require("port" not in request or op == "launch", "Only a launch can bind a port")
    sources = {} if op == "launch" and os.environ.get("SOULDEX_DIAGNOSTICS") == "1" else None
    private_tree(ROOT, sources)
    local_port = int(os.environ.get("SOULDEX_LOCAL_PORT", 0))
    require(local_port == 0 or 1024 <= local_port <= 65535, "Invalid local service")
    if op == "discover":
        return discover(full, local_port)
    if op == "install":
        return install(command)
    require(op in ("run", "launch"), "Unknown execution action")
    port = None
    if op == "launch":
        requested = request.get("port", 0)
        require(type(requested) is int and (requested == 0 or 1024 <= requested <= 65535),
                "Invalid launch port")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", requested))
            port = probe.getsockname()[1]
        require(port != local_port, "Reserved model service port")
    return run(command, full, port, local_port, sources, request.get("compiler"))


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, canceled)
    signal.signal(signal.SIGINT, canceled)
    try:
        payload = sys.stdin.buffer.readline(65537)
        require(len(payload) <= 65536, "Request size limit exceeded")
        response = main(json.loads(payload))
    except Refusal as error:
        response = reply(126, str(error))
    except OSError as error:
        response = reply(126, error.strerror or "Local runtime unavailable")
    except (ValueError, TypeError, RecursionError, subprocess.SubprocessError):
        response = reply(126, "Invalid request or unavailable runtime")
    if response is not None:
        emit(response)
