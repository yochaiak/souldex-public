"""Exact columns of one table, and a separate recomputation of its rules.

`read` turns a delimited file or a worksheet into exact integers for the
native search. `recheck` opens the source again and evaluates the rules found
there with decimal arithmetic. The two share the row iterator and never a
parsed number. Row numbers are those a spreadsheet shows for the file.
"""
from array import array
from collections import Counter
import csv
from datetime import date, datetime
from decimal import Context, Decimal, Inexact, InvalidOperation, Overflow, ROUND_HALF_EVEN
from fractions import Fraction
import hashlib
import io
from itertools import chain
import math
from pathlib import Path
import re
import unicodedata

from data_readers import check, Text, MIB

ROWS = 250_000
COLUMNS = 64
WIDTH = 2_048
HEAD = 24
CHUNK = 4_096
# An empty cell, and a cell that is not a value of its column's kind.
GAP, ODD = -(1 << 63), 1 - (1 << 63)
CACHE = 8_192
LARGEST = 10**18
PLACES = 12
# A decimal fraction with more digits than a double can hold came from one.
DIGITS, EXACT_PLACES = 15, 4
SHEETS = {'.xlsx', '.xlsm', '.xls', '.ods'}
DELIMITED = {'.csv', '.tsv'}
DAY = 86_400
EPOCH = date(1970, 1, 1).toordinal()

MARKS = dict.fromkeys(map(ord, '\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff'))
MISSING = {'', '-', '--', '—', '–', '.', '..', '...', '*', '**', '?', 'na', 'n/a', '#n/a', 'n.a.', 'null',
           'none', 'nan', 'nil', 'tbd', 'unknown', 'לא ידוע', 'אין', 'ל"ר', 'ל״ר'}
CURRENCY = r'(?:[$€£¥₪]|USD|EUR|GBP|ILS|NIS|ש"ח|ש״ח|שח)'
NUMBER = re.compile(
    r'(?P<open>\()?(?P<sign>[-+\u2212]?)\s?(?P<money>' + CURRENCY + r')?\s?(?P<inner>[-\u2212]?)'
    r'(?:(?P<whole>0|[1-9]\d*|[1-9]\d{0,2}(?:(?P<gap>[,\'\u00a0\u202f ])\d{3})(?:(?P=gap)\d{3})*)(?:\.(?P<part>\d*))?'
    r'|\.(?P<only>\d+))(?:[eE](?P<power>[-+]?\d{1,3}))?'
    r'\s?(?P<rate>%)?(?P<unit>' + CURRENCY + r')?(?P<after>-)?(?P<close>\))?')
ISO = re.compile(r'(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?)?(?:Z|\+00:?00)?')
WRITTEN = re.compile(r'(\d\d?)([/.-])(\d\d?)\2(\d{4})(?:,? (\d\d?):(\d\d)(?::(\d\d))?(?: ?([AP])M)?)?', re.I)
CLOCK = re.compile(r'(\d\d?):([0-5]\d)(?::([0-5]\d))?')


def clean(value):
    return value.translate(MARKS).strip()


def number(text):
    """(digits, decimals) of an exact decimal, or None."""
    found = NUMBER.fullmatch(text)
    if not found or bool(found['open']) != bool(found['close']) or found['money'] and found['unit']:
        return None
    signs = [found['open'], found['sign'] if found['sign'] != '+' else '', found['inner'], found['after']]
    if sum(map(bool, signs)) > 1:
        return None
    whole, part = found['whole'] or '0', (found['part'] or found['only'] or '').rstrip('0')
    if found['gap']:
        whole = whole.replace(found['gap'], '')
    digits, places = int(whole + part), len(part) + (2 if found['rate'] else 0) - int(found['power'] or 0)
    if not digits:
        return 0, 0
    if places < 0:
        if places < -30:
            return None
        digits, places = digits * 10**-places, 0
    while places and digits % 10 == 0:
        digits, places = digits // 10, places - 1
    return (-digits if any(signs) else digits), places


def ordinal(year, month, day):
    try:
        return date(year, month, day).toordinal() - EPOCH
    except ValueError:
        return None


def moment(text):
    """('time'|'written'|'clock', value), or None. Written dates keep their two
    leading numbers until the whole column shows which one is the month."""
    if found := ISO.fullmatch(text):
        year, month, day, hour, minute, second = (int(v or 0) for v in found.groups()[:6])
        days = ordinal(year, month, day)
        # Spreadsheets store a time as a rounded fraction of a day.
        part = float('0.' + (found[7] or '0'))
        if days is None or hour > 23 or minute > 59 or second > 59 or 0.01 < part < 0.99:
            return None
        return 'time', days * DAY + hour * 3600 + minute * 60 + second + round(part)
    if found := WRITTEN.fullmatch(text):
        first, mark, second, year = int(found[1]), found[2], int(found[3]), int(found[4])
        hour, minute, seconds = (int(v or 0) for v in found.group(5, 6, 7))
        if found[8]:
            if not 1 <= hour <= 12:
                return None
            hour = hour % 12 + (12 if found[8] in 'Pp' else 0)
        if hour > 23 or minute > 59 or seconds > 59 or not (0 < first < 32 and 0 < second < 32):
            return None
        # Dots are written day first.
        key = ((year * 100 + first) * 100 + second) * 10 + (mark == '.')
        return 'written', key * DAY + hour * 3600 + minute * 60 + seconds
    if found := CLOCK.fullmatch(text):
        hour, minute, second = (int(v or 0) for v in found.groups())
        return ('clock', hour * 3600 + minute * 60 + second) if hour < 1000 else None
    return None


def written(value, day_first):
    key, seconds = divmod(value, DAY)
    key, dotted = divmod(key, 10)
    key, second = divmod(key, 100)
    year, first = divmod(key, 100)
    days = ordinal(year, second, first) if day_first or dotted else ordinal(year, first, second)
    return None if days is None else days * DAY + seconds


def letters(n):
    out = ''
    while n:
        n, rest = divmod(n - 1, 26)
        out = chr(65 + rest) + out
    return out


# Rows ---------------------------------------------------------------------

def decoded(path):
    """Text encoding of a delimited file. Bytes that are not Unicode are read
    as Windows text, Hebrew when most letters are Hebrew."""
    with open(path, 'rb') as stream:
        start = stream.read(4)
        if start.startswith((b'\xff\xfe', b'\xfe\xff')):
            return 'utf-16'
        stream.seek(0)
        import codecs
        decoder = codecs.getincrementaldecoder('utf-8')()
        high = Counter()
        valid = True
        while block := stream.read(MIB):
            check(b'\0' not in block, 'data_encoding')
            if valid:
                try:
                    decoder.decode(block)
                except UnicodeDecodeError:
                    valid = False
            high.update(b for b in block if b >= 0xc0)
        if valid:
            try:
                decoder.decode(b'', True)
                return 'utf-8-sig'
            except UnicodeDecodeError:
                pass
    hebrew = sum(n for b, n in high.items() if 0xe0 <= b <= 0xfa)
    return 'cp1255' if 2 * hebrew > sum(high.values()) else 'cp1252'


def separator(sample, suffix):
    if suffix == '.tsv':
        return '\t'
    best = (0, 0, 0)
    choice = ','
    for mark in ',;\t|':
        try:
            widths = Counter(len(row) for row in csv.reader(io.StringIO(sample, newline=''), delimiter=mark) if row)
        except csv.Error:
            continue
        if widths:
            width, count = max(widths.items(), key=lambda item: (item[1], item[0]))
            score = (width > 1, count / sum(widths.values()), width)
            if score > best:
                best, choice = score, mark
    return choice


def delimited(file, suffix):
    """Records with their spreadsheet row numbers. A blank line is a row."""
    encoding = decoded(file['path'])
    # Fields are bounded so that one unclosed quote cannot absorb the file.
    csv.field_size_limit(4 * MIB)
    with open(file['path'], encoding=encoding, errors='replace', newline='') as stream:
        sample = stream.read(64 * 1024)
        more = stream.read(1)
        if more and '\n' in sample:
            sample = sample[:sample.rindex('\n') + 1]
        hint = re.match(r'sep=(.)\r?\n', sample)
        mark = hint[1] if hint else separator(sample, suffix)
        stream.seek(0)
        if hint:
            stream.readline()
        try:
            for row, cells in enumerate(csv.reader(stream, delimiter=mark), 1):
                yield row, cells
        except csv.Error:
            raise ValueError('data_record') from None


class Sheets:
    """Receives every visible worksheet from the shared spreadsheet reader."""
    def __init__(self, directory, take):
        self.directory, self.take = Path(directory), take

    def sheet_rows(self, name, source, stats):
        def rows():
            for row, record in source:
                yield row, [record.get(i) for i in range(1, max(record) + 1)]
        self.take(name, rows(), stats)


def tables(file, scratch, take):
    """Call take(name, rows, stats) for each table of one supported file."""
    suffix = Path(file['name']).suffix.lower()
    if suffix in DELIMITED:
        take('', delimited(file, suffix), Counter())
    else:
        check(suffix in SHEETS, 'data_rule_format')
        import data_formats
        prefix = file['name'] + ' · '
        data_formats.convert(file, suffix[1:], Sheets(
            scratch, lambda name, rows, stats: take(name.removeprefix(prefix), rows, stats)))


def filled(cells):
    return [(i, clean(c)) for i, c in enumerate(cells) if c is not None and clean(c)]


def labelled(row):
    """Positions whose number can be a column name: years, or 1, 2, 3 and so on."""
    whole = [(j, int(text)) for j, text in row if re.fullmatch(r'\d{1,4}', text)]
    steps = {b - a for (_, a), (_, b) in zip(whole, whole[1:])}
    return {j for j, n in whole if 1900 <= n < 2100 or steps == {1}}


def heading(head):
    """Index of the row that names the columns, or None.

    Titles above a table are narrower than its header. A header has words, or
    years, above cells that hold numbers.
    """
    shapes = [filled(cells) for _, cells in head]
    for i, row in enumerate(shapes[:-1]):
        below = [r for r in shapes[i + 1:i + 9] if r]
        dates = {j for r in below for j, text in r if moment(text)}
        words = {j for j, text in row if not number(text) and not moment(text)}
        names = words | labelled(row) | {j for j, text in row if moment(text) and j not in dates}
        if len(row) < 2 or not words or len(names) < len(row) or not below:
            continue
        width = sorted(map(len, below))[len(below) // 2]
        if 2 * len(row) < width:
            continue
        if any(number(text) and (j in words or j in names and j not in labelled(r)) or moment(text) and j in words
               for r in below for j, text in r):
            return i
    return None


def table_body(rows):
    """(header row number or 0, header cells, body rows)."""
    head = []
    for item in rows:
        head.append(item)
        if sum(bool(filled(cells)) for _, cells in head) == HEAD or len(head) == 4 * HEAD:
            break
    at = heading(head)
    if at is None:
        return 0, [], chain(head, rows)
    return head[at][0], head[at][1], chain(head[at + 1:], rows)


def titles(cells, width):
    """Column names as written, made distinct with spreadsheet letters."""
    names = []
    for i in range(width):
        raw = cells[i] if i < len(cells) and cells[i] is not None else ''
        name = re.sub(r'\s+', ' ', clean(''.join(' ' if unicodedata.category(c) == 'Cc' else c for c in raw)))
        names.append(name[:120] or letters(i + 1))
    counts = Counter(name.casefold() for name in names)
    return [f'{name} ({letters(i + 1)})' if counts[name.casefold()] > 1 else name for i, name in enumerate(names)]


# Reading ------------------------------------------------------------------

WIDE = Context(prec=160, rounding=ROUND_HALF_EVEN)
KINDS = ('', 'number', 'tail', 'time', 'written', 'clock', 'odd')
CODE = {kind: i for i, kind in enumerate(KINDS)}


def cell(raw):
    """(kind code, digits, decimals) of one cell."""
    text = clean(raw)
    if text.casefold() in MISSING:
        return 0, GAP, 0
    if value := number(text):
        digits, places = value
        if places > EXACT_PLACES and len(str(abs(digits))) > DIGITS:
            return CODE['tail'], GAP, 0
        return (CODE['number'], digits, places) if abs(digits) <= LARGEST and places <= 30 else (CODE['odd'], GAP, 0)
    if value := moment(text):
        return CODE[value[0]], value[1], 0
    return CODE['odd'], GAP, 0


class Column:
    """One column as digits, decimals and kinds until its type is known."""
    def __init__(self, before):
        self.digits = array('q', [GAP]) * before
        self.places = array('b', bytes(before))
        self.kinds = array('b', bytes(before))
        self.tails, self.known, self.text = [], {}, False
        self.seen = self.odd = self.stored = 0

    def extend(self, cells):
        if self.text:
            return
        known, base = self.known, len(self.digits)
        codes = []
        for i, raw in enumerate(cells):
            if raw is None:
                codes.append((0, GAP, 0))
                continue
            item = known.get(raw)
            if item is None:
                item = cell(raw)
                if len(known) < CACHE:
                    known[raw] = item
            if item[0] == 2:
                self.tails.append((base + i, clean(raw)))
            elif isinstance(raw, Text) and item[0] == 1:
                self.stored += 1
            codes.append(item)
        kinds, digits, places = zip(*codes)
        self.kinds.extend(kinds)
        self.digits.extend(digits)
        self.places.extend(places)
        self.seen += len(kinds) - kinds.count(0)
        self.odd += kinds.count(CODE['odd'])
        if self.seen > 2_000 and 2 * self.odd > self.seen:
            self.text = True
            self.digits = self.places = self.kinds = None
            self.known = self.tails = None


def tail(text, decimals):
    """A stored double, read at the decimals of its column when only binary
    rounding separates the two, and otherwise at fifteen digits."""
    value = Decimal(text)
    near = value.quantize(Decimal(1).scaleb(-decimals), context=WIDE)
    if abs(value - near) <= abs(value) * Decimal(2) ** -49:
        return near, True
    places = min(9, max(0, DIGITS - 1 - value.adjusted()))
    return value.quantize(Decimal(1).scaleb(-places), context=WIDE), False


def exact(column, name):
    """(kind, scale, base decimals, integers, counts), or a reason."""
    import numpy as np
    if column.text or not column.seen:
        return 'text' if column.seen else 'empty'
    kinds = np.frombuffer(column.kinds, dtype=np.int8)
    counts = {kind: int((kinds == code).sum()) for kind, code in CODE.items() if kind}
    numeric = counts['number'] + counts['tail']
    enough = 0.95 * column.seen
    if numeric >= enough:
        digits = np.frombuffer(column.digits, dtype=np.int64).copy()
        places = np.frombuffer(column.places, dtype=np.int8).astype(np.int64)
        good = kinds == CODE['number']
        digits[~good & (kinds != 0)] = ODD
        base = int(places[good].max()) if good.any() else 0
        scale = base
        tails, loose = {}, 0
        for position, text in column.tails:
            value, near = tail(text, base)
            loose += not near
            tails[position] = value
            scale = max(scale, -value.normalize().as_tuple().exponent)
        if scale > PLACES or 20 * loose > numeric:
            return 'precision'
        for gap in np.unique(places[good]):
            chosen = good & (places == gap)
            factor = 10 ** (scale - int(gap))
            if int(np.abs(digits[chosen]).max()) * factor > LARGEST:
                return 'large'
            digits[chosen] *= factor
        for position, value in tails.items():
            whole = int(value.scaleb(scale))
            if abs(whole) > LARGEST:
                return 'large'
            digits[position] = whole
        present = digits > ODD
        details = dict(odd=column.seen - numeric, tails=len(tails), stored=column.stored)
        if scale == 0 and dated(digits[present], name):
            days = {v: ordinal(v // 10000, v // 100 % 100, v % 100) * DAY for v in map(int, np.unique(digits[present]))}
            digits[present] = [days[int(v)] for v in digits[present]]
            return 'compact', 0, 0, digits, details
        return 'number', scale, base, digits, details
    for kind in ('time', 'clock'):
        if counts[kind] >= enough:
            digits = np.frombuffer(column.digits, dtype=np.int64).copy()
            digits[(kinds != CODE[kind]) & (kinds != 0)] = ODD
            return kind, 0, 0, digits, dict(odd=column.seen - counts[kind], tails=0, stored=0)
    if counts['written'] >= enough:
        digits = np.frombuffer(column.digits, dtype=np.int64).copy()
        digits[(kinds != CODE['written']) & (kinds != 0)] = ODD
        values = [int(v) for v in np.unique(digits) if v > ODD]
        firsts = {v // DAY // 1000 % 100 for v in values if not v // DAY % 10}
        seconds = {v // DAY // 10 % 100 for v in values if not v // DAY % 10}
        day_first, month_first = any(v > 12 for v in firsts), any(v > 12 for v in seconds)
        if day_first == month_first and firsts:
            return 'order'
        moments = {v: written(v, day_first) for v in values}
        if None in moments.values():
            return 'order'
        digits = np.array([moments.get(int(v), v) for v in digits], dtype=np.int64)
        return ('day_first' if day_first else 'written'), 0, 0, digits, dict(
            odd=column.seen - counts['written'], tails=0, stored=0)
    return 'text'


def dated(values, name):
    """Whether every integer is a calendar date written as YYYYMMDD."""
    import numpy as np
    if not len(values) or values.min() < 19000101 or values.max() > 21001231:
        return False
    if len(values) < 12 and not re.search('date|תאריך|yyyymmdd', name, re.I):
        return False
    return all(ordinal(v // 10000, v // 100 % 100, v % 100) is not None for v in map(int, np.unique(values)))


# Words that name a record or a place rather than a quantity.
IDENTIFIER = re.compile(
    r'(?:id|ids|uid|guid|uuid|oid|fid|gid|pid|rowid|objectid|zip|zipcode|zip4|postal|postcode|phone|telephone|fax|'
    r'latitude|longitude|geoid|fips|ssn|ein|npi|isbn|barcode|sku|upc|coordinate|coordinates|'
    r'מזהה|מק"ט|מקט|ת"ז|תז|ח"פ|חפ|מיקוד|טלפון|נייד|פקס|ברקוד)', re.I)
# These do so only at the end of a name, or alone, or first in Hebrew.
NUMBERED = re.compile(r'(?:no|num|nbr|number|#|code|codes|key|lat|lon|lng|long|קוד)', re.I)
CALENDAR = re.compile(
    r'(?:year|yr|fy|quarter|qtr|month|mon|week|weekday|day|dow|hour|minute|שנה|שנת|רבעון|חודש|שבוע|יום|שעה)', re.I)


def words(name):
    name = re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', name)
    return re.findall(r'[^\W\d_]+(?:"[^\W\d_]+)?|#|\d+', name.replace('״', '"').replace('׳', "'"))


def role(name, values):
    """'id', 'calendar', 'counter' or ''. Names decide, except for counters."""
    import numpy as np
    parts = words(name)
    if parts:
        joined = ' '.join(parts).casefold()
        if any(IDENTIFIER.fullmatch(w) for w in parts) and not re.search('total|count|amount|סכום|סה"כ', joined):
            return 'id'
        last = next((w for w in reversed(parts) if not w.isdigit()), '')
        if NUMBERED.fullmatch(last) or parts[0] == 'קוד':
            return 'id'
        # A plural after the word is a quantity: number of employees.
        if re.match(r"(?:מספר|מס'?) ", joined) and not re.search('(?:ים|ות)$', parts[1]):
            return 'id'
    present = values[values > ODD]
    if len(present) >= 5:
        steps = np.diff(present)
        if max((steps == 1).mean(), (steps == -1).mean()) >= 0.95:
            return 'counter'
    if parts and (CALENDAR.fullmatch(parts[-1]) or CALENDAR.fullmatch(parts[0]) and len(parts) <= 2):
        whole = present[:2_000]
        if len(whole) and whole.min() >= 0 and whole.max() <= 2_200:
            return 'calendar'
    return ''


def normal(text):
    text = unicodedata.normalize('NFKC', clean(text)).casefold()
    text = re.sub('[״“”„]', '"', re.sub("[׳’‘`]", "'", text))
    return re.sub(r'[\s_]+', ' ', text).strip()


FILLER = re.compile(
    r"(?:the|a|an|and|or|with|to|of|in|on|for|column|columns|field|fields|only|just|sheet|table|values?|"
    r"ו|את|של|עם|לבין|בין|רק|עמודה|עמודת|עמודות|העמודה|העמודות|שדה|השדה|שדות|השדות|ואת|וגם|ובין|"
    r"גיליון|הגיליון|בגיליון|טבלה|הטבלה|[ובלמשכה]{1,3}[-־])")
PREFIX = '(?:[ובלמשכה]{1,3}[-־]?)?'


def mentioned(phrase, names):
    """Columns named in a phrase, as [[name, indexes]], and unknown words.

    Exact names are matched first, the longest first. A remaining word or
    group of words can select every column whose name contains all of it.
    """
    left, found = f' {normal(phrase)} ', []
    # Names that match nothing are repeated the way they were typed.
    typed = {normal(w): w for w in re.findall(r'[^\s,;&+"\'?.!:()]+', clean(phrase))}
    keys = {}
    for i, name in enumerate(names):
        keys.setdefault(normal(name), []).append(i)
    for key in sorted((k for k in keys if k), key=len, reverse=True):
        hebrew = PREFIX if re.match('[א-ת]', key) else ''
        pattern = re.compile(rf'(?<![\w]){hebrew}["\']?{re.escape(key)}["\']?(?![\w])')
        if hit := pattern.search(left):
            found.append((hit.start(), [names[keys[key][0]], keys[key]]))
            left = left[:hit.start()] + ' ' + ';' * (hit.end() - hit.start() - 2) + ' ' + left[hit.end():]
    unknown = []
    for hit in re.finditer(r'[^,;&+]+', left):
        tokens = [t for t in re.findall(r'[^\s"\'?.!:()]+', hit[0]) if not FILLER.fullmatch(t)]
        for group in ([tokens] if tokens else []):
            choices = [i for i, name in enumerate(names)
                       if all(any(w == t or re.fullmatch(PREFIX + re.escape(w), t) for w in words(normal(name)) + [normal(name)])
                              for t in group)]
            name = ' '.join(typed.get(t, t) for t in group)
            if choices:
                found.append((hit.start(), [name, choices]))
            else:
                unknown.append(name)
    return [item for _, item in sorted(found, key=lambda v: v[0])], unknown


class Table:
    """One table read once: exact columns, row numbers and what was left out."""
    def __init__(self, name, rows, stats, progress, limit):
        self.name, self.stats = name, stats
        self.header, cells, body = table_body(rows)
        self.columns, self.sample, self.numbers = [], [], array('I')
        self.wide = False
        chunk, total = [], 0
        for row, record in body:
            if not any(c is not None and c.strip() for c in record):
                continue
            total += 1
            if total > limit:
                if not total % CHUNK:
                    progress('rules_read', limit, total)
                continue
            self.numbers.append(row)
            chunk.append(record)
            if len(self.sample) < 2_000:
                self.sample.append(record)
            if len(chunk) == CHUNK:
                self.take(chunk)
                chunk = []
                progress('rules_read', total, 0)
        if chunk:
            self.take(chunk)
        self.total = total
        self.names = titles(cells, len(self.columns))

    def take(self, chunk):
        before = len(self.numbers) - len(chunk)
        width = max(map(len, chunk))
        if width > WIDTH:
            width, self.wide = WIDTH, True
        while len(self.columns) < width:
            self.columns.append(Column(before))
        for j, column in enumerate(self.columns):
            column.extend([r[j] if j < len(r) else None for r in chunk])

    def cells(self):
        return sum(c.seen - c.odd for c in self.columns if not c.text)

    def label(self, kinds):
        """The first column that tells most rows apart and is not a quantity."""
        for j in range(len(self.columns)):
            if kinds.get(j) == 'number':
                continue
            values = [clean(r[j]) for r in self.sample if j < len(r) and r[j] is not None and clean(r[j])]
            if len(values) >= 0.9 * len(self.sample) and len(set(values)) >= 0.9 * len(values) and \
                    sum(map(len, values)) <= 60 * len(values):
                return j
        return None


def read(q, progress):
    """Exact integers of the requested table for the native search."""
    file, limit = q['file'], int(q['limit'])
    check(0 < limit <= ROWS, 'data_plan')
    wanted = normal(q.get('sheet') or '')
    found, listed = [], []

    def take(name, rows, stats):
        table = Table(name, rows, stats, progress, limit)
        listed.append(dict(name=name[:200], rows=table.total))
        check(len(listed) <= 1_000, 'data_limit')
        key = normal(name)
        score = (bool(wanted) and wanted == key, bool(wanted) and wanted in key, table.cells())
        if not found or score > found[0][0]:
            found[:] = [(score, table)]

    tables(file, q['scratch'], take)
    out = dict(version=q['version'], sheets=listed[:40], sheetCount=len(listed))
    if not found or not found[0][1].total:
        return out | dict(rows=0)
    score, table = found[0]
    if wanted and not score[1]:
        return out | dict(rows=0, unknownSheet=True)
    out |= dict(rows=len(table.numbers), total=table.total, header=table.header, sheet=table.name[:200],
                hidden=table.stats['hidden'], width=len(table.columns), wide=table.wide)
    named, unknown = mentioned(q['columns'], table.names) if q.get('columns') else ([], [])
    out['named'] = [dict(name=name[:120], columns=choices[:COLUMNS]) for name, choices in named[:16]]
    out['unknown'] = [name[:120] for name in unknown[:16]]
    # Columns of an earlier rule stay in even when only a request named them.
    asked = {j for _, choices in named for j in choices} | set(q.get('keep') or [])
    kept, left, kinds = [], [], {}
    for j, column in enumerate(table.columns):
        result = exact(column, table.names[j])
        if isinstance(result, str):
            left.append((j, result))
            continue
        kind, scale, base, values, details = result
        present = values[values > ODD]
        kinds[j] = 'number' if kind == 'number' else 'time'
        why = 'constant' if len(present) and (present == present[0]).all() else role(table.names[j], values)
        if why in ('id', 'counter'):
            kinds[j] = why
        if why in ('constant', 'id', 'counter') and (why == 'constant' or j not in asked):
            left.append((j, why))
            continue
        if kind == 'number':
            texts = [r[j] for r in table.sample if j < len(r) and r[j]]
            if 2 * sum('%' in text for text in texts) > len(texts):
                details['percent'] = True
        kept.append((j not in asked, j, dict(
            index=j, name=table.names[j], letter=letters(j + 1), kind=kind, scale=scale, base=base,
            role=why, missing=int((values == GAP).sum()), **details), values))
        column.digits = column.places = column.kinds = column.known = column.tails = None
    kept.sort(key=lambda item: item[:2])
    left += [(item[1], 'limit') for item in kept[COLUMNS:]]
    kept = sorted(kept[:COLUMNS], key=lambda item: item[1])
    # Dates share one unit. Days suffice when no column has a time of day.
    timed = [item for item in kept if item[2]['kind'] != 'number']
    unit = DAY if all(item[2]['kind'] != 'clock' and not (item[3][item[3] > ODD] % DAY).any() for item in timed) else 1
    path = Path(q['scratch']) / 'columns.bin'
    with open(path, 'xb') as stream:
        for _, _, details, values in kept:
            if details['kind'] != 'number' and unit == DAY:
                values = values.copy()
                values[values > ODD] //= DAY
            stream.write(values.astype('<i8').tobytes())
        stream.write(table.numbers.tobytes())
    reasons, label = Counter(why for _, why in left), table.label(kinds)
    # A named column comes first, so that its reason is never cut off.
    left.sort(key=lambda item: (item[0] not in asked, item[0]))
    return out | dict(columns=[item[2] for item in kept], unit='day' if unit == DAY else 'second', left=dict(reasons),
                      omitted=[dict(index=j, name=table.names[j], why=why) for j, why in left
                               if j in asked or why not in ('text', 'empty')][:60],
                      label=None if label is None else dict(index=label, name=table.names[label]))


# Recomputing --------------------------------------------------------------

EXACT = Context(prec=160, rounding=ROUND_HALF_EVEN, traps=[Inexact, InvalidOperation, Overflow])
MONEY = re.compile(CURRENCY)


def instant(text, kind):
    """Seconds since 1970, or since midnight, read with datetime."""
    try:
        if kind == 'clock':
            hour, minute, *second = map(int, text.split(':'))
            return hour * 3600 + minute * 60 + sum(second)
        if kind == 'time':
            value = datetime.fromisoformat(re.sub(r'(?:Z|\+00:?00)$', '', text))
        elif kind == 'compact':
            value = datetime.strptime(re.split(r'[.,]', text)[0], '%Y%m%d')
        else:
            day, _, rest = re.sub(',', '', text).partition(' ')
            order = '%d %m %Y' if kind == 'day_first' or '.' in day else '%m %d %Y'
            value = datetime.strptime(re.sub('[/.-]', ' ', day), order)
            if rest:
                half = re.search('[ap]m?$', rest, re.I)
                moments = [int(v) for v in re.findall(r'\d+', rest)] + [0]
                value = value.replace(hour=moments[0] % 12 + 12 * (half[0][0] in 'Pp') if half else moments[0],
                                      minute=moments[1], second=moments[2])
    except (ValueError, IndexError):
        return None
    since = value - datetime(1970, 1, 1)
    return since.days * DAY + since.seconds + round(since.microseconds / 1e6)


def decimal(text, details):
    """A cell as Decimal through its own reading of the notation, or None.

    `details` states how the column was read, so a disagreement between the
    two readings changes a count and withholds the answer.
    """
    text = clean(text)
    if text.casefold() in MISSING:
        return None
    kind = details['kind']
    if kind != 'number':
        value = instant(text, kind)
        return None if value is None else Decimal(value)
    body = MONEY.sub('', text, count=1).strip()
    negative = body.startswith('(') and body.endswith(')')
    if negative:
        body = body[1:-1].strip()
    percent = body.endswith('%')
    if percent:
        body = body[:-1].strip()
    if body.endswith('-') and not negative:
        negative, body = True, body[:-1]
    body = body.replace('\u2212', '-')
    if body.startswith('-') and not negative:
        negative, body = True, body[1:].strip()
    body = body.removeprefix('+').strip()
    whole = re.split('[.eE]', body)[0]
    if re.fullmatch(r"\d{1,3}(?:[,' \u00a0\u202f]\d{3})+", whole) and len(set(re.findall(r'\D', whole))) == 1:
        body = re.sub(r"[,' \u00a0\u202f]", '', whole) + body[len(whole):]
    if not re.fullmatch(r'(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d{1,3})?', body) or re.match(r'0\d', body):
        return None
    value = Decimal(body)
    if percent:
        value = value.scaleb(-2)
    if negative:
        value = -value
    if value and -value.normalize().as_tuple().exponent > EXACT_PLACES and \
            len(value.normalize().as_tuple().digits) > DIGITS:
        value = tail(str(value), details['base'])[0]
    return value


def plain(value):
    """Shortest decimal text of an exact Fraction, or 'n/d'."""
    value = Fraction(value)
    rest, twos, fives = value.denominator, 0, 0
    while rest % 2 == 0:
        rest, twos = rest // 2, twos + 1
    while rest % 5 == 0:
        rest, fives = rest // 5, fives + 1
    if rest != 1 or max(twos, fives) > 40:
        return f'{value.numerator}/{value.denominator}'
    places = max(twos, fives)
    digits = str(abs(value.numerator) * 10**places // value.denominator).zfill(places + 1)
    text = digits if not places else digits[:-places] + '.' + digits[-places:]
    return ('-' if value < 0 else '') + text


class Missing:
    """Looks for a part that a rule lacks: one more column of the file whose
    value is exactly the difference in most rows that disagree."""
    WATCHED, KEPT = 200, 2_000

    def __init__(self, used, kinds, width):
        self.used, self.kinds, self.width, self.rows, self.found = used, kinds, width, 0, {}

    def value(self, record, at):
        """The number in one cell of any column, also one that was left out."""
        details = self.kinds.get(at, dict(kind='number', base=0))
        if at >= len(record) or record[at] is None or details['kind'] != 'number':
            return None
        value = decimal(record[at], details)
        return None if value is None else Fraction(value)

    def see(self, record, difference):
        self.rows += 1
        size = plain(abs(difference))
        digits = re.sub(r'\D', '', size).strip('0')
        if '/' in size:
            return
        # A column that explains most rows is met among the first of them.
        for at in range(min(len(record), self.width)) if self.rows <= self.WATCHED else list(self.found):
            if at in self.used or at >= len(record) or re.sub(r'\D', '', record[at] or '').strip('0') != digits:
                continue
            value = self.value(record, at)
            if value is None or abs(value) != abs(difference):
                continue
            entry = self.found.setdefault(at, [0, 0, 0.0])
            entry[value != difference] += 1
            entry[2] += math.log(0.5) if len(digits) < 2 else (1 - len(digits)) * math.log(10)

    def column(self, following, count, names):
        """The column to name, or None where chance could explain the match.

        `following` is a sample of the `count` rows that follow the rule. A
        value of the column in such a row speaks against it, so the rule with
        the column must fit more rows than without it. The estimate of chance
        counts how rare a value is, how many digits agree, and how many
        columns were tried.
        """
        if not self.found:
            return None
        at, (same, opposite, weight) = max(self.found.items(), key=lambda item: (max(item[1][:2]), -item[0]))
        rows = max(same, opposite)
        filled = sum(at < len(r) and r[at] is not None and re.search('[1-9]', r[at]) is not None for r in following)
        ways = math.lgamma(self.rows + 1) - math.lgamma(rows + 1) - math.lgamma(self.rows - rows + 1)
        chance = math.log(len(names)) + ways + rows * math.log((filled + 1) / (len(following) + 2)) + weight
        if 2 * rows <= self.rows or filled * count >= rows * max(1, len(following)) or chance > math.log(0.1):
            return None
        return dict(index=at, name=names[at], letter=letters(at + 1), rows=rows, sign=1 if rows == same else -1)


def recheck(q, progress):
    """Evaluate every rule again on the source. Nothing here uses the integers
    or the row list of the native search."""
    columns, rules, unit = q['columns'], q['rules'], DAY if q['unit'] == 'day' else 1
    kinds, width = {c['index']: c for c in columns}, int(q['width'])
    limit, show, label = int(q['limit']), int(q['show']), q.get('label')
    check(0 < len(rules) <= 12 and 0 < limit <= ROWS and 0 <= show <= 200, 'data_plan')
    # Bytes that the listed rows may take in the answer.
    room = 192 * 1024
    plans = []
    for rule in rules:
        terms = [([int(c) for c in t['columns']], Decimal(t['n'])) for t in rule['terms']]
        used = sorted({c for factors, _ in terms for c in factors} | {int(rule['target'])})
        check(all(0 <= c < len(columns) for c in used), 'data_plan')
        plans.append(dict(terms=terms, used=used, target=int(rule['target']), constant=Decimal(rule['constant']),
                          denominator=Decimal(rule['denominator']), blank=bool(rule.get('blank')),
                          checked=0, skipped=0, hash=hashlib.sha256(), count=0, rows=[], widest=None, records=[],
                          missing=Missing({columns[c]['index'] for c in used}, kinds, width)))
    needed = sorted({c for plan in plans for c in plan['used']})
    done, names = [], []
    # Rows spread over the file, each with the rules it follows.
    sample, stride = [], 1

    def take(name, rows, stats):
        if done or name[:200] != q['sheet']:
            return
        done.append(name)
        header, cells, body = table_body(rows)
        check(header == q['header'], 'data_changed')
        names.extend(titles(cells, width))
        nonlocal room, sample, stride
        seen, known = 0, {c: {} for c in needed}
        multiply, add = EXACT.multiply, EXACT.add
        for row, record in body:
            if not any(c is not None and c.strip() for c in record):
                continue
            seen += 1
            if seen > limit:
                break
            if not seen % CHUNK:
                progress('rules_check', seen, q['rows'])
            values = {}
            for c in needed:
                at = columns[c]['index']
                raw = record[at] if at < len(record) else None
                if raw is None:
                    values[c] = None
                    continue
                cache = known[c]
                if raw in cache:
                    values[c] = cache[raw]
                    continue
                value = decimal(raw, columns[c])
                if value is not None and columns[c]['kind'] != 'number':
                    value /= unit
                if len(cache) < CACHE:
                    cache[raw] = value
                values[c] = value
            follows = set()
            for k, plan in enumerate(plans):
                known_values = [values[c] for c in plan['used']]
                if None in known_values:
                    empty = plan['blank'] and values[plan['target']] is not None and all(
                        values[c] is not None or blank(record, columns[c]['index']) for c in plan['used'])
                    if not empty:
                        plan['skipped'] += 1
                        continue
                total = plan['constant']
                for factors, n in plan['terms']:
                    part = n
                    for c in factors:
                        part = multiply(part, values[c] or Decimal(0))
                    total = add(total, part)
                plan['checked'] += 1
                gap = add(multiply(plan['denominator'], values[plan['target']]), -total)
                if not gap:
                    follows.add(k)
                    continue
                plan['hash'].update(f'{row},'.encode())
                plan['count'] += 1
                difference = Fraction(gap) / Fraction(plan['denominator'])
                if plan['widest'] is None or abs(difference) > abs(plan['widest'][1]):
                    plan['widest'] = (row, difference)
                if show and columns[plan['target']]['kind'] == 'number':
                    plan['missing'].see(record, difference)
                if len(plan['rows']) < show and room > 0:
                    shown = clean(record[label])[:80] if label is not None and label < len(record) and record[label] else ''
                    item = dict(
                        row=row, label=' '.join(shown.split()), expected=plain(Fraction(values[plan['target']]) - difference),
                        difference=plain(difference),
                        values=[None if values[c] is None else plain(Fraction(values[c])) for c in plan['used']])
                    plan['rows'].append(item)
                    plan['records'].append(record)
                    room -= 240 + sum(len(v or '') + 4 for v in item['values'])
            if not seen % stride:
                sample.append((record, follows))
                if len(sample) == 2 * Missing.KEPT:
                    sample, stride = sample[1::2], 2 * stride
        check(seen == q['rows'] or seen > limit, 'data_changed')

    tables(q['file'], q['scratch'], take)
    check(done, 'data_changed')
    for k, plan in enumerate(plans):
        near = plan['near'] = plan['missing'].column(
            [record for record, follows in sample if k in follows], plan['checked'] - plan['count'], names)
        for item, record in zip(plan['rows'], plan['records']) if near else ():
            value = plan['missing'].value(record, near['index'])
            item['near'] = None if value is None else plain(value)
    return dict(version=q['version'], rules=[dict(
        checked=p['checked'], skipped=p['skipped'], disagree=p['count'], digest=p['hash'].hexdigest(), used=p['used'], near=p['near'],
        rows=p['rows'], widest=None if p['widest'] is None else dict(row=p['widest'][0], difference=plain(p['widest'][1])),
    ) for p in plans])


def blank(record, at):
    return at >= len(record) or record[at] is None or clean(record[at]).casefold() in MISSING
