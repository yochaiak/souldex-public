"""Exact top-k for local FTS5 OR searches with high-frequency terms.

The full OR supplies the counts, candidate scores and tie order. We may
skip scoring rows which can only match common terms, provided a strict
bound proves that none of them could reach the returned cutoff.
"""
from hashlib import sha256
from math import log


class Frequencies:
    """Bounded posting statistics for this exact collection revision.

    A query is never written to the index. Admit a digest only for a term
    already present in many passages. Absent or invalid entries require a
    new measurement. Only the collection owner may persist measurements.
    """
    CAPACITY = 4096
    # At small scales the extra SQLite writes cost more than reading
    # postings again. Keep those queries on the read-only path.
    MIN_PASSAGES = 16384

    def __init__(self, db):
        self.db = db
        self.stamp = None
        self.pending = {}

    def key(self, word):
        if self.stamp is None:
            self.stamp = self.db.execute('SELECT stamp FROM snapshot').fetchone()[0].encode()
        return sha256(self.stamp+b'\0'+word.encode()).digest()

    @staticmethod
    def check(key, count):
        return sha256(key+str(count).encode()).digest()[:16]

    def get(self, word, total):
        key = self.key(word)
        if key in self.pending:
            return self.pending[key]
        row = self.db.execute('SELECT hits,checksum FROM term_stats WHERE token=?', (key,)).fetchone()
        if row:
            n, checksum = row
            if type(n) is int and 0<n<=total and checksum==self.check(key,n):
                return n
        return None

    def record(self, word, total, count):
        if count>=2 and count*1000>=total:
            self.pending[self.key(word)] = count

    def commit(self):
        if not self.pending:
            return
        capacity = self.CAPACITY-self.db.execute('SELECT count(*) FROM term_stats').fetchone()[0]
        if capacity<=0:
            return
        rows = sorted(self.pending.items(),key=lambda pair:-pair[1])[:capacity]
        self.db.executemany('INSERT OR REPLACE INTO term_stats VALUES(?,?,?)',
                            ((key,n,self.check(key,n)) for key,n in rows))
        self.db.commit()
        self.pending.clear()


def baseline(db, expr, condition, tie, limit):
    return db.execute('SELECT rowid FROM terms WHERE terms MATCH ?'+condition+
                      ' ORDER BY bm25(terms), '+tie+' LIMIT ?', (expr, limit)).fetchall()


def contribution_bound(total, n):
    # Positive-IDF branch only, with the same saturation margin on every path.
    return 2.21*log((total-n+.5)/(n+.5))+3e-6


def bounded(db, expr, words, tie, limit, total, matches, frequencies=None):
    # Only optimize simple words whose query and unicode61 vocabulary
    # spellings coincide. All other searches keep the original scoring.
    if not 0<limit<=total or any(not w.isascii() or not w.isalnum() or w!=w.lower() for w in words):
        return None
    # Start with short words to discover overly broad candidates early.
    # A single token MATCH counts posting rows once each, including when
    # the word occurs several times within one passage.
    keep, common, upper, bound = [], [], 0, 0.
    for word in sorted(words,key=len):
        phrase = '"'+word+'"'
        count = frequencies.get(word,total) if frequencies is not None else None
        if count is None:
            count, = db.execute('SELECT count(*) FROM terms WHERE terms MATCH ?', (phrase,)).fetchone()
            if frequencies is not None:
                frequencies.record(word,total,count)
        if count*2 >= total:
            bound += 3e-6
            continue
        if count*8 >= total and total>=Frequencies.MIN_PASSAGES:
            common.append((phrase,count))
            continue
        upper += count
        if upper*3 > matches*2:
            return None
        keep.append(phrase)
    # The sum of individual posting counts can be too large even after
    # removing the zero-IDF words. For a broad query, try only the remaining
    # selective terms. First keep all terms below 25% frequency. When these
    # alone are too broad, try 12.5%. Both thresholds affect cost only.
    # Terms below 50% have positive IDF. Bound each contribution separately.
    # Scores still use the unmodified full query.
    combined = upper+sum(n for _,n in common)
    if combined*3>matches*2:
        narrow = upper+sum(n for _,n in common if n*4<total)
        for phrase,n in common:
            if n*4<total and narrow*3<=matches*2:
                keep.append(phrase)
                upper += n
            else:
                bound += contribution_bound(total,n)
    elif common:
        # Even a modest union can spend most of its time scoring rows
        # containing only one ubiquitous word. Remove the largest lists
        # first, since they also contribute the smallest score bounds.
        # Reserve a quarter of the log selectivity for headroom. This
        # cost heuristic cannot certify a result. Only the actual full
        # query score at the cutoff below can do that.
        upper = combined
        budget = 0.75*log(total/limit)
        for phrase,n in sorted(common, key=lambda row:-row[1]):
            cost = contribution_bound(total,n)
            if upper-n>=limit and bound+cost<=budget:
                bound += cost
                upper -= n
            else:
                keep.append(phrase)
    if not bound or not keep or upper < limit:
        return None
    anchors = ' OR '.join(keep)
    # Unary + keeps FTS5 on a single ordered traversal. A rowid lookup for
    # every candidate would repeatedly initialize full-query BM25 statistics.
    hits = db.execute('SELECT rowid,bm25(terms) AS score FROM terms WHERE terms MATCH ? '
        'AND +rowid IN (SELECT rowid FROM terms WHERE terms MATCH ?) '
        'ORDER BY score, '+tie+' LIMIT ?', (expr, anchors, limit)).fetchall()
    # SQLite ext/fts5/fts5_aux.c, fts5Bm25Function and fts5Bm25GetData.
    # For n>=N/2, IDF is floored at 1e-6. Otherwise it is the log ratio
    # above. Term-frequency saturation is strictly below 1+k1 (2.2).
    # Both bounds include a margin. Ties always fall back.
    if len(hits)==limit and hits[-1][1] < -bound:
        return [(row,) for row, _ in hits]
    return None


def top(db, expr, words, condition, tie, limit, total, matches, frequencies=None):
    if (not condition and len(words)>1 and matches>=max(limit*8,total//2)
            and expr==' OR '.join('"'+w+'"' for w in words)):
        if total<Frequencies.MIN_PASSAGES:
            frequencies = None
        hits = bounded(db,expr,words,tie,limit,total,matches,frequencies)
        if hits is not None:
            return hits
    return baseline(db,expr,condition,tie,limit)
