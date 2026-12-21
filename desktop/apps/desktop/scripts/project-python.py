"""Static checks only. Never import or execute a project's Python."""
import ast
import json
import os
import sys
from collections import Counter, namedtuple
from itertools import islice


def bindings(body):
    # Only certify absence on plain modules. Conditional definitions,
    # wildcard imports, dynamic attributes and side effects are unknown.
    names = set()
    for stmt in body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            if stmt.decorator_list:
                return None
            names.add(stmt.name)
        elif isinstance(stmt, ast.Import):
            names.update(a.asname or a.name.split('.')[0] for a in stmt.names)
        elif isinstance(stmt, ast.ImportFrom):
            names.update(a.asname or a.name for a in stmt.names)
        elif isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.TypeAlias)):
            targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
            if not all(isinstance(t, ast.Name) for t in targets):
                return None
            if any(isinstance(n, (ast.Call, ast.NamedExpr)) for n in ast.walk(stmt)):
                return None
            names.update(t.id for t in targets)
        elif isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant):
            continue
        elif not isinstance(stmt, ast.Pass):
            return None
    return None if names.intersection(('*', '__getattr__', '__path__')) else names


def unavailable(error):
    raise error


# Contracts are advisory. Restrict the analysis to direct, unambiguous
# bindings in small projects, with no module resolution outside the inventory.
FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)
LocalClass = namedtuple("LocalClass", "provider node methods fields")
SCOPES = (*FUNCTION, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp,
          ast.DictComp, ast.GeneratorExp)
DYNAMIC = {"__new__", "__getattr__", "__getattribute__", "__setattr__",
           "__delattr__", "__slots__"}


def local_nodes(body):
    stack = list(reversed(body))
    while stack:
        node = stack.pop()
        yield node
        if not isinstance(node, SCOPES):
            stack.extend(reversed(list(ast.iter_child_nodes(node))))


def writes(nodes, args=None):
    count = Counter()
    if args:
        count.update(arg.arg for arg in (*args.posonlyargs, *args.args, *args.kwonlyargs,
                                        args.vararg, args.kwarg) if arg)
    for node in nodes:
        if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            count[node.id] += 1
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            count.update(a.asname or a.name.split('.')[0] for a in node.names)
        elif isinstance(node, (*FUNCTION, ast.ClassDef)):
            count[node.name] += 1
        elif isinstance(node, (ast.Global, ast.Nonlocal, ast.Match, ast.NamedExpr)):
            return None
        elif isinstance(node, ast.ExceptHandler) and node.name:
            count[node.name] += 1
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in {
                'exec', 'eval', 'setattr', 'delattr', 'globals', 'locals', 'vars'}:
            return None
    return None if '*' in count or '__getattr__' in count else count


def simple_assignment(node):
    if isinstance(node, ast.Assign) and len(node.targets) == 1:
        return node.targets[0], node.value
    if isinstance(node, ast.AnnAssign) and node.value:
        return node.target, node.value
    return None, None


def plain_class(path, node):
    if node.bases or node.keywords or node.decorator_list or len(node.name) > 64 or len(node.body) > 128:
        return None
    methods = {}
    fields = Counter()
    for stmt in node.body:
        if isinstance(stmt, FUNCTION):
            if (stmt.name in methods or stmt.name in DYNAMIC or len(stmt.name) > 64 or
                    len(stmt.args.args) + len(stmt.args.posonlyargs) + len(stmt.args.kwonlyargs) > 64):
                return None
            methods[stmt.name] = stmt
        elif isinstance(stmt, (ast.Assign, ast.AnnAssign)):
            target, _ = simple_assignment(stmt)
            if not isinstance(target, ast.Name) or target.id in DYNAMIC:
                return None
            fields[target.id] += 1
        elif not (isinstance(stmt, ast.Pass) or
                  isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant)):
            return None
    for item in ast.walk(node):
        if isinstance(item, ast.Attribute):
            if item.attr == "__dict__":
                return None
            if isinstance(item.ctx, (ast.Store, ast.Del)):
                fields[item.attr] += 1
        if isinstance(item, ast.Call) and isinstance(item.func, ast.Name) and item.func.id in {
                'exec', 'setattr', 'delattr', 'vars'}:
            return None
    if '__init__' in fields or fields.keys() & DYNAMIC or fields.keys() & methods.keys():
        return None
    return LocalClass(path, node, methods, fields)


def module_classes(target, classes):
    package = target + '/__init__.py'
    module = target + '.py'
    if package in classes and module in classes:
        return {}
    return classes.get(package, classes.get(module, {}))


def imported_classes(path, body, count, classes):
    names = {(name,): cls for name, cls in classes[path].items()}
    for stmt in body:
        if not isinstance(stmt, (ast.Import, ast.ImportFrom)):
            continue
        for alias in stmt.names:
            if len(names) > 512:
                return {}
            direct = isinstance(stmt, ast.ImportFrom)
            level = stmt.level if direct else 0
            module = (stmt.module or '') if direct else alias.name
            parts = module.split('.') if module else []
            if level:
                if level >= len(path.split('/')):
                    continue
                parts = path.split('/')[:-level] + parts
            elif parts[0] in sys.stdlib_module_names:
                continue
            elif '/' in path:
                sibling = path.rsplit('/', 1)[0] + '/' + parts[0]
                if sibling in entries or sibling + '.py' in entries:
                    continue
            target = '/'.join(parts)
            prefix = tuple((alias.asname or alias.name).split('.'))
            if count[prefix[0]] != 1:
                continue
            provider = module_classes(target, classes)
            if direct and alias.name in provider:
                names[prefix] = provider[alias.name]
                continue
            if direct:
                # from package import module, unless a package export may win.
                package = target + '/__init__.py'
                if package in exports and (exports[package] is None or alias.name in exports[package]):
                    continue
                target += '/' + alias.name
                provider = module_classes(target, classes)
            if len(names) + len(provider) > 512:
                return {}
            for name, cls in provider.items():
                names[prefix + (name,)] = cls
    return names


def signature(method):
    if method is None:
        return "()"
    args = method.args
    result = []
    positional = args.posonlyargs + args.args
    required = len(positional) - len(args.defaults)
    for i, arg in enumerate(positional):
        result.append(arg.arg + ("=..." if i >= required else ""))
        if i + 1 == len(args.posonlyargs):
            result.append("/")
    if args.vararg or args.kwonlyargs:
        result.append("*" + (args.vararg.arg if args.vararg else ""))
    for arg, default in zip(args.kwonlyargs, args.kw_defaults):
        result.append(arg.arg + ("=..." if default is not None else ""))
    if args.kwarg:
        result.append("**" + args.kwarg.arg)
    params = ", ".join(result)
    return "(" + (params if len(params) <= 157 else params[:154] + "...") + ")"


def mismatch(call, method):
    if any(isinstance(a, ast.Starred) for a in call.args) or any(k.arg is None for k in call.keywords):
        return None
    if method is None:
        return "takes no arguments" if call.args or call.keywords else None
    if method.decorator_list:
        return None
    args = method.args
    positional = [a.arg for a in args.posonlyargs + args.args]
    n = len(call.args) + 1  # bound receiver
    if n > len(positional) and not args.vararg:
        return "too many positional arguments"
    supplied = set(positional[:n])
    keywords = {a.arg for a in args.args + args.kwonlyargs}
    for k in call.keywords:
        if k.arg not in keywords:
            if not args.kwarg:
                return "unexpected keyword " + k.arg[:60]
        elif k.arg in supplied:
            return "multiple values for " + k.arg[:60]
        else:
            supplied.add(k.arg)
    required = positional[:len(positional) - len(args.defaults)]
    required += [a.arg for a, default in zip(args.kwonlyargs, args.kw_defaults) if default is None]
    for name in required:
        if name not in supplied:
            return "missing required argument " + name[:60]
    return None


def constructor(expr, names, shadow):
    if not isinstance(expr, ast.Call):
        return None
    obj, parts = expr.func, []
    while isinstance(obj, ast.Attribute) and len(parts) < 12:
        parts.append(obj.attr)
        obj = obj.value
    if isinstance(obj, ast.Name) and obj.id not in shadow:
        return names.get((obj.id, *reversed(parts)))
    return None


def receivers(body, count, names, shadow, fields=None):
    result = {}
    for stmt in body:
        target, value = simple_assignment(stmt)
        cls = constructor(value, names, shadow)
        if not cls:
            continue
        if fields is None and isinstance(target, ast.Name) and count[target.id] == 1:
            result[target.id] = (cls, stmt.end_lineno)
        elif (fields is not None and isinstance(target, ast.Attribute) and
              isinstance(target.value, ast.Name) and target.value.id == 'self' and
              fields[target.attr] == 1):
            result[target.attr] = (cls, stmt.end_lineno)
    return result


def advise(call, cls, name):
    _, node, methods, fields = cls
    if len(name) > 64:
        return None
    method = methods.get(name)
    if name != '__init__' and not method:
        if name.startswith('_') or name in fields:
            return None
        alternatives = [m for m in methods.values() if not m.name.startswith('_')]
        wanted = set(name.split('_'))
        alternatives.sort(key=lambda m: -len(wanted.intersection(m.name.split('_'))))
        options = [f"{m.name}{signature(m)} at line {m.lineno}" for m in alternatives[:3]]
        return (f"{node.name} at line {node.lineno} has no declared method {name}. " +
                ("Available: " + ", ".join(options) if options else ""))
    problem = mismatch(call, method)
    if problem:
        symbol = node.name + ("." + name if method else "")
        return f"{problem}. Declared {symbol}{signature(method)} at line {(method or node).lineno}"
    return None


def method_scopes(owner, names):
    # Only a single direct constructor assignment in __init__ establishes
    # the identity of self.field for the other methods of that same class.
    init = owner.methods.get('__init__')
    fields = {}
    args = init.args.posonlyargs + init.args.args if init else []
    if args and args[0].arg == 'self' and not init.decorator_list:
        count = writes(local_nodes(init.body), init.args)
        if count and count['self'] == 1:
            fields = receivers(init.body, count, names, count, owner.fields)
    for method in owner.methods.values():
        yield method, owner, fields


def known_calls(body, names, globals_, func, owner, fields):
    nodes = list(local_nodes(func.body if func else body))
    shadow = writes(nodes, func.args) if func else {}
    if shadow is None:
        return
    local = receivers(func.body, shadow, names, shadow) if func else {}
    if owner:
        params = func.args.posonlyargs + func.args.args
        if func.decorator_list or not params or params[0].arg != 'self' or shadow['self'] != 1:
            owner = None
    for call in nodes:
        if not isinstance(call, ast.Call):
            continue
        cls = constructor(call, names, shadow)
        if cls:
            yield call, cls, '__init__'
            continue
        if not isinstance(call.func, ast.Attribute):
            continue
        receiver = call.func.value
        if isinstance(receiver, ast.Name):
            if owner and receiver.id == 'self':
                cls = owner
            else:
                candidates = local if receiver.id in shadow else globals_
                cls, line = candidates.get(receiver.id, (None, 0))
                if line >= call.lineno and (not func or candidates is local):
                    continue
        elif (owner and isinstance(receiver, ast.Attribute) and
              isinstance(receiver.value, ast.Name) and receiver.value.id == 'self'):
            cls, line = fields.get(receiver.attr, (None, 0))
            if func.name == '__init__' and line >= call.lineno:
                continue
        else:
            cls = constructor(receiver, names, shadow)
        if cls:
            yield call, cls, call.func.attr


def contracts(modules):
    hints = []
    classes = {}
    counts = {path: writes(local_nodes(body)) for path, body in modules.items()}
    # Attribute writes outside an ordinary self assignment may monkey-patch
    # classes or instances. Do not infer their implementation or absence.
    patched = set()
    for path, body in modules.items():
        classes[path] = {}
        for stmt in body:
            if isinstance(stmt, ast.ClassDef) and counts[path] and counts[path][stmt.name] == 1:
                cls = plain_class(path, stmt)
                if cls:
                    classes[path][stmt.name] = cls
            for n in ast.walk(stmt):
                if (isinstance(n, ast.Attribute) and isinstance(n.ctx, (ast.Store, ast.Del))
                        and not (isinstance(n.value, ast.Name) and n.value.id == "self")):
                    patched.add(n.attr)
                if (isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and
                        n.func.id in ('setattr', 'delattr') and len(n.args) > 1):
                    attr = n.args[1]
                    if isinstance(attr, ast.Constant) and isinstance(attr.value, str):
                        patched.add(attr.value)
                    elif not (isinstance(n.args[0], ast.Name) and n.args[0].id == 'self'):
                        return []
    if patched & DYNAMIC or not any(classes.values()):
        return []
    for path, body in modules.items():
        if counts[path] is None:
            continue
        names = imported_classes(path, body, counts[path], classes)
        if not names:
            continue
        globals_ = receivers(body, counts[path], names, {})
        scopes = [(None, None, {})]
        scopes.extend((stmt, None, {}) for stmt in body if isinstance(stmt, FUNCTION))
        for owner in classes[path].values():
            scopes.extend(method_scopes(owner, names))
        for scope in scopes:
            for call, cls, name in known_calls(body, names, globals_, *scope):
                if name in patched or cls.node.name in patched:
                    continue
                reason = advise(call, cls, name)
                if reason:
                    hints.append(dict(caller=path, provider=cls.provider, line=call.lineno, reason=reason[:360]))
                    if len(hints) >= 10:
                        return hints
    return hints


# Only look up import names in this inventory. No search of sys.path or
# filesystem access derived from the contents of a project file.
entries = set()
paths = []
for root, dirs, files in os.walk('.', onerror=unavailable):
    for name in dirs + files:
        entries.add(os.path.relpath(os.path.join(root, name)))
    for name in files:
        if name.lower().endswith('.py'):
            paths.append(os.path.relpath(os.path.join(root, name)))
exports, imports, errors = {}, [], []
modules = {}
budget = 45000 if len(paths) <= 160 else 0
for path in sorted(paths):
    with open(path, encoding='utf-8-sig') as stream:
        text = stream.read()
    try:
        module = ast.parse(text, filename=path)
        compile(module, path, 'exec', dont_inherit=True)
    except SyntaxError as error:
        if len(errors) < 8:
            errors.append(f"{path}:{error.lineno or 1}: {' '.join(error.msg.split())[:140]}")
        exports[path] = None
        continue
    exports[path] = bindings(module.body)
    if budget:
        budget -= sum(1 for _ in islice(ast.walk(module), budget))
        if budget:
            modules[path] = module.body
        else:
            modules.clear()
    for stmt in module.body:
        if isinstance(stmt, ast.ImportFrom) and stmt.module:
            imports.append((path, stmt.lineno, stmt.level, stmt.module, stmt.names))
        elif isinstance(stmt, ast.Import):
            for alias in stmt.names:
                if '.' in alias.name:
                    imports.append((path, stmt.lineno, 0, alias.name, ()))


for path, line, level, name, aliases in imports:
    if len(errors) == 8:
        break
    if not level and name.split('.')[0] in sys.stdlib_module_names:
        continue
    if level >= len(path.split('/')):
        continue
    parts = (path.split('/')[:-level] if level else []) + name.split('.')
    target = '/'.join(parts)
    provider = target + '.py'
    if not level and '/' in path:
        sibling = path.rsplit('/', 1)[0] + '/' + parts[0]
        if sibling in entries or sibling + '.py' in entries:
            continue  # Resolution depends on how this script is launched.
    if target + '/__init__.py' in exports:
        continue  # Packages can also export submodules.
    # Diagnose missing modules only inside an explicitly local plain package.
    if len(parts) > 1 and exports.get('/'.join(parts[:-1]) + '/__init__.py') is None:
        continue
    if provider not in exports:
        if len(parts) > 1 and target not in entries and target + '.pyi' not in entries:
            errors.append(f"{path}:{line}: missing local module {provider[:180]}")
        continue
    declared = exports[provider]
    if declared is not None:
        for alias in aliases:
            if alias.name != '*' and not alias.name.startswith('__') and alias.name not in declared:
                errors.append(f"{path}:{line}: {provider[:180]} does not define {alias.name[:100]}")
                if len(errors) == 8:
                    break

result = {'syntax': len(paths), 'errors': errors}
if modules and not errors:
    findings = contracts(modules)
    if findings:
        result["contracts"] = findings
print(json.dumps(result, ensure_ascii=False))
