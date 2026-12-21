"""Bounded, source-addressed evidence from small mixed collections.

Inspection shares the streaming readers with SQL. No values from large
relations are sampled into an apparently complete answer. For collections
that cannot fit we defer to the regular query and passage engines.
"""
import json
from pathlib import Path

from data_formats import convert, SavedNumber
from data_formats_docs import passages
from data_formats_records import json_rows
from data_readers import DOCUMENTS, SPREADSHEETS, MIB, check, labels, Profile, Text

MAX_BUNDLE = 160 * 1024
MAX_FILES = 512
RECORDS = {'json', 'jsonl', 'ndjson'}


class TooLarge(Exception):
    pass


def column(n):
    result = ''
    while n:
        n, index = divmod(n-1, 26)
        result = chr(65+index) + result
    return result


def visible(value):
    if value is None:
        return '∅'
    if isinstance(value, SavedNumber):
        return value + ' [saved ' + (value.reference or 'formula') + ']'
    # Quoted cell text must never manufacture another address or a trusted
    # aggregate marker. Preserve it as data with reversible JSON escaping.
    if isinstance(value, Text) and ('|' in value or '[saved ' in value.lower() or
                                    '\n' in value or '\r' in value):
        return json.dumps(value, ensure_ascii=False).replace('|', r'\u007c')
    return value


class Inspector:
    def __init__(self, directory):
        self.directory = directory
        self.parts = []
        self.tables = []
        self.sources = []
        self.groups = {}
        self.remaining = MAX_BUNDLE

    def spend(self, item):
        self.remaining -= len(json.dumps(item, ensure_ascii=False).encode())
        if self.remaining < 0:
            raise TooLarge()

    def part(self, location, text):
        check('\0' not in text, 'data_encoding')
        part = dict(location=location, text=text)
        self.spend(part)
        self.parts.append(part)

    def observe_sheet(self, source):
        for row, values in source:
            start = column(min(values)) + str(row)
            end = column(max(values)) + str(row)
            cells = (column(i) + str(row) + '=' + visible(values[i]) for i in sorted(values))
            self.part(start if start == end else start+':'+end, ' | '.join(cells))
            yield row, values

    def publish(self, name, warnings, names, types, kind='table'):
        index = len(self.tables) - self.base
        key = self.prefix + ('_'+str(index) if index else '')
        columns = [dict(name=k, type=t) for k, t in zip(names, types)]
        self.tables.append(dict(id=key, name=name, kind=kind, columns=columns, warnings=warnings))
        stamp = dict(id=key, name=name, kind=kind)
        self.spend(stamp)
        self.sources.append(dict(**stamp, parts=self.parts))
        self.parts = []

    def table(self, name, header, rows, warnings):
        names = labels(header)
        if header != names:
            warnings.append('Headers include blank, duplicate, reserved or padded names. Distinct labels assigned.')
        profiles = [Profile() for _ in names]
        for row in rows:
            for p, value in zip(profiles, row[1:]):
                p.add(value, isinstance(value, Text))
        self.publish(name, warnings, ['__row'] + names, ['BIGINT'] + [p.sql_type() for p in profiles])

    def inspect(self, file, prefix, suffix):
        self.prefix = prefix
        self.base = len(self.tables)
        name, path = file['name'], file['path']
        check(Path(path).stat().st_size == file['bytes'], 'data_changed')
        if suffix in SPREADSHEETS:
            convert(file, suffix, self)
        elif suffix in DOCUMENTS:
            for location, text in passages(path, suffix):
                self.part(location, text)
            self.publish(name, [], ['location', 'text'], ['VARCHAR', 'VARCHAR'], 'document')
        else:
            # Compact single-record JSON partitions by field set. File IDs
            # remain distinct and every value stays exact, including nulls.
            with open(path, 'rb') as stream:
                records = json_rows(stream)
                record = next(records, None)
                if not record or next(records, None) is not None:
                    raise TooLarge()
            check(all(value is None or '\0' not in value for value in record.values()), 'data_encoding')
            header = list(record)
            if labels(header) != header:
                raise TooLarge()
            key = tuple(sorted(header))
            if key not in self.groups:
                self.spend(header)
                self.groups[key] = dict(columns=header, rows=[])
            group = self.groups[key]
            row = dict(id=prefix, values=[record[k] for k in group['columns']])
            self.spend(row)
            group['rows'].append(row)
            self.table(name, header, [[1]+list(record.values())],
                       ['Nested values use dotted fields and array indices.'])
        check(len(self.tables) > self.base, 'data_empty')


def collect(files, directory, progress):
    if len(files) > MAX_FILES or sum(f['bytes'] for f in files) > 8*MIB:
        return
    kinds = [Path(f['name']).suffix.lower().lstrip('.') for f in files]
    supported = DOCUMENTS | SPREADSHEETS | RECORDS
    if any(s not in supported for s in kinds):
        return
    writer = Inspector(directory)
    try:
        for i, (file, kind) in enumerate(zip(files, kinds)):
            progress('inspect', i, len(files))
            writer.inspect(file, 't'+str(i), kind)
    except (TooLarge, ValueError, KeyError, SyntaxError):
        return
    return writer.tables, dict(complete=True, sources=writer.sources, records=list(writer.groups.values()))
