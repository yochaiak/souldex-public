"""Extract searchable passages with original section positions, in order."""
import codecs
from html.parser import HTMLParser
import re

from data_readers import MIB, check
from data_formats import archive, discard, events, parts, small_xml


def chunks(location, content):
    for i in range(0, len(content), 4096):
        text = content[i:i+4096]
        if text.strip():
            yield [location if not i else location+f' · +{i}', text]


def plain(source):
    # UTF-16 only with BOM. Never silently replace undecodable characters.
    start = source.peek(4)[:4]
    enc = 'utf-16' if start.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)) else 'utf-8-sig'
    import io
    with io.TextIOWrapper(source, encoding=enc, errors='strict') as text:
        line, offset = 1, 0
        while block := text.readline(4096):
            check('\x00' not in block, 'data_encoding')
            if block.strip():
                yield [f'line {line}' + (f' · +{offset}' if offset else ''), block.rstrip('\n')]
            if block.endswith('\n'):
                line += 1
                offset = 0
            else:
                offset += len(block)


class VisibleHTML(HTMLParser):
    ignored = {'style', 'script', 'noscript', 'template', 'iframe', 'object', 'svg', 'head'}
    void = {'br', 'img', 'hr', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr'}

    def __init__(self):
        super().__init__()
        self.text, self.hidden = [], []

    def handle_starttag(self, tag, attrs):
        flags = dict(attrs)
        if tag in self.void:
            return
        if self.hidden or tag in self.ignored or 'hidden' in flags or flags.get('aria-hidden') == 'true' or re.search(
                r'display\s*:\s*none|visibility\s*:\s*hidden', flags.get('style') or '', re.I):
            self.hidden.append(tag)
            check(len(self.hidden) <= 256, 'data_record_limit')

    def handle_endtag(self, tag):
        if tag in self.hidden:
            del self.hidden[len(self.hidden)-1-self.hidden[::-1].index(tag):]

    def handle_data(self, data):
        if not self.hidden and data.strip():
            self.text.extend(chunks(f'line {self.getpos()[0]}', data))


def html(source):
    parser = VisibleHTML()
    decoder = codecs.getincrementaldecoder('utf-8-sig')()
    while block := source.read(64*1024):
        parser.feed(decoder.decode(block))
        check(len(parser.rawdata) <= MIB, 'data_record_limit')
        yield from parser.text
        parser.text.clear()
    parser.feed(decoder.decode(b'', final=True))
    parser.close()
    yield from parser.text


def mail(source):
    """Read one MIME body. Never open attachments, references or nested messages."""
    from email import policy
    from email.parser import BytesParser
    import io
    raw = source.read(16*MIB+1)
    check(len(raw) <= 16*MIB, 'data_record_limit')
    msg = BytesParser(policy=policy.default).parsebytes(raw)
    for key in ('From', 'To', 'Date', 'Subject'):
        for field in msg.get_all(key, []):
            yield from chunks('header '+key, str(field))

    def select_body(part, depth=0):
        check(depth < 32, 'data_record_limit')
        if part.is_attachment() or part.get_filename():
            return None
        kind = part.get_content_type()
        if kind in ('text/plain', 'text/html'):
            return part
        # A nested message/rfc822 is an attachment or forwarding envelope,
        # even if the sender did not specify Content-Disposition.
        if part.get_content_maintype() != 'multipart':
            return None
        children = list(part.iter_parts())
        if kind == 'multipart/related':
            # Only the designated root is the body's representation.
            # A related text resource is not an alternative MIME body.
            start = part.get_param('start')
            if start is not None:
                check(isinstance(start, str) and bool(start))
                matches = [item for item in children if any(str(value)==start for value in item.get_all('Content-ID', []))]
                check(len(matches)==1 and len(matches[0].get_all('Content-ID', []))==1)
                return select_body(matches[0], depth+1)
            return select_body(children[0], depth+1) if children else None
        if kind == 'multipart/alternative':
            # Preference applies only between representations of this
            # same body. It must not select later parts of multipart/mixed.
            html_body = None
            for child in children:
                candidate = select_body(child, depth+1)
                if candidate is None:
                    continue
                if candidate.get_content_type() == 'text/plain':
                    return candidate
                if html_body is None:
                    html_body = candidate
            return html_body
        for child in children:
            candidate = select_body(child, depth+1)
            if candidate is not None:
                return candidate
        return None

    body = select_body(msg)
    check(body is not None, 'data_empty')
    try:
        text = body.get_content(errors='strict')
    except (UnicodeError, LookupError, ValueError):
        raise ValueError('data_encoding') from None
    check(isinstance(text, str) and '\0' not in text, 'data_encoding')
    with io.BufferedReader(io.BytesIO(text.encode('utf-8'))) as stream:
        for location, content in (html if body.get_content_type() == 'text/html' else plain)(stream):
            yield ['body '+location, content]


def word_styles(package, ns):
    """Evaluate Word's inherited vanish toggle on paragraph and run styles."""
    attr = ns + 'val'

    def value(node, name):
        prop = node.find(ns+name) if node is not None else None
        return prop.get(attr) if prop is not None else None

    def hidden(node, default):
        prop = node.find(ns+'vanish') if node is not None else None
        return prop.get(attr, 'true').lower() not in ('false', '0', 'off') if prop is not None else default

    parents, defaults, flags = {}, {}, {}
    base = False
    if 'word/styles.xml' in package.namelist():
        styles = small_xml(package, 'word/styles.xml')
        base = hidden(styles.find(ns+'docDefaults/'+ns+'rPrDefault/'+ns+'rPr'), False)
        for style in styles.findall(ns+'style'):
            kind, key = style.get(ns+'type'), style.get(ns+'styleId')
            if kind not in ('paragraph', 'character') or not key:
                continue
            check(key not in parents)
            parents[key] = (value(style, 'basedOn'), hidden(style.find(ns+'rPr'), False))
            if style.get(ns+'default') in ('1', 'true', 'on'):
                defaults[kind] = key

    def toggle(key):
        if key not in flags:
            pos, flip, seen = key, False, set()
            while pos in parents:
                check(pos not in seen and len(seen) < 64)
                seen.add(pos)
                pos, change = parents[pos]
                flip ^= change
            flags[key] = flip
        return flags[key]

    def run(paragraph, item):
        p = paragraph.find(ns+'pPr')
        state = base ^ toggle(value(p, 'pStyle') or defaults.get('paragraph'))
        if p is not None:
            state = hidden(p.find(ns+'rPr'), state)
        props = item.find(ns+'rPr')
        return hidden(props, state ^ toggle(value(props, 'rStyle') or defaults.get('character')))

    return run


def docx(path):
    with archive(path) as package, package.open('word/document.xml') as stream:
        iterator = events(stream)
        _, root = next(iterator)
        check(root.tag.endswith('}document'))
        ns = root.tag[:-len('document')]
        hidden = word_styles(package, ns)
        skip = {ns+x for x in ('del', 'moveFrom', 'drawing', 'pict', 'txbxContent', 'instrText')}
        index = 0
        for action, node in iterator:
            if action != 'end' or node.tag != ns+'p':
                continue
            index += 1
            content = []
            for item in node.iter(ns+'r'):
                if any(parent.tag in skip for parent in item.iterancestors()) or hidden(node, item):
                    continue
                for child in item:
                    if child.tag == ns+'t':
                        content.append(child.text or '')
                    elif child.tag in (ns+'tab', ns+'br', ns+'cr'):
                        content.append(' ')
            yield from chunks(f'paragraph {index}', ''.join(content))
            discard(node)


def pptx(path):
    with archive(path) as package:
        for index, (_, target) in enumerate(parts(package, False), 1):
            slide = small_xml(package, target)
            if slide.get('show') in ('0', 'false', 'off'):
                continue
            root = slide.find('{*}cSld/{*}spTree')
            check(root is not None)
            text = []
            for node in root.iterfind('.//{*}txBody/{*}p'):
                if any((meta := parent.find('./{*}*/{*}cNvPr')) is not None and
                       meta.get('hidden') in ('true', '1', 'on') for parent in node.iterancestors()
                       if parent.tag.endswith(('}sp', '}graphicFrame', '}grpSp', '}cxnSp', '}pic'))):
                    continue
                # DrawingML soft breaks are text positions within a
                # paragraph. Joining only the text runs merges words and
                # can change the meaning of the exact quoted excerpt.
                fragments = []
                for child in node:
                    if child.tag.endswith('}br'):
                        fragments.append('\n')
                    elif child.tag.endswith(('}r', '}fld')):
                        fragments.append(child.findtext('{*}t', ''))
                text.append(''.join(fragments))
            yield from chunks(f'slide {index}', '\n'.join(text).strip())


def passages(path, kind):
    if kind == 'docx':
        source = docx(path)
    elif kind == 'pptx':
        source = pptx(path)
    else:
        source = binary(path, kind)
    count = 0
    for item in source:
        count += 1
        yield item
    check(count, 'data_empty')


def table_lines(text, layout):
    """Insert column separators only where adjacent rows agree on geometry.

    Keep the original logical reading order and all original tokens. If the
    two decoders disagree, including bidi ordering, do not infer a table.
    """
    gap = re.compile(r'(?<=\S) {6,}(?=\S)')
    lines = layout.splitlines()
    columns = [[m.end() for m in gap.finditer(line)] for line in lines]
    candidates = {}
    for i, positions in enumerate(columns):
        if not positions or not any(
                len(positions) == len(columns[j]) and all(abs(a-b)<=2 for a,b in zip(positions,columns[j]))
                for j in (i-1,i+1) if 0 <= j < len(lines)):
            continue
        key = ' '.join(lines[i].split())
        candidates.setdefault(key,set()).add(gap.sub(' | ', lines[i].strip()))
    matches = {k:next(iter(v)) for k,v in candidates.items() if len(v) == 1}
    if not matches:
        return text
    return '\n'.join(matches.get(' '.join(line.split()),line) for line in text.split('\n'))


def pdf_pages(stream):
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError
    try:
        pdf = PdfReader(stream)
        check(not pdf.is_encrypted, 'data_locked')
        for index, page in enumerate(pdf.pages, 1):
            text = page.extract_text() or ''
            check(len(text) <= 4*MIB, 'data_record_limit')
            if 0 < len(text) <= 8192 and len(pdf.pages) <= 32:
                try:
                    layout = page.extract_text(extraction_mode='layout', layout_mode_space_vertically=False)
                    text = table_lines(text, layout)
                except (PyPdfError, TypeError, KeyError, ValueError, IndexError, ArithmeticError):
                    pass  # Optional layout inference cannot replace source text.
            yield from chunks(f'page {index}', text)
    except PyPdfError:
        raise ValueError('data_invalid') from None


def binary(path, kind):
    with open(path, 'rb') as stream:
        if kind == 'pdf':
            yield from pdf_pages(stream)
        elif kind in ('html', 'htm'):
            yield from html(stream)
        elif kind == 'eml':
            yield from mail(stream)
        else:
            yield from plain(stream)
