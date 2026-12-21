"""Streaming record readers. Preserve decimal literals and late-added fields."""
from decimal import Decimal
from itertools import chain, islice
from data_readers import check, Text, MIB, DATE, DATETIME


def literal(value):
    if value is None:
        return None
    if isinstance(value, str):
        return value if DATE.fullmatch(value) or DATETIME.fullmatch(value) else Text(value)
    if isinstance(value, bool):
        return Text('true' if value else 'false')
    if isinstance(value, Decimal):
        check(value.is_finite() and abs(value.adjusted()) <= 1000, 'data_numeric')
        return format(value, 'f')
    if type(value) is int:
        return str(value)
    raise ValueError('data_record')


def json_rows(source):
    """Flatten nested record fields, numbering array elements in their paths.

    Keep duplicate names and path collisions from replacing earlier values.
    The top-level array is streamed one element per record. NDJSON and a
    single top-level object use the same iterator.
    """
    import ijson
    stack, row = [], {}
    size = 0
    outer = None
    key = ''
    tokens = ijson.basic_parse(source, multiple_values=True)
    # Large API exports often wrap the array in a single keyed object.
    # Stream record elements instead of allocating a column per array index.
    # Additional siblings would make the intended table ambiguous.
    head = list(islice(tokens, 4))
    envelope = [t[0] for t in head] == ['start_map', 'map_key', 'start_array', 'start_map']
    for op, value in chain(head[2:] if envelope else head, tokens):
        if outer is None:
            outer = op == 'start_array'
            if outer:
                continue
        if op == 'end_array' and not stack and outer:
            if envelope:
                check(next(tokens, None) == ('end_map', None) and next(tokens, None) is None, 'data_schema')
                return
            outer = None
            continue
        if op == 'map_key':
            check(isinstance(value, str) and 0 < len(value) <= 1024, 'data_columns')
            used = stack[-1][2]
            check(value not in used, 'data_duplicate_field')
            used.add(value)
            check(len(used) <= 16384, 'data_columns')
            key = value
            continue
        if op in ('end_map', 'end_array'):
            stack.pop()
        else:
            if stack:
                prefix, index, _ = stack[-1]
                if index is not None:
                    key = f'{prefix}[{index}]'
                    stack[-1][1] += 1
                elif prefix:
                    key = prefix + '.' + key
            else:
                key = ''
            check(len(key) <= 1024 and len(stack) <= 64, 'data_columns')
            if op in ('start_array', 'start_map'):
                stack.append([key, 0 if op == 'start_array' else None, set()])
                continue
            key = key or 'value'
            check(key not in row, 'data_duplicate_field')
            row[key] = literal(value)
            size += len(key) + len(row[key] or '') + 8
            check(size <= 8*MIB and len(row) <= 16384, 'data_record_limit')
        if not stack:
            yield row
            row, size = {}, 0


def xml_rows(source):
    from data_formats import events, discard
    root = None
    size = 0
    for action, node in events(source):
        if root is None:
            root = node
            continue
        if action != 'end' or node is root:
            continue
        size += 1 + len(node.text or '') + sum(len(v) for v in node.attrib.values())
        check(size <= 8*MIB, 'data_record_limit')
        if node.getparent() is not root:
            continue
        row = {}

        def fields(item, prefix):
            tag = item.tag.rsplit('}', 1)[-1]
            path = prefix + '.' + tag if prefix else tag
            if item is node:
                path = ''
            for attr, raw in item.attrib.items():
                key = path+'@'+attr.rsplit('}', 1)[-1]
                check(key not in row, 'data_duplicate_field')
                row[key] = raw
            if (item.text or '').strip():
                key = path or 'value'
                check(key not in row, 'data_duplicate_field')
                row[key] = item.text.strip()
            for child in item:
                fields(child, path)

        fields(node, '')
        yield row
        discard(node)
        size = 0


def records(file, suffix, writer):
    # Discover the union of fields, including ones introduced at the very
    # end. Re-open instead of buffering an unbounded list of Python records.
    reader = xml_rows if suffix == 'xml' else json_rows
    names = {}
    with open(file['path'], 'rb') as source:
        for i, row in enumerate(reader(source), 1):
            names.update(dict.fromkeys(row))
            check(len(names) <= 16384, 'data_columns')
            if i % writer.batch == 0:
                writer.progress('read', source.tell(), file['bytes'])
    check(names, 'data_empty')

    def rows():
        with open(file['path'], 'rb') as source:
            for i, row in enumerate(reader(source), 1):
                check(all(key in names for key in row), 'data_changed')
                yield [i] + [row.get(key) for key in names]

    note = ('Direct child elements treated as records. Root attributes and mixed text excluded.'
            if suffix == 'xml' else 'Nested values use dotted fields and array indices.')
    writer.table(file['name'], list(names), rows(), [note])
