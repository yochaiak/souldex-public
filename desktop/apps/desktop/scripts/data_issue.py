"""Read paired running heads in scans with a separate native text layer.

An issue year must appear at the outer edge of an odd numbered page.
Require the opposing header on an adjacent even page and two separate
rasterizations. The text index and literal search results are unchanged.
"""
from contextlib import ExitStack, closing
import os
import re
import stat
import time

import data_ocr
from data_readers import MIB, check


def line_fields(symbols, width, height, scale):
    # Group individual glyphs on the same baseline. Confidence in punctuation
    # or the section name must not be used as confidence in a year.
    digits = [b for b,_,c in symbols if re.fullmatch('[0-9]',c)]
    for box in digits[:16]:
        l,t,_,b = box
        if not .025*width <= l <= .25*width or b>height*.12 or b-t<4*scale:
            continue
        middle = (b+t)/2
        line = sorted((p for p in symbols if p[0][1]<=middle+(b-t)*.55 and
                       p[0][3]>=middle-(b-t)*.45),key=lambda p:p[0][0])
        raw = ''.join(v for _,_,v in line)
        if len(raw)!=len(line) or len(raw)>110:
            continue
        def field(m,k):
            cells = line[m.start(k):m.end(k)]
            if any(a[0][2]+scale*3<b[0][0] for a,b in zip(cells,cells[1:])):
                return
            x1,y1 = min(p[0][0] for p in cells),min(p[0][1] for p in cells)
            x2,y2 = max(p[0][2] for p in cells),max(p[0][3] for p in cells)
            if not 4*scale<=y2-y1<=26*scale or x2-x1>100*scale or y1<=0:
                return
            return dict(text=m[k],confidence=round(min(p[1] for p in cells),3),dpi=scale*72,
                        box=[x1/scale,height/scale-y2/scale,x2/scale,height/scale-y1/scale])
        year = re.fullmatch(r'([12][0-9]{3})\.?\][^0-9]{0,94}?([1-9][0-9]{0,4})',raw)
        if year and int(year[2])%2 and line[year.start(2)][0][0]>=.7*width:
            return field(year,1),field(year,2)
        month = re.fullmatch(r'[^\w]?([1-9][0-9]{0,4})[^0-9]{0,94}?[\[(][a-zA-Z]{3,9}[.,]?',raw)
        if month and not int(month[1])%2 and line[-1][0][0]>=.7*width:
            return None,field(month,1)
    return None,None


def read(page,lib,handle,deadline):
    import pypdfium2 as pdfium
    w,h = page.get_size()
    if not (180<=w<=680 and 250<=h<=1200) or page.get_rotation():
        return []
    # Full-page scans only. A date in a figure or an inset is not a header.
    image = next(page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE],max_depth=3),None)
    if not image or any(abs(a-b)>2 for a,b in zip(image.get_bounds(),(0,0,w,h))):
        return []
    readings = []
    for scale in (3,4,5):
        with closing(page.render(scale=scale,grayscale=True,may_draw_forms=False,
                                 draw_annots=False,crop=(0,h*.88,0,0))) as bitmap:
            if bitmap.n_channels!=1 or bitmap.width>3400 or bitmap.height>730:
                return []
            symbols = data_ocr._recognize(lib,handle,bitmap,scale*72,deadline,level=4)
            year,folio = line_fields(symbols,bitmap.width,h*scale,scale)
            if not folio or folio['confidence']<95 or year and year['confidence']<95:
                continue
            if int(folio['text'])%2 and not year:
                continue
            if year and (abs(year['box'][1]-folio['box'][1])>15 or year['box'][2]>=folio['box'][0]):
                continue
            readings.append((year,folio))
            if len(readings)==2 and readings[0][1]['text']==folio['text']:
                break
    return readings


def paired(pages,offset=0):
    def consistent(pair):
        a,b = pair
        return (a['text']==b['text'] and a['dpi']<b['dpi'] and
                all(abs(x-y)<=5 for x,y in zip(a['box'],b['box'])))

    years = {year['text'] for rows in pages for year,_ in rows if year}
    if len(years)!=1:
        return
    for i,rows in enumerate(pages):
        for year,folio in rows:
            if not year:
                continue
            odd = [r for r in rows if r[0] and r[1]['text']==folio['text']]
            even = [r for r in pages[1-i] if not r[0] and int(r[1]['text'])==int(folio['text'])+1-2*i]
            if len(odd)>=2 and 2*len(odd)>len(rows) and len(even)>=2 and 2*len(even)>len(pages[1-i]):
                fields = dict(year=[r[0] for r in odd[:2]],folio=[r[1] for r in odd[:2]],
                              adjacent=[r[1] for r in even[:2]])
                if all(consistent(pair) for pair in fields.values()):
                    return i+1+offset,dict(peer=2-i+offset,**fields)


def issue_header(db,doc,slot,file):
    if not data_ocr.available() or not 0<file['bytes']<=8*MIB:
        return
    rows = db.execute("SELECT location,section,ordinal FROM spans WHERE doc=? AND section<=2 "
                      "AND location IN ('page 1','page 2') ORDER BY ordinal LIMIT 3",(doc,)).fetchall()
    if [r[:2] for r in rows]!=[('page 1',1),('page 2',2)]:
        return
    def identity(stream):
        s = os.fstat(stream.fileno())
        check(stat.S_ISREG(s.st_mode) and s.st_size==file['bytes'], 'data_changed')
        return s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns
    import pypdfium2 as pdfium
    flags = os.O_RDONLY|os.O_NONBLOCK|getattr(os,'O_NOFOLLOW_ANY',os.O_NOFOLLOW)
    try:
        with os.fdopen(os.open(file['path'],flags),'rb') as stream:
            before = identity(stream)
            try:
                deadline = time.monotonic()+4
                with ExitStack() as stack, pdfium.PdfDocument(stream) as pdf:
                    if len(pdf)<2:
                        return
                    lib = data_ocr._library()
                    handle = data_ocr._engine(lib,stack)
                    lib.TessBaseAPISetPageSegMode(handle,6)
                    pages = []
                    for i in range(2):
                        with closing(pdf[i]) as page:
                            readings = read(page,lib,handle,deadline)
                            if len(readings)<2:
                                return
                            pages.append(readings)
                    result = paired(pages)
                    # The facing page may be damaged. If the second page
                    # bears the year, check the next facing page too.
                    if (not result and len(pdf)>2 and all(not y for y,_ in pages[0]) and
                            all(y for y,_ in pages[1])):
                        with closing(pdf[2]) as third:
                            result = paired([pages[1],read(third,lib,handle,deadline)],1)
                        if result and result[0]!=2:
                            return
            except (ArithmeticError,IndexError,RuntimeError,ValueError,AttributeError):
                return
            finally:
                check(identity(stream)==before,'data_changed')
    except OSError:
        raise ValueError('data_changed') from None
    if result:
        number,header = result
        loc,section,ordinal = rows[number-1]
        return dict(id='t'+str(slot),name=file['name'],location=loc,section=section,passage=ordinal,
                    text=header['year'][0]['text']+' … '+header['folio'][0]['text'],issueHeader=header)
