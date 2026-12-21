"""Bounded, read-only SQL for the broker's private, locked DuckDB connection.

Use the same DuckDB parser for authorization and execution. The only SQL run
before authorization consists of fixed parser calls with bound parameters.
The caller registers the returned table IDs, runs guard(), and wraps the
validated statement in its output limit. No untrusted UDFs or macros may be
installed in the worker connection.
"""
import json
import re

import duckdb

_TABLE = re.compile(r't[0-9]+(?:_[0-9]+)?', re.ASCII | re.I)
_NAME = re.compile(r'[a-z_][a-z0-9_]{0,63}', re.ASCII | re.I)
_COMPLEX = 'data_sql_complex'
_FUNC = 'data_sql_function'
_JOIN = 'data_duplicate_join'
_CURRENCY = {'currency', 'currency_code', 'ccy', 'מטבע', 'קוד מטבע'}
_CONTEXT = set('''current_catalog current_schema current_database current_user session_user user
    current_role current_date current_time current_timestamp localtimestamp localtime'''.split())
_AGGREGATES = set('''sum avg mean median min max first last quantile quantile_cont quantile_disc
    stddev stddev_pop stddev_samp variance var_pop var_samp mad corr covar_pop covar_samp
    kurtosis skewness regr_slope regr_intercept regr_count regr_r2 regr_avgx regr_avgy
    regr_sxx regr_sxy regr_syy'''.split())
_WINDOWS = set('''row_number rank dense_rank percent_rank cume_dist ntile lead lag first_value
    last_value nth_value'''.split())
_FUNCTIONS = _AGGREGATES | _WINDOWS | set('''
    + - * / // % ^ ~~ !~~ ~~* !~~* count count_star count_if countif bool_and bool_or
    abs round floor ceil ceiling trunc power pow sqrt cbrt ln log log10 log2 exp sign
    sin cos tan pi mod greatest least if nullif isfinite isnan isinf
    lower upper length char_length octet_length trim ltrim rtrim left right substring substr
    starts_with ends_with contains strpos
    date_trunc date_part date_diff date_sub datediff datepart datetrunc date_add
    year month day hour minute second dayofweek dayofyear isodow isoyear week quarter
    monthname dayname last_day make_date strftime strptime try_strptime
    epoch to_years to_months to_weeks to_days to_hours to_minutes to_seconds
'''.split())
_TYPES = set('''integer int smallint tinyint bigint hugeint real double float decimal numeric
    boolean bool varchar text string date time timestamp interval'''.split())
_FLOAT_TYPES = {'double', 'float', 'real', 'float4', 'float8', 'double precision'}
# Several overloaded statistics return DECIMAL for some inputs and DOUBLE
# for others. Keep those conservative even when the final column is exact.
_FLOAT_MATH = (_AGGREGATES - {'sum', 'min', 'max', 'first', 'last'}) | set('''
    / // ^ power pow sqrt cbrt ln log log10 log2 exp sin cos tan pi ceil ceiling floor
    percent_rank cume_dist epoch to_seconds isnan'''.split())
_COMPARE = set('''COMPARE_EQUAL COMPARE_NOTEQUAL COMPARE_LESSTHAN COMPARE_LESSTHANOREQUALTO
    COMPARE_GREATERTHAN COMPARE_GREATERTHANOREQUALTO COMPARE_DISTINCT_FROM
    COMPARE_NOT_DISTINCT_FROM'''.split())


def _require(value, code='data_sql'):
    if not value:
        raise ValueError(code)


def _fields(obj, names):
    _require(isinstance(obj, dict) and not obj.keys() - set(names.split()))


def _name(name):
    _require(isinstance(name, str) and _NAME.fullmatch(name))
    return name.lower()


def _plain(obj):
    obj.pop('query_location', None)
    obj.pop('query_location_length', None)
    return obj


def _parse(conn, sql):
    _require(isinstance(sql, str) and sql.strip() and '\0' not in sql)
    encoded = sql.encode()
    _require(len(encoded) <= 16_384, _COMPLEX)
    # Bound parser expansion before DuckDB builds grouping sets. Use its
    # lexer to distinguish keywords from quoted column names and literals.
    tokens = duckdb.tokenize(sql)
    _require(len(tokens) <= 1536, _COMPLEX)
    depth = 0
    for (i, kind), (j, _) in zip(tokens, tokens[1:] + [(len(encoded), None)]):
        word = encoded[i:j].strip().lower()
        if kind == duckdb.token_type.keyword:
            _require(word not in {b'cube', b'grouping', b'rollup', b'recursive', b'pivot', b'unpivot'}, _COMPLEX)
        depth += (word == b'(') - (word == b')')
        _require(depth <= 48, _COMPLEX)
    raw = conn.execute(
        'SELECT json_serialize_sql(?, skip_null:=true, skip_empty:=true, skip_default:=true)',
        [sql],
    ).fetchall()[0][0]
    _require(len(raw) <= 256 * 1024, _COMPLEX)
    parsed = json.loads(raw, object_hook=_plain)
    _require(parsed.get('error') is False and len(parsed.get('statements', [])) == 1)
    stmt = parsed['statements'][0]
    _fields(stmt, 'node')
    return stmt['node']


def _render(conn, node):
    payload = json.dumps({'error': False, 'statements': [{'node': node}]}, ensure_ascii=False)
    sql = conn.execute('SELECT json_deserialize_sql(?::JSON)', [payload]).fetchall()[0][0]
    # Close parser/printer discrepancies before interpolating into a wrapper.
    _require(_parse(conn, sql) == node)
    return sql


def _constant(expr, maximum):
    _require(expr.get('class') == 'CONSTANT' and expr['literal']['kind'] == 'INTEGER', _COMPLEX)
    _require(0 <= int(expr['literal']['text']) <= maximum, _COMPLEX)


class _Validator:
    def __init__(self, allowed):
        self.allowed = allowed
        self.ids = []
        self.joins = []
        self.aggregates = []
        self.cost = self.queries = self.expressions = 0

    def orders(self, obj, scope):
        for item in obj.get('orders', []):
            _fields(item, 'type null_order expression')
            self.expr(item['expression'], scope)

    def expr(self, e, scope):
        self.expressions += 1
        _require(self.expressions <= 384, _COMPLEX)
        cls, kind = e['class'], e['type']
        base = 'class type alias '
        if cls == 'COLUMN_REF':
            _fields(e, base + 'column_names')
            cols = e['column_names']
            _require(1 <= len(cols) <= 2 and all(0 < len(c) <= 1024 for c in cols))
            _require(len(cols) == 2 or cols[0].lower() not in _CONTEXT, _FUNC)
        elif cls == 'CONSTANT':
            _fields(e, base + 'literal')
            val = e['literal']
            _fields(val, 'kind text')
            _require(val['kind'] in {'INTEGER', 'NUMERIC', 'STRING', 'BOOLEAN', 'NULL_LITERAL'})
            _require(len(val.get('text', '')) <= 2048, _COMPLEX)
        elif cls == 'STAR':
            _fields(e, base + 'relation_name')
        elif cls in ('FUNCTION', 'WINDOW'):
            name = e['function_name']
            _require(name in _FUNCTIONS and e.get('qualified_name') == {'path': [name]}, _FUNC)
            _fields(e, base + 'function_name qualified_name filter arguments order_bys is_operator '
                    'distinct partitions orders start end start_expr end_expr ignore_nulls')
            args = e.get('arguments', [])
            _require(len(args) <= 16, _COMPLEX)
            if name in ('min', 'max'):
                _require(len(args) == 1, _FUNC)  # block list-valued top-N
            if name in _AGGREGATES:
                self.aggregates.append(e)
            if name in ('lead', 'lag', 'nth_value') and len(args) > 1:
                _constant(args[1]['expression'], 1_000_000)
            if name == 'ntile':
                _constant(args[0]['expression'], 100_000)
            for arg in args:
                _fields(arg, 'expression')
                self.expr(arg['expression'], scope)
            for part in e.get('partitions', []):
                self.expr(part, scope)
            for field in ('start_expr', 'end_expr', 'filter'):
                if field in e:
                    self.expr(e[field], scope)
            if 'order_bys' in e:
                _fields(e['order_bys'], 'type orders')
                self.orders(e['order_bys'], scope)
            self.orders(e, scope)
        elif cls in ('OPERATOR', 'CONJUNCTION'):
            _require(kind in {'OPERATOR_IS_NULL', 'OPERATOR_IS_NOT_NULL', 'OPERATOR_NOT',
                              'COMPARE_IN', 'COMPARE_NOT_IN', 'OPERATOR_COALESCE',
                              'CONJUNCTION_AND', 'CONJUNCTION_OR'})
            _fields(e, base + 'children')
            for child in e['children']:
                self.expr(child, scope)
        elif cls == 'COMPARISON':
            _require(kind in _COMPARE)
            _fields(e, base + 'left right')
            self.expr(e['left'], scope)
            self.expr(e['right'], scope)
        elif cls == 'BETWEEN':
            _fields(e, base + 'input lower upper')
            for key in ('input', 'lower', 'upper'):
                self.expr(e[key], scope)
        elif cls == 'CASE':
            _fields(e, base + 'case_checks else_expr')
            for case in e['case_checks']:
                _fields(case, 'when_expr then_expr')
                self.expr(case['when_expr'], scope)
                self.expr(case['then_expr'], scope)
            self.expr(e['else_expr'], scope)
        elif cls == 'CAST':
            _fields(e, base + 'child type_expr try_cast')
            t = e['type_expr']
            _fields(t, 'class type type_name qualified_name children')
            name = t['type_name']
            _require(name.lower() in _TYPES and t['qualified_name'] == {'path': [name]}, _FUNC)
            for child in t.get('children', []):
                _constant(child, 38)
                self.expr(child, scope)
            self.expr(e['child'], scope)
        elif cls == 'SUBQUERY':
            _fields(e, base + 'subquery_type subquery comparison_type child')
            _require(e['subquery_type'] in {'SCALAR', 'EXISTS', 'NOT_EXISTS', 'ANY'})
            _fields(e['subquery'], 'node')
            self.query(e['subquery']['node'], scope)
            if 'child' in e:
                self.expr(e['child'], scope)
        else:
            raise ValueError(_FUNC)

    def relation(self, rel, scope):
        kind = rel['type']
        if kind == 'BASE_TABLE':
            _fields(rel, 'type alias table_name qualified_name')
            raw = rel['table_name']
            _require(rel.get('qualified_name') == {'path': [raw]}, 'data_table')
            name = _name(raw)
            if name in scope:
                self.cost += scope[name][1]
            else:
                _require(_TABLE.fullmatch(name) and name in self.allowed, 'data_table')
                self.cost += 1
                if name not in self.ids:
                    self.ids.append(name)
            _require(self.cost <= 32, _COMPLEX)
            return {_name(rel.get('alias', name)): rel}
        if kind == 'SUBQUERY':
            _fields(rel, 'type alias subquery')
            _fields(rel['subquery'], 'node')
            self.query(rel['subquery']['node'], scope)
            return {_name(rel.get('alias', '_derived')): rel}
        _require(kind == 'JOIN', 'data_table')
        _fields(rel, 'type left right condition join_type ref_type using_columns is_implicit')
        _require(rel['ref_type'] == 'REGULAR' and rel['join_type'] in ('INNER', 'LEFT', 'OUTER')
                 and not rel.get('is_implicit') and rel['right']['type'] != 'JOIN', _JOIN)
        left = self.relation(rel['left'], scope)
        right = self.relation(rel['right'], scope)
        _require(not left.keys() & right.keys(), _JOIN)
        pairs = []
        if 'using_columns' in rel:
            _require(len(left) == 1 and 'condition' not in rel, _JOIN)
            pairs = [(next(iter(left)), k, k) for k in rel['using_columns']]
        else:
            cond = rel['condition']
            self.expr(cond, scope)
            clauses = cond['children'] if cond['type'] == 'CONJUNCTION_AND' else [cond]
            for eq in clauses:
                _require(eq['type'] == 'COMPARE_EQUAL', _JOIN)
                a, b = eq['left'].get('column_names', []), eq['right'].get('column_names', [])
                _require(len(a) == len(b) == 2, _JOIN)
                if _name(a[0]) in right:
                    a, b = b, a
                _require(_name(a[0]) in left and _name(b[0]) in right, _JOIN)
                pairs.append((_name(a[0]), a[1], b[1]))
        _require(0 < len(pairs) <= 6 and len(self.joins) < 4, _COMPLEX)
        self.joins.append((scope, left, rel['right'], pairs))
        return {**left, **right}

    def query(self, node, outer):
        self.queries += 1
        _require(self.queries <= 16, _COMPLEX)
        scope = dict(outer)
        _fields(node['cte_map'], 'map')
        for cte in node['cte_map'].get('map', []):
            _fields(cte, 'key value')
            v = cte['value']
            _fields(v, 'materialized aliases query_node')
            name = _name(cte['key'])
            _require(name not in scope and not _TABLE.fullmatch(name), 'data_table')
            _require(len(scope) < 8, _COMPLEX)
            before = self.cost
            self.query(v['query_node'], scope)
            scope[name] = (cte, self.cost - before)
        common = 'type modifiers cte_map '
        if node['type'] == 'SET_OPERATION_NODE':
            _fields(node, common + 'setop_type setop_all children')
            _require(node['setop_type'] == 'UNION')
            for child in node['children']:
                self.query(child, scope)
        else:
            _require(node['type'] == 'SELECT_NODE')
            _fields(node, common + 'select_list from_table where_clause group_expressions '
                    'group_sets aggregate_handling having qualify')
            _require(len(node.get('group_sets', [])) <= 1, _COMPLEX)
            self.relation(node['from_table'], scope)
            for key in ('select_list', 'group_expressions'):
                for expr in node.get(key, []):
                    self.expr(expr, scope)
            for key in ('where_clause', 'having', 'qualify'):
                if key in node:
                    self.expr(node[key], scope)
        for mod in node.get('modifiers', []):
            if mod['type'] == 'ORDER_MODIFIER':
                _fields(mod, 'type orders')
                self.orders(mod, scope)
            elif mod['type'] == 'DISTINCT_MODIFIER':
                _fields(mod, 'type distinct_on_targets')
                for expr in mod.get('distinct_on_targets', []):
                    self.expr(expr, scope)
            else:
                _require(mod['type'] == 'LIMIT_MODIFIER')
                _fields(mod, 'type limit offset')
                for key in ('limit', 'offset'):
                    if key in mod:
                        _constant(mod[key], 1_000_000)
                        self.expr(mod[key], scope)


def _validated(conn, sql, allowed):
    root = _parse(conn, sql)
    checker = _Validator(allowed)
    checker.query(root, {})
    _require(checker.ids and len(checker.ids) <= 16, 'data_table')
    return root, checker


def validate(conn, sql: str, allowed_ids: set[str]) -> tuple[str, list[str]]:
    """Return canonical SQL and ordered unique input IDs without binding tables."""
    try:
        _require(isinstance(allowed_ids, (set, frozenset)), 'data_table')
        node, checker = _validated(conn, sql, allowed_ids)
        return _render(conn, node), checker.ids
    except ValueError as exc:
        if str(exc) in {'data_sql', _COMPLEX, _FUNC, _JOIN, 'data_table'}:
            raise
    except duckdb.OutOfMemoryException:
        raise
    except RecursionError:
        raise ValueError(_COMPLEX) from None
    except Exception:
        pass
    raise ValueError('data_sql')


def is_approximate(conn, safe_sql: str, tables: list[dict]) -> bool:
    """Detect loss of precision before the result's outermost projection.

    Inspect the validated AST without running a second copy of the analysis.
    Column names are matched across referenced relations conservatively, so
    overlapping names and wildcards never hide a floating source field.
    """
    root, checker = _validated(conn, safe_sql, {t['id'] for t in tables})
    floating = {
        field['name'].casefold()
        for table in tables if table['id'] in checker.ids
        for field in table['columns']
        if not field.get('type') or str(field['type']).lower() in _FLOAT_TYPES
    }
    # A direct COUNT of a nullable field inspects only its validity.
    # Ignore only those exact AST leaves in top-level untransformed
    # reductions. Comparisons, DISTINCT and derived expressions retain
    # the conservative floating-point check, even in the same query.
    validity = set()
    if (floating and root['type']=='SELECT_NODE' and not root['cte_map'].get('map')
            and root['from_table']['type']=='BASE_TABLE'):
        for item in root['select_list']:
            if item.get('class')!='FUNCTION' or item.get('distinct'):
                continue
            args = item.get('arguments', [])
            guard = item.get('filter', {})
            if item.get('function_name')=='count' and len(args)==1:
                col = args[0]['expression']
            elif (item.get('function_name')=='count_star' and not args
                  and guard.get('type') in ('OPERATOR_IS_NULL','OPERATOR_IS_NOT_NULL')
                  and len(guard.get('children', []))==1):
                col = guard['children'][0]
            else:
                continue
            if col.get('class')=='COLUMN_REF':
                validity.add(id(col))
    stack = [root]
    columns, relations = set(), set()
    while stack:
        node = stack.pop()
        if isinstance(node, list):
            stack.extend(node)
            continue
        if not isinstance(node, dict):
            continue
        stack.extend(node.values())
        if node.get('function_name') in _FLOAT_MATH:
            return True
        if node.get('function_name') in ('date_part', 'datepart'):
            args = node.get('arguments', [])
            unit = args[0]['expression'].get('literal', {}).get('text', '') if args else ''
            if not unit or unit.lower() in ('epoch', 'julian', 'jd', 'j'):
                return True
        if node.get('class') == 'TYPE' and node['type_name'].lower() in _FLOAT_TYPES:
            return True
        if node.get('kind') == 'NUMERIC':
            text = node['text']
            if 'e' in text.lower() or sum(c.isdigit() for c in text) > 38:
                return True
        if floating:
            if node.get('class') == 'STAR':
                return True
            if node.get('class') == 'COLUMN_REF' and id(node) not in validity:
                columns.add(node['column_names'][-1].casefold())
            if node.get('type') == 'BASE_TABLE':
                relations.add(node.get('alias', node['table_name']).casefold())
            columns.update(k.casefold() for k in node.get('using_columns', []))
    # A reference to a whole relation can also be used as a struct in an
    # expression such as COUNT(DISTINCT t0).
    return bool(floating and columns.intersection(floating | relations))


def _projection(conn, rel, keys, scope=None, predicate=None):
    # Build a projection using authorized AST fragments. Even adversarial
    # column names are serialized by DuckDB then reparsed for AST equality.
    columns = [{'class': 'COLUMN_REF', 'type': 'COLUMN_REF', 'alias': f'k{i}',
                'column_names': [key]} for i, key in enumerate(keys)]
    ctes = {'map': [cte for cte, _ in scope.values()]} if scope else {}
    node = {'type': 'SELECT_NODE', 'cte_map': ctes, 'select_list': columns,
            'from_table': rel, 'aggregate_handling': 'STANDARD_HANDLING'}
    if predicate:
        node['where_clause'] = predicate
    return _render(conn, node)


def _guard_joins(conn, joins):
    for scope, left, right, pairs in joins:
        rhs = _projection(conn, right, [key for _, _, key in pairs], scope)
        # A comparison that coerces the key types can collapse distinct keys
        # (e.g. string 01 and 1 compared as integers). Require explicit casts
        # in the input projections and check uniqueness after those casts.
        description = conn.execute(f'SELECT * FROM ({rhs}) LIMIT 0').description
        for i, (alias, column, _) in enumerate(pairs):
            lhs = _projection(conn, left[alias], [column], scope)
            dtype = conn.execute(f'SELECT * FROM ({lhs}) LIMIT 0').description[0][1]
            _require(dtype == description[i][1], _JOIN)
        keys = [f'k{i}' for i in range(len(pairs))]
        present = ' AND '.join(k + ' IS NOT NULL' for k in keys)
        check = f'SELECT 1 FROM ({rhs}) WHERE {present} GROUP BY {",".join(keys)} HAVING count(*) > 1 LIMIT 1'
        _require(not conn.execute(check).fetchone(), _JOIN)


def _currency_keys(root, aggregates):
    """Currency is preserved only if every reduction partitions by that key."""
    source = root['from_table']
    alias = source.get('alias', source['table_name']).lower()

    def columns(expressions, ordinal=False):
        names = set()
        for expr in expressions:
            if ordinal and expr.get('literal', {}).get('kind') == 'INTEGER':
                index = int(expr['literal']['text']) - 1
                if 0 <= index < len(root['select_list']) and all(
                        e['class'] != 'STAR' for e in root['select_list'][:index]):
                    expr = root['select_list'][index]
            parts = expr.get('column_names', [])
            if len(parts) == 1 or (len(parts) == 2 and parts[0].lower() == alias):
                names.add(parts[-1].casefold())
        return names

    keys = columns(root.get('group_expressions', []), ordinal=True)
    preserved = _CURRENCY.copy()
    for aggregate in aggregates:
        if aggregate['class'] == 'WINDOW':
            preserved &= columns(aggregate.get('partitions', []))
        else:
            preserved &= keys
    return preserved


def _guard_currency(conn, root, checker, tables, program):
    if not program and not checker.aggregates:
        return
    single = checker.queries == 1 and not checker.joins
    # A downstream program can recombine rows and per-currency groups.
    groups = _currency_keys(root, checker.aggregates) if single and not program else set()
    values = set()
    for table in tables:
        name = table['id']
        if name not in checker.ids:
            continue
        for column in table['columns']:
            key = column['name']
            if key.casefold() not in _CURRENCY or key.casefold() in groups:
                continue
            # A simple filtered SELECT can be checked on just its eligible
            # records. For more complex lineage, check all referenced inputs.
            rel = root['from_table'] if single else {
                'type': 'BASE_TABLE', 'table_name': name, 'qualified_name': {'path': [name]}}
            where = root.get('where_clause') if single else None
            projection = _projection(conn, rel, [key], predicate=where)
            rows = conn.execute(f'SELECT DISTINCT CAST(k0 AS VARCHAR) FROM ({projection}) LIMIT 2')
            values.update(v for v, in rows.fetchall())
            _require(len(values) <= 1, 'data_currency')


def guard(conn, safe_sql: str, tables: list[dict], *, program: bool = False) -> list[str]:
    """Run after registration. Check joins before any dependent aggregation."""
    try:
        root, checker = _validated(conn, safe_sql, {table['id'] for table in tables})
        _guard_joins(conn, checker.joins)
        _guard_currency(conn, root, checker, tables, program)
        if checker.joins:
            return ['Non-null right-side keys are unique. Values on the right can repeat for multiple matching left rows.']
        return []
    except (duckdb.OutOfMemoryException, duckdb.BinderException, duckdb.ConversionException,
            duckdb.CatalogException, duckdb.ParserException):
        # The worker maps these to sanitized resource and replanning codes.
        raise
    except ValueError as exc:
        if str(exc) in {'data_sql', _COMPLEX, _FUNC, _JOIN, 'data_table', 'data_currency'}:
            raise
    except Exception:
        pass
    raise ValueError('data_sql')
