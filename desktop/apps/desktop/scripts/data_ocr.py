"""Offline OCR fallback for a broker-authorized image-only PDF.

Only in-memory gray pixels reach the recognizer. No document-selected
language files, external commands, form environment or temporary images.
Consume the generator inside the article savepoint. An unreadable page or
expired recognition budget invalidates the document, including prior pages.
"""
from contextlib import ExitStack, closing
from functools import lru_cache
import hashlib
import importlib.util
import math
import os
from pathlib import Path
import re
import stat
import time

_LIBRARY = Path('/opt/homebrew/opt/tesseract/lib/libtesseract.5.dylib')
_ENGLISH = Path('/opt/homebrew/share/tessdata/eng.traineddata')
_HEBREW = Path(__file__).parents[1]/'src-tauri/resources/ocr/heb.traineddata'
_HEBREW_SHA = '11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db'
_PAGE_SECONDS = 12
_MAX_SIDE = 2500
_DPI = 220
_LINE = 2  # RIL_TEXTLINE


def _require(condition):
    if not condition:
        raise ValueError('data_empty')


def _stamp(path):
    try:
        s = path.stat()
        if stat.S_ISREG(s.st_mode) and 0 < s.st_size <= 32*1024**2:
            return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns
    except OSError:
        pass


@lru_cache(maxsize=1)
def _resources():
    return tuple(_stamp(path) for path in (_LIBRARY, _ENGLISH, _HEBREW))


@lru_cache(maxsize=1)
def revision():
    """Cheap index discriminator. Do not load native code on warm reads."""
    library, english, hebrew = _resources()
    if not library or not english or not importlib.util.find_spec('pypdfium2'):
        return ''
    return hashlib.sha256(repr(('ocr-1', library, english, hebrew)).encode()).hexdigest()


def available():
    return bool(revision())


@lru_cache(maxsize=1)
def _library():
    import ctypes as ct

    for name in ('OMP_THREAD_LIMIT', 'OMP_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS',
                 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS'):
        os.environ[name] = '1'
    _require(available() and _stamp(_LIBRARY) == _resources()[0])
    lib = ct.CDLL(str(_LIBRARY), mode=ct.RTLD_LOCAL)
    ptr, integer, string = ct.c_void_p, ct.c_int, ct.c_char_p

    def bind(name, result, *args):
        fn = getattr(lib, 'Tess'+name)
        fn.restype = result
        fn.argtypes = args

    bind('BaseAPICreate', ptr)
    bind('BaseAPIDelete', None, ptr)
    bind('BaseAPIInit5', integer, ptr, string, integer, string, integer, ptr, integer,
         ptr, ptr, ct.c_size_t, integer)
    bind('BaseAPISetPageSegMode', None, ptr, integer)
    bind('BaseAPISetImage', None, ptr, ptr, integer, integer, integer, integer)
    bind('BaseAPISetSourceResolution', None, ptr, integer)
    bind('BaseAPIRecognize', integer, ptr, ptr)
    bind('BaseAPIClear', None, ptr)
    bind('BaseAPIGetIterator', ptr, ptr)
    bind('ResultIteratorDelete', None, ptr)
    bind('ResultIteratorConfidence', ct.c_float, ptr, integer)
    bind('ResultIteratorGetPageIteratorConst', ptr, ptr)
    bind('PageIteratorBoundingBox', integer, ptr, integer, *([ct.POINTER(integer)]*4))
    bind('ResultIteratorGetUTF8Text', ptr, ptr, integer)
    bind('ResultIteratorNext', integer, ptr, integer)
    bind('DeleteText', None, ptr)
    bind('MonitorCreate', ptr)
    bind('MonitorSetDeadlineMSecs', None, ptr, integer)
    bind('MonitorDelete', None, ptr)
    return lib


def _engine(lib, stack, hebrew=False):
    path = _HEBREW if hebrew else _ENGLISH
    stamp = _resources()[2 if hebrew else 1]
    _require(stamp and stamp == _stamp(path))
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as src:
        model = src.read(stamp[2]+1)
    _require(len(model) == stamp[2] and stamp == _stamp(path))
    if hebrew:
        _require(hashlib.sha256(model).hexdigest() == _HEBREW_SHA)
    handle = lib.TessBaseAPICreate()
    _require(handle)
    stack.callback(lib.TessBaseAPIDelete, handle)
    # OEM_LSTM_ONLY, no configs, PSM_AUTO without orientation detection.
    language = b'heb' if hebrew else b'eng'
    _require(lib.TessBaseAPIInit5(handle, model, len(model), language, 1,
                                   None, 0, None, None, 0, 1) == 0)
    lib.TessBaseAPISetPageSegMode(handle, 3)
    return handle


def _recognize(lib, handle, bitmap, dpi, deadline, level=_LINE):
    import ctypes as ct

    with ExitStack() as stack:
        monitor = lib.TessMonitorCreate()
        _require(monitor)
        stack.callback(lib.TessMonitorDelete, monitor)
        lib.TessBaseAPISetImage(handle, bitmap.buffer, bitmap.width, bitmap.height, 1, bitmap.stride)
        stack.callback(lib.TessBaseAPIClear, handle)
        lib.TessBaseAPISetSourceResolution(handle, dpi)
        remaining = int((deadline-time.monotonic())*1000)
        _require(remaining > 0)
        lib.TessMonitorSetDeadlineMSecs(monitor, remaining)
        _require(lib.TessBaseAPIRecognize(handle, monitor) == 0 and time.monotonic() < deadline)
        cursor = lib.TessBaseAPIGetIterator(handle)
        if not cursor:
            return []
        stack.callback(lib.TessResultIteratorDelete, cursor)
        output = []
        for _ in range(1024):
            _require(time.monotonic() < deadline)
            confidence = lib.TessResultIteratorConfidence(cursor, level)
            raw = lib.TessResultIteratorGetUTF8Text(cursor, level)
            if raw:
                try:
                    line = ct.string_at(raw).decode('utf8').strip()
                finally:
                    lib.TessDeleteText(raw)
                box = [ct.c_int() for _ in range(4)]
                position = lib.TessResultIteratorGetPageIteratorConst(cursor)
                if line and position and lib.TessPageIteratorBoundingBox(position, level, *box):
                    output.append((tuple(v.value for v in box), confidence, line))
            if not lib.TessResultIteratorNext(cursor, level):
                return output
        raise ValueError('data_empty')


def _overlaps(a, b):
    width = min(a[2], b[2])-max(a[0], b[0])
    height = min(a[3], b[3])-max(a[1], b[1])
    area = min((c[2]-c[0])*(c[3]-c[1]) for c in (a,b))
    return width > 0 and height > 0 and area > 0 and width*height*2 >= area


def _combine(english, hebrew):
    # Prefer the primary model unless a stronger Hebrew line overlaps it.
    # Never index two contradictory readings of the same printed line.
    chosen = [line for line in english if line[1] >= 72 and any(c.isalnum() for c in line[2])]
    changed = False
    for box, score, text in hebrew:
        if score < 78 or not re.search('[א-ת]{2}', text):
            continue
        matches = [line for line in chosen if _overlaps(box, line[0])]
        if any(score < line[1]+6 for line in matches):
            continue
        chosen = [line for line in chosen if line not in matches]
        chosen.append((box,score,text))
        changed = True
    if changed:
        chosen.sort(key=lambda line: (line[0][1], line[0][0]))
    text = '\n'.join(line[2] for line in chosen)
    _require(re.search(r'[a-zA-Zא-ת]{2}|[0-9]{3}', text))
    return text


def extract(path):
    """Yield page-bound chunks, failing closed on partial recognition."""
    import ctypes as ct
    from data_formats_docs import chunks

    try:
        lib = _library()
        import pypdfium2 as pdfium
        with ExitStack() as stack, pdfium.PdfDocument(path) as document:
            english = _engine(lib, stack)
            hebrew = None
            optional = bool(_resources()[2])
            _require(len(document))
            for i in range(len(document)):
                deadline = time.monotonic()+_PAGE_SECONDS
                with closing(document[i]) as page:
                    dimensions = page.get_size()
                    _require(all(math.isfinite(x) and x > 0 for x in dimensions))
                    scale = min(_DPI/72, (_MAX_SIDE-0.01)/max(dimensions))
                    dpi = max(70, round(scale*72))
                    with closing(page.render(scale=scale, grayscale=True, may_draw_forms=False,
                                             draw_annots=False)) as bitmap:
                        _require(bitmap.n_channels == 1 and 0 < bitmap.width <= _MAX_SIDE
                                 and 0 < bitmap.height <= _MAX_SIDE and bitmap.stride >= bitmap.width)
                        lines = _recognize(lib, english, bitmap, dpi, deadline)
                        alternatives = []
                        # Isolated uncertain symbols are common in tables and
                        # figure captions. Retry the alternate alphabet when
                        # a substantial fraction of the layout is uncertain.
                        weak = sum(score < 72 for _, score, _ in lines)
                        if optional and weak*4 >= len(lines):
                            if not hebrew:
                                try:
                                    hebrew = _engine(lib, stack, True)
                                except (ValueError, OSError):
                                    optional = False
                            if hebrew:
                                alternatives = _recognize(lib, hebrew, bitmap, dpi, deadline)
                text = _combine(lines, alternatives)
                _require(time.monotonic() < deadline)
                yield from chunks('page '+str(i+1), text)
    except (ImportError, AttributeError, OSError, RuntimeError, ValueError, OverflowError, ct.ArgumentError):
        raise ValueError('data_empty') from None
