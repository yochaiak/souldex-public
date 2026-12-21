"""Validate and scan a broker-selected, uniform set of Parquet files.

The connection already restricts access to the selected paths. Never expand
a directory or rely on the first file to define the types of later files.
"""
import json
import os
import re

from data_readers import check
from data_relation_hints import keywords

PARTITION = 't0_0'
FOOTERS = 32
# Leave headroom for framing, cache hints and timing in the 384 KiB IPC frame.
CATALOG_BYTES = 380 * 1024


def _paths(files):
    if len(files) < 2:
        return
    paths = []
    for entry in files:
        path = entry.get('path')
        if (entry.get('live') or entry.get('skipped') or not isinstance(path, str)
                or not path.lower().endswith('.parquet') or not os.path.isabs(path)
                or os.path.normpath(path) != path or os.path.basename(path) != entry.get('name')
                or any(c in path for c in '*?[]\0')):
            return
        paths.append(path)
    if len(set(paths)) == len(paths):
        return paths


def _footers(db, paths, progress):
    """Compare ordered physical and logical schema trees, including nested
    fields, requiredness, field IDs, decimal scales and time units. Bound
    both the number of open files and the rows handed to Python per fetch.
    """
    expected = []
    progress('partition', 0, len(paths))
    for start in range(0, len(paths), FOOTERS):
        batch = paths[start:start+FOOTERS]
        cursor = db.execute('''
            SELECT file_name, column_id, name, num_children, type, type_length,
                   repetition_type, converted_type, scale, precision, field_id,
                   logical_type, duckdb_type
            FROM parquet_schema(?) ORDER BY file_name, column_id
        ''', [batch])
        seen, current, index = set(), None, 0
        valid = True
        # Always drain the bounded result so the caller can fall back to
        # individual table discovery on this same locked connection.
        while block := cursor.fetchmany(512):
            if not valid:
                continue
            for path, ordinal, name, *attrs in block:
                if path != current:
                    if path in seen or current is not None and index != len(expected):
                        valid = False
                        break
                    seen.add(path)
                    current, index = path, 0
                if ordinal != index or index > 16384:
                    valid = False
                    break
                # The root's label identifies the writer, not a data field.
                field = (name if index else '', *attrs)
                if not start and len(seen) == 1:
                    expected.append(field)
                elif index >= len(expected) or field != expected[index]:
                    valid = False
                    break
                index += 1
        if not valid or seen != set(batch) or index != len(expected) or len(expected) < 2:
            return
        progress('partition', start+len(batch), len(paths))

    # Do not accept implicit renaming by the engine. A group contributes
    # one projected column, even when its Parquet tree has many leaves.
    names, nested = [], 0
    for name, children, *_ in expected[1:]:
        if not nested:
            names.append(name)
        else:
            nested -= 1
        nested += children or 0
    if not nested and len(names) == expected[0][1] and len(set(n.casefold() for n in names)) == len(names):
        return names


def _validated(db, files, progress):
    paths = _paths(files)
    if not paths:
        return
    names = _footers(db, paths, progress)
    if not names:
        return
    # One native scan over the exact manifest. DuckDB can prune columns and
    # row groups and can keep its file readers bounded by the worker budget.
    relation = db.from_parquet(paths, hive_partitioning=False, union_by_name=False)
    if relation.columns != names:
        return
    columns = [dict(name=k, type=str(t)) for k, t in zip(names, relation.types, strict=True)]
    descriptor = dict(id=PARTITION, kind='table', name=f'Parquet × {len(files)}',
                      members=len(files), warnings=[], columns=columns, columnCount=len(names))
    return relation, descriptor


def register(db, files, version, progress):
    """Revalidate even when the planner previously saw a cached catalog."""
    result = _validated(db, files, progress)
    check(result, 'data_schema')
    relation, table = result
    relation.create_view(PARTITION, replace=False)
    return dict(table, fileVersion=version)


def _size(value):
    return len(json.dumps(value, ensure_ascii=False).encode())


def describe(db, files, hint, version, progress):
    """Present both the complete collection and the usual per-file IDs."""
    result = _validated(db, files, progress)
    if not result:
        return
    _, partition = result
    terms, priorities = keywords(hint)

    def score(name):
        return len(terms.intersection(re.findall(r'[^\W_]+', name.casefold())))

    columns = partition['columns']
    if len(columns) > 160:
        columns = sorted(columns, key=lambda c: score(c['name']), reverse=True)[:160]
    # Leave space for at least one original table beside the collection.
    while columns and _size(columns) > CATALOG_BYTES//3:
        columns = columns[:len(columns)//2]
    if not columns:
        return
    partition['columns'] = columns
    out = dict(tables=[], total=len(files), partial=False, skipped=0, version=version, partition=partition)
    room = CATALOG_BYTES - _size(out)
    order = range(len(files))
    if priorities or terms and (len(files) > 96 or (_size(columns)+128)*len(files) > room):
        order = sorted(order, key=lambda i: (priorities.get(f't{i}', 0), score(files[i]['name'])), reverse=True)
    for i in order[:96]:
        item = dict(id=f't{i}', name=files[i]['name'], kind='table', warnings=[],
                    columns=columns, columnCount=partition['columnCount'])
        room -= _size(item) + 2
        if room < 0:
            break
        out['tables'].append(item)
    check(out['tables'], 'data_limit')
    out['partial'] = len(out['tables']) < len(files) or len(columns) < partition['columnCount']
    return out
