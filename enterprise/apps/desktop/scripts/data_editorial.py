"""Bounded, verbatim publication evidence from later pages of a PDF."""
from datetime import date
import re

from data_passages import EXCERPT, TOKEN, normalize

MONTHS = 'January February March April May June July August September October November December'.split()
US = r'([A-Za-z]{3,9} [0-9]{1,2}, [12][0-9]{3})'
HISTORY = re.compile(r'^Received: '+US+r'\n(?:Revised: '+US+r'\n)?(?:Accepted: '+US+
                     r'\n)?Published(?: online)?: '+US+r'(?=\n|$)', re.M)
SHORT = r'([0-9]{2}\.[0-9]{2}\.[0-9]{2})'
HOST = r'(?P<host>[A-Za-z0-9.-]{1,128})'
CITATION = re.compile(r'; accepted '+SHORT+r'; published '+SHORT+r'\nPlease cite as:\n[^\n]{1,240}\n'
                      r'(?P<title>(?:[^\n]{1,300}\n){1,6}?)[^\n]{2,96} (?P<year>[12][0-9]{3});'
                      r'[0-9]{1,6}:[A-Za-z0-9-]{1,32}\nURL: https?://'+HOST+
                      r'/[^\s<>]{1,256}\ndoi: (?P<doi>10\.[0-9]{4,9}/[-._;()/:A-Za-z0-9]{1,128})(?=\n|$)')
ORIGINAL = re.compile(r'(?<!\w)Originally\s+published\s+in\s+[^()]{2,140} \(https?://'+HOST+
                      r'/?\),\s+([0-9]{2}\.[0-9]{2}\.[12][0-9]{3})\.')


# Some journals put the publication history and DOI beside the final
# folio. Save that full block and its first-page counterpart, never a
# publication label or a year detached from the running article identity.
DAY = r'[0-9]{1,2} [A-Za-z]{3,9} [12][0-9]{3}'
RUNNING = r'[^\n]{2,160}, e[a-z0-9]{4,24} \([12]\d{3}\) '+DAY
TERMINAL = re.compile(r'^Submitted '+DAY+r'\n(?:Revised '+DAY+r'\n)?Accepted '+DAY+r'\nPublished '+DAY+
                      r'\n10\.\d{4,9}/[-._a-z0-9]{3,130}\n'+RUNNING+r' (\d{1,5}) of (\d{1,5})(?=\n|$)', re.M|re.I)
FRONT = re.compile(r'^'+RUNNING+r' 1 of \d{1,5}(?=\n|$)', re.M|re.I)


def terminal_pair(db,doc,slot,file,position,match,proof):
    from data_headings import front_pages
    if match[1]!=match[2] or int(match[2])!=position[0]:
        return []
    pages = front_pages(db,doc)
    if not pages or not pages.get(1):
        return []
    text = ''.join(part[5] for part in pages[1])
    candidates = list(FRONT.finditer(text))
    if len(candidates)!=1:
        return []
    start = candidates[0].start()
    _,_,section,ordinal,_,_ = next(p for p in reversed(pages[1]) if p[4]<=start)
    location = 'page 1'+(f' · +{start}' if start else '')
    front = dict(id=f't{slot}',name=file['name'],location=location,section=section,passage=ordinal,
                 text=candidates[0][0],bibliography='imprint')
    proof['editorial'] = 'history'
    return [front,proof]


def us_day(value):
    month, day, year = value.split()
    return date(int(year), MONTHS.index(month)+1, int(day[:-1]))


def paired(cite, original):
    if cite['host'].lower() != original['host'].lower():
        return False
    day, month, year = map(int, original[2].split('.'))
    released = date(year, month, day)
    day, month, short = map(int, cite[1].split('.'))
    accepted = date(year//100*100+short, month, day)
    return (accepted <= released and int(cite['year']) == year
            and cite[2] == released.strftime('%d.%m.%y'))


def evidence(db, doc, slot, file):
    from data_corpus import STRIDE, member_key, unpack
    if not file['name'].lower().endswith('.pdf') or not db.execute(
            'SELECT 1 FROM docs WHERE id=? AND slot=? AND stamp=? AND error IS NULL',
            (doc, slot, member_key(file).hex())).fetchone():
        return []
    rows = db.execute("SELECT rowid FROM terms WHERE terms MATCH 'published' "
                      "AND rowid BETWEEN ? AND ? LIMIT 25", (doc*STRIDE, (doc+1)*STRIDE-1)).fetchall()
    if len(rows) > 24:
        return []
    found = {}
    labels = 0
    for row, in rows:
        location, payload, section, ordinal = db.execute(
            'SELECT location,raw,section,ordinal FROM spans WHERE id=? AND doc=?', (row, doc)).fetchone()
        page = re.fullmatch(r'page ([1-9][0-9]*)(?: · \+([0-9]+))?', location)
        if not page or int(page[1]) <= 2:
            continue
        raw = unpack(payload)
        labels += len(re.findall(r'^(?:article )?(?:first )?published\b', raw, re.I|re.M))
        for kind, pattern in [('history', HISTORY), ('citation', CITATION), ('original', ORIGINAL), ('terminal', TERMINAL)]:
            for match in pattern.finditer(raw):
                if kind in found or len(match[0]) > EXCERPT or (not match.start() and page[2]):
                    return []
                if match.end() == len(raw) and db.execute(
                        'SELECT 1 FROM spans WHERE id=? AND doc=? AND section=?', (row+1, doc, section)).fetchone():
                    return []
                offset = int(page[2] or 0)+match.start()
                loc = 'page '+page[1]+(f' · +{offset}' if offset else '')
                found[kind] = ((int(page[1]), offset), match, dict(id=f't{slot}', name=file['name'],
                    location=loc, section=section, passage=ordinal, text=match[0], editorial=kind))
    if set(found) == {'terminal'}:
        if labels != 1:
            return []
        return terminal_pair(db,doc,slot,file,*found['terminal'])
    try:
        if set(found) == {'history'}:
            _, match, proof = found['history']
            days = [us_day(value) for value in match.groups() if value]
            return [proof] if days == sorted(days) else []
        if set(found) == {'citation', 'original'}:
            start, cite, first = found['citation']
            end, original, second = found['original']
            if start < end and end[0]-start[0] <= 1 and paired(cite, original):
                return [first, second]
    except ValueError:
        return []
    return []
