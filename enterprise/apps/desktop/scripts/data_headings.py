"""Bounded title-page recovery for a missing quoted comparison title.

Posting lists only identify candidates. A result requires a complete heading,
preserved in the original text of a single page. No date is inferred here.
"""
from collections import Counter
from itertools import combinations
import os
import re
import stat
import unicodedata

from data_passages import EXCERPT, TOKEN, match_token, normalize
from data_readers import MIB, check

MAX_CANDIDATES = 8
MAX_POSTINGS = 512
MAX_CHUNKS = 16
MAX_PDF = 8*MIB
LIGATURE = re.compile('[\ufb00-\ufb06]')
EXPANSIONS = tuple(match_token(chr(i)) for i in range(0xfb00, 0xfb07))
LABEL = re.compile(r'^\s*(?:title|כותרת)\s*[:：]\s*', re.I)
FIGURES = {48+i: '/'+name for i, name in enumerate(
    'zero one two three four five six seven eight nine'.split())}


def tokens(text):
    return tuple(match_token(t) for t in TOKEN.findall(normalize(text)))


def candidates(db, words):
    # Five disjoint phrases. A join or two missing ligatures can disturb
    # at most two of them. One more may straddle a physical chunk boundary.
    # Do not truncate a posting list and then claim a unique result.
    anchors = [' '.join(words[i*len(words)//5:(i+1)*len(words)//5]) for i in range(5)]
    if len({a.replace(' ', '') for a in anchors}) != 5:
        return []
    votes = Counter()
    for anchor in sorted(anchors, key=len):
        rows = db.execute('SELECT rowid FROM terms WHERE terms MATCH ? LIMIT ?',
                          ('"'+anchor+'"', MAX_POSTINGS+1)).fetchall()
        if len(rows) > MAX_POSTINGS:
            return []
        votes.update({row >> 32 for row, in rows})
    ids = [doc for doc, n in votes.items() if n >= 2]
    return ids if len(ids) <= MAX_CANDIDATES else []


def metadata_candidates(db, words):
    # A short title may contain a very common single-word anchor. The
    # metadata proof tolerates one damaged word in one passage, so one of
    # two disjoint halves MUST survive intact. Exhaust both posting lists.
    split = len(words)//2
    ids = set()
    for half in (words[:split], words[split:]):
        rows = db.execute('SELECT rowid FROM terms WHERE terms MATCH ? LIMIT ?',
                          ('"'+' '.join(half)+'"', MAX_POSTINGS+1)).fetchall()
        if len(rows) > MAX_POSTINGS:
            return []
        ids.update(row >> 32 for row, in rows)
        if len(ids) > MAX_CANDIDATES:
            return []
    return sorted(ids)


def spacing(a, b):
    if a == b:
        return True
    if len(a) < len(b):
        a, b = b, a
    if len(a) != len(b)+1:
        return False
    for i, word in enumerate(b):
        if a[i] != word:
            return word.isalpha() and a[i]+a[i+1] == word and a[i+2:] == b[i+1:]
    return False


def headings(text, target):
    """Yield whole lines only, even when the viewer excerpt is shorter."""
    lines = text.split('\n')
    parsed = [tokens(line) for line in lines]
    start = 0
    for i, line in enumerate(lines):
        first = tokens(LABEL.sub('', line, count=1)) if LABEL.match(line) else parsed[i]
        if first and target.startswith(first[0]):
            values, end = first, start+len(line)
            for j in range(i, len(lines)):
                if j > i:
                    if not parsed[j]:
                        break
                    values += parsed[j]
                    end += len(lines[j])+1
                if end-start > EXCERPT-2:
                    break
                flat = ''.join(values)
                if flat == target:
                    yield start, end, values
                    break
                if not target.startswith(flat):
                    break
        start += len(line)+1


def front_pages(db, doc):
    from data_corpus import STRIDE, adjoining_page, unpack
    rows = db.execute('SELECT id,location,CASE WHEN length(raw)<=33792 THEN raw END,section,ordinal FROM spans '
                      'WHERE doc=? AND section<=2 ORDER BY ordinal LIMIT ?',
                      (doc, MAX_CHUNKS+1)).fetchall()
    if len(rows) > MAX_CHUNKS:
        return
    pages = {}
    for row, location, raw, section, ordinal in rows:
        check(raw and row == doc*STRIDE+ordinal, 'data_coverage')
        m = re.fullmatch(r'page ([12])(?: · \+(\d+))?', location)
        if not m:
            continue
        parts = pages.setdefault(int(m[1]), [])
        if parts:
            previous = parts[-1]
            if (row != previous[0]+1 or previous[2] != section or ordinal != previous[3]+1
                    or not adjoining_page(previous[1], previous[5], location)):
                return
        elif m[2]:
            return
        parts.append((row, location, section, ordinal, int(m[2] or 0), unpack(raw)))
    return pages


def tabular_figures(page):
    """Recognize Type 1 tabular digits without rewriting literal PDF text.

    pypdf can expose '/nine.tnum' rather than the Unicode digit. Strip the
    alternate-style suffix only on an ASCII digit whose glyph agrees with
    its encoding. The independent index must also contain that exact digit.
    All changes are confined to the throwaway reader, opened read-only.
    """
    from pypdf.generic import ArrayObject, DictionaryObject, NameObject
    resources = page['/Resources'] if '/Resources' in page else None
    if not isinstance(resources, DictionaryObject) or '/Font' not in resources:
        return
    fonts = resources['/Font']
    if not isinstance(fonts, DictionaryObject) or len(fonts) > 64:
        return
    for ref in fonts.values():
        font = ref.get_object()
        if not isinstance(font, DictionaryObject) or font.get('/Subtype') != '/Type1':
            continue
        encoding = font['/Encoding'] if '/Encoding' in font else None
        if (not isinstance(encoding, DictionaryObject) or len(encoding) > 8
                or encoding.get('/BaseEncoding') != '/WinAnsiEncoding'):
            continue
        entries = encoding['/Differences'] if '/Differences' in encoding else None
        if not isinstance(entries, ArrayObject) or len(entries) > 512:
            continue
        code = -1
        replacements = {}
        for i, entry in enumerate(entries):
            if isinstance(entry, int):
                if not 0 <= entry <= 255 or entry < code:
                    break
                code = entry
                continue
            if not isinstance(entry, NameObject) or not 0 <= code <= 255:
                break
            if code in FIGURES and entry == FIGURES[code]+'.tnum':
                replacements[i] = NameObject(FIGURES[code])
            code += 1
        else:
            if replacements:
                # Other fonts may share a Differences array. Only adjust
                # the reader's copy for this particular WinAnsi font.
                local = DictionaryObject(encoding)
                local[NameObject('/Differences')] = ArrayObject(
                    replacements.get(i, glyph) for i, glyph in enumerate(entries))
                font[NameObject('/Encoding')] = local


def document_titles(reader):
    """Verify the two embedded title fields without trusting them as page text."""
    from defusedxml import ElementTree
    from defusedxml.common import DefusedXmlException
    info = reader.metadata
    if not info or not isinstance(info.title, str) or not 0 < len(info.title) <= 512:
        return
    if any(not char.isprintable() for char in info.title):
        return
    stream = reader.trailer['/Root']['/Metadata']
    if stream.get('/Subtype') != '/XML':
        return
    raw = stream.get_data()
    if not 0 < len(raw) <= 65536:
        return
    try:
        root = ElementTree.fromstring(raw, forbid_dtd=True)
    except (ElementTree.ParseError, DefusedXmlException, LookupError):
        return
    rdf = '{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'
    title = '{http://purl.org/dc/elements/1.1/}title'
    entries = root.findall(f'{rdf}RDF/{rdf}Description/{title}/{rdf}Alt/{rdf}li')
    if (len(entries) == 1 and len(entries[0]) == 0 and len(root.findall('.//'+title)) == 1
            and entries[0].get('{http://www.w3.org/XML/1998/namespace}lang') == 'x-default'
            and entries[0].text == info.title):
        return dict(info=info.title, xmp=entries[0].text)


def decode(file, pages, article=False, author=False):
    """Second text decoder, restricted to a small, unchanged local PDF."""
    path = file['path']
    if not 0 < file['bytes'] <= MAX_PDF:
        return
    flags = os.O_RDONLY | os.O_NONBLOCK | getattr(os, 'O_NOFOLLOW_ANY', os.O_NOFOLLOW)
    try:
        with os.fdopen(os.open(path, flags), 'rb') as stream:
            before = os.fstat(stream.fileno())
            check(stat.S_ISREG(before.st_mode) and before.st_size == file['bytes'], 'data_changed')
            from pypdf import PdfReader, apply_configuration
            from pypdf.errors import PyPdfError
            try:
                with apply_configuration(
                    disable_legacy_handling=True, jbig2dec_binary=None, stream_filters_maximum_length=4,
                    maximum_declared_stream_length=MAX_PDF, array_based_stream_maximum_output_length=MIB,
                    zlib_maximum_output_length=MIB, lzw_maximum_output_length=MIB,
                    run_length_maximum_output_length=MIB, brotli_maximum_output_length=MIB,
                    image_maximum_buffer_size=MIB, stream_decoding_work_maximum_length=4*MIB,
                    stream_parsing_work_maximum_count=100000, page_tree_maximum_entries=256,
                    page_tree_maximum_depth=16, xform_maximum_invocations_per_extraction=32,
                ):
                    reader = PdfReader(stream, strict=True, xref_stream_maximum_entries=16384)
                    if reader.is_encrypted:
                        return
                    if article:
                        info = reader.metadata
                        title = info.title if info else None
                        if title is None or title == '':
                            # With no embedded title, a printed article
                            # heading needs its own independent witness.
                            if not absent_xml_title(reader):
                                return
                            titles = {}
                        else:
                            if (not isinstance(title, str) or not 0 < len(title) <= 512 or
                                    any(not char.isprintable() for char in title)):
                                return
                            if '/Metadata' in reader.trailer['/Root']:
                                titles = document_titles(reader)
                                if not titles:
                                    return
                            else:
                                titles = dict(info=title)
                        decoded = dict(titles=titles)
                        if author:
                            from data_article_fields import author_metadata
                            decoded['authors'] = author_metadata(reader)
                        # A single field or a printed-only title needs
                        # agreement between independent text decoders.
                        pages = () if 'xmp' in titles else (1,)
                    else:
                        decoded = document_titles(reader) if pages is None else {}
                    for n in pages or ():
                        page = reader.pages[n-1]
                        tabular_figures(page)
                        text = page.extract_text()
                        if len(text) > MAX_CHUNKS*4096 or '\0' in text:
                            return
                        decoded[n] = text
            except (PyPdfError, ValueError, KeyError, TypeError, IndexError, ArithmeticError, RecursionError, AttributeError):
                return
            after = os.fstat(stream.fileno())
            check((before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
                  (after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'data_changed')
            return decoded
    except OSError:
        raise ValueError('data_changed') from None


def glyph_difference(words, actual, text):
    """One damaged letter in a full heading. No missing words or changed numbers."""
    if len(actual) == len(words)+1:
        # An ornamental initial can produce punctuation and a separate
        # short token. Require the rest of the heading verbatim.
        return (bool(re.match(r'^\s*[a-zA-Z]{2}[^\w\s](?=[A-Z])', text))
                and len(words[0]) >= 5 and words[0].isalpha()
                and actual[1:] == (words[0][1:], *words[1:]))
    if len(actual) != len(words):
        return False
    changes = [(x, y) for x, y in zip(words, actual) if x != y]
    if len(changes) != 1:
        return False
    x, y = changes[0]
    if not (len(x) >= 4 and x.isalpha() and y.isalpha()):
        return False
    for i, char in enumerate(x):
        if len(y) == len(x) and '\u0370' <= char <= '\u03ff' and y[i].isascii():
            if y == x[:i]+y[i]+x[i+1:]:
                return True
        if len(y) == len(x)+1 and y[i] != char and y == x[:i]+y[i]*2+x[i+1:]:
            return True
    return False


def metadata_witness(file, slot, pages, words, inline=False):
    # Require a real heading near the top of the first indexed passage.
    # Metadata never supplies invented page text or any part of a date.
    if not pages or 1 not in pages or pages[1][0][3] != 1:
        return
    row, _, section, ordinal, _, raw = pages[1][0]
    if section != 1:
        return
    found = []
    for match in re.finditer(r'^[^\n]', raw[:201], re.M):
        start = match.start()
        block = raw[start:start+EXCERPT-2]
        if inline:
            divider = re.search(r'[.!?][ \t]*[—–][ \t]*[^\W\d_]{1,40}', block.partition('\n')[0])
            if divider and tokens(block[:divider.start()]) == words:
                found.append((start, start+divider.end()))
            continue
        for end in re.finditer('\n', block):
            text = block[:end.start()]
            observed = tokens(text)
            if not observed or len(observed) > len(words)+1:
                break
            if glyph_difference(words, observed, text):
                found.append((start, start+end.start()))
                break
    if len(found) != 1:
        return
    titles = decode(file, None)
    if not titles or tokens(titles['info']) != words:
        return
    start, end = found[0]
    offset = max(0, start-1)
    location = 'page 1'+(f' · +{offset}' if offset else '')
    return row, slot, dict(id='t'+str(slot), name=file['name'], location=location,
                           section=section, passage=ordinal, text=raw[offset:end],
                           headingMatch='metadata', pdfTitle=titles)


def inline_title(db, doc, slot, file, phrase):
    """For a unique literal hit, confirm a heading set inline with the article."""
    if file.get('live') or not file['name'].lower().endswith('.pdf'):
        return
    words = tokens(phrase)
    if not 5 <= len(words) <= 64 or not 24 <= sum(map(len, words)) <= 512:
        return
    if len({''.join(words[i*len(words)//5:(i+1)*len(words)//5]) for i in range(5)}) != 5:
        return
    proof = metadata_witness(file, slot, front_pages(db, doc), words, inline=True)
    if proof:
        return proof[2]


def proof(file, slot, number, parts, position, text, start, end, mode):
    # Position refers to the indexed page. The viewer offset and excerpt
    # refer to the decoder that actually witnessed the complete heading.
    row, _, section, ordinal, _, _ = next(p for p in reversed(parts) if p[4] <= position)
    offset = max(0, min(start-80, len(text)-EXCERPT))
    offset = max(offset, end+1-EXCERPT)
    # Only the heading is independently confirmed. Adjacent text from
    # another decoder can contain unreadable glyph names and foreign dates.
    if mode == 'decoder':
        offset = max(offset, start-80)
        text = text[:end]
    location = f'page {number}'+(f' · +{offset}' if offset else '')
    return row, slot, dict(id='t'+str(slot), name=file['name'], location=location,
                           section=section, passage=ordinal, text=text[offset:offset+EXCERPT],
                           headingMatch=mode)


def witness(file, slot, pages, words):
    target = ''.join(words)
    raw = {n: ''.join(p[5] for p in parts) for n, parts in pages.items()}
    for n, text in raw.items():
        for start, end, actual in headings(text, target):
            if spacing(actual, words):
                return proof(file, slot, n, pages[n], start, text, start, end, 'spacing')
            return False  # a competing full character match with ambiguous boundaries
    metadata = metadata_witness(file, slot, pages, words)
    if metadata:
        return metadata
    if not any(glyph in target for glyph in EXPANSIONS):
        return
    # Two missing glyphs can affect at most two of these disjoint pieces.
    # The gap prevents a ligature from touching pieces on both sides of a
    # split. Skip decoding a page only when no piece survives in its index.
    gap = max(map(len, EXPANSIONS))-1
    width = (len(target)-2*gap)//3
    anchors = [target[i:i+width] for i in (0, width+gap, 2*(width+gap))]
    candidates = []
    for n, text in raw.items():
        flat = ''.join(tokens(text))
        if any(piece in flat for piece in anchors):
            candidates.append(n)
    if not candidates:
        return
    decoded = decode(file, candidates)
    if decoded is None:
        return False
    for n, text in decoded.items():
        for start, end, actual in headings(text, target):
            if actual != words:
                continue
            heading = text[start:end]
            glyphs = [m.start() for m in LIGATURE.finditer(heading)]
            if not 1 <= len(glyphs) <= 8:
                continue
            # The secondary decoder must expose the actual ligature. Verify
            # the rest against the same indexed page, never insert guessed
            # letters into text and never use dates from this second pass.
            for size in (1, 2):
                for missing in combinations(glyphs, size):
                    aligned = tokens(LABEL.sub('', ''.join(c for i, c in enumerate(heading) if i not in missing)))
                    for pos, _, indexed in headings(raw[n], ''.join(aligned)):
                        if indexed == aligned:
                            return proof(file, slot, n, pages[n], pos, text, start, end, 'decoder')


def recover(db, files, phrase):
    """Return at most one source-bound (rowid, slot, citation) for a missing title."""
    from data_corpus import member_key
    if not isinstance(phrase, str) or not re.fullmatch(r'"[^"\r\n\0]{1,512}"', phrase):
        return []
    words = tokens(phrase)
    if not 5 <= len(words) <= 64 or not 24 <= sum(map(len, words)) <= 512:
        return []
    literal = '"'+ ' '.join(words) +'"'
    if db.execute('SELECT 1 FROM terms WHERE terms MATCH ? LIMIT 1', (literal,)).fetchone():
        return []
    ids = candidates(db, words)
    metadata_only = not ids
    if metadata_only and len(words) < 10 and len(set(words)) == len(words):
        ids = metadata_candidates(db, words)
    if not ids:
        return []
    records = list(db.execute(
        'SELECT id,slot,stamp,error,scan_attempts.doc FROM docs LEFT JOIN scan_attempts ON doc=id '
        'WHERE id IN ('+','.join('?' for _ in ids)+') ORDER BY slot', ids))
    slots = {r[1] for r in records}
    sources = {slot:f for slot,f in files if slot in slots}
    check(len(sources) == len(slots) == len(ids), 'data_coverage')
    found = []
    for doc, slot, stamp, error, scanned in records:
        file = sources[slot]
        check(not file.get('live') and member_key(file).hex() == stamp, 'data_changed')
        if not file['name'].lower().endswith('.pdf'):
            continue
        pages = front_pages(db, doc)
        if pages is None or error or scanned:
            return []
        result = (metadata_witness if metadata_only else witness)(file, slot, pages, words)
        if result is False or (result and found):
            return []
        if result:
            found.append(result)
    return found


def absent_xml_title(reader):
    from defusedxml import ElementTree
    from defusedxml.common import DefusedXmlException
    root = reader.trailer['/Root']
    if '/Metadata' not in root:
        return True
    stream = root['/Metadata']
    if stream.get('/Subtype') != '/XML':
        return False
    raw = stream.get_data()
    if not 0 < len(raw) <= 65536:
        return False
    try:
        tree = ElementTree.fromstring(raw, forbid_dtd=True)
    except (ElementTree.ParseError, DefusedXmlException, LookupError):
        return False
    # Any explicit title field or malformed XML precludes a layout-only
    # decision. Other XMP fields may identify a creator or a date.
    return not any(node.tag.rsplit('}', 1)[-1].lower() == 'title' or
                   any(key.rsplit('}', 1)[-1].lower() == 'title' for key in node.attrib)
                   for node in tree.iter())


ARTICLE_MARKER = re.compile(r'(?i)(?:(?:original )?research article|original article|review article|'
                            r'מאמר מחקר|מאמר מקורי|מאמר סקירה)')
BYLINE = re.compile(r'(?i)^(?:authors?|מחברים?)\s*[:：]|'
                    r'\b(?:PhD|MD|DPhil|MSc|MPH|DDS|DVM)\b')
AFFILIATION = re.compile(r'(?i)^(?:department|school|faculty|institute|university|college)\b|'
                         r'^(?:המחלקה|בית הספר|הפקולטה|המכון|האוניברסיטה)\b')


def layout_lines(layer, page):
    """Measure only the leading first-page characters in physical PDF points."""
    from ctypes import byref
    from pypdfium2 import raw
    from statistics import median
    from data_pdf_table import geometry
    width, height = page.get_size()
    size = layer.count_chars()
    if not 1 <= size <= 65536 or page.get_rotation():
        return []
    text = layer.get_text_range()
    if len(text) != size:
        return []
    results, start = [], 0
    for line in text.splitlines(keepends=True):
        if start+len(line) > 1400:
            break
        scales = []
        for i, char in enumerate(line, start):
            if not char.isalpha():
                continue
            matrix = raw.FS_MATRIX()
            if (not raw.FPDFText_GetMatrix(layer, i, byref(matrix)) or
                    not geometry(layer, i, width, height) or matrix.a <= 0 or matrix.d <= 0 or
                    abs(matrix.b) > 0.01*matrix.a or abs(matrix.c) > 0.01*matrix.d):
                return []
            scale = raw.FPDFText_GetFontSize(layer, i)*matrix.d
            if not 4 <= scale <= 96:
                return []
            scales.append(scale)
        label = article_text(line)
        measure = median(scales) if scales else 0
        if scales and (min(scales) < .95*measure or max(scales) > 1.05*measure):
            measure = 0
        results.append((label, round(measure, 2)))
        start += len(line)
    return results


def printed_article(file, indexed, independent):
    """A visible, distinctly typeset title between explicit article and author blocks."""
    import pypdfium2 as pdfium
    flags = os.O_RDONLY | os.O_NONBLOCK | getattr(os, 'O_NOFOLLOW_ANY', os.O_NOFOLLOW)
    with os.fdopen(os.open(file['path'], flags), 'rb') as stream:
        before = os.fstat(stream.fileno())
        check(stat.S_ISREG(before.st_mode) and before.st_size == file['bytes'], 'data_changed')
        with pdfium.PdfDocument(stream) as document:
            page = document[0]
            try:
                layer = page.get_textpage()
                try:
                    lines = layout_lines(layer, page)
                finally:
                    layer.close()
            finally:
                page.close()
        after = os.fstat(stream.fileno())
        check((before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
              (after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'data_changed')
    markers = [i for i,(line, _) in enumerate(lines) if ARTICLE_MARKER.fullmatch(line)]
    if len(markers) != 1:
        return
    first = markers[0]+1
    if first+2 >= len(lines):
        return
    marker, before = lines[first-1]
    scale = lines[first][1]
    if not before or scale < 1.25*before:
        return
    end = first
    while end < len(lines) and abs(lines[end][1]-scale) <= .05*scale:
        end += 1
    if end == len(lines) or not 1 <= end-first <= 8:
        return
    byline, after = lines[end]
    if not after or scale < 1.25*after or not BYLINE.search(byline) or len(byline)>512:
        return
    affiliation = next((text for text, _ in lines[end+1:end+4] if AFFILIATION.search(text)), None)
    if not affiliation or len(affiliation)>512:
        return
    title = ' '.join(line for line, _ in lines[first:end])
    if not 5 <= len(tokens(title)) <= 96 or len(title)>512:
        return
    witnesses = [article_heading(raw, title) for raw in (indexed, independent)]
    if not all(witnesses):
        return
    for raw, witness in zip((indexed, independent), witnesses):
        start, text = witness
        if not raw[:start].splitlines() or article_text(raw[:start].splitlines()[-1]) != marker:
            return
    return witnesses[0], dict(secondaryHeading=witnesses[1][1],
                              layout=dict(marker=marker, byline=byline, affiliation=affiliation,
                                          before=before, size=scale, after=after))


def article_text(text):
    return ' '.join(unicodedata.normalize('NFKC', text).split())


def article_heading(raw, title):
    """Bound complete lines near the top of page one to an exact title."""
    target = article_text(title)
    if not target or not 2 <= len(tokens(target)) <= 96:
        return
    found = []
    for match in re.finditer(r'^[^\n]', raw[:513], re.M):
        start = match.start()
        block = raw[start:start+EXCERPT]
        label = LABEL.match(block)
        if label:
            start += label.end()
            block = block[label.end():]
        for end in re.finditer(r'\n', block):
            heading = block[:end.start()]
            if article_text(heading) == target:
                found.append((start, heading))
                break
            if not heading.strip() or not target.startswith(article_text(heading)+' '):
                break
        # A heading can share the first printed line with authors, with
        # sentence punctuation and a dash explicitly ending the title.
        line = block.partition('\n')[0]
        divider = re.search(r'[.!?][ \t]*[—–][ \t]*[^\W\d_]', line)
        if divider:
            heading = line[:divider.start()]
            if article_text(heading) == target:
                found.append((start, heading))
    if len(found) == 1 and len(found[0][1]) <= 512:
        return found[0]


def article_proof(db, doc, slot, file, field=None):
    from data_corpus import member_key
    if file.get('live') or not file['name'].lower().endswith('.pdf'):
        return
    record = db.execute('SELECT stamp,error FROM docs WHERE id=? AND slot=?', (doc, slot)).fetchone()
    check(record and record[0] == member_key(file).hex(), 'data_changed')
    if record[1] or db.execute('SELECT 1 FROM scan_attempts WHERE doc=?', (doc,)).fetchone():
        return
    decoded = decode(file, None, article=True, author=field=='firstAuthor')
    if not decoded:
        return
    titles = decoded['titles']
    pages = front_pages(db, doc)
    if not pages or 1 not in pages:
        return
    _, location, section, ordinal, _, raw = pages[1][0]
    if location != 'page 1' or section != 1 or ordinal != 1:
        return
    if 'info' in titles:
        heading = article_heading(raw, titles['info'])
        if not heading:
            return
        if 'xmp' not in titles:
            corroboration = article_heading(decoded[1], titles['info'])
            if not corroboration:
                return
            titles['secondaryHeading'] = corroboration[1]
    else:
        from pypdfium2 import PdfiumError
        try:
            proof = printed_article(file, raw, decoded[1])
        except PdfiumError:
            return
        except OSError:
            raise ValueError('data_changed') from None
        if not proof:
            return
        heading, titles = proof
    start, text = heading
    if start>512:
        return
    evidence = None
    if field=='firstAuthor':
        from data_article_fields import byline_proof
        evidence = byline_proof(slot,file,pages[1],start+len(text),decoded.get('authors'))
    elif field=='journal':
        from data_article_fields import journal_proof
        evidence = journal_proof(slot,file,pages,start+len(text))
    return dict(id='t'+str(slot), name=file['name'],
                location='page 1'+(f' · +{start}' if start else ''), section=1, passage=1,
                text=text), titles, evidence


def validate_article(plan, live):
    expected = dict(kind='search', table='*', join='', left='', right='', filters=[], group=[],
                    metrics=[], sort='', descending=False, limit=0, format='none', explain=False)
    terms = plan.get('terms')
    title = type(plan.get('articleTitle')) is int and plan['articleTitle']==1
    field = plan.get('articleField')
    flag = dict(articleTitle=1) if title else dict(articleField=field)
    check(not live and (title or field in ('firstAuthor','journal')) and
          isinstance(terms, str) and re.fullmatch(r'"[^"\r\n\0]{1,512}"', terms) and
          plan == dict(expected, terms=terms, **flag), 'data_plan')
