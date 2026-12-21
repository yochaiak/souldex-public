"""Bounded query and program execution inside the offline analytics process."""
import ast
import datetime
import decimal
import json
import math
import re

import duckdb

from data_query import value
from data_readers import check, ident, MIB

MAX_SQL = 8192
MAX_TABLES = 16
MAX_BYTES = 8 * MIB
MAX_DISPLAY = 96 * 1024


def bind(conn, plan):
    """Use the engine parser before registering any file for a custom query."""
    from data_sql import validate
    sql = plan.get('sql')
    tables = plan.get('tables')
    program = plan.get('program', '')
    check(isinstance(sql, str) and 0 < len(sql.encode()) <= MAX_SQL, 'data_sql')
    check(isinstance(program, str) and len(program.encode()) <= 8192, 'data_program_limit')
    check(isinstance(tables, list) and 0 < len(tables) <= MAX_TABLES and
          all(isinstance(k, str) and re.fullmatch(r't[0-9]{1,6}(?:_[0-9]{1,6})?', k) for k in tables), 'data_table')
    safe, refs = validate(conn, sql, set(tables))
    check(refs and set(refs).issubset(set(tables)), 'data_table')
    return safe, list(dict.fromkeys(refs))


def cell(x):
    if isinstance(x, (datetime.date, datetime.time)):
        return x.isoformat()
    if isinstance(x, datetime.timedelta):
        return str(x)
    check(x is None or isinstance(x, (bool, int, str, float, decimal.Decimal)), 'data_types')
    if isinstance(x, float):
        check(math.isfinite(x), 'data_numeric')
    if isinstance(x, decimal.Decimal):
        check(x.is_finite(), 'data_numeric')
    return x


def _buffer(conn, sql, capacity, program=False):
    # Only display previews and algorithms that require random access take
    # this path. Never pass a partial buffer to a calculation.
    cursor = conn.execute(f'SELECT * FROM ({sql}) AS bounded_result LIMIT {capacity+1}')
    rows, size = [], 0
    while True:
        batch = cursor.fetchmany(min(64, capacity + 1 - len(rows)))
        if not batch:
            return rows, False
        for row in batch:
            typed = tuple(cell(x) for x in row)
            size += sum(len(x.encode()) if isinstance(x, str) else 32 for x in typed)
            if size > MAX_BYTES or len(rows) >= capacity:
                check(not program, 'data_program_stream')
                return rows, True
            rows.append(typed)


def _calculate(conn, sql, metadata, program, out, batch, progress):
    from data_program import (MAX_BATCH_ROWS, MAX_CELLS, is_loop,
                              is_stream_expression, run_expression, run_loop, run_program, run_stream)
    from data_reductions import compile_scan
    fields = [m[0] for m in metadata]
    try:
        code = ast.parse(program)
    except (SyntaxError, UnicodeError, RecursionError):
        raise ValueError('data_program') from None
    reducer = any(isinstance(fn, ast.FunctionDef) and fn.name in ('update', 'finish') for fn in code.body)
    if not reducer:
        scan = compile_scan(program, metadata)
        if scan:
            if progress:
                progress('reduce', 0, 0)
            try:
                result, total = scan.execute(conn, sql)
            except duckdb.OutOfRangeException:
                # Python supports larger exact intermediates than DECIMAL(38).
                # Retry the bounded interpreter where possible, never a float.
                pass
            else:
                out.update(programMode='native', inputRows=str(total))
                return result

    run = (run_stream if reducer else run_loop if is_loop(program)
           else run_expression if is_stream_expression(program) else None)
    if run:
        # An Arrow reader executes lazily, without first materializing the
        # complete projection as Python objects or a temporary database.
        width = min(MAX_BATCH_ROWS, max(64, batch // max(32, len(fields))))
        total = batches = 0

        def blocks():
            nonlocal total, batches
            with conn.sql(sql).to_arrow_reader(width) as reader:
                for chunk in reader:
                    # Arrow's batch size is a hint. Bound even wide text
                    # batches before converting their values to Python.
                    start = 0
                    while start < chunk.num_rows:
                        part = chunk.slice(start, width)
                        while part.nbytes > MAX_BYTES and part.num_rows > 1:
                            part = part.slice(0, part.num_rows // 2)
                        check(part.nbytes <= MAX_BYTES, 'data_record_limit')
                        columns = [col.to_pylist() for col in part.columns]
                        rows = [tuple(cell(x) for x in row) for row in zip(*columns, strict=True)]
                        yield rows
                        start += len(rows)
                        total += len(rows)
                        batches += 1
                        if progress:
                            progress('stream', total, 0)

        iterator = blocks()
        try:
            result = run(program, fields, iterator)
        finally:
            iterator.close()
        out.update(programMode='stream', inputRows=str(total), batches=batches)
        return result

    rows, _ = _buffer(conn, sql, MAX_CELLS // len(fields), program=True)
    out.update(programMode='memory', inputRows=str(len(rows)))
    return run_program(program, fields, rows)


def execute(conn, tables, plan, validated, out, count, *, batch=32768, progress=None):
    from data_sql import guard, is_approximate
    sql, ids = validated
    catalog = {t['id']: t for t in tables}
    check(all(k in catalog for k in ids), 'data_table')
    selected = [catalog[k] for k in ids]
    out['sources'] = [t['name'] for t in selected]
    for t in selected:
        out['warnings'].extend(t['warnings'])
    out['sql'] = sql
    program = plan.get('program', '').strip()
    try:
        out['warnings'].extend(guard(conn, sql, selected, program=bool(program)))
        out['counts'] = [dict(id=t['id'], rows=str(count(t))) for t in selected]
        metadata = conn.execute('DESCRIBE '+sql).fetchall()
        fields = [c[0] for c in metadata]
        check(0 < len(fields) <= 64 and all(0 < len(k) <= 256 for k in fields), 'data_columns')
        check(len(set(k.casefold() for k in fields)) == len(fields), 'data_duplicate_field')
        estimated = (any(str(c[1]) in ('DOUBLE','REAL','FLOAT') for c in metadata) or
                     is_approximate(conn, sql, selected))
        clipped = False
        if program:
            result = _calculate(conn, sql, metadata, program, out, batch, progress)
            fields, rows = result['columns'], result['rows']
            estimated |= result['approximate']
            out['warnings'].extend(result['warnings'])
        else:
            rows, clipped = _buffer(conn, sql, 100)
        total = len(rows)
        if clipped:
            total = conn.execute(f'SELECT count(*) FROM ({sql}) AS output_rows').fetchone()[0]
            check(total >= len(rows), 'data_changed')
    except duckdb.OutOfMemoryException:
        raise
    except duckdb.BinderException:
        raise ValueError('data_sql_column') from None
    except (duckdb.ConversionException, duckdb.CatalogException, duckdb.ParserException):
        raise ValueError('data_sql_type') from None

    out['approximate'] = estimated
    if not program:
        if any(isinstance(x,str) and len(x)>1000 for row in rows for x in row):
            clipped = True
            out['warnings'].append('Long text values shortened for display.')
        rows = [[value(x) for x in row] for row in rows]
    shown, used = [], len(json.dumps(fields).encode())
    for row in rows:
        used += len(json.dumps(row, ensure_ascii=False).encode()) + 1
        if used > MAX_DISPLAY:
            clipped = True
            break
        shown.append(row)
    check(not rows or shown,'data_record_limit')
    out.update(columns=fields,rows=shown,total=str(total),matched=str(len(shown)),limited=clipped)
    if not total:
        out['warnings'].append('No output rows.')
    if clipped:
        out['warnings'].append('Only a preview of the query output is shown.')
