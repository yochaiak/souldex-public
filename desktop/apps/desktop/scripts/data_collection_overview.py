"""Bounded discovery of mixed local grants. Use the existing readers and
per-document passage indexes without reconciling the full corpus index."""
from collections import Counter
from data_readers import DOCUMENTS, SUPPORTED, check, ident
from data_passages import search

MAX_TABLE_FILES = 80
MAX_TABLES = 40
MAX_DOCUMENTS = 6
MAX_DOCUMENT_BYTES = 8 * 1024**2


def select(files):
    formats, sizes = Counter(), Counter()
    structured, documents = [], []
    for i, file in enumerate(files):
        ext = file['name'].rpartition('.')[2].lower()
        check(ext in SUPPORTED and not file.get('live') and
              type(file.get('bytes')) is int and file['bytes'] >= 0, 'data_plan')
        formats[ext] += 1
        sizes[ext] += file['bytes']
        if ext in DOCUMENTS:
            documents.append((i, ext, file['bytes']))
        else:
            structured.append(i)
    check(structured and documents, 'data_plan')
    # Broad requests have no topic to rank. Prefer one readable-size file
    # per format, then fill remaining capacity in the broker's grant order.
    sample, used, seen = [], 0, set()
    for diverse in (True, False):
        for slot, ext, size in documents:
            if len(sample) >= MAX_DOCUMENTS:
                break
            if slot in sample or not size or used+size > MAX_DOCUMENT_BYTES or diverse and ext in seen:
                continue
            sample.append(slot)
            used += size
            seen.add(ext)
    selected = structured[:MAX_TABLE_FILES]
    meta = dict(files=len(files), tableFiles=len(structured), inspectedTableFiles=len(selected),
                documents=len(documents), selectedDocuments=len(sample),
                formats=[[ext,str(formats[ext]),str(sizes[ext])] for ext in sorted(formats)])
    return set(selected+sample), meta


def result(db, tables, meta, plan, out, cache, batch):
    structured = [t for t in tables if t['kind']=='table']
    docs = [t for t in tables if t['kind']=='document']
    check(structured and len(docs)<=meta['selectedDocuments'], 'data_coverage')
    schema, rows = [], []
    for tab in structured[:MAX_TABLES]:
        columns = [c for c in tab['columns'] if not (tab.get('generatedRow') and c['name']=='__row')]
        # Keep original field names. Large fields are omitted, not shortened
        # into a different identifier. Counts still refer to the full table.
        preview = [c for c in columns if len(c['name'].encode())<=160 and len(c['type'].encode())<=80][:8]
        n, = db.execute('SELECT count(*) FROM '+ident(tab['id'])).fetchone()
        schema.append(dict(id=tab['id'], columns=preview))
        rows.append([tab['id'],tab['name'],str(len(columns)),str(n)])
        out['warnings'].extend(tab['warnings'])
    meta.update(tables=len(structured), readableDocuments=len(docs), schema=schema)
    limited = (meta['inspectedTableFiles']<meta['tableFiles'] or len(rows)<len(structured) or
               meta['selectedDocuments']<meta['documents'] or len(docs)<meta['selectedDocuments'] or
               any(len(s['columns'])<int(r[2]) for s,r in zip(schema,rows)))
    if docs:
        evidence = dict(warnings=[], complete=True)
        # The per-file passage index leaves any existing full-collection
        # corpus untouched. This is extracted text only; no OCR claim.
        search(db, docs, dict(plan, kind='summary'), evidence, cache, batch)
        out['citations'] = evidence['citations']
        out['sources'] = evidence['sources']
        out['coverage'] = evidence['coverage']
        out['coverage']['documents'] = meta['selectedDocuments']
        limited |= evidence['limited']
        out['warnings'].extend(evidence['warnings'])
    out['warnings'].append('Extracted text only. Image-only content is excluded.')
    out.update(collectionOverview=meta, columns=['ID','Source','Fields','Rows'], rows=rows,
               matched=str(len(rows)), total=str(len(structured)), limited=limited,
               complete=out['complete'] and not limited, sql='count(*) per displayed structured table; selected document excerpts')
