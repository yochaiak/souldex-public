"""Collect a single bounded text-layer table. Never execute PDF actions, OCR or infer a value."""
from pathlib import Path
import math
import re

from data_readers import check, MIB

MARKER = re.compile(r'(?im)^[ \t]*(?:Table|טבלה)[ \t]+[1-9][0-9]{0,3}(?=[. :\t]|$)')


def validate(plan, live):
    # This plan has no SQL, filters, exports or user-selected paths.
    expected = dict(kind='search', table='*', join='', left='', right='', filters=[], group=[],
                    metrics=[], sort='', descending=False, limit=0, format='none', explain=False)
    terms = plan.get('terms')
    check(not live and type(plan['pdfTable']) is int and plan['pdfTable'] == 1 and
          isinstance(terms, str) and re.fullmatch(r'"[^"\r\n]{1,256}"', terms) and
          plan == dict(expected, terms=terms, pdfTable=1), 'data_plan')


def geometry(layer, index, width, height):
    """Filter hidden and rotated text. Keep one bounding box per printed word."""
    import pypdfium2.raw as raw
    from ctypes import c_uint, byref
    obj = raw.FPDFText_GetTextObject(layer, index)
    if not obj or raw.FPDFTextObj_GetTextRenderMode(obj) not in (0, 2):
        return
    color = [c_uint() for _ in range(4)]
    if not raw.FPDFText_GetFillColor(layer, index, *(byref(x) for x in color)):
        return
    if color[3].value != 255 or min(x.value for x in color[:3]) > 235:
        return
    left, bottom, right, top = layer.get_charbox(index)
    if (not 0 <= left < right <= width or not 0 <= bottom < top <= height or
            not abs(raw.FPDFText_GetCharAngle(layer, index)) < 0.01):
        return
    return left, bottom, right, top


def witnesses(layer, page, entry, indexed, number):
    from data_corpus import remove_discretionary_breaks
    from data_passages import EXCERPT
    # One complete indexed page. The native character positions must map
    # one-to-one to the bounded extraction, including discretionary breaks.
    size = layer.count_chars()
    if not 1 <= size <= 4608 or page.get_rotation():
        return
    bounded = layer.get_text_bounded()
    raw = layer.get_text_range(0, size)
    if (len(raw) != size or bounded != raw.replace('\ufffe', '\x02') or
            remove_discretionary_breaks(bounded.replace('\r\n', '\n')) != indexed):
        return
    hits = list(MARKER.finditer(indexed))
    if len(hits) != 1:
        return
    # Require a complete suffix. Footnotes, incomplete rows or a second
    # table cannot disappear by cutting an excerpt after a requested cell.
    suffix = indexed[hits[0].start():]
    start = raw.rfind(suffix.split('\n', 1)[0])
    if (start < 0 or raw[start:].replace('\r\n', '\n') != suffix or
            not 4 <= len(suffix.splitlines()) <= 96 or
            re.search(r'[^\S \n]|[\x00-\x09\x0b-\x1f\x7f-\x9f]', suffix)):
        return
    prefix = raw[:start]
    width, height = page.get_size()
    if not all(math.isfinite(n) and 0 < n <= 14400 for n in (width, height)):
        return
    proof = []
    offset = hits[0].start()
    count = 0
    for line in raw[start:].splitlines(keepends=True):
        text = line.replace('\r\n', '\n')
        if not text.strip() or len(text) > EXCERPT or len(text) > 320:
            return
        if not proof or len(proof[-1]['text']) + len(text) > EXCERPT:
            loc = f'page {number}' + (f' · +{offset}' if offset else '')
            proof.append(dict(entry, text='', location=loc, pdfLayout=dict(length=len(indexed), lines=[])))
        boxes = []
        for word in re.finditer(r'\S+', line):
            count += 1
            if count > 1024 or len(word[0]) > 80:
                return
            cells = []
            for i in range(word.start(), word.end()):
                cell = geometry(layer, start+i, width, height)
                if not cell or cells and cell[0] < cells[-1][0]:
                    return
                cells.append(cell)
            # Reject a "word" assembled from different rows or cells.
            if (max(x[1] for x in cells) > min(x[3] for x in cells)+1 or
                    any(b[0]-a[2] > 3 for a,b in zip(cells, cells[1:]))):
                return
            bounds = [f(x[j] for x in cells) for j,f in enumerate((min,min,max,max))]
            boxes.append([round(x, 2) for x in bounds])
        proof[-1]['pdfLayout']['lines'].append(boxes)
        proof[-1]['text'] += text
        offset += len(text)
        start += len(line)
    if offset != len(indexed) or not proof:
        return
    # Some PDFs store body paragraphs before the table in extraction order.
    # Reject displaced text that would actually occupy the same visual band.
    bottom = min(box[1] for box in proof[-1]['pdfLayout']['lines'][-1])
    top = max(box[3] for box in proof[0]['pdfLayout']['lines'][0])
    for i, char in enumerate(prefix):
        if not char.isspace():
            _, b, _, t = layer.get_charbox(i)
            if t > bottom and b < top:
                return
    return proof


def collect(db, row, slot, file):
    """Reopen at most one broker-provided PDF page after a unique phrase hit."""
    from data_corpus import unpack, member_key
    if not file['name'].lower().endswith('.pdf') or not 0 < file['bytes'] <= 32*MIB:
        return
    source = Path(file['path'])
    check(source.is_file() and source.stat().st_size == file['bytes'], 'data_changed')
    _, loc, payload, section, ordinal, stamp, current = db.execute(
        'SELECT s.doc,s.location,s.raw,s.section,s.ordinal,d.stamp,d.slot '
        'FROM spans s JOIN docs d ON d.id=s.doc WHERE s.id=?', (row,)).fetchone()
    check(current == slot and stamp == member_key(file).hex(), 'data_changed')
    m = re.fullmatch(r'page ([1-9][0-9]{0,4})', loc)
    if not m:
        return
    page_index = int(m[1])-1
    entry = dict(id='t'+str(slot), name=file['name'], section=section, passage=ordinal)
    try:
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(source) as pdf:
            if page_index >= len(pdf):
                return
            # Without an explicit closing total the table might continue
            # onto another page. Do not reopen the rest of the document.
            indexed = unpack(payload)
            if page_index+1 < len(pdf) and not re.match(r'(?i)^total +[0-9]', indexed.strip().splitlines()[-1]):
                return
            page = pdf[page_index]
            try:
                layer = page.get_textpage()
                try:
                    return witnesses(layer, page, entry, indexed, page_index+1)
                finally:
                    layer.close()
            finally:
                page.close()
    except (AttributeError, ImportError, RuntimeError, ValueError, IndexError, OSError):
        # Geometry is optional. Ordinary excerpts can locate a document but
        # a failed check can never be interpreted as a verified table.
        return
