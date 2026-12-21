"""Retrieve corroborating publication evidence for an indexed article.

For a publication comparison only. No whole-page OCR or document-wide
image scan. The renderer additionally requires an independent, typeset
imprint year and the complete heading before using either reading.
"""
from contextlib import ExitStack, closing
from datetime import date
import os
import re
import stat
import time

import data_ocr
from data_readers import MIB, check

_DATE = r'[0-9]{1,2}\s+[A-Za-z]{3,9}\s+[12][0-9]{3}'
_SEP = r'(?:\s*[;/]\s*|\s+)'
_HISTORY = re.compile(r'(?:^|\n)[ \t]*(Received:\s*'+_DATE+_SEP+
                      r'(?:Revised:\s*'+_DATE+_SEP+r')?Accepted:\s*'+_DATE+r')[ \t;/]*(?=\n|$)', re.I)
_STAMP = re.compile(r'Published online:\s*'+_DATE, re.I)
_FRONT = re.compile(r'^(?:Received: '+_DATE+r' / )?Accepted: '+_DATE+
                    r'\n© The Author(?:\(s\)|s)? ([12]\d{3})\nAbstract$',re.M)
_MONTHS = 'january february march april may june july august september october november december'.split()


def chronological(history, label, footer=False):
    def parse(text):
        day,month,year = text.split()
        return date(int(year),_MONTHS.index(month.lower())+1,int(day))
    try:
        dates = [parse(text) for text in re.findall(_DATE, history+'\n'+label)]
        if footer:
            return (len(dates) in (2,3) and dates==sorted(dates) and
                    dates[-1].year==dates[-2].year==int(_FRONT.fullmatch(history)[1]))
        return len(dates) in (3,4) and dates==sorted(dates)
    except ValueError:
        return False


def history(db, doc):
    # Anchor to a physical text passage, never to a screenshot or an
    # occurrence elsewhere in the collection. Fail closed on ambiguity.
    from data_corpus import STRIDE, unpack
    hits = db.execute("SELECT rowid FROM terms WHERE terms MATCH 'received AND accepted' "
                      "AND rowid BETWEEN ? AND ? LIMIT 5", (doc*STRIDE, (doc+1)*STRIDE-1)).fetchall()
    if len(hits)>4:
        return
    result = None
    for row, in hits:
        location, data, section, ordinal = db.execute(
            'SELECT location, raw, section, ordinal FROM spans WHERE id=?', (row,)).fetchone()
        page = re.fullmatch(r'page ([1-9]\d*)(?: · \+\d+)?', location)
        if not page:
            continue
        text = unpack(data)
        for match in _HISTORY.finditer(text):
            if (result or len(match[1])>240 or match.start()==0 and ' · +' in location and not text.startswith('\n')
                    or match.end()==len(text) and db.execute(
                        'SELECT 1 FROM spans WHERE doc=? AND section=? AND ordinal=?',(doc,section,ordinal+1)).fetchone()):
                return
            result = int(page[1]), section, ordinal, match[1]
    return result


def read_image(page, editorial, footer=False):
    import pypdfium2 as pdfium
    width,height = page.get_size()
    deadline = time.monotonic()+4
    if (page.get_rotation() or not all(0<x<=4000 for x in (width,height)) or
            not 0<pdfium.raw.FPDFPage_CountObjects(page)<=8192):
        return
    # Coordinates are PDF points from the bottom left. Inspect only
    # horizontal images immediately below this very same editorial block.
    candidates = []
    with closing(page.get_textpage()) as layer:
        if layer.count_chars()>65536:
            return
        for i,image in enumerate(page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE],max_depth=2 if footer else 1)):
            if i>=64 or time.monotonic()>=deadline:
                return
            box = image.get_bounds()
            l,b,r,t = box
            if not (0<=l<r<=width and 0<=b<t<=height and 4<=t-b<=40 and 5*(t-b)<=r-l<=440):
                continue
            if footer:
                # A form object can wrap a page footer. Accept only one
                # visible strip on a cover carrying the editorial block.
                if t<=height*.12 and l<width*.5:
                    candidates.append(box)
                continue
            # A wide crop can also pick up the next text column.
            for span,rise in ((240,28),(210,65),(240,65),(320,65)):
                context = layer.get_text_bounded(max(0,l-10),t,min(width,l+span),min(t+rise,height))
                if ' '.join(context.split()).rstrip(' ;/').endswith(' '.join(editorial.split())):
                    if candidates:
                        return
                    candidates.append(box)
                    break
    if len(candidates)!=1:
        return
    l,b,r,t = candidates[0]
    readings = []
    with ExitStack() as stack:
        lib = data_ocr._library()
        handle = data_ocr._engine(lib,stack)
        lib.TessBaseAPISetPageSegMode(handle,7)  # PSM_SINGLE_LINE
        for scale in (3,5):
            dpi = scale*72
            with closing(page.render(scale=scale,grayscale=True,may_draw_forms=False,
                                     draw_annots=False,crop=(l,b,width-r,height-t))) as bitmap:
                if bitmap.n_channels!=1 or not (0<bitmap.width<=2200 and 0<bitmap.height<=200):
                    return
                lines = data_ocr._recognize(lib,handle,bitmap,dpi,deadline)
                if len(lines)!=1:
                    return
                _,score,label = lines[0]
                if not 93<=score<=100 or not _STAMP.fullmatch(label) or len(label)>72:
                    return
                readings.append(dict(text=label,confidence=round(score,3),dpi=dpi))
    if readings[0]['text']==readings[1]['text'] and chronological(editorial,readings[0]['text'],footer):
        return dict(box=list(candidates[0]), label=readings[0]['text'], readings=readings)


def corroborate(db, doc, slot, file, footer=False):
    if not file['name'].lower().endswith('.pdf') or file['bytes']>64*MIB or not data_ocr.available():
        return
    if footer:
        from data_corpus import unpack
        raw = db.execute("SELECT raw FROM spans WHERE doc=? AND ordinal=1 AND location='page 1'",(doc,)).fetchone()
        front = unpack(raw[0]) if raw else ''
        anchors = list(_FRONT.finditer(front))
        if len(anchors)!=1 or anchors[0].end()>600 or not re.search(
                r'^https?://doi\.org/10\.\d{4,9}/\S+$',front[:anchors[0].start()],re.M):
            return
        entry = 1,1,1,anchors[0][0]
    else:
        entry = history(db,doc)
    if not entry:
        return
    number,section,ordinal,editorial = entry
    def identity(stream):
        s = os.fstat(stream.fileno())
        check(stat.S_ISREG(s.st_mode) and s.st_size==file['bytes'], 'data_changed')
        return s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns
    try:
        import pypdfium2 as pdfium
        flags = os.O_RDONLY|os.O_NONBLOCK|getattr(os,'O_NOFOLLOW_ANY',os.O_NOFOLLOW)
        with os.fdopen(os.open(file['path'],flags),'rb') as stream:
            before = identity(stream)
            try:
                with pdfium.PdfDocument(stream) as pdf:
                    if number>len(pdf):
                        return
                    with closing(pdf[number-1]) as page:
                        stamp = read_image(page,editorial,footer)
            except (ArithmeticError,IndexError,RuntimeError,ValueError,AttributeError):
                return
            finally:
                check(identity(stream)==before,'data_changed')
        if stamp:
            if footer:
                stamp['footer'] = True
            return dict(id='t'+str(slot),name=file['name'],location='page '+str(number),section=section,
                        passage=ordinal,text=editorial+'\n'+stamp['label'],stamp=stamp)
    except ImportError:
        return
    except OSError:
        raise ValueError('data_changed') from None


# One day and month can both be valid in the same numeric field. Preserve
# the original self-citation separately. The renderer must check the title,
# both identifiers, the named date and the independent publication label.
_NUMERIC = re.compile(r'^Published:? ([0-9]{1,2})([-/.])([0-9]{1,2})\2[12][0-9]{3}$', re.I|re.M)
_CITE = re.compile(r'^(?:How to cite this article|Cite this article(?: as)?):?$', re.I|re.M)
_ARTICLE_ID = re.compile(r'^Article DOI: (10\.[0-9]{4,9}/[a-z0-9._/-]+)$', re.I|re.M)


def numeric_citation(db, doc, slot, file, excerpts):
    if not any(_NUMERIC.search(item['text']) for item in excerpts):
        return
    from data_corpus import PUBLICATION_FIELD
    from data_headings import front_pages
    from data_passages import EXCERPT
    pages = front_pages(db, doc)
    if not pages or not pages.get(1):
        return
    parts = pages[1]
    text = ''.join(p[5] for p in parts)
    dates = list(_NUMERIC.finditer(text))
    if len(dates) != 1:
        return
    a, b = int(dates[0][1]), int(dates[0][3])
    if a == b or not (1 <= a <= 12 and 1 <= b <= 12):
        return
    labels = list(_CITE.finditer(text))
    ids = list(_ARTICLE_ID.finditer(text))
    if (len(labels) != 1 or len(ids) != 1 or ids[0].end()+1 != labels[0].start()
            or ids[0].start() <= dates[0].end()):
        return
    # Include the preceding line boundary, so a cut cannot turn an inline
    # mention into a label. Only a complete footer fits this evidence type.
    start = ids[0].start()-1
    if len(text)-start >= EXCERPT:
        return
    tail = text[start:]
    doi = ids[0][1].lower()
    if (PUBLICATION_FIELD.search(tail)
            or not re.search(r' DOI:? '+re.escape(doi)+r'\s*\Z',tail,re.I)
            or any(link.lower().rstrip('.') != doi for link in
                   re.findall(r'\b10\.\d{4,9}/[-a-z0-9._;():/]+',text,re.I))
            or re.search(r'^(?:references|bibliography|erratum|retraction|correction|original article|'
                         r'posted date|preprint)\b',text,re.M|re.I)):
        return
    _,_,section,ordinal,_,_ = next(p for p in reversed(parts) if p[4] <= start)
    return dict(id=f't{slot}',name=file['name'],section=section,passage=ordinal,
                location=f'page 1 · +{start}',text=tail)
