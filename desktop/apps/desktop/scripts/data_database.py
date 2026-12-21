"""Loopback-only, single-table, read-only database connector.

The broker runs this fixed module separately from the offline analytical
worker. Only a bounded aggregate or a disposable typed Parquet stream crosses
the boundary. A model plan cannot choose a server, driver, path or SQL text.
"""
import datetime
from decimal import Decimal
import hashlib
import json
import os
import re
import sys
import time


class Rejected(Exception):
    pass


def require(ok, error='data_types'):
    if not ok:
        raise Rejected(error)


def identifier(name, pg):
    quote = '"' if pg else '`'
    require(
        isinstance(name, str) and 0 < len(name) <= 255 and name.isprintable() and '%' not in name,
        'data_column',
    )
    return quote + name.replace(quote, quote * 2) + quote


def connect(config):
    port = config['port']
    require(type(port) is int and 1 <= port <= 65535, 'data_connection')
    # Always use explicit keyword arguments, never a supplied DSN or host.
    args = dict(
        host='127.0.0.1', port=port, user=config['user'], password=config['password'], connect_timeout=6
    )
    try:
        if config['driver'] == 'postgres':
            import psycopg

            # Do not let libpq infer a connection string from a database name.
            require(not re.search('=|://', config['database']), 'data_connection')
            return psycopg.connect(
                **args,
                dbname=config['database'],
                hostaddr='127.0.0.1',
                gssencmode='disable',
                autocommit=True,
            )
        require(config['driver'] == 'mysql', 'data_connection')
        import pymysql

        args['password'] = config['password'].encode()
        return pymysql.connect(
            **args,
            database=config['database'],
            charset='utf8mb4',
            ssl={'check_hostname': False},
            autocommit=True,
            local_infile=False,
            read_timeout=300,
            write_timeout=30,
        )
    except Exception as exc:
        if getattr(exc, 'sqlstate', None) in ('28000', '28P01') or exc.args and exc.args[0] in (1044, 1045):
            raise Rejected('data_credentials') from None
        raise Rejected('data_connection') from None


def discover(cur, pg, schema, table):
    if pg:
        cur.execute('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        cur.execute('SET LOCAL search_path=pg_catalog')
        cur.execute("SET LOCAL TIME ZONE 'UTC'")
        cur.execute("SET LOCAL statement_timeout='30min'")
        cur.execute("SET LOCAL lock_timeout='5s'")
        cur.execute(
            """SELECT c.oid,has_table_privilege(c.oid,'SELECT'),
            has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER')
            FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
            WHERE n.nspname=%s AND c.relname=%s AND c.relkind='r'""",
            (schema, table),
        )
        row = cur.fetchone()
        require(row, 'data_table')
        require(row[1] and not row[2], 'data_readonly')
        cur.execute(
            """SELECT column_name, udt_name, numeric_precision, numeric_scale
            FROM information_schema.columns WHERE table_schema=%s AND table_name=%s
            ORDER BY ordinal_position""",
            (schema, table),
        )
    else:
        cur.execute("SET SESSION time_zone='+00:00'")
        cur.execute('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
        cur.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
        cur.execute('SHOW GRANTS')
        grants = [r[0] for r in cur.fetchall()]
        require(
            grants
            and all(
                re.match(r'^GRANT (?:USAGE|SELECT) ON ', g, re.I) and 'WITH GRANT OPTION' not in g.upper()
                for g in grants
            ),
            'data_readonly',
        )
        cur.execute(
            """SELECT ENGINE FROM information_schema.tables
            WHERE table_type='BASE TABLE' AND table_schema=%s AND table_name=%s""",
            (schema, table),
        )
        require(cur.fetchone() == ('InnoDB',), 'data_table')
        cur.execute(
            """SELECT column_name, column_type, numeric_precision, numeric_scale
            FROM information_schema.columns WHERE table_schema=%s AND table_name=%s
            ORDER BY ordinal_position""",
            (schema, table),
        )
    fields = cur.fetchall()
    require(0 < len(fields) <= 2048, 'data_table')
    require(len({x[0].casefold() for x in fields}) == len(fields), 'data_column')
    return fields


def arrow_spec(fields, pg):
    import pyarrow as pa

    result = []
    for name, decl, precision, scale in fields:
        kind = decl.split('(')[0].split(' ')[0].lower()
        if kind in ('int2', 'int4', 'int8', 'bigint', 'int', 'mediumint', 'smallint', 'tinyint', 'year'):
            dt = pa.uint64() if 'unsigned' in decl.lower() else pa.int64()
        elif kind in ('float', 'float4', 'float8', 'double', 'real'):
            dt = pa.float64()
        elif kind in ('numeric', 'decimal'):
            # Unconstrained PostgreSQL NUMERIC has no safe inferred scale.
            # Preserve it as text for local joins and use server aggregates
            # for exact calculations. Never silently coerce it to float.
            dt = (
                pa.decimal128(38, scale)
                if scale is not None and 0 <= scale <= 38 and precision <= 38
                else pa.string()
            )
        elif kind == 'date':
            dt = pa.date32()
        elif kind in ('timestamp', 'datetime', 'timestamptz'):
            dt = pa.timestamp('us', tz='UTC' if kind == 'timestamptz' else None)
        elif kind in ('bool', 'boolean'):
            dt = pa.bool_()
        elif kind in (
            'varchar',
            'bpchar',
            'char',
            'text',
            'citext',
            'tinytext',
            'mediumtext',
            'longtext',
            'uuid',
            'json',
            'jsonb',
            'enum',
            'set',
            'time',
            'interval',
            'inet',
            'name',
            'bit',
        ):
            dt = pa.string()
        else:
            raise Rejected('data_types')
        result.append((name, dt))
    return pa.schema(result)


def pushdown(cur, source, pg, fields, plan, alias):
    """Keep the full input on the server for exact, bounded aggregates."""
    if (
        plan.get('kind') != 'query'
        or plan.get('table') != alias
        or plan.get('join')
        or len(plan.get('group', [])) > 10
        or not 1 <= len(plan.get('metrics', [])) <= 12
        or len(plan.get('filters', [])) > 16
    ):
        return
    names = {n.casefold(): (n, t.split('(')[0].split(' ')[0].lower()) for n, t, _, _ in fields}
    if set(names).intersection(('currency', 'currency_code', 'ccy', 'מטבע', 'קוד מטבע')):
        return

    def resolve(field):
        if not isinstance(field, str):
            return None, None
        field = field.removeprefix(alias + '.').casefold()
        if field in names:
            name, kind = names[field]
            col = identifier(name, pg)
            if kind in (
                'int2',
                'int4',
                'int8',
                'bigint',
                'int',
                'mediumint',
                'smallint',
                'tinyint',
                'year',
                'numeric',
                'decimal',
            ):
                return col, 'numeric'
            if kind == 'date':
                return col, 'date'
            if kind in ('varchar', 'text', 'tinytext', 'mediumtext', 'longtext'):
                # Match DuckDB's bytewise equality and ordering independently
                # of either server's default locale or insensitive collation.
                return (
                    f'({col} COLLATE "C")' if pg else f'CAST(CONVERT({col} USING utf8mb4) AS BINARY)'
                ), 'text'
        return None, None

    predicates, parameters, bound = [], [], []
    for item in plan.get('filters', []):
        column, kind = resolve(item.get('column'))
        op, raw = item.get('op'), item.get('value')
        if not column:
            return
        if op in ('is_null', 'not_null'):
            predicates.append(column + (' IS NULL' if op == 'is_null' else ' IS NOT NULL'))
        elif op in ('=', '!=', '>', '<', '>=', '<=') and isinstance(raw, str) and len(raw) <= 1024:
            if kind == 'numeric' and re.fullmatch(r'-?[0-9]{1,38}(?:\.[0-9]{1,30})?', raw):
                x = Decimal(raw)
            elif kind == 'date' and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', raw):
                x = datetime.date.fromisoformat(raw)
            elif kind == 'text':
                x = raw
            else:
                return
            predicates.append(column + ' ' + op + ' %s')
            bound.append(x)
            parameters.append(raw)
        else:
            return
    groups, labels = [], []
    for key in plan.get('group', []):
        col, _ = resolve(key)
        if not col:
            return
        groups.append(col)
        labels.append(key)
    selections, gaps = [], {}
    for item in plan['metrics']:
        op, key = item.get('op'), item.get('column')
        if op == 'count' and key in ('', '*'):
            labels.append('count')
            selections.append('COUNT(*)')
            continue
        col, kind = resolve(key)
        if not col or op not in ('sum', 'min', 'max', 'count', 'distinct', 'missing'):
            return
        if op == 'sum' and kind != 'numeric':
            return
        labels.append(f'{op}({key})')
        if op == 'missing':
            selections.append(f'COUNT(*)-COUNT({col})')
        elif op == 'distinct':
            selections.append(f'COUNT(DISTINCT {col})')
        else:
            selections.append(f'{op.upper()}({col})')
            if op != 'count':
                gaps[key] = f'COUNT(*)-COUNT({col})'
    require(len(labels) == len(set(labels)), 'data_column')
    limit = plan.get('limit') or 40
    require(type(limit) is int and 1 <= limit <= 100, 'data_limit')
    where = ' WHERE ' + ' AND '.join(predicates) if predicates else ''
    counts = ['COUNT(*)', *gaps.values()]
    if groups:
        key = plan.get('sort')
        sort = list(range(len(groups)))
        if key:
            matches = [i for i, n in enumerate(labels) if n.casefold() == key.casefold()]
            if not matches:
                matches = [
                    i
                    for i, n in enumerate(labels)
                    if '(' in n and n.split('(', 1)[1][:-1].casefold() == key.casefold()
                ]
            require(len(matches) == 1, 'data_sort')
            sort = [matches[0]] + [i for i in sort if i != matches[0]]
        order = []
        for index in sort:
            part = 'a' + str(index)
            direction = ' DESC' if key and index == sort[0] and plan.get('descending') else ' ASC'
            order.extend(['(' + part + ' IS NULL)', part + direction])
        projection = ','.join(f'{col} AS a{i}' for i, col in enumerate(groups + selections))
        sql = 'SELECT * FROM (SELECT ' + projection + ' FROM ' + source + where
        sql += (
            ' GROUP BY '
            + ','.join(groups)
            + ') AS aggregated ORDER BY '
            + ','.join(order)
            + f' LIMIT {limit+1}'
        )
        cur.execute(sql, tuple(bound))
        rows = cur.fetchall()
        cur.execute('SELECT ' + ','.join(counts) + ' FROM ' + source + where, tuple(bound))
        n, *nulls = cur.fetchone()
    else:
        sql = 'SELECT ' + ','.join(counts + selections) + ' FROM ' + source + where
        cur.execute(sql, tuple(bound))
        n, *summary = cur.fetchone()
        nulls = summary[: len(gaps)]
        rows = [summary[len(gaps) :]]

    def render(v):
        if v is None:
            return None
        require(not isinstance(v, float) and (not isinstance(v, Decimal) or v.is_finite()))
        result = v.decode('utf-8') if isinstance(v, bytes) else str(v)
        require(len(result) <= 1000, 'data_record_limit')
        return result

    warnings = [f'{key}: {count} null values excluded' for key, count in zip(gaps, nulls) if count]
    if not n:
        warnings.append('No matching records')
    total = n
    if predicates:
        cur.execute('SELECT count(*) FROM ' + source)
        total = cur.fetchone()[0]
    result = dict(
        columns=labels,
        rows=[[render(v) for v in row] for row in rows[:limit]],
        total=str(total),
        matched=str(n),
        sql=sql,
        parameters=parameters,
        warnings=warnings,
        limited=len(rows) > limit,
    )
    require(len(json.dumps(result).encode()) <= 256 * 1024, 'data_limit')
    return result


def apply_pushdown(files, plan, out):
    for i, f in enumerate(files):
        if f.get('live') and f.get('summary'):
            require(plan.get('table') == 't' + str(i), 'data_table')
            summary = f['summary']
            for key in ('columns', 'rows', 'total', 'matched', 'sql', 'parameters', 'limited'):
                out[key] = summary[key]
            out['warnings'].extend(summary['warnings'])
            out['sources'] = [f['name'].removesuffix('.parquet')]
            return True
    return False


def projection(fields, alias, plan):
    """Preserve ambiguity checks and currency guards across local joins."""
    metrics = plan.get('metrics', [])
    if plan.get('table') == '*' or not metrics or any(m['op'] in ('sum_expr', 'calculate') for m in metrics):
        return fields
    keys = {'currency', 'currency_code', 'ccy', 'מטבע', 'קוד מטבע'}
    if plan.get('join'):
        key = 'left' if plan['table'] == alias else 'right'
        keys.add(plan[key].casefold())
    for metric in metrics:
        keys.update(m.casefold() for m in (metric['column'], metric.get('other', '')))
    for group in plan.get('group', []):
        date = re.fullmatch(r'(year|quarter|month|week|day)\((.+)\)', group)
        keys.add((date[2] if date else group).casefold())
    keys.update(f['column'].casefold() for f in plan.get('filters', []))
    # Ambiguous unqualified names still resolve on both sides. Always retain
    # a physical field so a count-only fallback preserves the row count.
    return [
        f for f in fields if f[0].casefold() in keys or (alias + '.' + f[0]).casefold() in keys
    ] or fields[:1]


def export(db, path, pg, source, fields, schema, progress):
    import pyarrow as pa
    import pyarrow.parquet as pq

    # Projection lists include the chosen table's physical columns only.
    names = [identifier(column[0], pg) for column in fields]
    if pg:
        cur = db.cursor(name='souldex_cursor')
    else:
        import pymysql

        cur = db.cursor(pymysql.cursors.SSCursor)
    last = 0
    try:
        cur.execute('SELECT ' + ','.join(names) + ' FROM ' + source)
        with pq.ParquetWriter(path, schema, compression='zstd') as writer:
            n = 0
            while rows := cur.fetchmany(min(8192, max(1, 32768 // len(fields)))):
                arrays = []
                for i, field in enumerate(schema):
                    values = [row[i] for row in rows]
                    if pa.types.is_string(field.type):
                        values = [
                            None if v is None else v.hex() if isinstance(v, bytes) else str(v)
                            for v in values
                        ]
                    arrays.append(pa.array(values, type=field.type))
                writer.write_batch(pa.RecordBatch.from_arrays(arrays, schema=schema))
                n += len(rows)
                now = time.monotonic()
                if progress and now - last > 0.5:
                    progress(n)
                    last = now
    finally:
        cur.close()


def run(q, progress=None):
    cfg = q['config']
    pg = cfg['driver'] == 'postgres'
    schema = (cfg.get('schema') or 'public') if pg else cfg['database']
    table = cfg['table']
    source = ('ONLY ' if pg else '') + identifier(schema, pg) + '.' + identifier(table, pg)
    db = connect(cfg)
    try:
        with db.cursor() as cur:
            fields = discover(cur, pg, schema, table)
            signature = hashlib.sha256(json.dumps(fields, ensure_ascii=False).encode()).hexdigest()
            if q['op'] == 'probe':
                arrow_spec(fields, pg)
                cur.execute('SELECT * FROM ' + source + ' LIMIT 0')
                return {'signature': signature}
            require(signature == q['signature'], 'data_changed')
            plan = q.get('plan') or {}
            alias = 't' + str(q['index'])
            live_rows = None
            if q['op'] == 'query' and plan.get('kind') == 'overview':
                cur.execute('SELECT COUNT(*) FROM ' + source)
                live_rows = str(cur.fetchone()[0])
            selected = (
                q['op'] == 'query'
                and plan.get('kind') == 'query'
                and (plan.get('table') in (alias, '*') or plan.get('join') == alias)
            )
            summary = pushdown(cur, source, pg, fields, plan, alias) if selected else None
            investigation = (q['op']=='query' and plan.get('kind')=='investigate'
                             and alias in plan.get('tables', []))
            selected = selected or investigation
        import pyarrow.parquet as pq

        if selected and summary is None:
            if not investigation:
                fields = projection(fields, alias, plan)
            export(db, q['path'], pg, source, fields, arrow_spec(fields, pg), progress)
        else:
            # A schema-only file suffices for discovery and pushed calculations.
            with pq.ParquetWriter(q['path'], arrow_spec(fields, pg)):
                pass
        return {'signature': signature, 'summary': summary, 'liveRows': live_rows}
    finally:
        db.close()


def main():
    os.umask(0o077)

    def progress(n):
        print(json.dumps(dict(phase='read', current=n, total=0)), flush=True)

    try:
        output = {'result': run(json.load(sys.stdin), progress)}
    except Rejected as e:
        output = {'error': str(e)}
    except OSError:
        output = {'error': 'data_disk'}
    except Exception:
        output = {'error': 'data_types'}
    print(json.dumps(output, ensure_ascii=False, default=str), flush=True)


if __name__ == '__main__':
    main()
