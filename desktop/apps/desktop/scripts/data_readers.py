"""Local data adapters. Only the native broker supplies paths and file identities.

The worker owns permissions, execution limits, cancellation and the lifespan
of the connection. Tables exposed here are read-only relations, never commands
constructed from user content. Cached metadata must pass the same validation
as inputs, and may contain no SQL or filesystem paths.
"""
import hashlib
import json
import os
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile


DOCUMENTS = {'txt', 'md', 'markdown', 'log', 'html', 'htm', 'pdf', 'docx', 'pptx', 'eml'}
# Only these two positional readers changed. Keep unrelated cached source
# partitions and evidence keys byte-for-byte compatible.
SOURCE_TEXT_REVISIONS = {'pptx': 'pptx-text-2', 'eml': 'eml-body-2'}
SPREADSHEETS = {'xlsx', 'xlsm', 'xls', 'ods'}
SUPPORTED = DOCUMENTS | SPREADSHEETS | {
    'xml', 'json', 'jsonl', 'ndjson', 'csv', 'tsv', 'arrow', 'feather',
    'parquet', 'sqlite', 'sqlite3', 'db', 'duckdb',
}
MIB = 1 << 20
NUMBER = re.compile(r'-?(?:0|[1-9][0-9]*)(?:\.([0-9]+))?\Z')
DATE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}\Z')
DATETIME = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?\Z')

def source_text_revision(name):
    _, separator, suffix = name.rpartition('.')
    return SOURCE_TEXT_REVISIONS.get(suffix.lower(), '') if separator else ''


def check(valid, message='data_invalid'):
    if not valid:
        raise ValueError(message)


def ident(value):
    check(isinstance(value, str) and value and '\0' not in value and len(value) <= 1024)
    return '"' + value.replace('"', '""') + '"'


def literal(value):
    # For the few DuckDB DDL operations that cannot take a parameter.
    check(isinstance(value, str) and '\0' not in value)
    return "'" + value.replace("'", "''") + "'"


def labels(names):
    """Deterministically disambiguate empty/duplicate and reserved names."""
    used, result = {'__row'}, []
    for i, raw in enumerate(names):
        base = str(raw).strip() if raw is not None else ''
        base = base or 'column_' + str(i+1)
        ident(base)
        name, n = base, 1
        while name.casefold() in used:
            n += 1
            name = base+'_'+str(n)
        used.add(name.casefold())
        result.append(name)
    check(0 < len(result) <= 16384, 'data_columns')
    return result


class Profile:
    """Track an exact common type for every nonempty value of a column."""
    def __init__(self):
        self.kind = None
        self.integral = self.scale = 0

    def add(self, value, string=False):
        if value is None or self.kind == 'VARCHAR':
            return
        match = NUMBER.fullmatch(value) if not string and len(value) <= 42 else None
        if match:
            scale = len(match[1] or '')
            self.scale = max(self.scale, scale)
            length = len(value.lstrip('-').split('.', 1)[0].lstrip('0'))
            self.integral = max(self.integral, length)
            kind = 'DECIMAL' if self.integral + self.scale <= 38 else 'VARCHAR'
        elif DATE.fullmatch(value):
            try:
                date.fromisoformat(value)
                kind = 'DATE'
            except ValueError:
                kind = 'VARCHAR'
        elif DATETIME.fullmatch(value):
            try:
                datetime.fromisoformat(value)
                kind = 'TIMESTAMP'
            except ValueError:
                kind = 'VARCHAR'
        else:
            kind = 'VARCHAR'
        if self.kind is None:
            self.kind = kind
        elif self.kind != kind:
            self.kind = 'TIMESTAMP' if {self.kind, kind} == {'DATE', 'TIMESTAMP'} else 'VARCHAR'

    def sql_type(self):
        if self.kind == 'DECIMAL':
            if self.scale == 0 and self.integral <= 18:
                return 'BIGINT'
            # Exact maxima are known from all source rows. Using the actual
            # width leaves room for another partition with a different scale.
            return f'DECIMAL({max(1, self.integral + self.scale)},{self.scale})'
        return self.kind or 'VARCHAR'


def projection(names, types):
    check(len(names) == len(types) and 0 < len(names) <= 16385)
    values = []
    for name, kind in zip(names, types):
        decimal = re.fullmatch(r'DECIMAL\(([0-9]{1,2}),([0-9]{1,2})\)', kind)
        check(kind in ('VARCHAR', 'DATE', 'TIMESTAMP', 'BIGINT') or
              decimal and 0 <= int(decimal[2]) <= int(decimal[1]) <= 38 and int(decimal[1]))
        quoted = ident(name)
        values.append(quoted if kind == 'VARCHAR' else f'CAST({quoted} AS {kind}) AS {quoted}')
    return ', '.join(values)


def batch_rows(rows, batch):
    """Bound both rows and payload. A single very wide record also has a limit."""
    group, size = [], 0
    for row in rows:
        n = sum(len(v) if isinstance(v, (str, bytes)) else 24 for v in row) + 8 * len(row)
        check(n <= 8*MIB, 'data_record_limit')
        if group and (len(group) >= batch or size+n > 8*MIB):
            yield group
            group, size = [], 0
        group.append(row)
        size += n
    if group:
        yield group


class Writer:
    """Publish one row group at a time, including physical source positions.

    The first pass both compresses and profiles every value. Reader views cast
    only the requested columns, with no sample-based conversion of decimals.
    Input tables may have gaps and partially hidden rows. Their actual row
    indices are retained as __row independently of record order in DuckDB.
    """
    def __init__(self, directory, batch, progress):
        self.directory = directory
        self.batch = batch
        self.progress = progress
        self.metadata = []

    def table(self, name, header, rows, warnings, document=False):
        import pyarrow as pa
        import pyarrow.parquet as pq
        names = labels(header)
        if not document and names != header:
            warnings.append('Headers include blank, duplicate, reserved or padded names. Distinct labels assigned.')
        columns = names if document else ['__row'] + names
        types = [pa.string()] * len(names)
        if not document:
            types.insert(0, pa.int64())
        schema = pa.schema(zip(columns, types))
        profiles = [Profile() for _ in names]
        count = 0
        target = self.directory / f'{len(self.metadata)}.parquet'
        with pq.ParquetWriter(target, schema, compression='zstd', compression_level=2) as out:
            for group in batch_rows(rows, self.batch):
                matrix = [[] for _ in columns]
                for row in group:
                    check(len(row) == len(columns), 'data_columns')
                    for i, value in enumerate(row):
                        if not document and i == 0:
                            matrix[0].append(value)
                            continue
                        # A spreadsheet may intentionally store "002" or "42"
                        # as text, with source typing carried by Text.
                        if value is not None:
                            check(isinstance(value, str) and '\0' not in value)
                            if not document:
                                profiles[i-1].add(value, isinstance(value, Text))
                        matrix[i].append(value)
                out.write_batch(pa.RecordBatch.from_arrays(
                    [pa.array(data, type=kind) for data, kind in zip(matrix, types)], schema=schema))
                count += len(group)
                self.progress('index', count, 0)
        kinds = ['VARCHAR'] * len(columns) if document else ['BIGINT'] + [p.sql_type() for p in profiles]
        self.metadata.append(dict(name=name, columns=columns, types=kinds, rows=count,
                                  kind='document' if document else 'table', warnings=warnings))


class Text(str):
    """A source cell explicitly stored as text, including numeric-looking IDs."""


def cached(conn, file, prefix, cache, batch, progress, suffix):
    from data_formats import convert
    root = Path(cache)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = os.stat(file['path'])
    key = hashlib.sha256(json.dumps([
        SOURCE_TEXT_REVISIONS.get(suffix) or (4 if suffix in SPREADSHEETS | {'pdf', 'eml'} else 3),
        file['id'], file['name'], file['version'], file['bytes'],
        stamp.st_dev, stamp.st_ino, stamp.st_mtime_ns, stamp.st_ctime_ns,
    ], ensure_ascii=False).encode()).hexdigest()
    folder = root / ('reader-' + key)
    index = folder / 'index.json'
    if not index.is_file():
        # The native supervisor removes this per-job directory even after
        # forced cancellation. Only complete, atomically renamed outputs
        # survive in the reusable cache on the same volume.
        scratch = Path(conn.execute("SELECT current_setting('temp_directory')").fetchall()[0][0])
        stage = scratch if scratch.is_absolute() and scratch.is_dir() and scratch.stat().st_dev == root.stat().st_dev else root
        temp = Path(tempfile.mkdtemp(dir=stage, prefix='.reader-'))
        try:
            writer = Writer(temp, batch, progress)
            convert(file, suffix, writer)
            check(writer.metadata, 'data_empty')
            manifest = json.dumps(writer.metadata, ensure_ascii=False).encode()
            check(len(manifest) <= 8*MIB, 'data_columns')
            (temp / 'index.json').write_bytes(manifest)
            os.rename(temp, folder)
        finally:
            if temp.exists():
                shutil.rmtree(temp)
    check(not folder.is_symlink() and not index.is_symlink() and index.stat().st_size <= 8*MIB)
    descriptions = json.loads(index.read_bytes())
    result = []
    for i, meta in enumerate(descriptions):
        check(meta['kind'] in ('table', 'document') and isinstance(meta['name'], str))
        view = prefix if i == 0 else prefix+'_'+str(i)
        columns = projection(meta['columns'], meta['types'])
        path = folder / f'{i}.parquet'
        check(not path.is_symlink() and path.is_file())
        conn.execute(f'CREATE TEMP VIEW {view} AS SELECT {columns} FROM read_parquet({literal(str(path))}, hive_partitioning=false)')
        result.append(dict(id=view, name=meta['name'], kind=meta['kind'], warnings=meta['warnings']))
    return result


def register(conn, file, prefix, cache, batch, progress):
    """Create temporary relations from one selected file, fail closed on errors."""
    check(re.fullmatch('[a-z][a-z0-9_]{0,64}', prefix) and 0 < batch <= 1_048_576)
    path = file['path']
    suffix = 'parquet' if file.get('live') else Path(file['name']).suffix.lower().lstrip('.')
    check(suffix in SUPPORTED, 'data_unsupported')
    check(os.path.isabs(path) and os.path.isfile(path), 'data_unavailable')
    check(os.stat(path).st_size == file['bytes'], 'data_changed')
    check(file['bytes'] > 0, 'data_empty')
    progress('read', 0, file['bytes'])
    if suffix in SPREADSHEETS | DOCUMENTS | {'xml', 'json', 'jsonl', 'ndjson'}:
        result = cached(conn, file, prefix, cache, batch, progress, suffix)
        for t in result:
            if t['kind']=='table':
                t['generatedRow'] = True
    else:
        result = direct(conn, file, prefix, suffix, batch)
    check(result, 'data_empty')
    progress('read', file['bytes'], file['bytes'])
    return result


def csv_view(conn, path, view, suffix):
    """Scan in place. Reject late values that would round or lose precision."""
    src = literal(path)
    options = "delim=" + literal('\t' if suffix == 'tsv' else ',') + ", comment='', skip=0, strict_mode=true"
    header, columns = conn.execute(f"SELECT HasHeader, Columns FROM sniff_csv({src}, {options})").fetchone()
    names = [col['name'] for col in columns]
    aliases = labels(names)
    select = ['row_number() OVER ()' + ('+1' if header else '') + ' AS __row']
    for col, raw, alias in zip(columns, names, aliases):
        key = ident(raw)
        kind = col['type']
        value = key
        if kind in ('BIGINT', 'DOUBLE'):
            # The sniffer cannot establish a monetary scale. Keep an exact
            # decimal and check every requested token at execution, including
            # outliers beyond the sample. Never silently round a late value.
            # Integer samples can still have a fractional final record.
            scale = 12
            tail = f'([.][0-9]{{1,{scale}}}0*)?'
            pattern = literal(r'-?(0|[1-9][0-9]*)' + tail)
            value = (f"CASE WHEN {key} IS NULL THEN NULL WHEN regexp_full_match({key}, {pattern}) "
                     f"THEN CAST({key} AS DECIMAL(38,{scale})) ELSE error('data_numeric') END")
        elif kind in ('DATE', 'TIMESTAMP'):
            value = f'CAST({key} AS {kind})'
        select.append(value + ' AS ' + ident(alias))
    options += f", header={str(bool(header)).lower()}, all_varchar=true, hive_partitioning=false"
    conn.execute(f"CREATE TEMP VIEW {view} AS SELECT {', '.join(select)} FROM read_csv({src}, {options})")
    return bool(header)


def sqlite_open(path):
    db = sqlite3.connect(Path(path).as_uri() + '?mode=ro', uri=True, timeout=2, check_same_thread=False)
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('PRAGMA query_only=ON')
    db.execute('PRAGMA temp_store=MEMORY')
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 8*MIB)
    db.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
    return db


class SQLiteStream:
    """DuckDB asks for a new Arrow stream on each query, never a full copy."""
    def __init__(self, path, table, fields, batch):
        import pyarrow as pa
        names = [name for name, _ in fields]
        kinds = []
        for _, declaration in fields:
            dtype = declaration.upper().strip()
            fixed = re.fullmatch(r'(?:DECIMAL|NUMERIC)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)', dtype)
            if re.fullmatch(r'(?:TINY|SMALL|MEDIUM|BIG|UNSIGNED BIG)?INT(?:EGER|[248])?(?:\([0-9]+\))?', dtype):
                kinds.append(pa.int64())
            elif fixed:
                width, scale = int(fixed[1]), int(fixed[2])
                check(0 <= scale <= width <= 38 and width > 0, 'data_numeric')
                kinds.append(pa.decimal128(width, scale))
            elif dtype in ('REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION', 'DECIMAL', 'NUMERIC'):
                kinds.append(pa.float64())
            elif dtype == 'DATE':
                kinds.append(pa.date32())
            else:
                kinds.append(pa.string())
        self.schema = pa.schema(zip(labels(names), kinds))
        self.query = f'SELECT {", ".join(map(ident, names))} FROM main.{ident(table)}'
        self.path, self.batch = path, batch

    def batches(self):
        import pyarrow as pa
        db = sqlite_open(self.path)
        try:
            for rows in batch_rows(db.execute(self.query), self.batch):
                arrays = []
                for index, kind in enumerate(self.schema.types):
                    values = [row[index] for row in rows]
                    if pa.types.is_string(kind):
                        values = [None if x is None else x.hex() if isinstance(x, bytes) else str(x) for x in values]
                    elif pa.types.is_integer(kind):
                        check(all(x is None or type(x) is int for x in values), 'data_numeric')
                    elif pa.types.is_decimal(kind):
                        values = [None if x is None else Decimal(str(x)) for x in values]
                        check(all(x is None or x.is_finite() for x in values), 'data_numeric')
                    elif pa.types.is_date(kind):
                        values = [None if x is None else date.fromisoformat(x) for x in values]
                    else:
                        check(all(x is None or type(x) is float or type(x) is int and abs(x) <= 2**53
                                  for x in values), 'data_numeric')
                    arrays.append(pa.array(values, type=kind))
                yield pa.RecordBatch.from_arrays(arrays, schema=self.schema)
        finally:
            db.close()

    def __arrow_c_stream__(self, requested_schema=None):
        import pyarrow as pa
        stream = pa.RecordBatchReader.from_batches(self.schema, self.batches())
        return stream.__arrow_c_stream__(requested_schema)


class IPCStream:
    """A new cursor for each query over an Arrow IPC stream container."""
    def __init__(self, path):
        self.path = path

    def __arrow_c_stream__(self, requested_schema=None):
        import pyarrow as pa
        return pa.ipc.open_stream(self.path).__arrow_c_stream__(requested_schema)


def direct(conn, file, prefix, suffix, batch):
    name, path = file['name'], file['path']
    result = []

    def table(view, label='', warnings=None):
        result.append(dict(id=view, name=name + (' · '+label if label else ''),
                           kind='table', warnings=warnings or []))

    if suffix in ('csv', 'tsv', 'parquet'):
        # DuckDB supports globbing and implicit gzip decompression by name.
        # Never let one selected local file expand into other files.
        check(not any(c in path for c in '*?[]'), 'data_filename')
        if suffix == 'parquet':
            conn.execute(f'CREATE TEMP VIEW {prefix} AS SELECT * FROM read_parquet({literal(path)}, hive_partitioning=false)')
            table(prefix)
        else:
            header = csv_view(conn, path, prefix, suffix)
            table(prefix, warnings=['First record interpreted as column headers.'] if header else ['No header detected.'])
            result[-1].update(header=header, generatedRow=True)
    elif suffix in ('arrow', 'feather'):
        with open(path, 'rb') as f:
            marker = f.read(6)
        if marker == b'ARROW1':
            import pyarrow.dataset as ds
            dataset = ds.dataset(path, format='ipc')
        elif marker[:4] == b'FEA1':
            import pyarrow.feather as feather
            dataset = feather.read_table(path, memory_map=True, use_threads=False)
        else:
            dataset = IPCStream(path)
        conn.register(prefix, dataset)
        table(prefix)
    elif suffix == 'duckdb':
        alias = 'db_' + prefix
        conn.execute(f'ATTACH {literal(path)} AS {alias} (READ_ONLY, TYPE DUCKDB)')
        tables = conn.execute("SELECT schema_name, table_name FROM duckdb_tables() "
                              "WHERE database_name = ? AND NOT internal ORDER BY 1,2", [alias]).fetchall()
        for i, (scope, label) in enumerate(tables):
            view = prefix + '_' + str(i)
            conn.execute(f'CREATE TEMP VIEW {view} AS SELECT * FROM {alias}.{ident(scope)}.{ident(label)}')
            table(view, scope+'.'+label)
    elif suffix in ('sqlite', 'sqlite3', 'db'):
        db = sqlite_open(path)
        try:
            tables = db.execute("SELECT name FROM pragma_table_list "
                                "WHERE schema='main' AND type='table' AND name NOT LIKE 'sqlite_%' ORDER BY 1").fetchall()
            for i, (label,) in enumerate(tables):
                fields = db.execute("SELECT name,type FROM pragma_table_xinfo(?) WHERE hidden=0 ORDER BY cid", (label,)).fetchall()
                view = prefix + '_' + str(i)
                conn.register(view, SQLiteStream(path, label, fields, batch))
                warnings = ['Ordinary SQLite columns only. BLOBs are hexadecimal.']
                if any(re.match(r'(?:DECIMAL|NUMERIC)', t, re.I) for _, t in fields):
                    warnings.append('SQLite can store decimal values as floating point. Source rounding may apply.')
                table(view, label, warnings)
        finally:
            db.close()
    else:
        raise ValueError('data_unsupported')
    return result


# DuckDB may silently coerce unlike numerics to DOUBLE or shrink the scale
# when combining decimals. Widen against the full declared domain of each
# column. A sample of the first rows cannot justify a narrower conversion.
INTEGER_DIGITS = {
    'TINYINT': 3, 'SMALLINT': 5, 'INTEGER': 10, 'BIGINT': 19, 'HUGEINT': 39,
    'UTINYINT': 3, 'USMALLINT': 5, 'UINTEGER': 10, 'UBIGINT': 20, 'UHUGEINT': 39,
}


def common_type(kinds):
    if len(kinds) == 1:
        return next(iter(kinds))
    if kinds <= {'DATE', 'TIMESTAMP'}:
        return 'TIMESTAMP'
    if kinds <= {'FLOAT', 'DOUBLE'}:
        return 'DOUBLE'
    if kinds <= INTEGER_DIGITS.keys():
        if 'UHUGEINT' in kinds:
            check(all(k.startswith('U') for k in kinds), 'data_schema')
            return 'UHUGEINT'
        return 'HUGEINT' if kinds.intersection(('HUGEINT', 'UBIGINT')) else 'BIGINT'
    integral = scale = 0
    for kind in kinds:
        if kind in INTEGER_DIGITS:
            integral = max(integral, INTEGER_DIGITS[kind])
            continue
        decimal = re.fullmatch(r'DECIMAL\(([0-9]+),([0-9]+)\)', kind)
        check(decimal, 'data_schema')
        width, places = int(decimal[1]), int(decimal[2])
        check(0 <= places <= width <= 38 and width > 0, 'data_schema')
        scale, integral = max(scale, places), max(integral, width-places)
    check(integral + scale <= 38, 'data_schema')
    return f'DECIMAL({integral+scale},{scale})'


def combine(conn, tables):
    """Union compatible record tables by field identity, never by position."""
    members = [t for t in tables if t['kind'] == 'table']
    check(members, 'data_table')
    ids, names, fields, warnings = set(), [], [], []
    for table in members:
        check(table['id'] not in ids, 'data_duplicate')
        ids.add(table['id'])
        names.append(table['name'])
        schema = {col['name'].casefold(): col for col in table['columns']}
        check(len(schema) == len(table['columns']), 'data_schema')
        fields.append(schema)
        warnings.extend(table['warnings'])
    if any('__row' in field for field in fields) and not all('__row' in field for field in fields):
        for field in fields:
            field.pop('__row', None)
        warnings.append('Source row numbers are unavailable on some inputs and omitted from the union.')
    first = fields[0]
    check(first and all(field.keys() == first.keys() for field in fields), 'data_schema')
    check(len(fields)*len(first) <= 200000, 'data_limit')
    types = {key: common_type({field[key]['type'] for field in fields}) for key in first}
    queries = []
    for table, field in zip(members, fields):
        projected = []
        for key, kind in types.items():
            col = ident(field[key]['name'])
            if field[key]['type'] != kind:
                # This branch sees only fixed or compiler-generated widening
                # types. Source-provided type strings never enter a SQL cast.
                col = f'CAST({col} AS {kind})'
            projected.append(col + ' AS ' + ident(first[key]['name']))
        queries.append(f"SELECT {', '.join(projected)} FROM {ident(table['id'])}")
    # Balance the UNION tree for folders with many small partitions.
    while len(queries) > 1:
        queries = ['(' + ' UNION ALL '.join(queries[i:i+2]) + ')' for i in range(0, len(queries), 2)]
    conn.execute('CREATE TEMP VIEW combined AS ' + queries[0])
    actual = conn.execute('DESCRIBE combined').fetchall()
    columns = [dict(name=col['name'], type=types[key]) for key, col in first.items()]
    check([(k, t) for k, t, *_ in actual] == [(col['name'], col['type']) for col in columns], 'data_schema')
    label = f'{len(names)} tables · ' + ', '.join(names[:8])[:1000]
    if len(names) > 8:
        label += f' +{len(names)-8}'
    return dict(id='combined', kind='table', columns=columns, name=label, members=len(names),
                sourceNames=names, warnings=list(dict.fromkeys(warnings)))
