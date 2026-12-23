"""Document frequency over a set of literal phrases on one broker snapshot.

A document contributes at most one hit per phrase, even when separate
passages contain the terms. Only integer IDs cross between readers. Neither
passage contents nor a document-by-phrase matrix are retained in memory.
"""
from array import array
from contextlib import closing
import json
import re
import sqlite3

from data_passages import MAX_PASSAGES, TOKEN, normalize, match_token
from data_readers import check


DENSE_MIN_MATCHES = 4096


def parse(plan):
    text = plan.get('terms')
    check(plan.get('kind')=='search' and plan.get('table')=='*' and not plan.get('filters')
          and isinstance(text,str) and len(text)<=4096, 'data_plan')
    raw = re.findall(r'"([^"\r\n]{1,512})"', text)
    check(1<=len(raw)<=MAX_PASSAGES and text==' OR '.join('"'+s+'"' for s in raw), 'data_plan')
    tokens = [TOKEN.findall(normalize(s)) for s in raw]
    check(all(tokens) and sum(map(len,tokens))<=64 and all(len(t)<=256 for p in tokens for t in p)
          and len({tuple(map(match_token,p)) for p in tokens})==len(tokens), 'data_plan')
    return ['"'+ ' '.join(p) +'"' for p in tokens]


def identifiers(db, phrase):
    # An ID list per reader is bounded by the native manifest, not the
    # number of hits. Pack in SQLite to avoid a Python callback per posting.
    data, = db.execute('SELECT json_group_array(doc) FROM (SELECT DISTINCT rowid >> 32 AS doc '
                       'FROM terms WHERE terms MATCH ?)', (phrase,)).fetchone()
    return json.loads(data)


def postings(db, path, groups, readers):
    if readers==1:
        for group in groups:
            yield identifiers(db,group)
        return
    from concurrent.futures import ThreadPoolExecutor
    stamp, = db.execute('SELECT stamp FROM snapshot').fetchone()
    uri = path.resolve(strict=True).as_uri()+'?mode=ro'

    def read(phrase):
        with closing(sqlite3.connect(uri,uri=True)) as conn:
            conn.execute('PRAGMA trusted_schema=OFF')
            conn.execute('PRAGMA query_only=ON')
            conn.execute('PRAGMA temp_store=FILE')
            conn.execute('PRAGMA cache_size=-'+str(16384//readers))
            conn.execute('BEGIN')
            check(conn.execute('SELECT stamp FROM snapshot').fetchone()==(stamp,), 'data_changed')
            return identifiers(conn,phrase)

    # Never queue the whole query. Retain at most one wave of results.
    db.execute('PRAGMA cache_size=-1024')
    with ThreadPoolExecutor(max_workers=readers) as pool:
        for i in range(0,len(groups),readers):
            yield from pool.map(read,groups[i:i+readers])


def distribution(db, path, files, plan, out, threads):
    from data_corpus import STRIDE, cite

    groups = parse(plan)
    expr = ' OR '.join(groups)
    doc_count, errors, passages, sections, first_id, last_id = db.execute(
        'SELECT count(*), count(error), sum(passages), sum(sections), min(id), max(id) FROM docs').fetchone()
    check(doc_count==len(files) and passages>0,'data_no_text')
    matches, union = db.execute('SELECT count(*), count(DISTINCT rowid >> 32) FROM terms '
                                'WHERE terms MATCH ?', (expr,)).fetchone()
    readable = doc_count-errors
    # Parallelize only a broad search. On a small posting list even creating
    # another SQLite connection can cost more than the entire search.
    readers = max(1,min(4,threads,len(groups))) if matches>=32768 else 1
    # The primary key guarantees exact density when n distinct IDs span
    # 1..n. Use one 64-bit mask and one 32-bit insertion-order ID per
    # matched document on broad dense grants. Sparse IDs after a refresh
    # and rare matches retain the ordinary dictionary.
    dense = (DENSE_MIN_MATCHES <= union and 2*union >= doc_count and
             0 < doc_count <= 250_128 and first_id==1 and last_id==doc_count and
             array('I').itemsize >= 4 and len(groups)<=64)
    memberships = array('Q', [0])*(doc_count+1) if dense else {}
    order = array('I') if dense else None
    counts = []
    for i,ids in enumerate(postings(db,path,groups,readers)):
        check(len(ids)<=readable, 'data_coverage')
        counts.append(len(ids))
        bit = 1 << i
        if order is None:
            for doc in ids:
                memberships[doc] = memberships.get(doc,0) | bit
        else:
            for doc in ids:
                check(0 < doc <= doc_count, 'data_coverage')
                if not memberships[doc]:
                    order.append(doc)
                memberships[doc] |= bit
        del ids
    histogram = [readable-union]+[0]*len(groups)
    # A single global sum cannot detect counts swapped between two phrases.
    # Derive a second set of totals in document order, grouped by the number
    # of distinct phrases present. No source IDs need to enter the receipt.
    by_matches = [[0]*len(groups) for _ in groups]
    examples = [None]*len(groups)
    # Keep the dictionary's insertion order even when using dense storage.
    # The first matching document wins equal-sized witness ties.
    items = memberships.items() if order is None else ((doc,memberships[doc]) for doc in order)
    for doc,mask in items:
        n = mask.bit_count()
        histogram[n] += 1
        # Prefer examples which jointly witness the most requested phrases.
        while mask:
            bit = mask & -mask
            i = bit.bit_length()-1
            by_matches[i][n-1] += 1
            prior = examples[i]
            if prior is None or n>memberships[prior].bit_count():
                examples[i] = doc
            mask ^= bit
    check((len(memberships) if order is None else len(order))==union<=readable and sum(histogram)==readable and
          list(map(sum,by_matches))==counts and
          all(sum(col)==k*histogram[k] for k,col in enumerate(zip(*by_matches),1)), 'data_coverage')
    del items, memberships, order
    names = dict(files)
    scanned = {doc for doc, in db.execute(
        'SELECT doc FROM scan_attempts JOIN docs ON doc=docs.id WHERE error IS NULL')}
    if scanned:
        out['ocrDocuments'] = len(scanned)
        out['warnings'].append('OCR was used for scanned documents. Check the original pages for recognition errors.')
    if errors:
        out['complete'] = False
        out['warnings'].append(f'Skipped entries: {errors}')
        for slot,error in db.execute('SELECT slot,error FROM docs WHERE error IS NOT NULL ORDER BY slot LIMIT 8'):
            out['warnings'].append('Excluded document ('+error+'): '+names[slot]['name'])
    refs = []
    for doc,phrase in zip(examples,groups,strict=True):
        if doc is None:
            refs.append(None)
            continue
        slot, = db.execute('SELECT slot FROM docs WHERE id=? AND error IS NULL',(doc,)).fetchone()
        row, = db.execute('SELECT rowid FROM terms WHERE terms MATCH ? AND rowid BETWEEN ? AND ? '
                          'ORDER BY rowid LIMIT 1',(phrase,doc*STRIDE,(doc+1)*STRIDE-1)).fetchone()
        proof,_ = cite(db,row,slot,names[slot],TOKEN.findall(phrase),phrase)
        if doc in scanned:
            proof['ocr'] = True
        if proof not in out['citations']:
            out['citations'].append(proof)
        refs.append(out['citations'].index(proof)+1)
    shown = {c['id'] for c in out['citations']}
    represented = {(c['id'],c['section']) for c in out['citations']}
    out.update(frequency=dict(counts=counts,readable=readable,refs=refs,readers=readers,byMatches=by_matches),
               columns=['Distinct phrases','Documents'],rows=[[str(i),str(n)] for i,n in enumerate(histogram)],
               coverage=dict(documents=doc_count,matchedDocuments=union,representedDocuments=len(shown),
                             sections=sections,representedSections=len(represented),
                             passages=passages,matchedPassages=matches),
               limited=False,matched=str(matches),total=str(passages),
               sql='Distinct documents per phrase, grouped by number of different phrases matched',
               parameters=groups,sources=list(dict.fromkeys(c['name'] for c in out['citations'])))
