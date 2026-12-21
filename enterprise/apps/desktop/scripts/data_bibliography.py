"""Find bounded, verbatim journal fields in native PDF text.

Publication questions only. No year is selected here. The answer renderer
checks the title, editorial dates and full field shapes before use.
"""
import re

from data_headings import front_pages
from data_passages import EXCERPT

# These are locators, not rules for assigning a publication year.
VOLUME = re.compile(r'^[12]\d{3},\s*vol\.|^volume \d+\.\d+, [12]\d{3}$',re.I)
JOURNAL = re.compile(r'^[^\n]{2,160}(?:[12]\d{3};\s*\d+|, [12]\d{3}, \d+, \d+[-–]\d+|'
                     r'\([12]\d{3}\)\s*\d+:\s*e\d+| \d+:\d+[-–]\d+, [12]\d{3}$)', re.I)
ISSUE = re.compile(r'^(?:vol\. [IVXLCDM0-9]+\.|volume \d+, number |.{2,80} [12]\d{3} vol\. \d+ no\. )',re.I)
IDENTIFIER = re.compile(r'^(?:[A-Z ]{3,36} )?(?i:doi\s*:|https?://(?:dx\.)?doi\.org/)')
EDITORIAL = re.compile(r'^(?:(?:article history )?received\b.*\b)?accepted:?\s+(?:\d|[a-z]+ \d)',re.I)
SELF = re.compile(r'^(?:how to cite this(?: article)?|cite this article(?: as)?):[ \t]+',re.I|re.M)
DOI = re.compile(r'(?:doi:\s*(?:https?://doi\.org/)?|https?://doi\.org/)10\.\d{4,9}/\S+[ \t]*$',re.I|re.M)
DATE = r'\d{1,2} [A-Za-z]{3,9} [12]\d{3}'
SUBMISSION = re.compile(r'^Submitted: '+DATE+r'\n(?:Revised: '+DATE+r'\n)?Accepted: '+DATE+r'\nReferences(?=\n)',re.I)
FOLIO = re.compile(r'^[^\n]{3,140} \d+ of \d+\n[^\n]{2,200} https?://doi\.org/10\.\d{4,9}/\S+\Z',re.I|re.M)
COVER = re.compile(r'^[^\n]{2,140} https?://doi\.org/10\.\d{4,9}/\S+ 1 of \d+$',re.I)
MONTHLY = re.compile(r'^[A-Za-z]{3,9} [12]\d{3}, Vol \d+, No \d+$',re.I)


def fields(db,doc,slot,file):
    from data_corpus import STRIDE,unpack
    pages = front_pages(db,doc)
    if not pages or 1 not in pages:
        return []
    found = []

    def emit(kind,page,parts,start,text):
        if not 0<len(text)<=EXCERPT:
            return
        _,_,section,ordinal,_,_ = next(p for p in reversed(parts) if p[4]<=start)
        location = 'page '+str(page)+(f' · +{start}' if start else '')
        proof = dict(id='t'+str(slot),name=file['name'],section=section,passage=ordinal,
                     location=location,text=text,bibliography=kind)
        if proof not in found:
            found.append(proof)

    def citations(page,parts,raw):
        for match in SELF.finditer(raw):
            end = DOI.search(raw,match.end())
            if end and end.end()-match.start()<=EXCERPT:
                emit('citation',page,parts,match.start(),raw[match.start():end.end()])
            if len(found)>10:
                break

    # Inspect complete lines only. Offsets are in the original page,
    # including arbitrary boundaries between consecutive indexed chunks.
    for page,parts in pages.items():
        text = ''.join(p[5] for p in parts)
        lines = text.split('\n')
        offsets = [0]
        for line in lines:
            offsets.append(offsets[-1]+len(line)+1)
        for i,line in enumerate(lines):
            if len(found)>10:
                return []
            s = line.strip()
            if s.lower() in ('references','bibliography','מקורות'):
                break
            if not s or len(s)>EXCERPT:
                continue
            def block(kind,a,b):
                emit(kind,page,parts,offsets[a],'\n'.join(lines[a:b]))
            # Facing journal footers repeat the issue and publisher,
            # with a page number and (on the verso) a running title.
            limit = i+3+int(page==2)
            if (i>=2 and limit==len(lines) and MONTHLY.match(s) and lines[i-1]==lines[i+1]
                    and re.fullmatch(r'-{3,}',lines[i-1])):
                block('issue',i-2,limit)
            if page==2:
                if i<6 and JOURNAL.match(s):
                    block('imprint',0 if i==2 and lines[1].strip()=='2' else i,i+1)
                continue
            if i and VOLUME.match(s):
                block('imprint',i-1,i+2)
            elif ISSUE.match(s) and re.search(r'\b[12]\d{3}\b',s):
                paired = i and i==len(lines)-1 and COVER.match(lines[i-1]) and re.search(r' e\d+$',s)
                block('issue',i-1 if paired else i,i+1)
            elif i==0 and re.fullmatch(r'.{2,130} [1-9]\d{0,4} \([12]\d{3}\) e\d{4,14}',s):
                block('imprint',i,i+1)
            elif JOURNAL.match(s):
                adjacent = i+1<len(lines) and IDENTIFIER.match(lines[i+1].strip())
                # Keep the publisher's authorship declaration next to an
                # electronic imprint, distinct from a cited third party.
                declaration = adjacent and re.search(r': e\d+\.\d+$',s) and i+2<len(lines) and re.match(
                    r'^Copyright [12]\d{3} (?:the )?authors?\. Published by\b',lines[i+2],re.I)
                block('imprint',i,i+1+int(bool(adjacent))+int(bool(declaration)))
            elif EDITORIAL.match(s):
                block('history',i,i+1)
            elif IDENTIFIER.match(s) and (not i or not (JOURNAL.match(lines[i-1].strip()) or
                                                        VOLUME.match(lines[i-1].strip()))):
                block('identifier',i,i+1)
        if page==1:
            citations(page,parts,text)

    # An article may carry the complete submission record on the first
    # page of the references. Bind that record to the article's DOI and
    # pagination on the same page. Read at most two postings and one
    # final chunk, only when the front imprint has its own DOI and folio.
    if any(p['bibliography']=='issue' and COVER.match(p['text'].split('\n',1)[0]) for p in found):
        hits = db.execute("SELECT rowid FROM terms WHERE terms MATCH 'submitted AND accepted' "
                          "AND rowid BETWEEN ? AND ? LIMIT 2",(doc*STRIDE,(doc+1)*STRIDE-1)).fetchall()
        if len(hits)!=1:
            return []
        row = hits[0][0]
        loc,payload,section,ordinal = db.execute(
            'SELECT location,raw,section,ordinal FROM spans WHERE id=? AND doc=?',(row,doc)).fetchone()
        raw = unpack(payload)
        record = SUBMISSION.match(raw)
        if not record or loc!=f'page {section}' or section<=2:
            return []
        last,where,payload,n = db.execute('SELECT id,location,raw,ordinal FROM spans '
            'WHERE id BETWEEN ? AND ? AND doc=? AND section=? ORDER BY id DESC LIMIT 1',
            (row,row+8,doc,section)).fetchone()
        if last==row+8:
            return []
        end = unpack(payload)
        footer = FOLIO.search(end)
        place = re.fullmatch(loc+r'(?: · \+(\d+))?',where)
        if not place or not footer or (not footer.start() and place[1]):
            return []
        start = int(place[1] or 0)
        emit('history',section,[(row,loc,section,ordinal,0,raw)],0,record[0])
        emit('identifier',section,[(last,where,section,n,start,end)],start+footer.start(),footer[0])

    # A publisher may place the article's own citation at the end.
    # Search within this document's posting range and never walk the PDF.
    if not any(p['bibliography']=='citation' for p in found) and any(
            p['bibliography']=='imprint' and 'volume ' in p['text'].lower() for p in found):
        matches = db.execute("SELECT rowid FROM terms WHERE terms MATCH '\"cite this\"' "
                               "AND rowid BETWEEN ? AND ? LIMIT 5",(doc*STRIDE,(doc+1)*STRIDE-1)).fetchall()
        if len(matches)>4:
            return []
        for row, in matches:
            loc,payload,section,ordinal = db.execute(
                'SELECT location,raw,section,ordinal FROM spans WHERE id=?',(row,)).fetchone()
            m = re.fullmatch(r'page ([1-9]\d*)(?: · \+(\d+))?',loc)
            if not m or int(m[1])<=2:
                continue
            raw = unpack(payload)
            start = int(m[2] or 0)
            if m[2]:
                start += raw.find('\n')+1
                raw = raw.partition('\n')[2]
            for hit in SELF.finditer(raw):
                end = DOI.search(raw,hit.end())
                if end and end.end()<len(raw):
                    emit('citation',int(m[1]),[(row,loc,section,ordinal,start,raw)],
                         start+hit.start(),raw[hit.start():end.end()])
            if len(found)>10:
                return []
    if len(found)>10 or not any(p['bibliography'] in ('issue','imprint','citation') for p in found):
        return []
    return found
