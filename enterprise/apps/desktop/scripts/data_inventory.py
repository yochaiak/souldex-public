"""Bounded source inventories. File totals do not require opening a reader."""
from collections import Counter
from data_readers import check, SUPPORTED


def files(entries, plan, version, skipped):
    check(not plan.get('filters') and not plan.get('terms'), 'data_plan')
    counts, sizes = Counter(), Counter()
    for file in entries:
        ext = file['name'].rpartition('.')[2].lower()
        check(ext in SUPPORTED and not file.get('live') and
              type(file.get('bytes')) is int and file['bytes'] >= 0)
        counts[ext] += 1
        sizes[ext] += file['bytes']
    return dict(version=version, plan=plan, columns=['Format','Files','Bytes'],
                rows=[[ext,str(counts[ext]),str(sizes[ext])] for ext in sorted(counts)],
                matched=str(len(entries)), total=str(len(entries)), cached=False,
                limited=False, complete=not skipped, approximate=False, citations=[], sources=[],
                warnings=[f'Skipped entries: {skipped}'] if skipped else [],
                sql='count(files), sum(bytes) by extension', parameters=[])


def documents(db, selected, out):
    # Read only the small status relation. Never inflate a passage, create
    # a view per document, or build a second columnar copy for an overview.
    total, excluded, passages, sections = db.execute(
        'SELECT count(*),count(error),coalesce(sum(passages),0),coalesce(sum(sections),0) FROM docs'
    ).fetchone()
    readable = total-excluded
    scanned, = db.execute('SELECT count(*) FROM docs JOIN scan_attempts ON doc=id '
                          'WHERE error IS NULL').fetchone()
    check(total == len(selected) and 0 <= scanned <= readable <= sections <= passages, 'data_coverage')
    # Keep grant order even if the index was built in an earlier order.
    rows = db.execute('SELECT slot, passages FROM docs WHERE error IS NULL ORDER BY slot LIMIT 80')
    preview = {slot:n for slot,n in rows}
    names = {slot:f['name'] for slot,f in selected if slot in preview}
    check(len(names)==len(preview)==min(readable,80), 'data_coverage')
    if excluded:
        out['complete'] = False
        out['warnings'].append(f'Skipped entries: {excluded}')
        errors = dict(db.execute('SELECT slot,error FROM docs WHERE error IS NOT NULL ORDER BY slot LIMIT 8'))
        for slot,f in selected:
            if slot in errors:
                out['warnings'].append('Excluded document ('+errors[slot]+'): '+f['name'])
    if scanned:
        out['warnings'].append('OCR was used for scanned documents. Check the original pages for recognition errors.')
    else:
        out['warnings'].append('Extracted text only. Image-only content is excluded.')
    out.update(documentStats=dict(files=total,readable=readable,excluded=excluded,
                                  ocr=scanned,passages=passages,sections=sections),
               columns=['ID','Source','Passages'],
               rows=[['t'+str(slot),names[slot],str(n)] for slot,n in preview.items()],
               matched=str(len(preview)),total=str(readable),limited=readable>len(preview),
               sql='count(documents), sum(passages), sum(sections) from the local document index')
