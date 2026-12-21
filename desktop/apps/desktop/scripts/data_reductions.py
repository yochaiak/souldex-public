"""Lower a small, exact subset of validated Python reductions into one DuckDB scan.

Only numeric references to described columns, fixed operators and bounded
integer literals cross into generated SQL. All final scalar arithmetic stays
in the same rational interpreter. No Python source is evaluated by DuckDB.
"""
import ast
import re
from decimal import Decimal, localcontext
from fractions import Fraction

from data_program import parse
from data_readers import check, ident


class _Unsupported(Exception):
    pass


def expect(value):
    if not value:
        raise _Unsupported()


_INTEGRAL = {'TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'HUGEINT',
             'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT'}
_ARITHMETIC = {ast.Add: '+', ast.Sub: '-', ast.Mult: '*'}
_COMPARISON = {ast.Eq: '=', ast.NotEq: '<>', ast.Lt: '<', ast.LtE: '<=',
               ast.Gt: '>', ast.GtE: '>='}


class _Scan(ast.NodeTransformer):
    def __init__(self, metadata, body):
        self.types = {name: str(kind) for name, kind, *_ in metadata}
        self.columns = {}
        self.checks = set()
        self.indexed = False
        self.body = body
        self.names = {n.id for stmt in body for n in ast.walk(stmt) if isinstance(n, ast.Name)}
        self.prefix = '_souldex_'
        while any(k.startswith(self.prefix) for k in self.names):
            self.prefix += 'x'
        self.count = self.add('count(*)')

    def add(self, sql):
        if sql not in self.columns:
            expect(len(self.columns) < 96)
            self.columns[sql] = self.prefix + str(len(self.columns))
        return ast.Name(id=self.columns[sql], ctx=ast.Load())

    def reference(self, node, row):
        expect(isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name)
               and node.value.id == row and isinstance(node.slice, ast.Constant))
        k = node.slice.value
        expect(type(k) is str and k in self.types)
        return 'src.' + ident(k), self.types[k]

    def number(self, node, row):
        if isinstance(node, ast.Constant):
            if type(node.value) is Fraction:
                # parse() derives the rational from the original decimal
                # token. Only emit constants that round-trip without loss.
                with localcontext() as context:
                    context.prec = 48
                    value = Decimal(node.value.numerator) / node.value.denominator
                expect(Fraction(value) == node.value and abs(value.adjusted()) <= 37)
                scale = max(0, -value.as_tuple().exponent)
                expect(scale <= 38 and len(value.as_tuple().digits) <= 38)
                return f"CAST({format(value, 'f')} AS DECIMAL(38,{scale}))", scale
            expect(type(node.value) is int and abs(node.value) < 10**18)
            return str(node.value), 0
        if isinstance(node, ast.Subscript):
            ref, kind = self.reference(node, row)
            if kind in _INTEGRAL:
                return ref, 0
            m = re.fullmatch(r'DECIMAL\(\d+,(\d+)\)', kind)
            expect(m)
            return ref, int(m[1])
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            x, scale = self.number(node.operand, row)
            return f'(-CAST({x} AS DECIMAL(38,{scale})))', scale
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'abs':
            expect(len(node.args) == 1)
            x, scale = self.number(node.args[0], row)
            return f'abs(CAST({x} AS DECIMAL(38,{scale})))', scale
        expect(isinstance(node, ast.BinOp) and type(node.op) in _ARITHMETIC)
        a, s = self.number(node.left, row)
        b, t = self.number(node.right, row)
        op = _ARITHMETIC[type(node.op)]
        scale = s + t if op == '*' else max(s, t)
        expect(scale <= 38)
        return f'(CAST({a} AS DECIMAL(38,{s})) {op} CAST({b} AS DECIMAL(38,{t})))', scale

    def condition(self, node, row):
        expect(isinstance(node, ast.Compare) and len(node.ops) == 1)
        op, rhs = type(node.ops[0]), node.comparators[0]
        ref, _ = self.reference(node.left, row)
        if op in (ast.Is, ast.IsNot):
            expect(isinstance(rhs, ast.Constant) and rhs.value is None)
            return ref + (' IS NULL' if op == ast.Is else ' IS NOT NULL')
        expect(op in _COMPARISON and isinstance(rhs, ast.Constant))
        left, scale = self.number(node.left, row)
        right, rhs_scale = self.number(rhs, row)
        expect(scale <= 20 and rhs_scale <= scale)
        # Python's comparisons to None differ from SQL's three-valued logic.
        if op == ast.NotEq:
            return f'({ref} IS NULL OR {left} <> {right})'
        if op != ast.Eq:
            self.checks.add(self.add(f'count(*) FILTER (WHERE {ref} IS NULL)').id)
        return f'{left} {_COMPARISON[op]} {right}'

    def visit_Subscript(self, node):
        # Push first and last values into the same scan. A missing edge
        # on an empty input is an indexing error, never a fabricated value.
        ref = node.value
        if not (isinstance(ref, ast.Subscript) and isinstance(ref.value, ast.Name) and ref.value.id == 'rows'):
            return self.generic_visit(node)
        expect(isinstance(node.ctx, ast.Load) and isinstance(node.slice, ast.Constant))
        field = node.slice.value
        expect(type(field) is str and field in self.types)
        index = ref.slice
        if isinstance(index, ast.Constant) and type(index.value) is int and index.value == 0:
            fn = 'first'
        else:
            expect(isinstance(index, ast.UnaryOp) and isinstance(index.op, ast.USub)
                   and isinstance(index.operand, ast.Constant) and type(index.operand.value) is int
                   and index.operand.value == 1)
            fn = 'last'
        self.indexed = True
        return self.add(fn + '(src.' + ident(field) + ')')

    def visit_Call(self, node):
        if len(node.args) != 1:
            return self.generic_visit(node)
        fn, values = node.func, node.args[0]
        if isinstance(fn, ast.Name):
            name = fn.id
        elif isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name) and fn.value.id in ('statistics', 'stats'):
            name = fn.attr
        else:
            return self.generic_visit(node)
        if name == 'len' and isinstance(values, ast.Name) and values.id == 'rows':
            return self.count
        if name not in ('sum', 'min', 'max', 'mean') or not isinstance(values, (ast.GeneratorExp, ast.ListComp)):
            return self.generic_visit(node)
        g = values.generators[0]
        expect(isinstance(g.iter, ast.Name) and g.iter.id == 'rows' and isinstance(g.target, ast.Name)
               and g.target.id != 'rows' and len(g.ifs) <= 1)
        expr, _ = self.number(values.elt, g.target.id)
        cond = self.condition(g.ifs[0], g.target.id) if g.ifs else None
        suffix = ' FILTER (WHERE ' + cond + ')' if cond else ''
        # SQL ignores nulls. A Python reducer over a null operand must fail
        # instead of quietly dropping it, even when all operands are null.
        invalid = (f'({cond}) AND ' if cond else '') + f'({expr}) IS NULL'
        self.checks.add(self.add(f'count(*) FILTER (WHERE {invalid})').id)
        if name in ('min', 'max'):
            return self.add(f'{name}({expr}){suffix}')
        total = self.add(f'coalesce(sum({expr}){suffix}, 0)')
        if name == 'sum':
            return total
        return ast.BinOp(left=total, op=ast.Div(), right=self.add('count(*)' + suffix))

    def prepare(self):
        # Restrict reductions to straight-line bindings and a return. Never
        # hoist a calculation out of a branch or rebind the input sequence.
        expect(isinstance(self.body[-1], ast.Return))
        for stmt in self.body[:-1]:
            expect(isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name)
                   and stmt.targets[0].id != 'rows')
        for stmt in self.body:
            for n in ast.walk(stmt):
                expect(not isinstance(n, (ast.IfExp, ast.BoolOp, ast.Lambda, ast.DictComp)))
        self.body = [self.visit(stmt) for stmt in self.body]
        expect(not any(isinstance(n, (ast.GeneratorExp, ast.ListComp)) or
                       (isinstance(n, ast.Name) and n.id == 'rows')
                       for stmt in self.body for n in ast.walk(stmt)))
        return self

    def execute(self, conn, sql):
        from data_program import run_reduced
        # The inner query has already passed the normal authorization,
        # duplicate-join and currency checks, including the program flag.
        query = 'SELECT ' + ', '.join(self.columns) + ' FROM (' + sql + ') AS src'
        row, = conn.execute(query).fetchall()
        values = dict(zip(self.columns.values(), row, strict=True))
        check(not any(values[k] for k in self.checks), 'data_types')
        check(not self.indexed or values[self.count.id], 'data_types')
        check(all(values[key] is not None for expr, key in self.columns.items()
                  if expr.startswith(('min(', 'max('))), 'data_numeric')
        return run_reduced(self.body, values), values[self.count.id]


def compile_scan(source, metadata):
    try:
        body = parse(source)
        return _Scan(metadata, body).prepare()
    except _Unsupported:
        return None
    except (SyntaxError, UnicodeError, RecursionError):
        raise ValueError('data_program') from None
