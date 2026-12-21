"""Read one broker-bound source. Return pixels or inert, numbered lines only."""
import base64
import codecs
from contextlib import closing
import io
import hashlib
import math
import os
from pathlib import Path
import re
import stat

from data_readers import MIB, check

MAX_SIDE = 1800
MAX_PNG = 250 * 1024


def _page(data, number):
    import pypdfium2 as pdfium
    from PIL import Image

    # Do not initialize forms, evaluate actions, display links or preserve
    # embedded streams. A fresh grayscale image contains only page pixels.
    with closing(pdfium.PdfDocument(data)) as doc:
        check(number <= len(doc), 'data_changed')
        with closing(doc[number-1]) as page:
            size = page.get_size()
            check(all(math.isfinite(n) and 1 <= n <= 100_000 for n in size))
            scale = min(3, (MAX_SIDE-.01)/max(size))
            with closing(page.render(scale=scale, grayscale=True, may_draw_forms=False,
                                     draw_annots=False)) as pixels:
                w, h = pixels.width, pixels.height
                check(pixels.n_channels==1 and 1 <= w <= MAX_SIDE and 1 <= h <= MAX_SIDE
                      and w <= pixels.stride <= MAX_SIDE+4)
                image = Image.frombytes('L', (w,h), bytes(pixels.buffer), 'raw','L',pixels.stride)
    # Dense scans can exceed the IPC budget. Shrink within fixed bounds
    # and label the result as a preview rather than sending the PDF itself.
    for side in (MAX_SIDE, 1280, 960, 720, 480):
        image.thumbnail((side,side), Image.Resampling.LANCZOS)
        encoded = io.BytesIO()
        image.save(encoded, format='PNG', compress_level=3)
        if encoded.tell() <= MAX_PNG:
            return dict(width=image.width, height=image.height,
                        png=base64.b64encode(encoded.getvalue()).decode('ascii'))
    raise ValueError('data_limit')


def _lines(data, number, offset):
    # Match data_formats_docs.plain's encoding and universal newlines.
    encoding = 'utf-16' if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)) else 'utf-8-sig'
    rows = []
    with io.TextIOWrapper(io.BytesIO(data), encoding=encoding, errors='strict') as stream:
        for n, raw in enumerate(stream, 1):
            if n < number-2:
                continue
            text = raw.rstrip('\n')
            check('\0' not in text, 'data_encoding')
            start = 0
            if n == number:
                check(offset < len(text), 'data_changed')
                start = max(0, offset-256)
            rows.append(dict(number=n, text=text[start:start+2048],
                             before=bool(start), after=len(text)>start+2048))
            if n >= number+2:
                break
    check(any(r['number']==number for r in rows), 'data_changed')
    return dict(lines=rows)


def _stamp(source):
    meta = os.fstat(source.fileno())
    check(stat.S_ISREG(meta.st_mode), 'data_changed')
    return [meta.st_dev,meta.st_ino,meta.st_size,*divmod(meta.st_mtime_ns,10**9),
            *divmod(meta.st_ctime_ns,10**9)]


def render(q):
    check(set(q)=={'op','path','stamp','target'} and q['op']=='citation', 'data_plan')
    target, stamp, path = q['target'],q['stamp'],Path(q['path'])
    check(path.is_absolute() and '..' not in path.parts and isinstance(stamp,list) and len(stamp)==7
          and all(type(n) is int for n in stamp), 'data_plan')
    check(isinstance(target,dict) and set(target)=={'kind','slot','number','offset'}
          and all(type(target[k]) is int for k in ('slot','number','offset'))
          and 0 <= target['slot'] < 250_000, 'data_plan')
    kind, number, offset = target['kind'],target['number'],target['offset']
    if kind == 'page':
        check(path.suffix.lower()=='.pdf' and 1 <= number <= 50_000 and offset==0, 'data_plan')
        limit = 64*MIB
    else:
        check(kind=='line' and path.suffix.lower() in ('.txt','.md','.markdown','.log')
              and 1 <= number <= 8*MIB and 0 <= offset < 8*MIB, 'data_plan')
        limit = 8*MIB
    check(0 < stamp[2] <= limit, 'data_limit')
    fd = os.open(path,os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd,'rb') as source:
        check(_stamp(source)==stamp, 'data_changed')
        data = source.read(stamp[2]+1)
        check(len(data)==stamp[2] and _stamp(source)==stamp, 'data_changed')
    return _page(data,number) if kind=='page' else _lines(data,number,offset)


# Citation offsets count original Unicode code points, as do the existing
# indexed excerpt readers. They never refer to normalized search tokens.
_PLACE = re.compile(r'((?:line|page|paragraph|slide|body line) [1-9]\d{0,6}|header (?:From|To|Date|Subject))(?: · \+([1-9]\d{0,7}))?\Z')


def _position(location):
    if not isinstance(location,str):
        return None
    m = _PLACE.fullmatch(location)
    return (m[1], int(m[2] or 0)) if m else None


def _quoted_spans(source, requested):
    from data_passages import PAGE, normalize
    found = {}
    raw_section = normalized_section = raw_size = normalized_size = 0
    normalized_first = 0
    last = None
    try:
        for ordinal, (location, raw) in enumerate(source, 1):
            check(isinstance(raw,str) and '\0' not in raw and len(raw.encode()) < 32*1024,
                  'data_record_limit')
            page = PAGE.match(location)
            label = page[0] if page else ''
            clean = normalize(raw)
            # The corpus index groups original text, while the small-source
            # index groups normalized text. Both preserve location and ordinal.
            if last != label or not label and (raw_size >= 4096 or (ordinal-1)%16==0 or raw.lstrip().startswith('#')):
                raw_section += 1
                raw_size = 0
            if last != label or not label and (ordinal-1-normalized_first >= 15 or
                                                normalized_size >= 4096 or clean.lstrip().startswith('#')):
                normalized_section += 1
                normalized_first = ordinal
                normalized_size = 0
            last = label
            raw_size += len(raw)
            normalized_size += len(clean)
            actual = _position(location)
            for index, target in requested:
                if target['passage'] != ordinal or target['section'] not in (raw_section, normalized_section):
                    continue
                wanted = _position(target['location'])
                if not actual or not wanted or actual[0] != wanted[0]:
                    continue
                offset = wanted[1] - actual[1]
                if offset < 0 or offset+target['length'] > len(raw):
                    continue
                text = raw[offset:offset+target['length']]
                if hashlib.sha256(text.encode()).hexdigest() == target['hash']:
                    found[index] = text
            if ordinal >= max(target['passage'] for _,target in requested):
                return found
    finally:
        source.close()
    return found


def _read_quotes(data, suffix, requested):
    from data_formats_docs import plain, html, mail, docx, pptx, pdf_pages
    def stream():
        return io.BufferedReader(io.BytesIO(data))
    if suffix == '.pdf':
        from data_corpus import read_pdf
        # The ordinary corpus uses the PDFium layer and can fall back to the
        # portable reader. A saved quotation must still match an exact span.
        known = {}
        for ocr in (False,True):
            outstanding = [(i,t) for i,t in requested if t['ocr'] is ocr]
            if not outstanding:
                continue
            if ocr:
                from data_ocr import extract
                readers = (lambda:extract(data),)
            else:
                readers = (lambda:read_pdf(data), lambda:pdf_pages(io.BytesIO(data)))
            for reader in readers:
                try:
                    known.update(_quoted_spans(reader(),outstanding))
                except (ImportError,RuntimeError,ValueError) as e:
                    if str(e).startswith('data_') and str(e) not in ('data_empty','data_invalid'):
                        raise
                outstanding = [(i,t) for i,t in outstanding if i not in known]
                if not outstanding:
                    break
        return known
    check(not any(t['ocr'] for _,t in requested),'data_plan')
    if suffix in ('.docx','.pptx'):
        return _quoted_spans((docx if suffix=='.docx' else pptx)(io.BytesIO(data)),requested)
    with stream() as source:
        reader = html if suffix in ('.htm','.html') else mail if suffix=='.eml' else plain
        return _quoted_spans(reader(source),requested)


def quotes(q):
    check(set(q)=={'op','bindings'} and q['op']=='citation_quotes' and isinstance(q['bindings'],list)
          and 1 <= len(q['bindings']) <= 4, 'data_plan')
    grouped = {}
    for index, binding in enumerate(q['bindings']):
        check(set(binding)=={'path','stamp','target'},'data_plan')
        path, stamp, target = Path(binding['path']), binding['stamp'], binding['target']
        check(path.is_absolute() and '..' not in path.parts and isinstance(stamp,list) and len(stamp)==7
              and all(type(n) is int for n in stamp) and set(target)=={'slot','location','section','passage','length','hash','ocr'},
              'data_plan')
        check(all(type(target[k]) is int for k in ('slot','section','passage','length'))
              and 0 <= target['slot'] < 250_000 and 1 <= target['section'] <= target['passage'] <= 1_000_000
              and 1 <= target['length'] <= 600 and _position(target['location']) is not None
              and isinstance(target['hash'],str) and re.fullmatch('[a-f0-9]{64}',target['hash'])
              and type(target['ocr']) is bool,'data_plan')
        if path in grouped:
            check(grouped[path][0]==stamp,'data_changed')
        else:
            grouped[path] = (stamp,[])
        grouped[path][1].append((index,target))
    results = {}
    total = 0
    for path,(stamp,requested) in grouped.items():
        suffix = path.suffix.lower()
        limit = {
            '.pdf':64*MIB,'.docx':32*MIB,'.pptx':32*MIB,'.eml':16*MIB,'.htm':16*MIB,'.html':16*MIB,
            '.txt':8*MIB,'.log':8*MIB,'.md':8*MIB,'.markdown':8*MIB
        }.get(suffix,0)
        total += stamp[2]
        check(0 < stamp[2] <= limit and total <= 64*MIB,'data_limit')
        flags = getattr(os,'O_NOFOLLOW_ANY',os.O_NOFOLLOW) | os.O_NONBLOCK
        with os.fdopen(os.open(path,os.O_RDONLY|flags),'rb') as source:
            check(_stamp(source)==stamp,'data_changed')
            data = source.read(stamp[2]+1)
            check(len(data)==stamp[2] and _stamp(source)==stamp,'data_changed')
            results.update(_read_quotes(data,suffix,requested))
            check(_stamp(source)==stamp,'data_changed')
    check(len(results)==len(q['bindings']),'data_changed')
    return dict(quotes=[dict(target=binding['target'],text=results[i]) for i,binding in enumerate(q['bindings'])])
