"""Read one broker-bound source. Return pixels or inert, numbered lines only."""
import base64
import codecs
from contextlib import closing
import io
import math
import os
from pathlib import Path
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
