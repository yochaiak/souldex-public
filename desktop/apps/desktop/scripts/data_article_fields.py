"""Bounded first-page authorship and two-page journal evidence."""
import re

from data_headings import article_text
from data_passages import EXCERPT

NAME = re.compile(r"[^\W\d_]+(?:[’'-][^\W\d_]+)*\.?(?: [^\W\d_]+(?:[’'-][^\W\d_]+)*\.?){1,10}")
AUTHOR_LABEL = r'(?:(?:[Aa]uthors?|מחברים?)\s*[:：]\s*)?'
# PDF text can retain an ORCID symbol's ID glyphs and superscript
# affiliation numbers. Accept those only as bounded suffixes to names
# that already agree in both ordered author metadata fields.
MARKER = r'\s*(?:(?:ID|ORCID)?[1-9]\d?(?:,\d{1,2})*|[*†‡☯]+)[*†‡☯]*'
SUFFIX = '(?:'+MARKER+')?'
JOURNAL = r"[^\W\d_](?:[^\W\d_]|[ .'’&/–-]){1,130}"
DOI = r'10\.\d{4,9}/[a-z0-9][-a-z0-9._;():/]*'
DATE = r'(?:[A-Za-z]{3,9} [1-9]\d?, [12]\d{3}|[1-9]\d? [A-Za-z]{3,9} [12]\d{3}|[12]\d{3}-\d{2}-\d{2})'
FOOTER = re.compile(r'(?P<journal>'+JOURNAL+r') \| https?://(?:dx\.)?doi\.org/(?P<doi>'+DOI+r')'
                    r'(?: (?P<date>'+DATE+r'))? (?P<page>[12]) / (?P<total>[1-9]\d{0,4})', re.I)


def author_names(value):
    if not isinstance(value, str) or not 0 < len(value) <= 2048 or any(not c.isprintable() for c in value):
        return
    names = [article_text(n) for n in value.split(',')]
    if not 1 <= len(names) <= 64 or len(set(names)) != len(names) or any(not NAME.fullmatch(n) for n in names):
        return
    return names


def author_metadata(reader):
    from defusedxml import ElementTree
    from defusedxml.common import DefusedXmlException
    info = reader.metadata
    authors = author_names(info.author if info else None)
    if not authors or '/Metadata' not in reader.trailer['/Root']:
        return
    stream = reader.trailer['/Root']['/Metadata']
    if stream.get('/Subtype') != '/XML':
        return
    raw = stream.get_data()
    if not 0 < len(raw) <= 65536:
        return
    try:
        root = ElementTree.fromstring(raw, forbid_dtd=True)
    except (ElementTree.ParseError, DefusedXmlException, LookupError):
        return
    rdf = '{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'
    creator = '{http://purl.org/dc/elements/1.1/}creator'
    fields = root.findall(f'{rdf}RDF/{rdf}Description/{creator}')
    if len(fields)!=1 or len(root.findall('.//'+creator))!=1 or len(fields[0])!=1:
        return
    collection = fields[0][0]
    entries = list(collection)
    # A Bag may carry one ordered list string. Multiple unordered
    # entries cannot establish authorship order.
    if (not entries or len(entries)>64 or
            collection.tag!=rdf+'Seq' and not (collection.tag==rdf+'Bag' and len(entries)==1) or
            any(e.tag!=rdf+'li' or len(e) or not isinstance(e.text,str) for e in entries)):
        return
    ordered = author_names(', '.join(e.text for e in entries))
    if ordered != authors:
        return
    # Distinguish explicitly separate ordered people from a single
    # comma-separated string, where commas may belong to a person's name.
    if len(entries)>1 and any(author_names(e.text)!=[name] for e,name in zip(entries,authors)):
        return
    if len(entries)>1 and len(entries)!=len(authors):
        return
    return dict(info=', '.join(authors), creators=[', '.join(author_names(e.text)) for e in entries])


def citation(slot, file, page, parts, start, text):
    _, _, section, ordinal, _, _ = next(p for p in reversed(parts) if p[4] <= start)
    return dict(id='t'+str(slot),name=file['name'],location=f'page {page}'+(f' · +{start}' if start else ''),
                section=section,passage=ordinal,text=text)


def byline_proof(slot, file, parts, heading_end, authors):
    if not authors:
        return
    names = author_names(authors['info'])
    raw = parts[0][5]
    gap = re.match(r'\n(?:[ \t]*\n){0,2}[ \t]*',raw[heading_end:])
    if not gap or gap.end()>64:
        return
    start = heading_end+gap.end()
    first = AUTHOR_LABEL+re.escape(names[0])
    if len(names)==1:
        pattern = re.compile(first+SUFFIX+r'$')
    else:
        conjunction = r'(?: and | ו[־-]? ?)'
        separator = SUFFIX+r'(?:,\s*| and | ו[־-]? ?)'
        if len(authors['creators'])==1:
            separator = '(?:'+MARKER+r',\s*|'+SUFFIX+conjunction+')'
        pattern = re.compile(first+separator+re.escape(names[1])+SUFFIX+r'(?=,| and | ו[־-]? |$)')
    # Only inspect the ordered byline immediately after the proven title.
    # Keep complete source lines, including a second name split over a line.
    for end in re.finditer(r'\n',raw[start:start+EXCERPT]):
        text = raw[start:start+end.start()]
        if not text or len(text.splitlines())>4:
            return
        if pattern.match(article_text(text)):
            return [citation(slot,file,1,parts,start,text)],dict(kind='firstAuthor',**authors)


def journal_page(slot,file,page,parts):
    raw = ''.join(p[5] for p in parts)
    lines = raw.split('\n')
    offsets = [0]
    for line in lines:
        offsets.append(offsets[-1]+len(line)+1)
    found = []
    for i,line in enumerate(lines):
        m = FOOTER.fullmatch(article_text(line))
        if not m:
            continue
        if int(m['page'])!=page or int(m['total'])<2:
            return
        # The standalone printed masthead and DOI/folio footer identify
        # the journal independently of bibliographic references.
        matches = [j for j in range(max(0,i-3),i)
                   if article_text(lines[j]).casefold()==m['journal'].casefold()]
        if len(matches)!=1:
            return
        start = offsets[matches[0]]
        text = raw[start:offsets[i]+len(line)]
        if not 0<len(text)<=EXCERPT:
            return
        found.append(((m['journal'].casefold(),m['doi'].lower(),m['date'],m['total']),
                      citation(slot,file,page,parts,start,text)))
    if len(found)==1:
        return found[0]


def journal_proof(slot,file,pages,heading_end):
    if 1 not in pages or 2 not in pages:
        return
    first = journal_page(slot,file,1,pages[1])
    second = journal_page(slot,file,2,pages[2])
    if not first or not second or first[0]!=second[0]:
        return
    location = first[1]['location']
    if ' · +' not in location or int(location.split(' · +')[1])<=heading_end:
        return
    return [first[1],second[1]],dict(kind='journal')
