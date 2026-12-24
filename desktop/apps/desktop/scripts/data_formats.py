"""Bounded readers for container formats. No formulas, links or code are run."""
from collections import Counter
from contextlib import nullcontext
from datetime import datetime, timedelta
from decimal import Decimal
from functools import lru_cache
from itertools import chain
import io
import re
import sqlite3
import struct
import zipfile

from data_readers import check, Text, MIB


def archive(path):
    # Bound the central directory before constructing ZipInfo objects. No
    # extraction, embedded object, URL, macro, or relationship execution.
    with (nullcontext(path) if hasattr(path, 'seek') else open(path, 'rb')) as stream:
        stream.seek(0, 2)
        end = stream.tell()
        stream.seek(max(0, end - 65557))
        tail = stream.read()
    at = tail.rfind(b'PK\x05\x06')
    check(at >= 0 and len(tail) >= at+22)
    disk, start, count, total, size, offset, n = struct.unpack_from('<4H2IH', tail, at + 4)
    check(disk == start == 0 and count == total and n + at + 22 == len(tail))
    check(size <= 16*MIB and total <= 50_000, 'data_archive_limit')
    check(at < 20 or tail[at-20:at-16] != b'PK\x06\x07', 'data_archive_limit')
    package = zipfile.ZipFile(path)
    try:
        seen = set()
        for info in package.infolist():
            name = info.filename
            check(info.orig_filename == name and name.casefold() not in seen)
            check(not any(part in ('', '.', '..') for part in name.rstrip('/').split('/')))
            check(not info.flag_bits & 1, 'data_locked')
            check(info.file_size <= max(MIB, info.compress_size * 1000), 'data_archive_limit')
            seen.add(name.casefold())
        check(len(seen) == total)
        return package
    except Exception:
        package.close()
        raise


def events(source):
    from lxml import etree as et

    # libxml2 enforces node/depth limits. Disable XML DTDs and entities even
    # inside Office files, including alternate encodings and nested packages.
    first = True
    for action, node in et.iterparse(source, events=('start', 'end'), resolve_entities=False,
                                    load_dtd=False, no_network=True, huge_tree=False,
                                    remove_comments=True, remove_pis=True):
        if first:
            check(not node.getroottree().docinfo.doctype, 'data_unsafe_xml')
            first = False
        yield action, node


def discard(node):
    node.clear()
    parent = node.getparent()
    if parent is not None:
        while node.getprevious() is not None:
            del parent[0]


def small_xml(package, name):
    check(package.getinfo(name).file_size <= 16*MIB, 'data_archive_limit')
    with package.open(name) as f:
        for _, node in events(f):
            pass
    return node


def parts(package, excel):
    folder, root, part = ('xl', 'workbook', 'worksheet') if excel else ('ppt', 'presentation', 'slide')
    rels = small_xml(package, f'{folder}/_rels/{root}.xml.rels')
    targets = {}
    for item in rels:
        if item.get('Type', '').rsplit('/', 1)[-1] != part:
            continue
        key, target = item.get('Id'), item.get('Target', '')
        check(key and key not in targets and item.get('TargetMode', 'Internal') == 'Internal')
        path = target[1:] if target.startswith('/') else folder+'/'+target
        check(re.fullmatch(folder+'/'+part+r's/[^/\\]+\.xml', path))
        targets[key] = path
    main = small_xml(package, f'{folder}/{root}.xml')
    header = main.find('{*}sheets' if excel else '{*}sldIdLst')
    check(header is not None)
    used = set()
    for item in header:
        if not item.tag.endswith('}sheet' if excel else '}sldId'):
            continue
        key = next((k for k in item.attrib if k.endswith('}id')), None)
        check(key and item.get(key) in targets)
        path = targets[item.get(key)]
        check(path not in used)
        used.add(path)
        yield item, path


def as_number(raw):
    check(0 < len(raw) <= 100, 'data_numeric')
    if 'e' in raw.lower():
        value = Decimal(raw)
        check(value.is_finite() and abs(value.adjusted()) <= 308, 'data_numeric')
        return format(value, 'f')
    check(re.fullmatch(r'-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)', raw), 'data_numeric')
    return raw


def date_iso(value, date1904):
    serial = Decimal(value)
    # The Excel 1900 system has a non-existent 1900-02-29 at serial 60.
    if serial < 0 or serial >= 2957000 or (not date1904 and int(serial) == 60):
        raise ValueError('data_date')
    epoch = datetime(1904, 1, 1) if date1904 else datetime(1899, 12, 30 if serial >= 61 else 31)
    date = epoch + timedelta(microseconds=round(serial*86_400_000_000))
    return date.isoformat(' ') if serial % 1 else date.date().isoformat()


def tabular_rows(source, warnings):
    """Find a wider header below a title, with bounded lookahead.

    A sparse first row alone is insufficient. Require two adjacent rows
    matching a wider text header, with values in a common numeric field.
    Physical positions, including titles, remain in the document view.
    """
    head, size = [], 0
    for rowno, values in source:
        head.append((rowno, values))
        size += sum(16 + len(v or '') for v in values.values())
        if len(head) == 16 or size >= 128*1024 or (len(head) == 1 and
                not all(isinstance(v, Text) for v in values.values())):
            break
    if len(head) >= 4:
        width = max(head[0][1])
        for i in range(1, len(head)-2):
            index, row = head[i]
            (a, first), (b, second) = head[i+1:i+3]
            if (max(row) <= width or len(row)<2 or a != index+1 or b != a+1 or
                    row.keys() != first.keys() or row.keys() != second.keys() or
                    not all(isinstance(v, Text) for v in row.values())):
                continue
            if any(first[k] and second[k] and not isinstance(first[k], Text) and
                   not isinstance(second[k], Text) for k in row):
                warnings.append(f'{i} introductory rows before row {index} excluded from the table.')
                head = head[i:]
                break
    return chain(head, source)


def sheet(writer, name, source, warnings, stats):
    # Rows are sparse, one-based mappings. Keep physical row numbers and
    # preserve numeric-looking text. Never drop cells beyond inferred width.
    if hasattr(writer, 'sheet_rows'):
        return writer.sheet_rows(name, source, stats)
    if hasattr(writer, 'observe_sheet'):
        source = writer.observe_sheet(source)
    source = tabular_rows(source, warnings)
    first = next(source, None)
    if first is None:
        return
    rowno, values = first
    check(values and max(values) <= 16384, 'data_columns')
    has_header = all(isinstance(x, Text) for x in values.values())
    width = max(values)
    names = [str(values.get(i, '')) for i in range(1, width+1)] if has_header else [f'column_{i}' for i in range(1, width+1)]
    if has_header:
        warnings.append(f'Row {rowno} treated as headers.')
    else:
        warnings.append('No text header detected. Data starts at row '+str(rowno)+'.')
        source = chain([first], source)

    def rows():
        for idx, record in source:
            check(max(record) <= width, 'data_columns')
            yield [idx] + [record.get(i) for i in range(1, width+1)]

    writer.table(name, names, rows(), warnings)
    for key, description in (
        ('hidden', 'hidden rows or cells omitted'),
        ('error', 'cell errors left null'),
        ('missing', 'formulas without saved results left null'),
        ('formula', 'saved formula results may be stale'),
    ):
        if stats[key]:
            warnings.append(f'{stats[key]} {description}.')


def rich(node):
    return ''.join((n.text or '') if n.tag.endswith('}t') else n.findtext('{*}t', '')
                   for n in node if n.tag.endswith(('}t', '}r')))


class SharedStrings:
    """Small workbooks use RAM. Large string tables spill to a private index."""
    def __init__(self, package, directory):
        self.values = []
        self.db = None
        if 'xl/sharedStrings.xml' not in package.namelist():
            return
        if package.getinfo('xl/sharedStrings.xml').file_size > 16*MIB:
            self.path = directory / 'shared.sqlite'
            self.db = sqlite3.connect(self.path)
            self.db.execute('PRAGMA journal_mode=OFF')
            self.db.execute('CREATE TABLE strings (value TEXT NOT NULL)')
        with package.open('xl/sharedStrings.xml') as src:
            for action, node in events(src):
                if action == 'end' and node.tag.endswith('}si'):
                    value = rich(node)
                    check(len(value) < MIB, 'data_record_limit')
                    if self.db:
                        self.db.execute('INSERT INTO strings VALUES (?)', (value,))
                    else:
                        self.values.append(value)
                    discard(node)
        self.read = lru_cache(maxsize=1024)(self.read)

    def read(self, i):
        check(i >= 0)
        if not self.db:
            check(i < len(self.values))
            return self.values[i]
        row = self.db.execute('SELECT value FROM strings WHERE rowid=?', (i+1,)).fetchone()
        check(row is not None)
        return row[0]

    def close(self):
        if 'read' in self.__dict__:
            self.read.cache_clear()
            del self.read
        self.values.clear()
        if self.db:
            self.db.close()
            self.path.unlink()


def styles(package):
    if 'xl/styles.xml' not in package.namelist():
        return ['']
    root = small_xml(package, 'xl/styles.xml')
    codes = {int(n.get('numFmtId')): n.get('formatCode', '') for n in root.iterfind('{*}numFmts/{*}numFmt')}
    output = []
    for node in root.iterfind('{*}cellXfs/{*}xf'):
        num = int(node.get('numFmtId', '0'))
        fmt = codes.get(num, '').strip()
        if fmt == ';;;':
            output.append('hidden')
        elif num in (18, 19, 20, 21) or re.fullmatch(r'hh?:mm(?::ss)?(?: AM/PM)?', fmt, re.I):
            output.append('clock')
        elif num in (14, 15, 16, 17, 22) or re.search('[yd]', re.sub(r'"[^"]*"|\[[^]]*\]', '', fmt), re.I):
            output.append('date')
        else:
            output.append('')
    return output or ['']


class SavedNumber(str):
    """A cached numeric formula value. Only expose simple aggregate references."""
    def __new__(cls, value, expression):
        number = super().__new__(cls, value)
        number.reference = expression if re.fullmatch(
            r'(?:SUM|COUNT|MIN|MAX|AVERAGE)\(\$?[A-Z]{1,3}\$?\d{1,7}:\$?[A-Z]{1,3}\$?\d{1,7}\)',
            expression, re.I) else ''
        return number


def excel_rows(package, path, shared, formats, date1904, stats):
    hidden, row = set(), 0
    with package.open(path) as stream:
        for event, element in events(stream):
            if event != 'end':
                continue
            if element.tag.endswith('}col') and element.get('hidden') in ('true', '1'):
                lo, hi = int(element.get('min')), int(element.get('max'))
                check(1 <= lo <= hi <= 16384)
                hidden.update(range(lo, hi+1))
            if not element.tag.endswith('}row'):
                continue
            check(element.getparent().tag.endswith('}sheetData'))
            index = int(element.get('r', row + 1))
            check(row < index <= 1048576)
            row = index
            if element.get('hidden') in ('true', '1'):
                stats['hidden'] += 1
                discard(element)
                continue
            record, col = {}, 0
            for cell in element:
                if not cell.tag.endswith('}c'):
                    continue
                address = cell.get('r')
                if address:
                    ref = re.fullmatch('([A-Z]{1,3})([0-9]+)', address)
                    check(ref and int(ref[2]) == row)
                    pos = 0
                    for letter in ref[1]:
                        pos = 26*pos + ord(letter)-64
                    check(col < pos <= 16384)
                    col = pos
                else:
                    col += 1
                style = int(cell.get('s', '0'))
                check(0 <= style < len(formats))
                if col in hidden or formats[style] == 'hidden':
                    stats['hidden'] += 1
                    continue
                kind, raw, formula = cell.get('t', 'n'), '', None
                for child in cell:
                    if child.tag.endswith('}v'):
                        raw = child.text or ''
                    elif child.tag.endswith('}f'):
                        formula = child.text or ''
                    elif child.tag.endswith('}is') and kind == 'inlineStr':
                        raw = rich(child)
                if formula is not None:
                    stats['formula' if raw else 'missing'] += 1
                if kind == 'e':
                    stats['error'] += 1
                    record[col] = None
                elif not raw:
                    if formula is not None:
                        record[col] = None
                elif kind == 's':
                    record[col] = Text(shared.read(int(raw)))
                elif kind in ('str', 'inlineStr'):
                    record[col] = Text(raw)
                elif kind == 'n':
                    n = as_number(raw)
                    if formats[style] == 'date':
                        n = date_iso(n, date1904)
                    elif formats[style] == 'clock' and 0 <= Decimal(n) < 1:
                        clock = (datetime(1900, 1, 1) + timedelta(microseconds=round(Decimal(n)*86_400_000_000))).time()
                        n = clock.isoformat(timespec='auto' if clock.second or clock.microsecond else 'minutes')
                    record[col] = SavedNumber(n, formula) if formula is not None else n
                elif kind == 'b':
                    check(raw in ('0', '1'))
                    record[col] = Text('TRUE' if raw == '1' else 'FALSE')
                elif kind == 'd':
                    record[col] = raw
                else:
                    raise ValueError('data_invalid')
            discard(element)
            if record:
                yield row, record


def excel(file, writer):
    with archive(file['path']) as book:
        shared = SharedStrings(book, writer.directory)
        try:
            props = small_xml(book, 'xl/workbook.xml').find('{*}workbookPr')
            date1904 = props is not None and props.get('date1904') in ('1', 'true')
            formats = styles(book)
            ordered = list(parts(book, True))
            hidden = sum(item.get('state', 'visible') != 'visible' for item, _ in ordered)
            for item, path in ordered:
                if item.get('state', 'visible') != 'visible':
                    continue
                stats = Counter()
                warnings = [f'{hidden} hidden worksheets omitted.'] if hidden else []
                rows = excel_rows(book, path, shared, formats, date1904, stats)
                sheet(writer, file['name']+' · '+item.get('name', ''), rows, warnings, stats)
        finally:
            shared.close()


def legacy(file, writer):
    import xlrd
    # xlrd normally prints workbook warnings to stdout. Only framed worker
    # events may cross that channel, never untrusted BIFF metadata.
    book = xlrd.open_workbook(file['path'], on_demand=True, ragged_rows=True,
                              formatting_info=True, use_mmap=True, logfile=io.StringIO())
    try:
        for index in range(book.nsheets):
            tab = book.sheet_by_index(index)
            stats = Counter()

            def rows():
                for r in range(tab.nrows):
                    if getattr(tab.rowinfo_map.get(r), 'hidden', False):
                        stats['hidden'] += 1
                        continue
                    record = {}
                    for c in range(tab.row_len(r)):
                        cell = tab.cell(r, c)
                        if cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                            continue
                        fmt = book.format_map[book.xf_list[cell.xf_index].format_key].format_str
                        if getattr(tab.colinfo_map.get(c), 'hidden', False) or fmt.strip() == ';;;':
                            stats['hidden'] += 1
                            continue
                        if cell.ctype == xlrd.XL_CELL_ERROR:
                            stats['error'] += 1
                            record[c+1] = None
                        elif cell.ctype == xlrd.XL_CELL_DATE:
                            record[c+1] = date_iso(str(cell.value), book.datemode)
                        elif cell.ctype == xlrd.XL_CELL_BOOLEAN:
                            record[c+1] = Text('TRUE' if cell.value else 'FALSE')
                        elif cell.ctype == xlrd.XL_CELL_NUMBER:
                            record[c+1] = as_number(str(cell.value))
                        else:
                            record[c+1] = Text(cell.value)
                    if record:
                        yield r+1, record

            if not tab.visibility:
                sheet(writer, file['name']+' · '+tab.name, rows(),
                      ['Visible cells only. Excel formula results are saved values and may be stale.'], stats)
            book.unload_sheet(index)
    finally:
        book.release_resources()


def convert(file, suffix, writer):
    if suffix in ('xlsx', 'xlsm'):
        excel(file, writer)
    elif suffix == 'xls':
        legacy(file, writer)
    elif suffix == 'ods':
        ods(file, writer)
    elif suffix in ('json', 'jsonl', 'ndjson', 'xml'):
        from data_formats_records import records
        records(file, suffix, writer)
    else:
        from data_formats_docs import passages
        writer.table(file['name'], ['location', 'text'], passages(file['path'], suffix),
                     ['Extracted text only. Image-only content is excluded.'], document=True)


def ods(file, writer):
    table = '{urn:oasis:names:tc:opendocument:xmlns:table:1.0}'
    office = '{urn:oasis:names:tc:opendocument:xmlns:office:1.0}'
    text = '{urn:oasis:names:tc:opendocument:xmlns:text:1.0}'

    def rows(iterator, current, stats, visible):
        row, column = 0, 0
        hidden = set()
        for action, node in iterator:
            if node is current and action == 'end':
                discard(node)
                return
            if action == 'start' and node.tag == table+'table':
                raise ValueError('data_nested_table')
            if action != 'end':
                continue
            if node.tag == table+'table-column':
                n = int(node.get(table+'number-columns-repeated', 1))
                check(0 < n <= 16384 and n+column <= 16384, 'data_columns')
                if node.get(table+'visibility', 'visible') != 'visible':
                    hidden.update(range(column+1, column+n+1))
                column += n
                discard(node)
            if node.tag != table+'table-row':
                continue
            count = int(node.get(table+'number-rows-repeated', 1))
            check(0 < count <= 1048576 and row + count <= 1048576, 'data_record_limit')
            if not visible or node.get(table+'visibility', 'visible') != 'visible':
                row += count
                stats['hidden'] += count
                discard(node)
                continue
            pos, record = 0, {}
            for cell in node:
                if cell.tag not in (table+'table-cell', table+'covered-table-cell'):
                    continue
                n = int(cell.get(table+'number-columns-repeated', 1))
                check(0 < n <= 16384 and pos+n <= 16384, 'data_columns')
                kind = cell.get(office+'value-type', '')
                value = None
                if kind in ('float', 'currency', 'percentage'):
                    raw = cell.get(office+'value')
                    if raw:
                        value = as_number(raw)
                elif kind in ('date', 'time', 'boolean'):
                    value = cell.get(office+kind+'-value')
                else:
                    raw = cell.get(office+'string-value') or '\n'.join(
                        ''.join(p.itertext()) for p in cell if p.tag == text+'p')
                    if raw:
                        value = Text(raw)
                if cell.get(table+'formula') is not None:
                    stats['formula' if value is not None else 'missing'] += n*count
                if value is not None or cell.get(table+'formula') is not None:
                    check((len(value or '')+8)*n <= 8*MIB, 'data_record_limit')
                    for i in range(pos+1, pos+n+1):
                        if i in hidden:
                            stats['hidden'] += count
                        else:
                            record[i] = value
                pos += n
            discard(node)
            if record:
                for i in range(row+1, row+count+1):
                    yield i, record
            row += count

    with archive(file['path']) as book, book.open('content.xml') as stream:
        iterator = events(stream)
        for action, node in iterator:
            if action == 'start' and node.tag == table+'table':
                stats = Counter()
                stream_rows = rows(iterator, node, stats, node.get(table+'display', 'true') != 'false')
                sheet(writer, file['name']+' · '+node.get(table+'name', ''), stream_rows,
                      ['Visible cells only.'], stats)
