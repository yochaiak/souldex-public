"""Local passage indexes and bounded, source-preserving document evidence."""
from collections import deque
import hashlib
from heapq import nsmallest
import json
from pathlib import Path
import re
import sqlite3
import tempfile
import unicodedata

from data_readers import check, ident, source_text_revision

MAX_PASSAGES = 48
EXCERPT = 600
INDEX_VERSION = 'passages-1'
TOKEN = re.compile(r'[^\W_]+')
# Hebrew vocalization and cantillation, and optional Arabic vowel marks.
# The source passage is always retained verbatim alongside its search index.
MARKS = re.compile(r'[\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670]')
PAGE = re.compile(r'^(page|slide) [0-9]+')
OFFSET = re.compile(r' · \+([0-9]+)$')
SOURCE_TOKEN = re.compile(r'(?:[^\W_]|[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670])+')
COMBINING_DIACRITICS = re.compile(r'[\u0300-\u036f]')


def normalize(text):
    # ASCII is unchanged by Unicode normalization and mark removal.
    if text.isascii():
        return text.lower()
    return MARKS.sub('', unicodedata.normalize('NFKC', text).casefold())


def match_token(text):
    # Match the unicode61 tokenizer's accent handling for Latin letters.
    if text.isascii():
        return text.lower()
    return COMBINING_DIACRITICS.sub('', unicodedata.normalize('NFD', normalize(text)))


def identity(tab):
    # A file can change its slot when another member of a folder is added.
    # The broker's revision includes the grant, physical identity and stamps.
    value = [INDEX_VERSION, tab['fileVersion'], tab['name']]
    revision = source_text_revision(tab['name'])
    if revision:
        value.append(revision)
    return hashlib.sha256(json.dumps(value).encode()).hexdigest()


class Sections:
    """Build representatives while streaming. Titles and repeated running
    headers should not monopolize a page. Keep a bounded history of words
    from nearby passages to promote new information and numeric evidence.
    """
    def __init__(self, db):
        self.db = db
        self.count = self.first = self.size = self.best = self.number = 0
        self.score = -1
        self.page = ''
        self.recent = deque(maxlen=16)

    def flush(self):
        if self.first:
            self.db.execute('INSERT INTO sections VALUES (?,?,?,?)',
                            (self.number, self.first, self.count, self.best))

    def add(self, location, text):
        page = PAGE.match(location)
        label = page[0] if page else ''
        boundary = not label and (self.count-self.first >= 15 or self.size >= 4096
                                  or text.lstrip().startswith('#'))
        if not self.first or label != self.page or boundary:
            self.flush()
            self.number += 1
            self.page, self.first, self.size, self.score = label, self.count+1, 0, -1
        self.count += 1
        self.size += len(text)
        # The score only selects an excerpt. Match counts come from FTS5.
        words = set(TOKEN.findall(text[:EXCERPT]))
        fresh = words.difference(*self.recent)
        score = min(len(fresh), 24)*3 + min(len(words), 16) + 4*any(w.isdecimal() for w in fresh)
        if score > self.score:
            self.score, self.best = score, self.count
        self.recent.append(words)
        return self.count, self.number


def build(conn, tab, path, version, batch):
    db = sqlite3.connect(path)
    try:
        db.execute('PRAGMA journal_mode=OFF')
        db.execute('PRAGMA cache_size=-8192')
        db.execute('CREATE TABLE metadata(version TEXT, passages INTEGER, sections INTEGER)')
        db.execute('CREATE TABLE passages(location TEXT, raw TEXT, section INTEGER)')
        db.execute('CREATE TABLE sections(id INTEGER PRIMARY KEY, first INTEGER, last INTEGER, best INTEGER)')
        db.execute("CREATE VIRTUAL TABLE words USING fts5(text, content='', tokenize='unicode61 remove_diacritics 2')")
        sections = Sections(db)
        cursor = conn.execute('SELECT location, text FROM '+ident(tab['id']))
        while rows := cursor.fetchmany(min(batch, 512)):
            records, index = [], []
            for location, text in rows:
                check(isinstance(location, str) and isinstance(text, str) and 0 < len(location) <= 120)
                clean = normalize(text)
                row, section = sections.add(location, clean)
                records.append((row, location, text, section))
                index.append((row, clean))
            db.executemany('INSERT INTO passages(rowid,location,raw,section) VALUES (?,?,?,?)', records)
            db.executemany('INSERT INTO words(rowid,text) VALUES (?,?)', index)
        sections.flush()
        check(sections.count, 'data_empty')
        db.execute('INSERT INTO metadata VALUES (?,?,?)', (version, sections.count, sections.number))
        db.commit()
    finally:
        db.close()


def read_index(path, version):
    db = sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA query_only=ON')
        row = db.execute('SELECT passages,sections FROM metadata WHERE version=?', (version,)).fetchone()
        if not row or not (0 < row[1] <= row[0]):
            raise sqlite3.DatabaseError('data_invalid')
        return db, *row
    except Exception:
        db.close()
        raise


def fts(conn, tab, cache, batch):
    """Reuse unchanged partitions. A cancelled index never becomes visible."""
    key = identity(tab)
    dest = Path(cache) / ('fts-'+key+'.sqlite')
    check(not dest.is_symlink(), 'data_invalid')
    if dest.is_file():
        try:
            return read_index(dest, key)
        except sqlite3.DatabaseError:
            pass
    scratch = Path(conn.execute("SELECT current_setting('temp_directory')").fetchall()[0][0])
    temporary = scratch if scratch.is_absolute() and scratch.is_dir() and scratch.stat().st_dev == dest.parent.stat().st_dev else cache
    with tempfile.NamedTemporaryFile(dir=temporary, delete=False) as tmp:
        part = Path(tmp.name)
    try:
        build(conn, tab, part, key, batch)
        part.replace(dest)
    finally:
        part.unlink(missing_ok=True)
    return read_index(dest, key)


def spread(size, count):
    """Evenly spaced, 1-based positions including both boundaries."""
    count = min(size, count)
    if count == 1:
        return [1]
    return [1+i*(size-1)//(count-1) for i in range(count)]


def priority(rows):
    """Preserve broad coverage even when other files consume the budget."""
    if len(rows) <= 2:
        return rows
    order = [rows[0], rows[-1]]
    pending = deque([(0, len(rows)-1)])
    while pending:
        low, high = pending.popleft()
        if high-low > 1:
            middle = (low+high)//2
            order.append(rows[middle])
            pending.extend(((low, middle), (middle, high)))
    return order


def representative_rows(db, count, sections, budget):
    if count <= budget:
        return priority(list(range(1, count+1)))
    chosen = {}
    # First take a representative from each selected section. When there
    # is room, include first/last statements and fill gaps across the file.
    for section in spread(sections, min(sections, budget)):
        row = db.execute('SELECT best FROM sections WHERE id=?', (section,)).fetchone()
        check(row and 1 <= row[0] <= count)
        chosen[row[0]] = True
    for row in [1, count, *spread(count, budget)]:
        if len(chosen) >= budget:
            break
        chosen[row] = True
    return priority(sorted(chosen))


def excerpt(text, words):
    if len(text) <= EXCERPT:
        return 0, text
    # Keep the highest concentration of distinct query terms. Offsets refer
    # to the original string, never the normalized token representation.
    found = []
    if words:
        folded = {match_token(word) for word in words}
        for item in SOURCE_TOKEN.finditer(text):
            token = match_token(item[0])
            if token in folded:
                found.append((item.start(), token))
    start = 0
    if found:
        best, end, counts = 0, 0, {}
        for pos, word in found:
            while end < len(found) and found[end][0] < pos + EXCERPT - 120:
                token = found[end][1]
                counts[token] = counts.get(token, 0) + 1
                end += 1
            if len(counts) > best:
                best, start = len(counts), max(0, min(pos-60, len(text)-EXCERPT))
            counts[word] -= 1
            if not counts[word]:
                del counts[word]
    return start, text[start:start+EXCERPT]


def windows(text):
    """Split a long passage close to whitespace while retaining exact offsets."""
    start, spans = 0, []
    while len(text)-start > EXCERPT:
        stop = start+EXCERPT
        found = text.rfind(' ', stop-120, stop)
        if found >= 0:
            stop = found+1
        spans.append((start, text[start:stop]))
        start = stop
    spans.append((start, text[start:]))
    return priority(spans)


def citations(db, tab, row, words):
    value = db.execute('SELECT location,raw,section FROM passages WHERE rowid=?', (row,)).fetchone()
    check(value)
    location, raw, section = value
    spans = [excerpt(raw, words)] if words else windows(raw)
    prior = OFFSET.search(location)
    base = int(prior[1]) if prior else 0
    place = location[:prior.start()] if prior else location
    for offset, text in spans:
        label = place + (f' · +{offset+base}' if offset+base else '')
        proof = dict(id=tab['id'], name=tab['name'], location=label, text=text, section=section, passage=row)
        yield offset, proof, len(raw)


def search(conn, tables, plan, out, cache, batch):
    """Count all lexical matches before bounding evidence for the local model."""
    target = plan['table']
    docs, seen = [], set()
    for tab in tables:
        if tab['kind'] != 'document' or target not in ('*', '', tab['id']):
            continue
        key = identity(tab)
        if key not in seen:
            docs.append(tab)
            seen.add(key)
    check(docs, 'data_table')
    query = plan.get('terms', '')
    check(isinstance(query, str) and len(query) <= 4096, 'data_plan')
    words = [] if plan.get('kind') == 'summary' else list(dict.fromkeys(TOKEN.findall(normalize(query))))
    check(len(words) <= 64 and all(len(w) <= 256 for w in words), 'data_limit')
    summary = not words
    check(words or not query.strip() or plan.get('kind') == 'summary', 'data_plan')
    expression = ' OR '.join('"'+w+'"' for w in words)
    hits, total, matched, sections, matched_docs = [], 0, 0, 0, 0
    slots = min(len(docs), MAX_PASSAGES)
    selection = set(spread(len(docs), slots))
    for number, doc in enumerate(docs, 1):
        db, count, blocks = fts(conn, doc, cache, batch)
        try:
            total += count
            sections += blocks
            if summary:
                n = count
                positions = representative_rows(db, count, blocks, MAX_PASSAGES) if number in selection else []
                rows = [(row, 0) for row in positions]
            else:
                n = db.execute('SELECT count(*) FROM words WHERE words MATCH ?', (expression,)).fetchone()[0]
                rows = db.execute('SELECT rowid,rank FROM words WHERE words MATCH ? ORDER BY rank,rowid LIMIT ?',
                                  (expression, MAX_PASSAGES))
            if n:
                matched_docs += 1
            matched += n
            # Interleave documents before taking second/third passages from
            # any one file. Memory remains bounded across very large folders.
            for i, (row, rank) in enumerate(rows):
                for fragment, (offset, proof, length) in enumerate(citations(db, doc, row, words)):
                    priority_key = (i+fragment*len(positions) if summary else i, rank, number, row, offset)
                    hits.append((priority_key, proof, length))
            hits = nsmallest(MAX_PASSAGES, hits, key=lambda item: item[0])
        finally:
            db.close()
    if summary:
        # Once the cross-file allocation is settled, restore reading order.
        hits.sort(key=lambda item: item[0][2:])
    used = [docs[i-1]['name'] for i in sorted({key[2] for key, *_ in hits})]
    shown_docs = len(used)
    shown_sections = len({(proof['id'], proof['section']) for _, proof, _ in hits})
    lengths = {(proof['id'], proof['passage']): length for _, proof, length in hits}
    limited = matched > len(lengths) or sum(lengths.values()) > sum(len(proof['text']) for _, proof, _ in hits)
    coverage = dict(documents=len(docs), matchedDocuments=matched_docs, representedDocuments=shown_docs,
                    sections=sections, representedSections=shown_sections, passages=total, matchedPassages=matched)
    operation = 'Hierarchical excerpts' if summary else 'FTS5 · '+expression
    out.update(citations=[h[1] for h in hits], matched=str(matched), total=str(total),
               limited=limited, sources=used, parameters=words, coverage=coverage,
               sql=operation+' · '+str(len(docs))+' documents')
    if limited:
        out['warnings'].append('Selected excerpts only. Counts refer to extracted passages.')
        if summary:
            out['complete'] = False
    if shown_docs < matched_docs:
        out['warnings'].append(f'Excerpts available from {shown_docs} of {matched_docs} matching documents.')
    if not matched:
        out['warnings'].append('No matching passages.')
