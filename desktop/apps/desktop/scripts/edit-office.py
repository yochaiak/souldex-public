"""Exact in-memory edits. Appended to the bounded Office and Word readers."""
import base64
from copy import deepcopy
from decimal import Decimal
import json
import posixpath

# The native caller supplies the trusted, bundled office module directory.
sys.path.append(sys.argv[1])
from lxml import etree as ET

COPY = 23
SPACE = '{http://www.w3.org/XML/1998/namespace}space'
EXCEL_FUNCTIONS = frozenset("""
    ABS AND AVERAGE AVERAGEIF AVERAGEIFS CEILING CHOOSE CONCAT CONCATENATE COUNT COUNTA COUNTBLANK
    COUNTIF COUNTIFS DATE DAY DAYS EXACT FIND FLOOR HLOOKUP IF IFERROR IFNA INDEX INT ISBLANK
    ISERROR ISNUMBER LEFT LEN LOWER MATCH MAX MEDIAN MIN MOD MONTH NOT OR PRODUCT RANK RIGHT ROUND
    ROUNDDOWN ROUNDUP ROW ROWS SEARCH STDEV STDEV.P STDEV.S SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT
    TEXT TODAY TRIM UPPER VALUE VLOOKUP YEAR
""".split())


def validate_edit(edit, kind):
    batch = 'cells' if kind == 'xlsx' else 'replacements'
    if type(edit) is dict and set(edit) == {batch}:
        items = edit[batch]
        require(type(items) is list and 2 <= len(items) <= 16)
        for item in items:
            validate_fields(item, kind)
        return
    validate_fields(edit, kind)


def validate_fields(edit, kind):
    items = {
        'xlsx': ('sheet', {'address', 'value', 'numeric'}),
        'pptx': ('slide', {'find', 'value'}),
        'docx': ('paragraph', {'find', 'value'}),
    }
    scope, fields = items[kind]
    require(type(edit) is dict and set(edit) in (fields, fields | {scope}))
    if scope in edit:
        require(type(edit[scope]) is int and 1 <= edit[scope] <= (16384 if kind == 'docx' else 512))
    if kind == 'xlsx':
        require(type(edit['numeric']) is bool)
        require(re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', edit['address']))
    else:
        require(edit['find'] != edit['value'])
    for key in fields - {'numeric'}:
        value = edit[key]
        require(type(value) is str and value and len(value.encode('utf8')) <= 3200)
        require(not re.search(r'[\x00-\x1f\x7f-\x9f\ufffe\uffff]', value))


def safe_expression(value):
    # Copy only local arithmetic and known worksheet functions. In particular
    # do not carry DDE, add-in invocations or external workbook references.
    require(len(value) <= 8192, LIMIT)
    clean = re.sub(r'"(?:[^"]|"")*"', '', value)
    if any(c in clean for c in '[]|\\') or '://' in clean:
        return False
    return all(name.upper() in EXCEL_FUNCTIONS for name in
               re.findall(r'(?<![\w.])([\w.]+)\s*\(', clean))


def inspect_package(package, kind):
    # Validate every member, including hidden and otherwise untouched parts,
    # before permitting a new archive. Unsupported *valid* packages can use
    # the separate visible-text export. Invalid/unsafe packages must fail.
    supported = True
    sheet_names = set()
    embedded_books = set()
    chart_packages = {}
    chart_data = set()
    for name in package.namelist():
        raw = raw_member(package, name)
        low = name.casefold()
        if kind == 'pptx' and re.fullmatch(r'ppt/embeddings/[A-Za-z0-9_.-]+\.xlsx', name):
            require(len(embedded_books) < 8, LIMIT)
            # A chart's private workbook is only copied byte-for-byte. Fully
            # validate it with the ordinary bounded workbook reader and edit
            # policy first; no nested package, code or external link qualifies.
            with archive(raw, 'xlsx') as embedded:
                inspect_package(embedded, 'xlsx')
                sheets(embedded, Sections())
            embedded_books.add(name)
            continue
        if kind == 'pptx' and name == 'ppt/embeddings/':
            continue
        if low.startswith('_xmlsignatures/') or '/embeddings/' in low:
            supported = False
        if not low.endswith(('.xml', '.rels')):
            if not low.endswith(('/', '.bin', '.png', '.jpg', '.jpeg', '.gif', '.tiff', '.bmp', '.emf', '.wmf')):
                supported = False
            continue
        tree = xml(raw)
        if name == '[Content_Types].xml':
            require(tree.tag == CONTENT + 'Types')
            for node in tree:
                mime = node.get('ContentType', '').lower()
                require(not any(k in mime for k in ('macroenabled', 'vbaproject', 'activex', 'oleobject')))
                if any(k in mime for k in ('signature', 'connection', 'external', 'querytable', 'macrosheet')):
                    supported = False
        if low.endswith('.rels'):
            # The reader may extract labels from linked documents. An
            # editable copy must not re-emit any external relationship.
            links = relationships(package, name)
            for rel_id, (relation, target) in links.items():
                if kind == 'pptx' and relation == 'package' and re.fullmatch(
                        r'ppt/charts/_rels/[A-Za-z0-9_.-]+\.xml\.rels', name):
                    if re.fullmatch(r'(?:\.\./|/ppt/)embeddings/[A-Za-z0-9_.-]+\.xlsx', target):
                        chart_part = name.replace('/_rels/', '/')[:-5]
                        chart_packages[(chart_part, rel_id)] = 'ppt/embeddings/'+target.rsplit('/', 1)[-1]
                        continue
                if relation in ('hyperlink', 'attachedTemplate', 'package', 'connections',
                                'externalLinkPath', 'queryTable', 'digital-signature', 'customUI'):
                    supported = False
                    continue
                require(target and not target.startswith('//') and not re.search(r'[:\\\x00-\x1f]', target))
                base = posixpath.dirname(posixpath.dirname(name))
                path = posixpath.normpath(posixpath.join(base, target).lstrip('/'))
                require(not path.startswith('../') and path != '..')
                if path not in package.NameToInfo or '%' in target:
                    supported = False
        for node in tree.iter():
            tag = node.tag.rsplit('}', 1)[-1]
            if kind == 'xlsx' and name == 'xl/workbook.xml' and tag == 'sheet':
                # Chat resolves an exact visible tab title to a physical index.
                # Reject titles changed by intake's bidi sanitization, or a
                # duplicate title that could also refer to a different tab.
                title = node.get('name', '')
                require(not re.search(r'[\u202a-\u202e\u2066-\u2069]', title))
                require(title not in sheet_names)
                sheet_names.add(title)
            if tag in ('oleObject', 'control', 'ddeLink', 'externalBook', 'webQuery', 'macroSheet'):
                require(False)
            if node.get('action') or node.get('macro'):
                supported = False
            if kind == 'pptx' and tag == 'externalData' and re.fullmatch(
                    r'ppt/charts/[A-Za-z0-9_.-]+\.xml', name):
                chart_ns = BASE+'drawingml/2006/chart}' if tree.tag.startswith(BASE) else FULL+'drawingml/chart}'
                ref = node.get(RID) or node.get(RC)
                key = (name, ref)
                if (tree.tag == chart_ns+'chartSpace' and node.tag == chart_ns+'externalData'
                        and node in list(tree) and ref and key not in chart_data):
                    chart_data.add(key)
                    continue
            if tag == 'fldSimple' and name.startswith(('word/header', 'word/footer')):
                instr = node.get(W+'instr', node.get(STRICT+'instr', '')).strip().upper()
                if instr in ('PAGE', 'NUMPAGES'):
                    continue
            if tag in ('documentProtection', 'workbookProtection', 'sheetProtection', 'writeProtection',
                       'fileSharing', 'connections', 'dataBinding', 'fldSimple', 'instrText',
                       'fldChar', 'trackRevisions', 'externalData', 'customUI'):
                supported = False
            if kind == 'xlsx' and tag in ('f', 'definedName', 'formula', 'formula1', 'formula2',
                                           'calculatedColumnFormula', 'totalsRowFormula'):
                if not safe_expression(node.text or ''):
                    supported = False
    require(supported and chart_data == set(chart_packages) and
            embedded_books == set(chart_packages.values()), COPY)


def editable_xml(package, name, changes=None):
    # inspect_package has already applied the Expat limits and DTD ban.
    # Preserve prefix bindings, including prefixes in mc:Ignorable values.
    parser = ET.XMLParser(load_dtd=False, resolve_entities=False, no_network=True, collect_ids=False)
    raw = changes[name] if changes and name in changes else raw_member(package, name)
    return ET.fromstring(raw, parser)


def save_part(changes, name, root):
    data = ET.tostring(root, encoding='UTF-8', xml_declaration=True, standalone=True)
    require(len(data) <= 8 * MIB, LIMIT)
    changes[name] = data


def visible(package, kind):
    out = Sections()
    (sheets if kind == 'xlsx' else slides)(package, out)
    return out.data.decode('utf8').split('\0')


def cell_value(package, x, cell, edit, changes):
    # A cell's string pool may be shared with many others. Give just the
    # selected cell its own inline value. Never interpret text as a formula.
    require(cell.find(x+'f') is None, COPY)
    require(all(n.tag in (x+'v', x+'is') for n in cell) and len(cell) == 1, COPY)
    value = edit['value']
    require(not re.search(r'_x[0-9a-f]{4}_', value, re.I), COPY)
    if cell.get('t') == 's':
        name = 'xl/sharedStrings.xml'
        shared = editable_xml(package, name, changes)
        # These optional counts may cease to hold after detaching one cell.
        if 'count' in shared.attrib or 'uniqueCount' in shared.attrib:
            shared.attrib.pop('count', None)
            shared.attrib.pop('uniqueCount', None)
            save_part(changes, name, shared)
    cell.remove(cell[0])
    if not edit['numeric']:
        cell.set('t', 'inlineStr')
        text = ET.SubElement(ET.SubElement(cell, x+'is'), x+'t')
        text.set(SPACE, 'preserve')
        text.text = value
        return value
    require(re.fullmatch(r'[+-]?[0-9]+(?:\.[0-9]+)?%?', value))
    require(sum(c.isdigit() for c in value) <= 15, COPY)
    percent = value.endswith('%')
    number = Decimal(value.rstrip('%'))
    if percent:
        number /= 100
    masks = number_styles(package, x)
    idx = int(cell.get('s', '0'))
    style = masks[idx] if masks else ''
    if style == 'date' or (style == '%') != percent:
        # Never change the format of another cell that shares the style.
        name = 'xl/styles.xml'
        require(name in package.NameToInfo, COPY)
        styles = editable_xml(package, name, changes)
        formats = styles.find(x+'cellXfs')
        require(formats is not None and len(formats) < 64000, LIMIT)
        fmt = deepcopy(formats[idx])
        fmt.set('numFmtId', '10' if percent else '0')
        fmt.set('applyNumberFormat', '1')
        cell.set('s', str(len(formats)))
        formats.append(fmt)
        formats.set('count', str(len(formats)))
        save_part(changes, name, styles)
    raw = format(number, 'f')
    cell.set('t', 'n')
    ET.SubElement(cell, x+'v').text = raw
    return display_number(raw, '%' if percent else '', False)


def chart_cache(cache, ns, changes):
    # For a simple internal range we can update a plotted input immediately.
    # Derived values require Excel. Drop only that optional cache, never the
    # range reference, series, style or unrelated chart contents.
    ref = cache.getparent().findtext(ns+'f') or ''
    area = re.fullmatch(r"('(?:[^']|'')+'|[^'!]+)!\$?([A-Z]{1,3})\$?([0-9]+)"
                        r"(?::\$?([A-Z]{1,3})\$?([0-9]+))?", ref)
    if not area or cache.tag == ns+'multiLvlStrCache':
        cache.getparent().remove(cache)
        return True
    name, x1, y1, x2, y2 = area.groups()
    if name.startswith("'"):
        name = name[1:-1].replace("''", "'")
    def number(label):
        n = 0
        for char in label:
            n = 26*n + ord(char)-64
        return n
    x, y = number(x1), int(y1)
    width, height = number(x2 or x1)-x+1, int(y2 or y1)-y+1
    require(min(width, height) == 1 and max(width, height) <= 1048576, COPY)
    changed = False
    for point in cache.findall(ns+'pt'):
        i = int(point.get('idx'))
        require(0 <= i < max(width, height))
        key = (name.casefold(), column(x+i%width)+str(y+i//width))
        if key not in changes:
            continue
        value = changes[key]
        if value is None or cache.tag == ns+'numCache' and not value[1]:
            cache.getparent().remove(cache)
            return True
        point.find(ns+'v').text = value[0]
        changed = True
    return changed


def edit_book(package, edit, changes):
    before = visible(package, 'xlsx')
    expected = before.copy()
    formula = False
    chart_values = {}
    # Use exactly the visible addresses and 1-based sheet numbers that
    # reached the chat. Resolve the full batch before modifying any XML.
    edits = edit['cells'] if 'cells' in edit else [edit]
    targets = {}
    for item in edits:
        address = item['address']
        target = None
        for index, section in enumerate(before, 1):
            if item.get('sheet', index) != index:
                continue
            found = re.search(r'[\t\n]'+address+r'(\*?): ([^\t\n]*)', section)
            if found:
                require(target is None)
                target = index
                require(not found[1], COPY)
                require(found[2] != item['value'])
        require(target is not None)
        cells = targets.setdefault(target, {})
        require(address not in cells)
        cells[address] = item
    # Use the real worksheet title internally for chart references, even
    # when a hidden sheet's name and cells were omitted from intake.
    book = editable_xml(package, 'xl/workbook.xml')
    ns = book.tag[:-len('workbook')]
    titles = [node.get('name') for node in book.find(ns+'sheets') if node.tag == ns+'sheet']
    for index, (_, _, x, path) in enumerate(ordered_parts(package, True), 1):
        sheet = editable_xml(package, path)
        title = titles[index-1]
        require(isinstance(title, str) and title)
        changed = False
        requested = targets.get(index, {})
        applied = set()
        for cell in sheet.iter(x+'c'):
            address = cell.get('r')
            if cell.find(x+'f') is not None:
                formula = True
                chart_values[title.casefold(), address] = None
                # Cross-sheet dependents cannot safely keep old cached results.
                for old in cell.findall(x+'v'):
                    cell.remove(old)
                    changed = True
            if address in requested:
                require(address not in applied)
                item = requested[address]
                value = cell_value(package, x, cell, item, changes)
                stored = cell.findtext(x+'v') if item['numeric'] else value
                chart_values[title.casefold(), address] = (stored, item['numeric'])
                escaped = value.replace('\\', '\\\\')
                expected[index-1] = re.sub(r'([\t\n]'+address+r': )[^\t\n]*',
                                          lambda m: m[1]+escaped, expected[index-1])
                applied.add(address)
                changed = True
        require(applied == set(requested), COPY)
        expected[index-1] = re.sub(r'([\t\n][A-Z]+[0-9]+\*: )[^\t\n]*', r'\1', expected[index-1])
        if changed:
            save_part(changes, path, sheet)
    if formula:
        name = 'xl/workbook.xml'
        calc = book.find(x+'calcPr')
        if calc is None:
            calc = ET.Element(x+'calcPr')
            after = {'oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes',
                     'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst'}
            book.insert(next((i for i, n in enumerate(book) if n.tag in {x+s for s in after}), len(book)), calc)
        require(calc.get('calcMode', 'auto') == 'auto', COPY)
        calc.set('fullCalcOnLoad', '1')
        calc.set('forceFullCalc', '1')
        save_part(changes, name, book)
    ns = BASE+'drawingml/2006/chart}' if x == SHEET else FULL+'drawingml/chart}'
    caches = (ns+'strCache', ns+'numCache', ns+'multiLvlStrCache')
    for name in package.namelist():
        if not name.startswith('xl/charts/') or not name.endswith('.xml'):
            continue
        chart = editable_xml(package, name)
        changed = False
        for node in list(chart.iter(*caches)):
            changed |= chart_cache(node, ns, chart_values)
        if changed:
            save_part(changes, name, chart)
    return expected


class Replacement:
    """Match complete visible paragraphs, retaining all runs and their layout."""
    def __init__(self, edit):
        self.find = edit['find']
        self.value = edit['value']
        self.matches = 0
        self.growth = 0
        self.scope = edit.get('slide', edit.get('paragraph'))


def replacements(edit):
    return [Replacement(item) for item in edit.get('replacements', [edit])]


def unchanged_ends(find, value):
    # Words that stay keep their own formatting: from "Dana is" to "Noa is"
    # only the name changes, also when it is the only bold word.
    limit = min(len(find), len(value))
    head = 0
    while head < limit and find[head] == value[head]:
        head += 1
    while head and find[head-1].isalnum():
        head -= 1
    tail = 0
    while tail < limit - head and find[-1-tail] == value[-1-tail]:
        tail += 1
    while tail and find[-tail].isalnum():
        tail -= 1
    return (head, tail) if head + tail < len(find) else (0, 0)


def replacement_spans(raw, edits, index, record=False):
    spans = []
    for change in edits:
        if change.scope is not None and change.scope != index:
            continue
        start = raw.find(change.find)
        hits = 0
        while start != -1:
            require(len(spans) < 100000, LIMIT)
            end = start + len(change.find)
            spans.append((start, end, change.value))
            hits += 1
            start = raw.find(change.find, end)
        if record:
            change.matches += hits
            change.growth += hits * max(0, len(change.value.encode())-len(change.find.encode()))
    require(sum(change.matches for change in edits) <= 100000 and
            sum(change.growth for change in edits) <= MIB, LIMIT)
    spans.sort(key=lambda span: span[0])
    require(all(a[1] <= b[0] for a, b in zip(spans, spans[1:])))
    ends = {(change.find, change.value): unchanged_ends(change.find, change.value) for change in edits}
    return [(start+head, end-tail, value[head:len(value)-tail])
            for start, end, value in spans for head, tail in [ends[raw[start:end], value]]]


def expected_text(raw, edits, index):
    parts = []
    at = 0
    for start, end, value in replacement_spans(raw, edits, index):
        parts.extend((raw[at:start], value))
        at = end
    parts.append(raw[at:])
    return ''.join(parts)


def replace_text(nodes, edits, index):
    raw = ''.join(text for _, text in nodes)
    spans = replacement_spans(raw, edits, index, record=True)
    if not spans:
        return False
    # Each replacement inherits the initial run's formatting. Prefixes and
    # suffixes that stay keep their own runs, including the last one.
    offset = 0
    skip = 0
    at = 0
    for node, text in nodes:
        end = offset + len(text)
        left = max(offset, skip)
        parts = []
        while at < len(spans) and spans[at][0] < end:
            start, stop, value = spans[at]
            parts.extend((raw[left:start], value))
            skip = left = stop
            at += 1
        parts.append(raw[left:end])
        value = ''.join(parts)
        if text != value:
            require(node is not None and node.getparent().tag.endswith('}r'), COPY)
            node.text = value
            if node.tag in (W+'t', STRICT+'t') and value.strip() != value:
                node.set(SPACE, 'preserve')
        offset = end
    return True


def edit_deck(package, edit, changes):
    before = visible(package, 'pptx')
    edits = replacements(edit)
    for index, (_, _, p, path) in enumerate(ordered_parts(package, False), 1):
        if all(change.scope is not None and change.scope != index for change in edits):
            continue
        root = editable_xml(package, path)
        changed = False
        for paragraph in visible_paragraphs(root, p):
            nodes = [(None, '\n') if t.tag.endswith('}br') else (t, t.text or '') for t in paragraph]
            if replace_text(nodes, edits, index):
                changed = True
        if changed:
            save_part(changes, path, root)
    require(all(change.matches for change in edits))
    return [expected_text(text, edits, i) for i, text in enumerate(before, 1)]


def edit_word(package, edit, changes):
    path = 'word/document.xml'
    root = editable_xml(package, path)
    w = root.tag[:-len('document')]
    body = root.find(w+'body')
    styles = member(package, 'word/styles.xml') if 'word/styles.xml' in package.NameToInfo else None
    hidden = visibility(styles, w)
    special = {w+k: v for k, v in (('tab', '\t'), ('br', '\n'), ('cr', '\n'),
                                   ('noBreakHyphen', '\u2011'), ('softHyphen', '\u00ad'))}
    edits = replacements(edit)

    def words(node, suppressed=False):
        if node.tag in (w+'p', w+'r'):
            suppressed = hidden(node, suppressed)
        if node.tag == w+'t' and not suppressed:
            yield node, node.text or ''
        elif node.tag in special and not suppressed:
            yield None, special[node.tag]
        elif node.tag not in (w+'del', w+'moveFrom', w+'drawing', w+'pict', w+'pPr', w+'rPr'):
            for child in node:
                yield from words(child, suppressed)

    # Use the reader's exact section numbering. A table is one displayed
    # section, but a replacement cannot span cell or paragraph boundaries.
    def blocks(node):
        for child in node:
            if child.tag == w+'p':
                yield [list(words(child))]
            elif child.tag == w+'tbl':
                yield [paragraph for row in child if row.tag == w+'tr'
                       for cell in row if cell.tag == w+'tc'
                       for group in blocks(cell) for paragraph in group]
            elif child.tag in (w+'sdt', w+'sdtContent', w+'customXml', w+'ins'):
                yield from blocks(child)

    index = 0
    for group in blocks(body):
        if not any(text.strip() for nodes in group for _, text in nodes):
            continue
        index += 1
        for nodes in group:
            replace_text(nodes, edits, index)
    require(all(change.matches for change in edits))
    save_part(changes, path, root)
    return sections(body, w, styles)


def edited(raw, kind, edit):
    validate_edit(edit, kind)
    changes = {}
    before = document(raw) if kind == 'docx' else None
    stream = io.BytesIO()
    with archive(raw, kind) as package:
        inspect_package(package, kind)
        operation = {'xlsx': edit_book, 'pptx': edit_deck, 'docx': edit_word}[kind]
        expected = operation(package, edit, changes)
        require(changes)
        if kind == 'docx':
            sections_before = before.split(b'\0')
            edits = replacements(edit)
            require(expected == b'\0'.join(
                expected_text(text.decode('utf8'), edits, i).encode('utf8')
                for i, text in enumerate(sections_before, 1)))
        with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as out:
            for name in package.namelist():
                data = changes[name] if name in changes else raw_member(package, name)
                out.writestr(name, data)
                require(stream.tell() <= 16*MIB, LIMIT)
        result = stream.getvalue()
        require(len(result) <= 16*MIB, LIMIT)
        # Reopen the bytes that will be published. Preserve every untouched
        # member byte-for-byte and independently compare the visible result.
        with archive(result, kind) as check:
            require(package.namelist() == check.namelist())
            for name in check.namelist():
                original = changes[name] if name in changes else raw_member(package, name)
                require(raw_member(check, name) == original)
            if kind == 'docx':
                require(document(result) == expected and expected != before)
            else:
                require(visible(check, kind) == expected and expected != visible(package, kind))
    return result


def edit_main():
    try:
        require(len(sys.argv) == 3)
        header = sys.stdin.buffer.readline(32769)
        require(len(header) <= 32768 and header.endswith(b'\n'), LIMIT)
        payload = sys.stdin.buffer.read(16*MIB+1)
        require(len(payload) <= 16*MIB, LIMIT)
        raw = base64.b64decode(payload, validate=True)
        require(len(raw) <= 12*MIB, LIMIT)
        result = edited(raw, sys.argv[2], json.loads(header.decode('utf8')))
        sys.stdout.buffer.write(result)
    except (MemoryError, RecursionError):
        sys.exit(LIMIT)
    except Exception:
        sys.exit(INVALID)


if __name__ == '__main__':
    edit_main()
