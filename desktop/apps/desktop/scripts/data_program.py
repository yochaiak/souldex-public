"""Interpret one local calculation over an already authorized, complete SQL result.

No Python bytecode, modules, host objects or callables enter the value language.
Collections contain references, never a recursively copied value. Comparisons,
keys and output are restricted separately to prevent recursive container work.
"""
import ast
from contextlib import contextmanager
from datetime import date, datetime, time
from decimal import Decimal, localcontext, Inexact, Underflow
from fractions import Fraction
import json
import math
import operator
from sys import getsizeof
from time import monotonic

MAX_RANGE = 20_000
# Cell and allocation budgets govern materialized sequences, independently
# of the number of rows that a streaming reduction can consume.
MAX_CELLS = 200_000
MAX_BITS = 1024
MAX_BATCH_ROWS = 1024
MAX_STATE_ITEMS = 8192
MAX_STATE_BYTES = 1 << 20
MAX_STATE_DEPTH = 8
PRECISION = 96
NUMBER = (int, bool, Fraction)
SCALAR = NUMBER + (str, type(None))
SEQUENCE = (list, tuple, range, dict)
BIN = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
       ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
       ast.Pow: operator.pow}
COMPARE = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Gt: operator.gt,
           ast.Lt: operator.lt, ast.GtE: operator.ge, ast.LtE: operator.le}
STATISTICS = {'mean', 'median', 'stdev', 'pstdev', 'variance', 'pvariance'}
MATH = {'sqrt', 'log', 'log10', 'exp', 'ceil', 'floor'}
BUILTINS = {'abs', 'len', 'min', 'max', 'range', 'round', 'sum', 'sorted',
            'enumerate', 'zip', 'all', 'any'}
RESERVED = BUILTINS | {'math', 'statistics', 'stats'}
METHODS = {'get', 'keys', 'items', 'values', 'append'}
NODES = (ast.Assign, ast.AugAssign, ast.For, ast.If, ast.Return, ast.Break, ast.Continue,
         ast.Expr, ast.Name, ast.Load, ast.Store, ast.Constant, ast.BinOp, ast.UnaryOp,
         ast.UAdd, ast.USub, ast.Not, ast.BoolOp, ast.And, ast.Or, ast.IfExp, ast.Compare,
         ast.In, ast.NotIn, ast.Is, ast.IsNot, ast.List, ast.Dict, ast.Tuple, ast.ListComp,
         ast.DictComp, ast.GeneratorExp, ast.comprehension, ast.Subscript, ast.Slice, ast.Call,
         ast.keyword, ast.Attribute, ast.Lambda, ast.arguments, ast.arg, *BIN, *COMPARE)


class _Invalid(ValueError):
    pass


def require(ok, code='data_program'):
    if not ok:
        raise _Invalid(code)


def limit(ok):
    require(ok, 'data_program_limit')


def number(value):
    require(type(value) in NUMBER, 'data_types')
    limit(value.numerator.bit_length() <= MAX_BITS and value.denominator.bit_length() <= MAX_BITS)
    # CSV numeric columns arrive as DECIMAL, even for exact integer IDs.
    # Normalize after the bound check without truncating fractional values.
    if type(value) is Fraction and value.denominator == 1:
        return value.numerator
    return value


def rational(value):
    require(value.is_finite(), 'data_numeric')
    # Check the exponent before constructing a power of ten.
    limit(abs(value.as_tuple().exponent) <= 400 and len(value.as_tuple().digits) <= 500)
    return number(Fraction(value))


def key(value):
    # Keep numeric dictionary keys below Python's integer hash modulus.
    require(type(value) is str or (type(value) is int and value.bit_length() <= 60), 'data_types')
    return value


def _arguments(args):
    require(not (args.posonlyargs or args.defaults or args.vararg or args.kwonlyargs or
                 args.kwarg or any(a.annotation for a in args.args)))
    return tuple(a.arg for a in args.args)


def argument(args):
    names = _arguments(args)
    require(len(names) == 1)
    return names[0]


def _parse(source, signatures):
    require(type(source) is str)
    limit(len(source) <= 8192 and len(source.encode()) <= 8192)
    module = ast.parse(source)
    require(len(module.body) == len(signatures))
    functions = {}
    pending = []
    for fn in module.body:
        require(type(fn) is ast.FunctionDef and fn.name in signatures and fn.name not in functions)
        require(_arguments(fn.args) == signatures[fn.name] and not fn.decorator_list and
                not fn.returns and not getattr(fn, 'type_params', None))
        functions[fn.name] = fn.body
        pending.extend((node, fn, 1) for node in fn.body)
    count = 0
    while pending:
        node, parent, depth = pending.pop()
        count += 1
        limit(count <= 1024 and depth <= 40)
        require(type(node) in NODES)
        if isinstance(node, ast.Constant):
            if type(node.value) is float:
                node.value = rational(Decimal(ast.get_source_segment(source, node)))
            elif type(node.value) is int:
                number(node.value)
            else:
                require(type(node.value) in (str, bool, type(None)))
                if type(node.value) is str:
                    limit(len(node.value.encode()) <= 4096)
        elif isinstance(node, ast.Name):
            require(not node.id.startswith('__'))
            if isinstance(node.ctx, ast.Store):
                require(node.id not in RESERVED)
        elif isinstance(node, ast.Call):
            f = node.func
            if isinstance(f, ast.Name):
                require(f.id in BUILTINS)
            else:
                require(isinstance(f, ast.Attribute))
                if f.attr == 'append':
                    require(isinstance(parent, ast.Expr))
                elif f.attr not in METHODS:
                    require(isinstance(f.value, ast.Name) and
                            ((f.value.id == 'math' and f.attr in MATH) or
                             (f.value.id in ('statistics', 'stats') and f.attr in STATISTICS)))
            if node.keywords:
                names = [k.arg for k in node.keywords]
                require(isinstance(f, ast.Name) and f.id == 'sorted' and
                        len(set(names)) == len(names) and set(names) <= {'key', 'reverse'})
                require(all(k.arg != 'key' or isinstance(k.value, ast.Lambda) for k in node.keywords))
        elif isinstance(node, ast.Expr):
            require(isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Attribute)
                    and node.value.func.attr == 'append')
        elif isinstance(node, ast.Attribute):
            require(isinstance(parent, ast.Call) and parent.func is node)
        elif isinstance(node, ast.Lambda):
            require(isinstance(parent, ast.keyword) and parent.arg == 'key')
            name = argument(node.args)
            require(not name.startswith('__') and name not in RESERVED)
        elif isinstance(node, ast.Assign):
            require(len(node.targets) == 1)
        elif isinstance(node, ast.For):
            require(not node.orelse)
        elif isinstance(node, ast.comprehension):
            require(not node.is_async and len(parent.generators) == 1)
        elif isinstance(node, ast.GeneratorExp):
            require(isinstance(parent, ast.Call) and len(parent.args) == 1 and
                    ((isinstance(parent.func, ast.Name) and parent.func.id in
                      ('sum', 'sorted', 'min', 'max', 'any', 'all')) or
                     (isinstance(parent.func, ast.Attribute) and parent.func.attr in STATISTICS)))
        elif isinstance(node, ast.Dict):
            require(None not in node.keys)
            limit(len(node.keys) <= 64)
        elif isinstance(node, (ast.Tuple, ast.List)):
            limit(len(node.elts) <= 64)
        pending.extend((child, node, depth + 1) for child in ast.iter_child_nodes(node))
    return functions


def parse(source):
    return _parse(source, {'analyze': ('rows',)})['analyze']


class _Return(Exception):
    pass


class _Break(Exception):
    pass


class _Continue(Exception):
    pass


class _Program:
    dict_values = SCALAR

    def __init__(self):
        self.remaining = 2_500_000
        self.slots = 500_000
        self.text_bytes = 16 << 20
        self.deadline = monotonic() + 5
        self.warnings = {}

    def step(self, n=1):
        self.remaining -= n
        limit(self.remaining >= 0)
        if n > 1 or self.remaining % 2048 == 0:
            limit(monotonic() < self.deadline)

    def reserve(self, n, weight=1):
        limit(0 <= n <= MAX_CELLS)
        self.slots -= weight * n
        limit(self.slots >= 0)

    def text(self, s):
        limit(len(s) <= 16384)
        self.text_bytes -= len(s.encode())
        limit(self.text_bytes >= 0)
        return s

    def input(self, value):
        if type(value) is str:
            return self.text(value)
        if value is None or type(value) is bool:
            return value
        if type(value) is int:
            return number(value)
        if type(value) is float:
            require(math.isfinite(value), 'data_numeric')
            self.warnings['Input includes floating-point values.'] = None
            return rational(Decimal(str(value)))
        if type(value) is Decimal:
            return rational(value)
        if type(value) in (date, datetime, time):
            return self.text(value.isoformat())
        raise _Invalid('data_types')

    def sequence(self, obj):
        require(type(obj) in SEQUENCE, 'data_types')
        self.step(len(obj))
        return obj

    def put(self, obj, k, value):
        require(type(obj) is dict and type(value) in self.dict_values, 'data_types')
        if key(k) not in obj:
            limit(len(obj) < MAX_CELLS)
            self.reserve(1, 4)
        obj[k] = value

    def append(self, obj, value):
        require(type(obj) is list and type(value) in SCALAR + (dict, tuple), 'data_types')
        limit(len(obj) < MAX_CELLS)
        self.reserve(1)
        obj.append(value)

    def bind(self, name, value, env):
        self.step()
        if isinstance(name, ast.Name):
            env[name.id] = value
        elif isinstance(name, (ast.Tuple, ast.List)):
            require(type(value) in (tuple, list) and len(name.elts) == len(value), 'data_types')
            for target, item in zip(name.elts, value):
                self.bind(target, item, env)
        else:
            require(isinstance(name, ast.Subscript))
            obj, index = self.expr(name.value, env), self.expr(name.slice, env)
            if type(obj) is list:
                require(type(index) is int and type(value) in SCALAR, 'data_types')
                obj[index] = value
            else:
                self.put(obj, index, value)

    def block(self, body, env):
        for stmt in body:
            self.step()
            if isinstance(stmt, ast.Return):
                require(stmt.value is not None, 'data_program_result')
                raise _Return(self.expr(stmt.value, env))
            if isinstance(stmt, ast.Assign):
                self.bind(stmt.targets[0], self.expr(stmt.value, env), env)
            elif isinstance(stmt, ast.AugAssign):
                require(isinstance(stmt.target, (ast.Name, ast.Subscript)))
                left = self.expr(stmt.target, env)
                self.bind(stmt.target, self.binary(stmt.op, left, self.expr(stmt.value, env)), env)
            elif isinstance(stmt, ast.For):
                for value in self.sequence(self.expr(stmt.iter, env)):
                    self.bind(stmt.target, value, env)
                    try:
                        self.block(stmt.body, env)
                    except _Continue:
                        continue
                    except _Break:
                        break
            elif isinstance(stmt, ast.If):
                self.block(stmt.body if self.expr(stmt.test, env) else stmt.orelse, env)
            elif isinstance(stmt, ast.Expr):
                self.expr(stmt.value, env)
            elif isinstance(stmt, ast.Break):
                raise _Break()
            elif isinstance(stmt, ast.Continue):
                raise _Continue()
            else:
                raise _Invalid('data_program')

    def binary(self, op, a, b):
        if type(op) is ast.Add and type(a) is type(b) is str:
            return self.text(a + b)
        number(a)
        number(b)
        if isinstance(op, ast.Pow):
            require(type(b) is int, 'data_types')
            limit(abs(b) <= 64 and abs(b) * max(a.numerator.bit_length(), a.denominator.bit_length())
                  <= MAX_BITS + 64)
        if isinstance(op, ast.Div) or (isinstance(op, ast.Pow) and b < 0):
            a = Fraction(a)
        return number(BIN[type(op)](a, b))

    def compare(self, op, a, b):
        if isinstance(op, (ast.Is, ast.IsNot)):
            require(a is None or b is None or type(b) is bool)
            return (a is b) == isinstance(op, ast.Is)
        require(type(a) in SCALAR, 'data_types')
        if isinstance(op, (ast.In, ast.NotIn)):
            if type(b) is dict:
                key(a)
            elif type(b) is str:
                self.step(len(b))
            else:
                self.sequence(b)
            return (a in b) == isinstance(op, ast.In)
        require(type(b) in SCALAR, 'data_types')
        return COMPARE[type(op)](a, b)

    def expr(self, x, env):
        self.step()
        if isinstance(x, ast.Name):
            return env[x.id]
        if isinstance(x, ast.Constant):
            return x.value
        if isinstance(x, ast.Subscript):
            obj = self.expr(x.value, env)
            if isinstance(x.slice, ast.Slice):
                require(type(obj) in (list, tuple, range, str), 'data_types')
                parts = [self.expr(p, env) if p else None for p in
                         (x.slice.lower, x.slice.upper, x.slice.step)]
                require(all(p is None or type(p) is int for p in parts), 'data_types')
                s = slice(*parts)
                self.reserve(len(range(*s.indices(len(obj)))))
                result = obj[s]
                # A tiny repeatedly sliced range can still grow an enormous step.
                if type(result) is range:
                    return list(result)
                return self.text(result) if type(result) is str else result
            index = self.expr(x.slice, env)
            if type(obj) is dict:
                return obj[key(index)]
            require(type(obj) in (list, tuple, str, range) and type(index) is int, 'data_types')
            return obj[index]
        if isinstance(x, ast.BinOp):
            return self.binary(x.op, self.expr(x.left, env), self.expr(x.right, env))
        if isinstance(x, ast.UnaryOp):
            v = self.expr(x.operand, env)
            if isinstance(x.op, ast.Not):
                return not v
            return -number(v) if isinstance(x.op, ast.USub) else +number(v)
        if isinstance(x, ast.Compare):
            a = self.expr(x.left, env)
            for op, item in zip(x.ops, x.comparators):
                b = self.expr(item, env)
                if not self.compare(op, a, b):
                    return False
                a = b
            return True
        if isinstance(x, ast.BoolOp):
            for item in x.values:
                v = self.expr(item, env)
                if bool(v) == isinstance(x.op, ast.Or):
                    break
            return v
        if isinstance(x, ast.IfExp):
            return self.expr(x.body if self.expr(x.test, env) else x.orelse, env)
        if isinstance(x, ast.Call):
            return self.call(x, env)
        if isinstance(x, ast.Dict):
            out = {}
            self.reserve(1, 4)
            for k, v in zip(x.keys, x.values):
                label = key(self.expr(k, env))
                require(label not in out, 'data_program_result')
                self.put(out, label, self.expr(v, env))
            return out
        if isinstance(x, (ast.Tuple, ast.List)):
            self.reserve(len(x.elts) + 1)
            items = [self.expr(i, env) for i in x.elts]
            require(all(type(i) in SCALAR + (dict, tuple) for i in items), 'data_types')
            return tuple(items) if isinstance(x, ast.Tuple) else items
        if isinstance(x, (ast.ListComp, ast.DictComp, ast.GeneratorExp)):
            as_dict = isinstance(x, ast.DictComp)
            out = {} if as_dict else []
            self.reserve(1, 4)
            for item in self.comprehension(x, env):
                if as_dict:
                    self.put(out, *item)
                else:
                    self.append(out, item)
            return out
        raise _Invalid('data_program')

    def comprehension(self, x, env):
        gen = x.generators[0]
        local = env.copy()
        for obj in self.sequence(self.expr(gen.iter, env)):
            self.bind(gen.target, obj, local)
            if all(self.expr(test, local) for test in gen.ifs):
                if isinstance(x, ast.DictComp):
                    yield self.expr(x.key, local), self.expr(x.value, local)
                else:
                    yield self.expr(x.elt, local)

    def ordered(self, values, env, keywords):
        self.reserve(len(values), 3)
        self.step(len(values) * len(values).bit_length())
        opts = {k.arg: k.value for k in keywords}
        reverse = self.expr(opts['reverse'], env) if 'reverse' in opts else False
        require(type(reverse) is bool, 'data_types')
        hook = opts.get('key')
        if hook:
            require(isinstance(hook, ast.Lambda))
            local = env.copy()
            param = argument(hook.args)

        def order(item):
            if hook:
                local[param] = item
                item = self.expr(hook.body, local)
            if type(item) is tuple:
                self.step(len(item) * len(values).bit_length())
                require(all(type(v) in SCALAR for v in item), 'data_types')
            else:
                require(type(item) in SCALAR, 'data_types')
            return item
        return sorted(values, key=order, reverse=reverse)

    def transcendental(self, name, v):
        self.step(1000)
        if name in ('floor', 'ceil'):
            return math.floor(v) if name == 'floor' else math.ceil(v)
        with localcontext() as ctx:
            ctx.prec = PRECISION
            ctx.traps[Underflow] = True
            ctx.clear_flags()
            value = Decimal(v.numerator) / v.denominator
            functions = {'sqrt': value.sqrt, 'log': value.ln, 'log10': value.log10, 'exp': value.exp}
            result = functions[name]()
            if ctx.flags[Inexact]:
                self.warnings['Mathematical functions rounded to 96 significant digits.'] = None
            return rational(result)

    def call(self, node, env):
        f = node.func
        name = f.id if isinstance(f, ast.Name) else f.attr
        if name in ('all', 'any') and len(node.args) == 1 and isinstance(node.args[0], ast.GeneratorExp):
            iterator = self.comprehension(node.args[0], env)
            return any(iterator) if name == 'any' else all(iterator)
        args = [self.expr(arg, env) for arg in node.args]
        n = len(args)
        if name in METHODS:
            obj = self.expr(f.value, env)
            if name == 'append':
                require(n == 1)
                return self.append(obj, args[0])
            require(type(obj) is dict, 'data_types')
            if name == 'get':
                require(n in (1, 2))
                return obj.get(key(args[0]), args[1] if n == 2 else None)
            require(n == 0)
            self.reserve(len(obj), 3 if name == 'items' else 1)
            return list({'keys': obj.keys, 'items': obj.items, 'values': obj.values}[name]())
        if name == 'range':
            require(1 <= n <= 3 and all(type(a) is int and a.bit_length() <= 60 for a in args))
            result = range(*args)
            limit(len(result) <= MAX_RANGE)
            return result
        if name == 'zip':
            require(1 <= n <= 8)
            items = [self.sequence(a) for a in args]
            self.reserve(min(map(len, items)), n + 2)
            return list(zip(*items))
        if name == 'round':
            require(n == 1 or (n == 2 and type(args[1]) is int and abs(args[1]) <= 96))
            return number(round(number(args[0]), *args[1:]))
        if name in ('min', 'max'):
            values = self.sequence(args[0]) if n == 1 else args
            require(values and all(type(v) in SCALAR for v in values), 'data_types')
            return min(values) if name == 'min' else max(values)
        require(n == 1)
        arg = args[0]
        if name == 'len':
            require(type(arg) in SEQUENCE + (str,), 'data_types')
            return len(arg)
        if name == 'abs':
            return abs(number(arg))
        if name in MATH:
            return self.transcendental(name, number(arg))
        values = self.sequence(arg)
        if name == 'enumerate':
            self.reserve(len(values), 3)
            return list(enumerate(values))
        if name == 'sorted':
            return self.ordered(values, env, node.keywords)
        if name in ('any', 'all'):
            return any(values) if name == 'any' else all(values)
        if name == 'median':
            require(values, 'data_numeric')
            v = self.ordered(values, env, [])
            i = len(v) // 2
            if len(v) % 2:
                return number(v[i])
            return number(Fraction(number(v[i - 1]) + number(v[i]), 2))
        require(name in STATISTICS or name == 'sum')
        total = 0
        for item in values:
            total = number(total + number(item))
        if name == 'sum':
            return total
        require(values, 'data_numeric')
        mean = number(Fraction(total, len(values)))
        if name == 'mean':
            return mean
        self.step(len(values) * 3)
        divisor = len(values) - int(name in ('variance', 'stdev'))
        require(divisor > 0, 'data_numeric')
        squares = 0
        for item in values:
            squares = number(squares + (item - mean) ** 2)
        variance = number(Fraction(squares, divisor))
        return self.transcendental('sqrt', variance) if name in ('pstdev', 'stdev') else variance

    def display(self, value):
        require(type(value) in SCALAR, 'data_program_result')
        if value is None:
            return None
        if type(value) is Fraction:
            if value.denominator == 1:
                return str(value.numerator)
            # Terminating decimals need at most MAX_BITS decimal fractional
            # places. Round only if the reduced denominator has other factors.
            den = value.denominator
            for factor in (2, 5):
                while den % factor == 0:
                    den //= factor
            with localcontext() as ctx:
                ctx.prec = 2 * MAX_BITS if den == 1 else PRECISION
                ctx.clear_flags()
                v = Decimal(value.numerator) / value.denominator
                if ctx.flags[Inexact]:
                    self.warnings['Result rounded to 96 significant digits.'] = None
                s = format(v, 'f')
                limit(len(s) <= 1000)
                return s.rstrip('0').rstrip('.') if '.' in s else s
        s = str(value)
        limit(len(s) <= 1000)
        return s

    def result(self, result):
        records = [result] if type(result) is dict else result
        require(type(records) is list and records and type(records[0]) is dict, 'data_program_result')
        limit(len(records) <= 100 and len(records[0]) <= 32)
        columns = list(records[0])
        require(columns and all(type(c) is str and 0 < len(c) <= 120 and c.strip() for c in columns),
                'data_program_result')
        rows = []
        size = len(json.dumps(columns).encode())
        for record in records:
            require(type(record) is dict and record.keys() == records[0].keys(), 'data_program_result')
            row = [self.display(record[c]) for c in columns]
            size += len(json.dumps(row).encode()) + 1
            limit(size <= (96 << 10))
            rows.append(row)
        limit(monotonic() < self.deadline)
        return dict(columns=columns, rows=rows, approximate=bool(self.warnings), warnings=list(self.warnings))


@contextmanager
def _errors():
    """Translate only interpreter errors. Upstream cursor failures propagate."""
    try:
        yield
    except _Invalid:
        raise
    except (SyntaxError, UnicodeError, _Break, _Continue, RecursionError):
        raise _Invalid('data_program') from None
    except (ArithmeticError, ValueError):
        raise _Invalid('data_numeric') from None
    except (KeyError, IndexError, TypeError, RuntimeError):
        raise _Invalid('data_types') from None


def _fields(columns):
    require(type(columns) is list and columns, 'data_types')
    limit(len(columns) <= 256)
    require(all(type(c) is str and 0 < len(c) <= 512 for c in columns) and
            len(set(columns)) == len(columns), 'data_types')


def _records(engine, columns, rows, maximum):
    require(type(rows) in (list, tuple), 'data_types')
    limit(len(rows) <= maximum and len(rows) * len(columns) <= MAX_CELLS)
    data = []
    for row in rows:
        require(type(row) in (list, tuple) and len(row) == len(columns), 'data_types')
        data.append({c: engine.input(v) for c, v in zip(columns, row)})
    return data


def _call(engine, body, env):
    try:
        engine.block(body, env)
    except _Return as output:
        return output.args[0]
    raise _Invalid('data_program_result')


def run_program(source, columns, rows):
    """Return bounded display data or a stable error code. Never analyze a preview."""
    with _errors():
        engine = _Program()
        body = parse(source)
        _fields(columns)
        require(type(rows) is list, 'data_types')
        records = _records(engine, columns, rows, MAX_CELLS)
        return engine.result(_call(engine, body, {'rows': records}))


def run_reduced(body, values):
    """Finish an already validated analyze() AST with native reduction results."""
    with _errors():
        engine = _Program()
        require(type(body) is list and type(values) is dict, 'data_program')
        limit(len(values) <= 1024)
        env = {name: engine.input(value) for name, value in values.items()}
        return engine.result(_call(engine, body, env))


class _Reducer(_Program):
    # Explicit update/finish reducers can keep nested counters and bounded
    # buffers. Every reachable value is checked before the next batch.
    dict_values = SCALAR + (dict, tuple, list)


def _check_state(engine, state):
    """Budget the complete surviving object graph, including keys and aliases."""
    require(type(state) is dict, 'data_program_result')
    items = MAX_STATE_ITEMS
    space = MAX_STATE_BYTES
    ancestors = set()

    def visit(obj, depth):
        nonlocal items, space
        items -= 1
        limit(items >= 0 and depth <= MAX_STATE_DEPTH)
        kind = type(obj)
        require(kind in _Reducer.dict_values, 'data_program_result')
        space -= getsizeof(obj)
        if kind is Fraction:
            space -= getsizeof(obj.numerator) + getsizeof(obj.denominator)
        limit(space >= 0)
        if kind in NUMBER:
            number(obj)
        elif kind in (list, tuple, dict):
            require(id(obj) not in ancestors, 'data_program_result')
            ancestors.add(id(obj))
            if kind is dict:
                for k, value in obj.items():
                    visit(key(k), depth + 1)
                    visit(value, depth + 1)
            else:
                for value in obj:
                    visit(value, depth + 1)
            ancestors.remove(id(obj))

    visit(state, 0)
    engine.step(MAX_STATE_ITEMS - items)
    limit(monotonic() < engine.deadline)


def run_stream(program, fields, batches):
    """Apply update(state, rows) to each bounded batch, then finish(state) once."""
    with _errors():
        functions = _parse(program, {'update': ('state', 'rows'), 'finish': ('state',)})
        _fields(fields)
    state, warnings = {}, {}
    for batch in batches:
        with _errors():
            engine = _Reducer()
            engine.warnings = warnings
            rows = _records(engine, fields, batch, MAX_BATCH_ROWS)
            if not rows:
                continue
            state = _call(engine, functions['update'], {'state': state, 'rows': rows})
            _check_state(engine, state)
            del rows
    with _errors():
        engine = _Reducer()
        engine.warnings = warnings
        return engine.result(_call(engine, functions['finish'], {'state': state}))


def _loop_parts(source):
    body = parse(source)
    loops = [i for i, stmt in enumerate(body) if isinstance(stmt, ast.For)]
    require(len(loops) == 1 and isinstance(body[-1], ast.Return))
    index = loops[0]
    before, loop, after = body[:index], body[index], body[index+1:]
    require(isinstance(loop.iter, ast.Name) and loop.iter.id == 'rows')
    require(isinstance(loop.target, ast.Name) and loop.target.id != 'rows')
    # The original iterable cannot escape, be reassigned or be indexed.
    # len(rows) in the suffix needs only a cardinality, never retained data.
    permitted = {loop.iter}
    for stmt in after:
        for node in ast.walk(stmt):
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and
                    node.func.id == 'len' and len(node.args) == 1 and
                    isinstance(node.args[0], ast.Name) and node.args[0].id == 'rows'):
                permitted.add(node.args[0])
    for stmt in body:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Name) and node.id == 'rows':
                require(node in permitted)
            if isinstance(node, ast.Return):
                require(node is body[-1])
            require(not isinstance(node, ast.Break))
            # Analyze programs that build a full sequence retain their
            # original small-input path. Explicit reducers can keep buffers.
            require(not (isinstance(node, ast.Attribute) and node.attr == 'append'))
    return before, loop, after


def is_loop(program):
    """Recognize the row-independent initialization and finalization subset."""
    try:
        with _errors():
            _loop_parts(program)
        return True
    except _Invalid:
        return False


def run_loop(program, fields, batches):
    """Continue a validated analyze() loop across batches without replaying setup."""
    with _errors():
        before, loop, after = _loop_parts(program)
        _fields(fields)
        engine = _Program()
        env, warnings = {}, engine.warnings
        engine.block(before, env)
        _check_state(engine, env)
    total = 0
    for batch in batches:
        with _errors():
            engine = _Program()
            engine.warnings = warnings
            env['rows'] = _records(engine, fields, batch, MAX_BATCH_ROWS)
            total += len(env['rows'])
            engine.block([loop], env)
            del env['rows']
            _check_state(engine, env)
    with _errors():
        engine = _Program()
        engine.warnings = warnings
        # Only len(rows) can read this binding, as verified by _loop_parts.
        env['rows'] = range(total)
        return engine.result(_call(engine, after, env))


_VARIANCE = {'variance', 'pvariance', 'stdev', 'pstdev'}
_FOLDS = _VARIANCE | {'sum', 'mean', 'len', 'min', 'max', 'all', 'any'}


class _Fold:
    """One bounded accumulator shared by all reductions over a named sequence."""

    def __init__(self, index, expression):
        self.expression = expression
        self.prefix = f'__fold_{index}_'  # Double underscores are forbidden in user names.
        self.wanted = set()
        self.state = {'n': 0, 'total': 0, 'squares': 0, 'any': False, 'all': True}

    def result_name(self, op):
        self.wanted.add(op)
        return ast.Name(id=self.prefix + op, ctx=ast.Load())

    def feed(self, engine, env):
        want, s = self.wanted, self.state
        if self.expression is None:
            rows = env['rows']
            if rows and not s['n'] and 'first' in want:
                s['first'] = rows[0]
            if rows and 'last' in want:
                s['last'] = rows[-1]
            s['n'] += len(rows)
            return
        lazy = isinstance(self.expression, ast.GeneratorExp)
        if lazy and (s['any'] or not s['all']):
            return
        variance = bool(want & _VARIANCE)
        total = variance or 'sum' in want or 'mean' in want
        for item in engine.comprehension(self.expression, env):
            engine.step()
            require(type(item) in SCALAR + (dict, tuple), 'data_types')
            if not s['n'] and 'first' in want:
                s['first'] = item
            if 'last' in want:
                s['last'] = item
            s['n'] += 1
            if total:
                s['total'] = number(s['total'] + number(item))
                if variance:
                    s['squares'] = number(s['squares'] + number(item * item))
            if 'min' in want or 'max' in want:
                require(type(item) in SCALAR, 'data_types')
                if 'min' in want and ('min' not in s or item < s['min']):
                    s['min'] = item
                if 'max' in want and ('max' not in s or item > s['max']):
                    s['max'] = item
            if 'any' in want and item:
                s['any'] = True
                if lazy:
                    break
            if 'all' in want and not item:
                s['all'] = False
                if lazy:
                    break

    def finish(self, engine, env):
        s = self.state
        n = s['n']
        for op in sorted(self.wanted):
            if op in ('mean', 'sum'):
                value = s['total']
                if op == 'mean':
                    require(n, 'data_numeric')
                    value = number(Fraction(value, n))
            elif op in _VARIANCE:
                divisor = n - int(op in ('variance', 'stdev'))
                require(divisor > 0, 'data_numeric')
                # The subtraction is exact even for large, nearly equal values.
                correction = number(Fraction(s['total'] * s['total'], n))
                value = number(Fraction(s['squares'] - correction, divisor))
                if op in ('stdev', 'pstdev'):
                    value = engine.transcendental('sqrt', value)
            elif op == 'len':
                value = n
            else:
                require(op in s, 'data_types')
                value = s[op]
            env[self.prefix + op] = value


class _ExpressionPlan(ast.NodeTransformer):
    """Extract independent reducers from validated, straight-line calculations."""

    def __init__(self, source):
        statements = parse(source)
        require(isinstance(statements[-1], ast.Return))
        self.setup, self.finish, self.folds = [], [], []
        self.constants = set()
        self.sources = {'rows': self._fold(None)}
        assigned = {'rows'}
        for stmt in statements:
            if isinstance(stmt, ast.Assign):
                target = stmt.targets[0]
                require(isinstance(target, ast.Name) and target.id not in assigned)
                assigned.add(target.id)
                if isinstance(stmt.value, ast.ListComp):
                    self.sources[target.id] = self._fold(stmt.value)
                    continue
                if not self.finish and len(self.sources) == 1 and not any(
                        isinstance(n, ast.Name) and n.id == 'rows' for n in ast.walk(stmt)):
                    self.constants.add(target.id)
                    self.setup.append(stmt)
                    continue
            else:
                require(isinstance(stmt, ast.Return))
            self.finish.append(self.visit(stmt))
        require(any(f.wanted for f in self.folds))
        require(all(f.wanted for f in self.folds[1:]))
        for stmt in self.finish:
            for n in ast.walk(stmt):
                require(not (isinstance(n, ast.Name) and n.id in self.sources))
                require(not isinstance(n, (ast.GeneratorExp, ast.ListComp, ast.DictComp, ast.Lambda)))

    def _fold(self, expression):
        limit(len(self.folds) < 33)
        if expression is not None:
            gen = expression.generators[0]
            require(isinstance(gen.iter, ast.Name) and gen.iter.id == 'rows')
            require(isinstance(gen.target, ast.Name) and gen.target.id != 'rows')
            allowed = self.constants | RESERVED | {gen.target.id}
            # A statistic depending on an earlier reduction needs another
            # pass over the input. Do not silently compute it per batch.
            for part in [expression.elt, *gen.ifs]:
                for node in ast.walk(part):
                    require(not isinstance(node, (ast.comprehension, ast.Lambda)))
                    require(not isinstance(node, ast.Name) or node.id in allowed)
        fold = _Fold(len(self.folds), expression)
        self.folds.append(fold)
        return fold

    def visit_Call(self, node):
        if len(node.args) == 1:
            f, arg = node.func, node.args[0]
            name = f.id if isinstance(f, ast.Name) else f.attr
            if name in _FOLDS:
                if isinstance(arg, (ast.ListComp, ast.GeneratorExp)):
                    return self._fold(arg).result_name(name)
                if isinstance(arg, ast.Name) and arg.id in self.sources:
                    require(arg.id != 'rows' or name == 'len')
                    return self.sources[arg.id].result_name(name)
        return self.generic_visit(node)

    def visit_Subscript(self, node):
        if isinstance(node.value, ast.Name) and node.value.id in self.sources:
            index = node.slice
            if isinstance(index, ast.Constant) and type(index.value) is int and index.value == 0:
                return self.sources[node.value.id].result_name('first')
            require(isinstance(index, ast.UnaryOp) and isinstance(index.op, ast.USub) and
                    isinstance(index.operand, ast.Constant) and type(index.operand.value) is int and
                    index.operand.value == 1)
            return self.sources[node.value.id].result_name('last')
        return self.generic_visit(node)

    # Avoid hoisting a calculation from a branch which might never execute.
    def visit_IfExp(self, node):
        node.test = self.visit(node.test)
        return node

    def visit_BoolOp(self, node):
        node.values[0] = self.visit(node.values[0])
        return node

    def visit_Compare(self, node):
        node.left = self.visit(node.left)
        node.comparators[0] = self.visit(node.comparators[0])
        return node


def is_stream_expression(program):
    try:
        with _errors():
            _ExpressionPlan(program)
        return True
    except _Invalid:
        return False


def run_expression(program, fields, batches):
    """Reduce independent Python expressions in one pass over a complete cursor."""
    with _errors():
        plan = _ExpressionPlan(program)
        _fields(fields)
        engine = _Program()
        env, warnings = {}, engine.warnings
        engine.block(plan.setup, env)
        _check_state(engine, env)
        state = {i: fold.state for i, fold in enumerate(plan.folds)}
    for batch in batches:
        with _errors():
            engine = _Program()
            engine.warnings = warnings
            env['rows'] = _records(engine, fields, batch, MAX_BATCH_ROWS)
            for fold in plan.folds:
                fold.feed(engine, env)
            del env['rows']
            _check_state(engine, state)
    with _errors():
        engine = _Program()
        engine.warnings = warnings
        for fold in plan.folds:
            fold.finish(engine, env)
        return engine.result(_call(engine, plan.finish, env))
