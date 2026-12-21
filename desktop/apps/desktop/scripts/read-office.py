"""Isolated OOXML readers. Bytes on stdin, NUL-delimited UTF-8 sections on stdout."""
import io
import json
import re
from contextlib import contextmanager
import struct
import sys
import zipfile
import zlib
from xml.parsers import expat
from xml.etree.ElementTree import TreeBuilder

INVALID, LIMIT, LOCKED = 20, 21, 22
MIB = 1024 * 1024
BASE = '{http://schemas.openxmlformats.org/'
FULL = '{http://purl.oclc.org/ooxml/'
W = BASE + 'wordprocessingml/2006/main}'
STRICT = FULL + 'wordprocessingml/main}'
CONTENT = BASE + 'package/2006/content-types}'
RELS = BASE + 'package/2006/relationships}'


def require(ok, failure=INVALID):
    if not ok:
        sys.exit(failure)


def xml(raw):
    # Install handlers on the parser itself. Byte pattern filters are not
    # sufficient for e.g. UTF-16 documents. No external parser or resolver.
    parser = expat.ParserCreate(namespace_separator='}')
    tree = TreeBuilder()
    depth = nodes = expanded = 0

    def reject(*unused):
        sys.exit(INVALID)

    def qualified(name):
        return '{' + name if '}' in name else name

    def namespace(prefix, uri):
        require(len(prefix or '') <= 256 and len(uri or '') <= 2048, LIMIT)

    def start(tag, attrs):
        nonlocal depth, nodes, expanded
        depth += 1
        nodes += 1
        require(depth <= 96 and nodes <= 180000 and len(attrs) <= 128, LIMIT)
        # Compact namespace prefixes can expand into large, repeated names.
        expanded += len(tag) + sum(map(len, attrs))
        require(expanded <= 24 * MIB, LIMIT)
        tag = qualified(tag)
        require(tag not in (W + 'altChunk', STRICT + 'altChunk'))
        tree.start(tag, {qualified(k): v for k, v in attrs.items()})

    def end(tag):
        nonlocal depth
        depth -= 1
        tree.end(qualified(tag))

    parser.StartDoctypeDeclHandler = reject
    parser.EntityDeclHandler = reject
    parser.ExternalEntityRefHandler = reject
    parser.StartNamespaceDeclHandler = namespace
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = tree.data
    parser.Parse(raw, True)
    return tree.close()


@contextmanager
def archive(raw, family):
    # Reject oversized central directories before zipfile constructs a
    # ZipInfo per member. Never extract members to the filesystem.
    require(raw.startswith(b'PK\x03\x04'))
    end = raw.rfind(b'PK\x05\x06', max(0, len(raw) - 65557))
    require(end >= 0)
    disk, start, count, total, size, offset, tail = struct.unpack_from('<4H2IH', raw, end + 4)
    require(total <= 2048 and size <= MIB, LIMIT)
    require(disk == start == 0 and count == total and offset + size == end and end + 22 + tail == len(raw))
    # Never let ZIP64 metadata override the small archive limits, or a
    # forged member count cause ZipFile to build an oversized object list.
    require(raw[end-20:end-16] != b'PK\x06\x07')
    cursor = offset
    for _ in range(total):
        require(raw[cursor:cursor+4] == b'PK\x01\x02')
        cursor += 46 + sum(struct.unpack_from('<3H', raw, cursor + 28))
    require(cursor == end)
    with zipfile.ZipFile(io.BytesIO(raw)) as package:
        items = package.infolist()
        require(len(items) == total)
        names = set()
        expanded = 0
        previous_end = 0
        for item in sorted(items, key=lambda i: i.header_offset):
            name = item.filename
            low = name.casefold()
            require(low not in names and item.orig_filename == name and '\\' not in name)
            require(not any(part in ('', '.', '..') for part in name.rstrip('/').split('/')))
            require(not low.startswith(('word/embeddings/', 'xl/embeddings/')))
            require(not any(segment.startswith(('activex', 'vba', 'externallinks', 'macrosheets'))
                            for segment in low.split('/')))
            if low.startswith('ppt/embeddings/'):
                # The read path leaves a chart's data workbook opaque. The
                # exact editor separately validates eligible internal books.
                require(family == 'pptx' and (low.endswith('.xlsx') or low == 'ppt/embeddings/'))
            require(not low.endswith('.bin') or low.startswith(('word/printersettings/', 'xl/printersettings/', 'ppt/printersettings/')))
            require(not (item.flag_bits & 1), LOCKED)
            require(item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
            require(item.external_attr >> 28 != 10)
            expanded += item.file_size
            require(expanded <= 32 * MIB, LIMIT)
            # The central directory and the local record must identify the
            # same non-overlapping data. A streaming ZIP may store sizes and
            # CRC in a descriptor, in which case verify them after inflation.
            at = item.header_offset
            require(previous_end <= at and raw[at:at+4] == b'PK\x03\x04')
            flags, method, crc, packed, length, n, extra = struct.unpack_from('<2H4x3I2H', raw, at+6)
            require(flags == item.flag_bits and method == item.compress_type)
            require(not flags & ~0x80e)
            require(raw[at+30:at+30+n] == name.encode('utf8' if flags & 0x800 else 'cp437'))
            if not flags & 8:
                require((crc, packed, length) == (item.CRC, item.compress_size, item.file_size))
            previous_end = at + 30 + n + extra + item.compress_size
            require(previous_end <= offset)
            names.add(low)
        yield package


def raw_member(package, name):
    item = package.getinfo(name)
    require(item.file_size <= 8 * MIB, LIMIT)
    # ZipExtFile truncates to the untrusted declared size before its CRC
    # comparison. Check EOF ourselves, using an explicit inflation ceiling
    # and no unbounded flush, even when the directory understates the size.
    with package.fp.getbuffer() as raw:
        start = item.header_offset + 30 + sum(struct.unpack_from('<2H', raw, item.header_offset + 26))
        with raw[start:start+item.compress_size] as packed:
            if item.compress_type == zipfile.ZIP_DEFLATED:
                decoder = zlib.decompressobj(-15)
                data = decoder.decompress(packed, item.file_size + 1)
                require(decoder.eof and not decoder.unused_data and not decoder.unconsumed_tail)
            else:
                require(item.file_size == item.compress_size)
                data = bytes(packed)
    require(len(data) == item.file_size and zlib.crc32(data) == item.CRC)
    return data


def member(package, name):
    return xml(raw_member(package, name))


PRESENTATION = BASE + 'presentationml/2006/main}'
DRAWING = BASE + 'drawingml/2006/main}'
SHEET = BASE + 'spreadsheetml/2006/main}'
RID = BASE + 'officeDocument/2006/relationships}id'
RC = FULL + 'officeDocument/relationships}id'
ON = ('1', 'true', 'on')


def relationships(package, path):
    element = member(package, path)
    require(element.tag == RELS + 'Relationships')
    data = {}
    for rel in element:
        key = rel.get('Id')
        kind = rel.get('Type', '').rsplit('/', 1)[-1]
        require(rel.tag == RELS + 'Relationship' and key and key not in data)
        require(kind not in ('vbaProject', 'oleObject', 'externalLink', 'aFChunk', 'control'))
        if rel.get('TargetMode', 'Internal') != 'Internal':
            # Only visible words are eligible. Never follow, fetch or copy URLs.
            require(kind == 'hyperlink' and rel.get('TargetMode') == 'External')
            data[key] = ('hyperlink', '')
        else:
            data[key] = (kind, rel.get('Target', ''))
    return data


def ordered_parts(package, workbook):
    folder, stem, element, part, ns = (
        ('xl', 'workbook', 'sheet', 'worksheet', SHEET) if workbook else
        ('ppt', 'presentation', 'sldId', 'slide', PRESENTATION))
    main = folder + '/' + stem + '.xml'
    types = member(package, '[Content_Types].xml')
    kind = 'spreadsheetml.sheet' if workbook else 'presentationml.presentation'
    mime = 'application/vnd.openxmlformats-officedocument.' + kind + '.main+xml'
    require(types.tag == CONTENT + 'Types')
    declared = []
    for node in types:
        ctype = node.get('ContentType', '')
        require(not any(x in ctype.lower() for x in ('macroenabled', 'vbaproject', 'activex', 'oleobject')))
        if node.get('PartName') == '/' + main and node.tag == CONTENT + 'Override':
            declared.append(ctype)
    require(declared == [mime])
    rels = {}
    for name in package.namelist():
        if name.lower().endswith('.rels'):
            links = relationships(package, name)
            if name in ('_rels/.rels', folder + '/_rels/' + stem + '.xml.rels'):
                rels[name] = links
    targets = [v for k, v in rels['_rels/.rels'].values() if k == 'officeDocument']
    require(len(targets) == 1 and targets[0] in (main, '/' + main))
    refs = rels[folder + '/_rels/' + stem + '.xml.rels']
    root = member(package, main)
    if root.tag.startswith(FULL):
        ns = FULL + ('spreadsheetml' if workbook else 'presentationml') + '/main}'
    require(root.tag == ns + stem)
    listing = root.find(ns + ('sheets' if workbook else 'sldIdLst'))
    require(listing is not None)
    require(len(listing) <= (128 if workbook else 512), LIMIT)
    seen = set()
    for item in listing:
        if item.tag != ns + element:
            continue
        kind, target = refs[item.get(RID) or item.get(RC)]
        path = target[1:] if target.startswith('/') else folder + '/' + target
        require(kind == part and path not in seen)
        require(re.fullmatch(folder + '/' + part + r's/[^/\\]+\.xml', path))
        seen.add(path)
        if workbook and item.get('state', 'visible') != 'visible':
            yield '', None, ns, path
            continue
        child = member(package, path)
        require(child.tag == ns + (part if workbook else 'sld'))
        yield item.get('name', ''), child, ns, path


class Sections:
    """Check output size before collecting duplicate shared strings or large shapes."""
    def __init__(self):
        self.data = bytearray()

    def write(self, text):
        chunk = text.encode('utf8')
        require(len(self.data) + len(chunk) <= MIB, LIMIT)
        self.data.extend(chunk)


def visible_shapes(slide, p):
    if slide.get('show', '1') not in ON:
        return
    root = slide.find(p+'cSld/'+p+'spTree')
    require(root is not None)

    def shape(node):
        if node.tag not in (p+'sp', p+'graphicFrame', p+'grpSp', p+'cxnSp'):
            return
        for meta in node:
            if meta.tag.startswith(p+'nv'):
                prop = meta.find(p+'cNvPr')
                if prop is not None and prop.get('hidden') in ON:
                    return
        if node.tag == p+'grpSp':
            for child in node:
                yield from shape(child)
            return
        yield node
    for child in root:
        yield from shape(child)


def visible_paragraphs(slide, p):
    a = DRAWING if p == PRESENTATION else FULL + 'drawingml/main}'
    for node in visible_shapes(slide, p):
        for paragraph in node.iter(a+'p'):
            yield [t for t in paragraph.iter() if t.tag in (a+'t', a+'br')]


# Saved chart caches are evidence of the data recorded in a visible chart's
# own part. They can differ from the associated workbook and include points
# the application does not currently plot. Never follow a workbook or formula.
CHART_CACHE_POINTS = 100
CHART_TYPES = ('barChart', 'lineChart', 'areaChart', 'pieChart', 'doughnutChart', 'radarChart')


def chart_text(value):
    if isinstance(value, str) and len(value) <= 300:
        return json.dumps(value, ensure_ascii=False)


def chart_points(parent, c, kind):
    if parent is None or len(parent) != 1:
        return None
    source = parent[0]
    if source.tag == c + kind + 'Ref':
        caches = source.findall(c + kind + 'Cache')
        if len(caches) != 1:
            return None
        source = caches[0]
    elif source.tag != c + kind + 'Lit':
        return None
    counts = source.findall(c+'ptCount')
    if len(counts) != 1 or not re.fullmatch(r'[1-9][0-9]{0,2}', counts[0].get('val', '')):
        return None
    count = int(counts[0].get('val'))
    if count > CHART_CACHE_POINTS:
        return None
    points = {}
    for point in source.findall(c+'pt'):
        index = point.get('idx', '')
        values = point.findall(c+'v')
        if not re.fullmatch(r'[0-9]{1,3}', index) or len(values) != 1 or len(values[0]):
            return None
        index = int(index)
        val = values[0].text or ''
        if index >= count or index in points:
            return None
        if kind == 'str':
            if chart_text(val) is None:
                return None
        elif val not in ('', '#N/A') and (len(val) > 80 or not re.fullmatch(
                r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]{1,4})?', val)):
            return None
        points[index] = val
    return [points.get(index) for index in range(count)]


def chart_series_name(series, c):
    names = series.findall(c+'tx')
    if len(names) != 1:
        return None
    tx = names[0]
    if len(tx) == 1 and tx[0].tag == c+'v':
        return chart_text(tx[0].text or '')
    points = chart_points(tx, c, 'str')
    if points and len(points) == 1:
        return chart_text(points[0])


def chart_series(series, c):
    categories, numbers = series.findall(c+'cat'), series.findall(c+'val')
    if len(categories) != 1 or len(numbers) != 1:
        return None
    cats = chart_points(categories[0], c, 'str')
    values = chart_points(numbers[0], c, 'num')
    # Empty/absent category points are ambiguous. Missing numeric points may
    # be retained as explicit unavailable values at their original positions.
    if cats is None or values is None or len(cats) != len(values) or any(v is None for v in cats):
        return None
    rows = []
    for i, (label, value) in enumerate(zip(cats, values), 1):
        number = value if value not in (None, '', '#N/A') else 'unavailable'
        rows.append(f'  Point {i}, category {chart_text(label)}: {number}')
    return rows


def saved_chart(package, path, c, a):
    root = member(package, path)
    if root.tag != c+'chartSpace':
        return None
    charts = root.findall(c+'chart')
    if len(charts) != 1:
        return None
    chart = charts[0]
    plots = chart.findall(c+'plotArea')
    if len(plots) != 1:
        return None
    plot = plots[0]
    groups = [node for node in plot if node.tag.startswith(c) and node.tag.endswith('Chart')]
    if not groups or len(groups) > 4 or any(node.tag[len(c):] not in CHART_TYPES for node in groups):
        return None
    series = [(group.tag[len(c):], row) for group in groups for row in group.findall(c+'ser')]
    if not series or len(series) > 8:
        return None
    rows = []
    title = chart.find(c+'title/'+c+'tx')
    rich = title.find(c+'rich') if title is not None else None
    if rich is not None:
        text = chart_text('\n'.join(''.join(n.text or '' for n in p.iter(a+'t'))
                                    for p in rich.findall(a+'p')))
        if text is not None:
            rows.append('  Title: '+text)
    elif title is not None:
        points = chart_points(title, c, 'str')
        text = chart_text(points[0]) if points and len(points) == 1 else None
        if text is not None:
            rows.append('  Title: '+text)
    for index, (kind, row) in enumerate(series, 1):
        name = chart_series_name(row, c)
        rows.append(f' Series {index} ({kind[:-5]} chart)'+(': '+name if name else ''))
        points = chart_series(row, c)
        rows.extend(points if points is not None else ['  Cached category/value data unavailable'])
    return rows


def slide_charts(package, slide, p, slide_path, out):
    a = DRAWING if p == PRESENTATION else FULL+'drawingml/main}'
    c = BASE+'drawingml/2006/chart}' if p == PRESENTATION else FULL+'drawingml/chart}'
    chart_steps = a+'graphic/'+a+'graphicData/'+c+'chart'
    refs = [node.find(chart_steps) for node in visible_shapes(slide, p) if node.tag == p+'graphicFrame']
    refs = [ref for ref in refs if ref is not None]
    if not refs:
        return
    # XML 1.0 cannot contain this control byte. The native reader removes it
    # and records the visible shape-text boundary for future literal edits.
    out.write('\x01')
    rel_path = 'ppt/slides/_rels/'+slide_path.rsplit('/', 1)[-1]+'.rels'
    names = set(package.namelist())
    links = relationships(package, rel_path) if rel_path in names else {}
    for index, ref in enumerate(refs[:8], 1):
        out.write(f'Saved chart {index} (cached data, linked workbook and plotted visibility unverified)\n')
        kind, target = links.get(ref.get(RID) or ref.get(RC), ('', ''))
        if kind == 'chart' and re.fullmatch(r'(?:\.\./|/ppt/)charts/[A-Za-z0-9_.-]+\.xml', target):
            path = 'ppt/charts/'+target.rsplit('/', 1)[-1]
            rows = saved_chart(package, path, c, a) if path in names else None
            if rows:
                out.write('\n'.join(rows)+'\n')
                continue
        out.write('  Cached chart data unavailable\n')
    if len(refs) > 8:
        out.write('Additional charts omitted by the local extraction limit\n')


def slides(package, out, include_charts=False):
    for i, (_, slide, p, path) in enumerate(ordered_parts(package, False)):
        if i:
            out.write('\0')
        for nodes in visible_paragraphs(slide, p):
            text = ''.join('\n' if t.tag.endswith('}br') else t.text or '' for t in nodes)
            if text.strip():
                out.write(text + '\n')
        if include_charts:
            slide_charts(package, slide, p, path, out)


XSTRING_ESCAPE = re.compile(r'_x005[fF]_(x[0-9a-fA-F]{4}_)|_x([0-9a-fA-F]{4})_')


def spreadsheet_text(value):
    if '_x' not in value:
        return value
    # ST_Xstring escapes the leading underscore of a literal token as
    # _x005F_. Consume that complete representation before ordinary
    # escapes, and never decode the resulting literal a second time.
    value = XSTRING_ESCAPE.sub(lambda m: '_'+m[1] if m[1] else chr(int(m[2], 16)), value)
    if any(0xD800 <= ord(c) <= 0xDFFF for c in value):
        try:
            value = value.encode('utf-16-le', 'surrogatepass').decode('utf-16-le')
        except UnicodeError:
            require(False)
    # NUL is the output's section separator. Refuse invalid control data
    # instead of allowing an encoded cell to forge another worksheet.
    require(not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffe\uffff]', value))
    return value


def cell_text(item, x):
    # Exclude phonetic annotations, comments and hyperlink targets.
    return ''.join(spreadsheet_text((n.text or '') if n.tag == x+'t' else (n.findtext(x+'t') or ''))
                   for n in item if n.tag in (x+'t', x+'r'))


def number_styles(package, x):
    if 'xl/styles.xml' not in package.namelist():
        return []
    root = member(package, 'xl/styles.xml')
    require(root.tag == x+'styleSheet')
    codes = {n.get('numFmtId'): n.get('formatCode', '') for n in root.find(x+'numFmts') or ()}
    require(all(len(code) <= 1024 for code in codes.values()), LIMIT)
    styles = []
    for node in root.find(x+'cellXfs') or ():
        key = node.get('numFmtId', '0')
        code = codes.get(key, '')
        if code.strip() == ';;;':
            styles.append('hidden')
        elif key in ('9', '10') or re.fullmatch(r'[#0,.]+%', code):
            styles.append('%')
        elif key in ('14', '15', '16', '17', '22') or re.fullmatch(r'(?i)(?:[ymd/ .-]+)(?:[ hms:]+)?', code) and 'd' in code.lower():
            styles.append('date')
        else:
            styles.append('')
    return styles


def display_number(raw, style, epoch1904):
    if not raw or not style:
        return raw
    from decimal import Decimal
    from datetime import datetime, timedelta
    require(len(raw) <= 64)
    n = Decimal(raw)
    require(n.is_finite() and abs(n.adjusted()) <= 308)
    if style == '%':
        value = format(n*100, 'f')
        return (value.rstrip('0').rstrip('.') if '.' in value else value) + '%'
    if 0 <= n < 2957000 and (epoch1904 or int(n) != 60):
        epoch = datetime(1904, 1, 1) if epoch1904 else datetime(1899, 12, 30 if n >= 61 else 31)
        date = epoch + timedelta(days=float(n))
        return date.isoformat(' ', timespec='seconds') if n % 1 else date.date().isoformat()
    return raw


def column(number):
    result = ''
    while number:
        number, digit = divmod(number - 1, 26)
        result = chr(65+digit) + result
    return result


def sheets(package, out):
    shared = styles = None
    cells = 0
    for i, (name, sheet, x, _) in enumerate(ordered_parts(package, True)):
        if i:
            out.write('\0')
        if sheet is None:
            continue
        if shared is None:
            shared = []
            if 'xl/sharedStrings.xml' in package.namelist():
                root = member(package, 'xl/sharedStrings.xml')
                require(root.tag == x+'sst')
                shared = [cell_text(n, x) for n in root if n.tag == x+'si']
            styles = number_styles(package, x)
            props = member(package, 'xl/workbook.xml').find(x+'workbookPr')
            epoch1904 = props is not None and props.get('date1904') in ON
        require(0 < len(name) <= 128 and not re.search(r'[\t\r\n]', name))
        hidden = bytearray(16385)
        for col in sheet.findall(x+'cols/'+x+'col'):
            if col.get('hidden') in ON:
                lo, hi = int(col.get('min')), int(col.get('max'))
                require(1 <= lo <= hi < len(hidden))
                hidden[lo:hi+1] = b'1' * (hi-lo+1)
        row_id = 0
        named = False
        for row in sheet.find(x+'sheetData') or ():
            if row.tag != x+'row':
                continue
            next_id = int(row.get('r', row_id+1))
            require(row_id < next_id <= 1048576)
            row_id = next_id
            if row.get('hidden') in ON:
                continue
            col_id = 0
            first = True
            for cell in row:
                if cell.tag != x+'c':
                    continue
                cells += 1
                require(cells <= 80000, LIMIT)
                address = cell.get('r', column(col_id+1)+str(row_id))
                ref = re.fullmatch(r'([A-Z]{1,3})([1-9]\d{0,6})', address)
                require(ref and int(ref[2]) == row_id)
                number = 0
                for char in ref[1]:
                    number = 26*number + ord(char)-64
                require(col_id < number < len(hidden))
                col_id = number
                if hidden[number]:
                    continue
                style = ''
                if styles:
                    idx = int(cell.get('s', '0'))
                    require(0 <= idx < len(styles))
                    style = styles[idx]
                    if style == 'hidden':
                        continue
                formula = cell.find(x+'f') is not None
                # Formula text never crosses the reader boundary. The saved
                # result, if present, is identified with an asterisk.
                value = cell.findtext(x+'v') or ''
                kind = cell.get('t', 'n')
                if kind == 's' and value:
                    idx = int(value)
                    require(0 <= idx < len(shared))
                    value = shared[idx]
                elif kind == 'inlineStr' and not formula:
                    value = cell_text(cell.find(x+'is') or (), x)
                elif kind == 'b' and value:
                    require(value in ('0','1'))
                    value = 'TRUE' if value == '1' else 'FALSE'
                elif kind == 'str' and value:
                    value = spreadsheet_text(value)
                elif kind == 'n' and value:
                    value = display_number(value, style, epoch1904)
                if not value and not formula:
                    continue
                if not named:
                    out.write(name)
                    named = True
                # Preserve literal tabs/newlines within a cell reversibly,
                # keeping physical rows and columns unambiguous.
                value = value.replace('\\', '\\\\').replace('\r', '\\r').replace('\n', '\\n').replace('\t', '\\t')
                out.write(('\n' if first else '\t') + address + ('*' if formula else '') + ': ' + value)
                first = False


def office(raw):
    kind = sys.argv[1]
    require(kind in ('xlsx', 'pptx'))
    out = Sections()
    with archive(raw, kind) as package:
        if kind == 'xlsx':
            sheets(package, out)
        else:
            slides(package, out, include_charts=True)
    return out.data


def run(reader):
    try:
        data = sys.stdin.buffer.read(12 * MIB + 1)
        require(len(data) <= 12 * MIB, LIMIT)
        sys.stdout.buffer.write(reader(data))
    except (MemoryError, RecursionError):
        sys.exit(LIMIT)
    except Exception:
        sys.exit(INVALID)


if __name__ == '__main__' and len(sys.argv) == 2:
    run(office)
