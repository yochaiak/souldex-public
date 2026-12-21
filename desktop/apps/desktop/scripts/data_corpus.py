"""One transactional, reusable full-text index per authorized collection.

Worker-only code. The file list comes from the native grant broker. There
are no caller-selected paths, network requests or document actions here.
"""
import hashlib
from contextlib import contextmanager
from functools import lru_cache
import importlib.util
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys
import time
import unicodedata
import zlib
import data_ocr

from data_formats_docs import passages, chunks
from data_passages import (MAX_PASSAGES, EXCERPT, TOKEN, OFFSET, PAGE, excerpt,
                           normalize, spread, match_token, SOURCE_TOKEN)
from data_readers import check, DOCUMENTS, MIB, source_text_revision

REVISION = 'collection-2'
# Keep compressed document text out of the coverage-counting scan.
# The upper 31 bits identify a document. Lower 32 bits are its ordinal.
# There is no dependency on the current grant's position in a folder.
STRIDE = 1 << 32
# Match a marker before testing Unicode word context. The second character
# in the lookbehind is the marker itself, which can never be a newline.
DISCRETIONARY = re.compile(r'[\xad\x02](?<=[^\W\d_].)(?:[ \t]*\n[ \t]*)?(?=[^\W\d_])')
QUOTED = re.compile(r'^"([^"\n]{1,512})"(?:\s+(?:(OR)\s+)?"([^"\n]{1,512})")?$')
PUBLICATION_FIELD = re.compile(
    r'(?:^|[|•·;\x02]|(?<!\S)/(?=[^\S\r\n])|(?:(?<=\d)|(?<=\d\.))(?=[^\S\r\n]))[^\S\r\n]*'
    r'(?P<label>(?:article )?(?:first )?published|advance (?:access|online) publication|available online|'
    r'(?:first |online |print )?publication (?:date|year)|'
    r'date of (?:first |online )?publication|(?:המאמר )?פורס(?:ם|מה)|(?:שנת|תאריך) ה?פרסום)(?=[\s:：–־-]|$)',
    re.I | re.M)
EXHIBIT = re.compile(r'^(?:(?:supplementary )?(?:table|figure|fig\.?|box|exhibit|appendix) (?:[a-z]?\d{1,4}|[a-z])|(?:טבלה|איור|תרשים|נספח) (?:\d{1,4}|[א-ת]{1,2}))(?=$|[\s.:：–—-])', re.I | re.M)
IMPRINT = re.compile(r'\([12]\d{3}\)[^\S\n]*\d+:\d+\b')


def candidates(files, plan):
    if not plan or plan.get('kind') not in ('search', 'summary') or plan.get('table') not in ('*', ''):
        return []
    # Grants contain broker-validated leaf names. Avoid constructing a path
    # object per source for each new question on a large, stable directory.
    selected = [(i, f) for i, f in enumerate(files) if not f.get('live')
                and (parts := f['name'].rpartition('.'))[0] and parts[2].lower() in DOCUMENTS]
    if (len(selected) >= 16 or plan.get('comparison')=='frequency' or QUOTED.fullmatch(plan.get('terms', '') or '')
            or any(f['name'].lower().endswith('.pdf') for _,f in selected)):
        return selected
    return []


def remove_discretionary_breaks(text):
    if '\xad' not in text and '\x02' not in text:
        return text
    return DISCRETIONARY.sub('', text)


def read_pdf(path):
    # Text layer only. No form initialization, active content or rendering.
    # Keep one page alive and release native resources even on cancellation.
    import pypdfium2 as pdfium
    with pdfium.PdfDocument(path) as document:
        for number in range(len(document)):
            page = document[number]
            try:
                layer = page.get_textpage()
                try:
                    check(layer.count_chars() <= 4*MIB, 'data_record_limit')
                    text = layer.get_text_bounded().replace('\r\n', '\n')
                finally:
                    layer.close()
            finally:
                page.close()
            yield from chunks('page '+str(number+1), remove_discretionary_breaks(text))


def stream_sha(stream):
    digest = hashlib.sha256()
    block = bytearray(128*1024)
    view = memoryview(block)
    while count := stream.readinto(block):
        digest.update(view[:count])
    return digest.digest()


@lru_cache(maxsize=1)
def pdf_content_decoder():
    # A content receipt is useful only for the same extraction/normalization
    # implementation. This is lazy: ordinary version-key hits load no decoder.
    try:
        helpers = Path(importlib.util.find_spec('pypdfium2').origin).parent
        raw = Path(importlib.util.find_spec('pypdfium2_raw').origin).parent
        scripts = Path(__file__).parent
        paths = [Path(__file__), scripts/'data_formats_docs.py', scripts/'data_passages.py',
                 helpers/'version.json', helpers/'version.py', helpers/'__init__.py',
                 raw/'version.json', raw/'version.py', raw/'__init__.py', raw/'bindings.py', raw/'libpdfium.dylib']
        helper_sources = sorted((helpers/'_helpers').glob('*.py'))
        internal_sources = sorted((helpers/'internal').glob('*.py'))
        if not {'document.py','page.py','textpage.py'}.issubset(p.name for p in helper_sources) or not internal_sources:
            return None
        paths += helper_sources + internal_sources
        code = hashlib.sha256(repr(('pdf-content-1', sys.version_info[:3],
                                    unicodedata.unidata_version, sqlite3.sqlite_version)).encode())
        for path in paths:
            with path.open('rb') as stream:
                code.update(stream_sha(stream))
        return code.hexdigest()
    except (AttributeError, TypeError, ValueError, OSError, ImportError):
        return None


def pdf_member(file):
    # Native IDs bind the selected grant and relative path. Do not merge
    # identical bytes at different logical members or carry proof to a new grant.
    ident = file.get('id')
    if (hasattr(os, 'O_NOFOLLOW_ANY') and isinstance(ident, str) and re.fullmatch(r'[a-f0-9]{32}', ident)
            and file['name'].lower().endswith('.pdf') and not file.get('live')):
        return hashlib.sha256((ident+'\0'+file['name']).encode()).digest()


def pdf_identity(meta):
    check(stat.S_ISREG(meta.st_mode), 'data_changed')
    return (meta.st_dev, meta.st_ino, meta.st_size, meta.st_mtime_ns, meta.st_ctime_ns)


@contextmanager
def pinned_pdf(file):
    # PDFium accepts a seekable stream. The hash and actual text decoder use
    # this one descriptor. A concurrent replacement or mutation stops the job;
    # the native broker separately checks the complete grant after execution.
    path = file['path']
    flags = os.O_NOFOLLOW_ANY | os.O_NONBLOCK | os.O_NOCTTY
    try:
        with open(path, 'rb', opener=lambda p, mode: os.open(p, mode | flags)) as source:
            before = pdf_identity(os.fstat(source.fileno()))
            check(before[2] == file['bytes'], 'data_changed')

            def unchanged():
                check(pdf_identity(os.fstat(source.fileno())) == before
                      and pdf_identity(os.lstat(path)) == before, 'data_changed')

            unchanged()
            digest = stream_sha(source)
            check(source.tell() == before[2], 'data_changed')
            unchanged()
            source.seek(0)
            try:
                yield source, digest
            finally:
                unchanged()
    except OSError:
        raise ValueError('data_changed') from None


def unpack(payload):
    decoder = zlib.decompressobj()
    raw = decoder.decompress(payload, 32*1024)
    check(decoder.eof and not decoder.unused_data, 'data_invalid')
    return raw.decode('utf8')


def initialize(path):
    check(not path.is_symlink(), 'data_invalid')
    db = sqlite3.connect(path)
    db.execute('PRAGMA trusted_schema=OFF')
    db.execute('PRAGMA cache_size=-16384')
    db.execute('PRAGMA temp_store=FILE')
    db.execute('PRAGMA synchronous=NORMAL')
    db.executescript("""
        CREATE TABLE IF NOT EXISTS snapshot(stamp TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS term_stats(token BLOB PRIMARY KEY, hits INTEGER,
            checksum BLOB) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY, stamp TEXT UNIQUE, slot INTEGER,
            passages INTEGER, sections INTEGER, error TEXT);
        CREATE TABLE IF NOT EXISTS pdf_content(doc INTEGER PRIMARY KEY, member BLOB NOT NULL,
            stamp TEXT NOT NULL, bytes INTEGER NOT NULL, digest BLOB NOT NULL, decoder TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS spans(id INTEGER PRIMARY KEY, doc INTEGER, location TEXT,
            raw BLOB, section INTEGER, ordinal INTEGER);
        CREATE INDEX IF NOT EXISTS by_doc ON spans(doc,ordinal);
        CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(text, content='',
            tokenize='unicode61 remove_diacritics 2');
    """)
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scan_attempts'").fetchone():
        # Upgrade an existing index without discarding its text layers.
        # Only previously unreadable documents need another pass.
        with db:
            db.execute('BEGIN')
            db.execute('CREATE TABLE scan_attempts(doc INTEGER PRIMARY KEY, engine TEXT NOT NULL)')
            db.execute("INSERT INTO scan_attempts SELECT id,'' FROM docs WHERE error='data_empty'")
    return db


def write_document(db, doc, source):
    position = section = size = 0
    last = None
    for location, raw in source:
        check(isinstance(raw, str) and 0 < len(location) <= 120 and '\0' not in raw)
        check(len(raw.encode()) < 32*1024, 'data_record_limit')
        page = PAGE.match(location)
        label = page[0] if page else ''
        if last != label or not label and (size >= 4096 or position % 16 == 0 or raw.lstrip().startswith('#')):
            section += 1
            size = 0
        last = label
        size += len(raw)
        position += 1
        check(position < STRIDE and doc < STRIDE//2, 'data_record_limit')
        row = doc*STRIDE + position
        db.execute('INSERT INTO spans(id,doc,location,raw,section,ordinal) VALUES (?,?,?,?,?,?)',
                   (row, doc, location, zlib.compress(raw.encode(), 1), section, position))
        db.execute('INSERT INTO terms(rowid,text) VALUES (?,?)', (row, normalize(raw)))
    check(position, 'data_empty')
    return position, section


def ingest(db, slot, file, key, replace=None):
    path = file['path']
    suffix = Path(file['name']).suffix.lower()[1:]
    check(Path(path).is_file() and Path(path).stat().st_size == file['bytes'], 'data_changed')
    doc = db.execute('INSERT INTO docs(id,stamp,slot) VALUES (?,?,?)', (replace, key, slot)).lastrowid
    db.execute('SAVEPOINT article')
    recognition = None
    proof = None
    try:
        if suffix == 'pdf':
            try:
                binding = pdf_member(file)
                decoder = pdf_content_decoder() if binding else None
                if decoder:
                    with pinned_pdf(file) as (source, digest):
                        result = write_document(db, doc, read_pdf(source))
                    proof = (binding, digest, decoder)
                else:
                    result = write_document(db, doc, read_pdf(path))
            except (ImportError, RuntimeError, ValueError) as exc:
                if str(exc).startswith('data_') and str(exc) not in ('data_empty','data_invalid'):
                    raise
                # Retry the original source with the portable text reader.
                # Never mix two extractions of a partially decoded document.
                db.execute('ROLLBACK TO article')
                try:
                    result = write_document(db, doc, passages(path, suffix))
                except ValueError as fallback:
                    if str(fallback)!='data_empty':
                        raise
                    db.execute('ROLLBACK TO article')
                    recognition = data_ocr.revision()
                    if not recognition:
                        raise
                    result = write_document(db, doc, data_ocr.extract(path))
        else:
            result = write_document(db, doc, passages(path, suffix))
        count, sections = result
        error = None
    except ValueError as exc:
        if str(exc) not in ('data_empty','data_encoding','data_locked','data_invalid','data_record_limit'):
            raise
        db.execute('ROLLBACK TO article')
        count = sections = 0
        error = str(exc)
    db.execute('RELEASE article')
    db.execute('UPDATE docs SET passages=?,sections=?,error=? WHERE id=?', (count, sections, error, doc))
    if recognition is not None:
        db.execute('INSERT INTO scan_attempts VALUES (?,?)', (doc,recognition))
    if proof is not None and error is None:
        binding, digest, decoder = proof
        db.execute('INSERT INTO pdf_content VALUES (?,?,?,?,?,?)',
                   (doc,binding,key,file['bytes'],digest,decoder))


def member_key(file):
    value = file['version']+'\0'+file['name']
    revision = source_text_revision(file['name'])
    if revision:
        value += '\0'+revision
    return hashlib.sha256(value.encode()).digest()


def manifest_stamp(files):
    # Preserve the serialized revision exactly, without building a second
    # manifest, a joined string and a UTF-8 copy for every warm search.
    seen = set()
    revision = hashlib.sha256()
    for slot, file in files:
        key = member_key(file)
        seen.add(key)
        revision.update(f'{slot}:{key.hex()}'.encode())
    check(len(seen)==len(files), 'data_duplicate')
    return revision.hexdigest()


class IndexPause(Exception):
    """A committed prefix, never a complete snapshot or an answer."""


def rekey_pdfs(db, files, keys, previous, stale, checkpoint, progress):
    if not db.execute('SELECT 1 FROM pdf_content LIMIT 1').fetchone():
        return
    # Metadata-only changes retain the same ordered member. Prefer direct
    # indexing for full PDF collections, with a small map for sparse slots.
    contiguous = all(index == slot for index, (slot, _) in enumerate(files))
    sparse = None if contiguous else dict(files)
    rebound = checked = 0
    for row, (doc, old, slot) in enumerate(previous):
        if old in keys or doc in stale:
            continue
        file = (files[slot][1] if 0 <= slot < len(files) else None) if contiguous else sparse.get(slot)
        binding = pdf_member(file) if file else None
        if not binding:
            continue
        proof = db.execute('''SELECT c.digest,c.decoder FROM pdf_content c JOIN docs d ON c.doc=d.id
                LEFT JOIN scan_attempts a ON a.doc=d.id
                WHERE d.id=? AND d.stamp=? AND d.slot=? AND d.error IS NULL AND d.passages>0
                  AND c.stamp=d.stamp AND c.member=? AND c.bytes=? AND a.doc IS NULL''',
                           (doc,old,slot,binding,file['bytes'])).fetchone()
        if not proof or not isinstance(proof[0], bytes) or len(proof[0]) != 32:
            continue
        decoder = pdf_content_decoder()
        if not decoder or decoder != proof[1]:
            continue
        current = member_key(file).hex()
        if db.execute('SELECT 1 FROM docs WHERE stamp=?', (current,)).fetchone():
            continue
        if not checked:
            progress('verify',0,0)
        with pinned_pdf(file) as (_, digest):
            same = digest == proof[0]
        # The number of eligible proofs is not known without a second
        # manifest pass. Count actual completed byte checks instead.
        checked += 1
        progress('verify',checked,0)
        if not same:
            continue
        check(db.execute('UPDATE docs SET stamp=? WHERE id=? AND stamp=?', (current,doc,old)).rowcount == 1,
              'data_changed')
        check(db.execute('UPDATE pdf_content SET stamp=? WHERE doc=? AND stamp=?', (current,doc,old)).rowcount == 1,
              'data_changed')
        previous[row] = (doc,current,slot)
        # Commit only matching proof and its new stamp together. The old
        # complete snapshot was already removed; no partial query is served.
        rebound += 1
        if rebound % checkpoint == 0:
            db.commit()


def sync(db, files, progress, checkpoint=16, pause=None, offset=0):
    # Published only after every file has a versioned result or an explicit
    # exclusion. The native broker verifies the full manifest again on return.
    stamp = manifest_stamp(files)
    stale = set()
    if db.execute('SELECT 1 FROM scan_attempts LIMIT 1').fetchone():
        stale = {row[0] for row in db.execute('SELECT doc FROM scan_attempts WHERE engine!=?',
                                              (data_ocr.revision(),))}
    if not stale and db.execute('SELECT 1 FROM snapshot WHERE stamp=?', (stamp,)).fetchone():
        return 0
    keys = {member_key(f).hex(): (i,f) for i,f in files}
    db.execute('DELETE FROM snapshot')
    db.execute('DELETE FROM term_stats')
    known = {}
    removed = added = 0
    previous = db.execute('SELECT id,stamp,slot FROM docs').fetchall()
    if not offset:
        rekey_pdfs(db, files, keys, previous, stale, checkpoint, progress)
    # A same-position replacement can keep the document ID after deleting
    # every old posting. This preserves slot tie order without a per-hit
    # SQL lookup. Reordered, sparse and interrupted grants use reconciliation.
    stable = (len(previous)==len(files) and all(i==slot for i,(slot,_) in enumerate(files))
              and all(0<=slot<len(files) and doc==slot+1 and (key not in keys or keys[key][0]==slot)
                      for doc,key,slot in previous))
    # An in-place refresh may decode many PDFs before the append loop.
    # Count intact documents across the whole grant, including later slots.
    # Incomplete cold imports still use the original single reconciliation.
    intact = None
    if pause is not None and (stable or stale):
        intact = sum(key in keys and doc not in stale for doc, key, _ in previous)
        if offset:
            check(intact == offset, 'data_changed')
    for doc, key, old in previous:
        if key in keys and doc not in stale:
            known[key] = doc
            if old != keys[key][0]:
                db.execute('UPDATE docs SET slot=? WHERE id=?', (keys[key][0], doc))
            continue
        for row, raw in db.execute('SELECT id,raw FROM spans WHERE doc=?', (doc,)):
            db.execute("INSERT INTO terms(terms,rowid,text) VALUES('delete',?,?)", (row, normalize(unpack(raw))))
        db.execute('DELETE FROM spans WHERE doc=?', (doc,))
        db.execute('DELETE FROM scan_attempts WHERE doc=?', (doc,))
        db.execute('DELETE FROM pdf_content WHERE doc=?', (doc,))
        db.execute('DELETE FROM docs WHERE id=?', (doc,))
        if stable and key not in keys:
            key = member_key(files[old][1]).hex()
        if key in keys:
            slot, file = keys[key]
            ingest(db, slot, file, key, replace=doc)
            known[key] = doc
            added += 1
            if intact is not None and intact + added < len(keys) and pause():
                db.commit()
                raise IndexPause(added, intact + added)
            progress('documents',len(known),len(files))
            # Preserve costly recognition work even for a small upgrade.
            if doc in stale:
                db.commit()
        removed += 1
        if removed % checkpoint == 0:
            db.commit()
    db.commit()
    completed = len(known)
    if offset:
        check(completed == offset + added and (not added or intact == offset), 'data_changed')
    for n, (key, (slot, f)) in enumerate(keys.items(), 1):
        if key not in known:
            ingest(db, slot, f, key)
            added += 1
            # A text decoder can retain native allocations after closing
            # the file. Resume from the last committed document, never
            # from an incomplete document or an unverified plan.
            completed += 1
            if pause is not None and completed < len(keys) and pause():
                db.commit()
                raise IndexPause(added, completed)
            if added % checkpoint == 0:
                db.commit()
        progress('documents', n, len(files))
    db.execute('INSERT INTO snapshot VALUES (?)', (stamp,))
    db.commit()
    return added


def parse(query):
    check(isinstance(query,str) and len(query)<=4096, 'data_plan')
    quoted = QUOTED.fullmatch(query.strip())
    groups = [query] if not quoted else [s for s in (quoted[1],quoted[3]) if s]
    tokens = [TOKEN.findall(normalize(s)) for s in groups]
    words = list(dict.fromkeys(x for group in tokens for x in group))
    check(all(tokens) and len(words)<=64 and all(len(w)<=256 for w in words), 'data_plan')
    if quoted:
        return words, ['"'+ ' '.join(g) +'"' for g in tokens], bool(quoted[2])
    return words, [' OR '.join('"'+w+'"' for w in words)], False


def adjoining_page(first, text, second):
    """Only continue text at its exact next character on the same page."""
    page = re.fullmatch(r'(page [12])(?: · \+(\d+))?', first)
    return bool(page and second == page[1]+' · +'+str(int(page[2] or 0)+len(text)))


def front_evidence(db, doc, hits, publication=False):
    # A short reference list can outscore the cover of its own source.
    # Look for complete heading lines in the same document as a search hit.
    # Keep the search counts unchanged. The answer verifier independently
    # checks the visible heading, location and publication field.
    targets = {group: tuple(match_token(t) for t in TOKEN.findall(group)) for group in hits}
    headings = {}
    dates = []
    prior = None
    for row, location, raw, section in db.execute('SELECT id,location,raw,section FROM spans '
            'WHERE doc=? AND section<=2 ORDER BY ordinal LIMIT 16', (doc,)):
        if not re.match(r'^page [12](?: |$)', location):
            continue
        text = unpack(raw)
        if publication and re.match(r'^page 1(?: |$)',location):
            for imprint in IMPRINT.finditer(text):
                if len(dates)<MAX_PASSAGES:
                    dates.append((row,'imprint',imprint.start()))
            if location=='page 1' and re.search(r'(?im)^available online\b',text[:240]):
                dates.append((row,'masthead',0))
            for label in re.finditer(r'(?im)^citation:[ \t]*\S',text):
                scope = text[label.start():label.start()+EXCERPT-4].lower()
                if (len(dates)<MAX_PASSAGES and 'accepted' in scope and 'doi' in scope and
                        re.search(r'\npublished:[^\n]+\n',scope)):
                    dates.append((row,'self-citation',label.start()))
                elif (len(dates)<MAX_PASSAGES and '\neditor:' in scope and '\npublished:' in scope
                      and 'doi' in scope):
                    # Keep the running header when a self-citation lacks
                    # a submission history. The renderer rechecks both
                    # dates, the title and the repeated article identifier.
                    start = max(0,label.start()-320)
                    header = re.search(r'(?m)^[^\n|]{2,100} \| https?://doi\.org/\S+ [^\n]{8,24} 1 / \d{1,4}$',
                                       text[start:label.start()])
                    if header and re.search(r'(?im)^published:[^\n]+\n',
                                           text[start+header.start():start+header.start()+EXCERPT-4]):
                        dates.append((row,'self-citation',start+header.start()))
        # Chunk boundaries are arbitrary. A label itself can straddle one.
        # Retain the row and codepoint offset where the label actually starts.
        prefix = ''
        if prior and row==prior[0]+1 and section==prior[3] and adjoining_page(prior[1],prior[2],location):
            prefix = prior[2][-EXCERPT:]
        for date in PUBLICATION_FIELD.finditer(prefix+text):
            if len(dates)>=MAX_PASSAGES:
                break
            if date.end('label')<=len(prefix):
                continue
            start = date.start('label')-len(prefix)
            if start < 0:
                dates.append((prior[0],date['label'],len(prior[2])+start))
            else:
                dates.append((row,date['label'],start))
        prior = (row,location,text,section)
        if len(headings)==len(targets):
            continue
        lines = text.splitlines(keepends=True)
        # Canonicalization is only a locator. Offsets are always measured
        # on the untouched original text, including tabs and line endings.
        tokens = [tuple(match_token(t[0]) for t in SOURCE_TOKEN.finditer(
            re.sub(r'^\s*(?:title|כותרת)\s*[:：]\s*', '', line, flags=re.I))) for line in lines]
        offset = 0
        for i, line in enumerate(lines):
            for group, target in targets.items():
                if group in headings or not tokens[i] or target[:len(tokens[i])]!=tokens[i]:
                    continue
                n, end = len(tokens[i]), offset+len(line)
                for j in range(i+1, len(lines)):
                    if n==len(target) or end-offset>=EXCERPT or target[n:n+len(tokens[j])]!=tokens[j]:
                        break
                    n += len(tokens[j])
                    end += len(lines[j])
                if n==len(target) and (row==hits[group] or db.execute(
                        'SELECT 1 FROM terms WHERE rowid=? AND terms MATCH ?', (row, group)).fetchone()):
                    headings[group] = (row, offset)
            offset += len(line)
    return headings, dates


def metadata_excerpt(text, start):
    # Reading order can place a page footer immediately after a labeled
    # field. Keep the exact prefix (including any subject or notice) and
    # end on a complete line. Never hide another publication field.
    end = text.find('\n', start)
    if end < 0 or not re.search(r'\b[12]\d{3}\b', text[start:end]):
        return text
    rest = text[end+1:].lstrip(' \t')
    # Print footers can omit the protocol and www prefix. Require a full
    # DNS name with a path so an abbreviation or a decimal cannot end the
    # citation. Keep scanning the entire suffix for conflicting fields.
    if not rest.lower().startswith(('https://', 'http://', 'www.', '©')) and not re.match(
            r'(?:[a-z0-9][a-z0-9-]{0,62}\.){1,8}[a-z]{2,63}/\S+', rest, re.I):
        return text
    if PUBLICATION_FIELD.search(rest) or re.search(
            r'published(?!\s+by\b)|publication|available online|posted date|retract|errat|corrig|correct|פרסום|פורס[םמ]|תיקון|משיכה', rest, re.I):
        return text
    return text[:end+1]


def metadata_window(db, row, location, raw, section, ordinal, focus, context=None):
    # Never concatenate independent excerpts. Require the same physical
    # document, section, page and exact next character on consecutive rows.
    def adjacent(delta):
        return db.execute('SELECT location,raw FROM spans WHERE id=? AND doc=? '
                          'AND section=? AND ordinal=?',
                          (row+delta,row>>32,section,ordinal+delta)).fetchone()

    terminal = False
    if focus+EXCERPT>len(raw) and raw.count('\n',focus)<2:
        after = adjacent(1)
        terminal = after is None
        if after and adjoining_page(location,raw,after[0]):
            raw += unpack(after[1])[:EXCERPT]
    prefix = 0
    if focus<EXCERPT and OFFSET.search(location) and '\n' not in raw[:focus]:
        before = adjacent(-1)
        if before:
            prior = unpack(before[1])
            if adjoining_page(before[0],prior,location):
                prefix = len(prior)
                raw = prior+raw
                focus += prefix

    # Include the start of a long multi-column row and its preceding
    # newline, so a clipped column cannot pass as a separate date.
    offset = min(max(0,focus-80),max(0,len(raw)-EXCERPT))
    boundary = max(0,raw.rfind('\n',0,focus))
    if focus-boundary < EXCERPT:
        offset = min(offset,boundary)
    if terminal and offset+EXCERPT==len(raw) and '\n' not in raw[focus:]:
        # The renderer conservatively ignores the last line of a full
        # window. At the physical end, omit the leading partial line so
        # the final complete field remains distinguishable from a cut.
        start = raw.find('\n',offset+1,focus)
        if start>offset:
            offset = start
    if context is None:
        # Preserve an explicit nearby exhibit heading. A publication
        # label in a table's rows must not appear as unattached metadata
        # simply because the usual 80-character prefix clipped the title.
        exhibits = list(EXHIBIT.finditer(raw,max(0,focus-400),focus))
        if exhibits:
            offset = min(offset,max(0,exhibits[-1].start()-1))
    if context=='self-citation':
        offset = max(0,focus-2)
    if context=='imprint' and location=='page 1' and focus<360:
        offset = 0
    text = raw[offset:offset+EXCERPT]
    if context=='imprint':
        # A journal identifier can follow its volume on the next line.
        # Preserve that line, including a trailing journal name. For a
        # footer keep a complete line within the excerpt budget.
        tail = text[focus-offset:]
        end = tail.find('\n')
        if end>=0 and re.match(r'(?i)https?://(?:dx\.)?doi\.org/',tail[end+1:]):
            end = tail.find('\n',end+1)
        if end>=0 and end+focus-offset+1<EXCERPT:
            text = text[:end+focus-offset+1]
    elif not context:
        text = metadata_excerpt(text,focus-offset)
    if offset<prefix:
        location,ordinal = before[0],ordinal-1
    else:
        offset -= prefix
    return location,ordinal,offset,text,len(text)<len(raw)


def cite(db, row, slot, file, words, phrase=None, focus=None):
    location, payload, section, ordinal = db.execute(
        'SELECT location,raw,section,ordinal FROM spans WHERE id=?', (row,)).fetchone()
    raw = unpack(payload)
    clipped = False
    if focus is not None and phrase is None:
        context = words[0] if words and words[0] in ('imprint','masthead','self-citation') else None
        location,ordinal,offset,text,clipped = metadata_window(db,row,location,raw,section,ordinal,focus,context)
    elif focus is not None:
        offset = min(max(0,focus-80),max(0,len(raw)-EXCERPT))
        text = raw[offset:offset+EXCERPT]
    else:
        offset, text = excerpt(raw, words)
    if focus is None and phrase and len(raw)>EXCERPT:
        target = [match_token(w) for w in TOKEN.findall(phrase)]
        occurrences = list(SOURCE_TOKEN.finditer(raw))
        values = [match_token(t[0]) for t in occurrences]
        # Prefer a complete line heading to a citation in a sidebar.
        best = (-1, -1)
        for i, item in enumerate(occurrences):
            if values[i:i+len(target)] == target:
                line = raw[raw.rfind('\n',0,item.start())+1:item.start()]
                best = max(best,(int(not line.strip()),item.start()))
        if best[1]>=0:
            offset = min(max(0,best[1]-40),len(raw)-EXCERPT)
            text = raw[offset:offset+EXCERPT]
    if offset:
        prior = OFFSET.search(location)
        if prior:
            offset += int(prior[1])
            location = location[:prior.start()]
        location += ' · +'+str(offset)
    return dict(id='t'+str(slot), name=file['name'], location=location, text=text,
                section=section, passage=ordinal), clipped or len(text)<len(raw)


def summary_budgets(lengths):
    """Share the excerpt budget and redistribute unused slots from short documents."""
    slots = [0]*len(lengths)
    remaining = MAX_PASSAGES
    for rank, i in enumerate(sorted(range(len(lengths)), key=lengths.__getitem__)):
        slots[i] = min(lengths[i], remaining//(len(lengths)-rank))
        remaining -= slots[i]
    return slots


def retrieve(db, files, plan, out, frequencies=None):
    # Most collections consist solely of documents in grant order. Avoid a
    # second per-file map for that case. Mixed and changed grants may be sparse.
    lookup = None if all(i==slot for i,(slot,_) in enumerate(files)) else dict(files)
    def source(slot):
        check(type(slot) is int and slot>=0 and (slot<len(files) if lookup is None else slot in lookup),
              'data_invalid')
        return files[slot][1] if lookup is None else lookup[slot]
    docs = db.execute('SELECT count(*),coalesce(sum(passages),0),coalesce(sum(sections),0),'
                      'count(error),max(id IS NOT slot+1) FROM docs').fetchone()
    check(docs[0] == len(files) and docs[1]>0, 'data_no_text')
    excluded = docs[3]
    recognized = set()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scan_attempts'").fetchone():
        recognized = {doc for doc, in db.execute(
            'SELECT doc FROM scan_attempts JOIN docs ON doc=docs.id WHERE error IS NULL')}
    if recognized:
        out['ocrDocuments'] = len(recognized)
        out['warnings'].append('OCR was used for scanned documents. Check the original pages for recognition errors.')
    if excluded:
        out['complete'] = False
        out['warnings'].append(f'Skipped entries: {excluded}')
        for slot, error in db.execute('SELECT slot,error FROM docs WHERE error IS NOT NULL ORDER BY slot LIMIT 8'):
            out['warnings'].append('Excluded document ('+error+'): '+source(slot)['name'])
    summary = plan['kind']=='summary' or not plan.get('terms','').strip()
    compare = plan.get('comparison') == 'overlap'
    publication = plan.get('comparison') == 'publication'
    article_field = plan.get('articleField')
    article = plan.get('articleTitle') == 1 or article_field
    check(not publication or plan['kind']=='search' and not summary and not plan.get('filters'), 'data_plan')
    check(not compare or not summary and not plan.get('filters'), 'data_plan')
    truncated = False
    citations = []
    seen = set()

    def emit(row, slot, words, phrase=None, focus=None):
        nonlocal truncated
        if (row in seen and not phrase and focus is None) or len(citations)>=MAX_PASSAGES:
            return
        ref, clipped = cite(db, row, slot, source(slot), words, phrase, focus)
        if row>>32 in recognized:
            ref['ocr'] = True
        if ref in citations:
            return
        seen.add(row)
        citations.append(ref)
        truncated |= clipped

    if summary:
        words, expression = [], 'Hierarchical excerpts'
        matches, found = docs[1], docs[0]-excluded
        selected = set(spread(found, MAX_PASSAGES))
        rows = db.execute('SELECT id,slot,passages FROM docs WHERE passages>0 ORDER BY slot')
        # Retain at most MAX_PASSAGES descriptors, even on a large grant.
        chosen = [row for i,row in enumerate(rows, 1) if i in selected]
        budgets = summary_budgets([n for _,_,n in chosen])
        for (doc,slot,n),budget in zip(chosen, budgets):
            for ordinal in spread(n, budget):
                row = db.execute('SELECT id FROM spans WHERE doc=? AND ordinal=?',(doc,ordinal)).fetchone()
                emit(row[0],slot,[])
    else:
        words, groups, either = parse(plan['terms'])
        expression = ' OR '.join(groups)
        distinct = len(groups)==2 and not either
        check(not (compare or publication) or either and len(set(groups))==2, 'data_plan')
        # AND at document scope, even when the phrases occur on different
        # pages. Materialize only integer document IDs, never source text.
        condition = ''
        if distinct or compare:
            db.execute('CREATE TEMP TABLE eligible(doc INTEGER PRIMARY KEY)')
            one = 'SELECT rowid >> 32 FROM terms WHERE terms MATCH ?'
            db.execute('INSERT INTO eligible '+one+' INTERSECT '+one, groups)
            if distinct:
                condition = ' AND (rowid >> 32) IN (SELECT doc FROM eligible)'
        # An exhausted short posting list is an exact count. For rare
        # titles, reuse the same row IDs for union, per-title coverage and
        # single-hit ranking. Overflow always returns to the full SQL path.
        small = {}
        if publication:
            for group in groups:
                rows = db.execute('SELECT rowid FROM terms WHERE terms MATCH ? LIMIT 17',(group,)).fetchall()
                if len(rows)>16:
                    small.clear()
                    break
                small[group] = rows
        if small:
            union = {row for rows in small.values() for row, in rows}
            matches,found = len(union),len({row>>32 for row in union})
            out['phraseDocuments'] = [len({row>>32 for row, in small[group]}) for group in groups]
        else:
            matches,found = db.execute('SELECT count(*),count(DISTINCT rowid >> 32) FROM terms '
                'WHERE terms MATCH ?'+condition,(expression,)).fetchone()
        if either and not small:
            # Compare each title against its own complete witness set. An
            # unrelated broad phrase can otherwise mask a unique match.
            left,right = (db.execute('SELECT count(DISTINCT rowid >> 32) FROM terms '
                                     'WHERE terms MATCH ?', (g,)).fetchone()[0] for g in groups)
            check(max(left,right) <= found <= left+right, 'data_coverage')
            out['phraseDocuments'] = [left,right]
        if compare:
            # Verify the counts against an independent document-level
            # INTERSECT and the OR result over all passages.
            both = db.execute('SELECT count(*) FROM eligible').fetchone()[0]
            check(both <= min(left,right) and left+right-both == found, 'data_coverage')
            out['overlap'] = dict(left=left,right=right,both=both,leftOnly=left-both,rightOnly=right-both)
        out['sql'] = 'FTS5 · '+(' AND (document) ' if distinct else ' OR ').join(groups)
        # Rank a bounded set before decompressing any passages. Grouping
        # after selection keeps common matches from consuming the whole budget.
        slots = dict(db.execute('SELECT id,slot FROM docs ORDER BY id')) if docs[4] else None
        # A reordered or extended grant can put new docs ahead of old IDs.
        # Break ties by manifest position so a rebuilt index agrees, even
        # when many equally ranked hits straddle the candidate boundary.
        tie = 'rowid'
        if slots:
            values = iter(slots.values())
            next(values)
            if any(left>=right for left,right in zip(slots.values(),values)):
                tie = '(SELECT slot FROM docs WHERE docs.id=(terms.rowid >> 32)),rowid'
        def ranked(expr):
            # Top-k selection should not visit the potentially very large
            # TEXT/BLOB table for each broad token match. Materialize only
            # integer IDs, and prefer complete headings over incidental hits.
            from data_ranking import top
            rows = small[expr] if expr in small and len(small[expr])<=1 else top(
                db,expr,words,condition,tie,MAX_PASSAGES*4,docs[1],matches,frequencies)
            hits = [(row,row>>32,slots[row>>32] if slots else (row>>32)-1) for row, in rows]
            if expr.count('"')==2:
                target = [match_token(t) for t in TOKEN.findall(expr)]
                def front(hit):
                    row = hit[0]
                    if row % STRIDE > 2:
                        return False
                    loc, payload = db.execute('SELECT location,raw FROM spans WHERE id=?',(row,)).fetchone()
                    if not re.match(r'^(?:page|line) [12](?: |$)',loc):
                        return False
                    return any([match_token(t) for t in TOKEN.findall(line)] == target
                               for line in unpack(payload).splitlines()[:20])
                hits.sort(key=front, reverse=True)
            return hits
        if len(groups)==2:
            best = {}
            ranks = [ranked(group) for group in groups]
            extra = {}
            if publication:
                from data_headings import recover
                for i,group in enumerate(groups):
                    if out['phraseDocuments'][i]:
                        continue
                    for row,slot,proof in recover(db,files,group):
                        doc = row>>32
                        if doc in extra or db.execute('SELECT 1 FROM terms WHERE terms MATCH ? '
                                'AND rowid BETWEEN ? AND ? LIMIT 1',(expression,doc*STRIDE,(doc+1)*STRIDE-1)).fetchone():
                            continue
                        extra[doc] = proof
                        ranks[i].append((row,doc,slot))
                        out['phraseDocuments'][i] = 1
                        found += 1
                        matches += 1
                if extra:
                    out['sql'] += ' + verified title headings'
            # Interleave the two ranked lists before enriching them with
            # dates. One common phrase must not crowd out a specific one.
            for i in range(max(map(len,ranks))):
                for group, hits in zip(groups,ranks):
                    if i<len(hits):
                        row,doc,slot = hits[i]
                        best.setdefault((doc,slot), {}).setdefault(group,row)
            supplemental = []
            for (doc,slot), hits in best.items():
                needs_both = distinct or compare and db.execute(
                    'SELECT 1 FROM eligible WHERE doc=?',(doc,)).fetchone()
                if needs_both and len(hits)!=len(set(groups)):
                    for group in groups:
                        if group not in hits:
                            hit = db.execute('SELECT rowid FROM terms WHERE terms MATCH ? AND rowid BETWEEN ? AND ? '
                                'ORDER BY bm25(terms),rowid LIMIT 1',(group,doc*STRIDE,(doc+1)*STRIDE-1)).fetchone()
                            if hit:
                                hits[group] = hit[0]
                if len(citations)+len(hits)>MAX_PASSAGES:
                    break
                headings, dates = front_evidence(db, doc, {} if doc in extra else hits,
                                                 publication) if either and not compare else ({}, [])
                first = len(citations)
                for group,row in hits.items():
                    if doc in extra:
                        seen.add(row)
                        citations.append(extra[doc])
                        truncated = True
                    elif group in headings:
                        front, offset = headings[group]
                        emit(front,slot,words,group,focus=offset)
                    elif (publication and doc not in recognized and len(hits)==1 and
                          out['phraseDocuments'][groups.index(group)]==1):
                        from data_headings import inline_title
                        inline = inline_title(db,doc,slot,source(slot),group)
                        if inline:
                            seen.add(row)
                            citations.append(inline)
                            truncated = True
                        else:
                            emit(row,slot,words,group)
                    else:
                        emit(row,slot,words,group)
                # Keep room for both title witnesses. Never compare from
                # a partially retained set of potentially conflicting dates.
                available = MAX_PASSAGES-len(citations)-len(supplemental)
                if publication and len(dates)>available-(2 if not first else 0):
                    for proof in citations[first:]:
                        proof['incompleteMetadata'] = True
                    continue
                for row,label,offset in dates:
                    emit(row,slot,[label],focus=offset)
                if (publication and doc not in recognized and len(citations)+len(supplemental)<MAX_PASSAGES and
                        any(out['phraseDocuments'][groups.index(group)]==1 for group in hits)):
                    if any(label=='imprint' for _,label,_ in dates):
                        from data_publication import corroborate
                        image = corroborate(db,doc,slot,source(slot))
                        if image:
                            supplemental.append(image)
                    elif source(slot)['name'].lower().endswith('.pdf') and all(
                            label.lower()=='published' for _,label,_ in dates):
                        from data_editorial import evidence
                        late = [] if dates else evidence(db,doc,slot,source(slot))
                        if not late:
                            from data_bibliography import fields
                            late = fields(db,doc,slot,source(slot))
                        if not late and headings and len(dates)==1:
                            from data_publication import numeric_citation
                            witness = numeric_citation(db,doc,slot,source(slot),citations[first:])
                            if witness:
                                late = [witness]
                        if not late and not dates:
                            from data_publication import corroborate
                            image = corroborate(db,doc,slot,source(slot),footer=True)
                            if image:
                                late = [image]
                        if not late and (not dates and headings or any(
                                c.get('headingMatch') for c in citations[first:])):
                            from data_issue import issue_header
                            header = issue_header(db,doc,slot,source(slot))
                            if header:
                                late = [header]
                        if len(citations)+len(supplemental)+len(late)<=MAX_PASSAGES:
                            supplemental.extend(late)
            if len(citations)+len(supplemental)<=MAX_PASSAGES:
                citations.extend(supplemental)
        else:
            used = set()
            rows = ranked(expression)
            for row,doc,slot in rows:
                if doc not in used:
                    emit(row,slot,words,expression if expression.count('"')==2 else None)
                    used.add(doc)
                if len(citations)>=MAX_PASSAGES:
                    break
            for row,doc,slot in rows:
                if article and len(citations)>=MAX_PASSAGES-(3 if article_field else 1):
                    break
                emit(row,slot,words)
            if article and found == 1 and out['complete'] and not recognized and rows:
                from data_headings import article_proof, tokens
                needle = tokens(plan['terms'])
                # A count alone is insufficient. Require the quoted phrase
                # in a retained excerpt of the one matching document.
                for i,ref in enumerate(citations):
                    seen_words = tokens(ref['text'])
                    if any(seen_words[k:k+len(needle)] == needle for k in range(len(seen_words))):
                        _, doc, slot = rows[0]
                        if ref['id'] == 't'+str(slot):
                            proof = article_proof(db, doc, slot, source(slot), article_field)
                            if proof:
                                heading, titles, evidence = proof
                                if not article_field or tokens(heading['text']) == needle:
                                    citations.append(heading)
                                    out['titleProof'] = dict(passage=i+1, heading=len(citations), **titles)
                                    if evidence:
                                        supplemental, fields = evidence
                                        fields['refs'] = list(range(len(citations)+1,len(citations)+len(supplemental)+1))
                                        citations.extend(supplemental)
                                        out['articleFieldProof'] = fields
                        break
    if (plan.get('pdfTable') == 1 and matches == 1 and len(seen) == 1 and
            out['complete'] and not recognized and len(citations) == 1):
        from data_pdf_table import collect
        row = next(iter(seen))
        slot = db.execute('SELECT slot FROM docs WHERE id=?', (row >> 32,)).fetchone()[0]
        proof = collect(db, row, slot, source(slot))
        if proof:
            citations = proof
    shown = len({c['id'] for c in citations})
    represented = len({(c['id'],c['section']) for c in citations})
    limited = matches>len(seen) or truncated or shown<found
    coverage = dict(documents=docs[0],matchedDocuments=found,representedDocuments=shown,
        sections=docs[2],representedSections=represented,passages=docs[1],matchedPassages=matches)
    out.update(citations=citations,matched=str(matches),total=str(docs[1]),limited=limited,
        sources=list(dict.fromkeys(c['name'] for c in citations)),parameters=words,coverage=coverage,
        sql=out.get('sql') or expression)
    if limited:
        out['warnings'].append('Selected excerpts only. Counts refer to extracted passages.')
        if summary:
            out['complete'] = False
    if shown<found:
        out['warnings'].append(f'Excerpts available from {shown} of {found} matching documents.')
    if not matches:
        out['warnings'].append('No matching passages.')


def search(files, plan, cache, version, skipped, progress, batch=32768, threads=1, pause=None, offset=0):
    path = Path(cache)/(REVISION+'.sqlite')
    out = dict(version=version,plan=plan,columns=[],rows=[],cached=False,sql='',parameters=[],
               complete=not skipped,warnings=[],citations=[],sources=[],approximate=False)
    if skipped:
        out['warnings'].append(f'Skipped entries: {skipped}')
    db = initialize(path)
    try:
        start = time.monotonic()
        # Follow the actual broker grant. Recovered and pressure-limited
        # runs commit smaller units. Widening a batch after a warm query
        # does not justify risking more uncommitted indexing work.
        checkpoint = min(16,max(4,batch//2048))
        if checkpoint < 16:
            db.execute('PRAGMA cache_size=-4096')
        try:
            added = sync(db, files, progress, checkpoint, pause, offset)
        except IndexPause as ready:
            return dict(version=version, resumeIndex=ready.args[0], committedFiles=ready.args[1],
                        ingestMs=round((time.monotonic()-start)*1000))
        out['indexCheckpoint'] = checkpoint
        out['ingestMs'] = round((time.monotonic()-start)*1000)
        progress('query', 0, 1)
        if plan['kind']=='overview':
            from data_inventory import documents
            documents(db,files,out)
        elif plan.get('comparison')=='frequency':
            from data_frequency import distribution
            distribution(db,path,files,plan,out,threads)
        else:
            from data_ranking import Frequencies
            frequencies = Frequencies(db)
            retrieve(db, files, plan, out, frequencies)
            frequencies.commit()
        out['indexedFiles'] = added
        out['indexBytes'] = path.stat().st_size
        if not out.get('ocrDocuments') and plan['kind']!='overview':
            out['warnings'].append('Extracted text only. Image-only content is excluded.')
        return out
    finally:
        db.close()
