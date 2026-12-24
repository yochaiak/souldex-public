"""Single native-broker request. Only bounded schema/result JSON leaves the job."""
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import sys
import tempfile
import time

for _k in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS','VECLIB_MAXIMUM_THREADS','MKL_NUM_THREADS'):
    os.environ[_k] = '1'
from data_readers import check, ident, MIB
import data_readers

MAX_OUTPUT = 384 * 1024
ENGINE = 'analytics-14'
def send(payload):
    raw = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',',':'))
    check(len(raw.encode()) <= MAX_OUTPUT, 'data_limit')
    print(raw, flush=True)


def digest(obj):
    return hashlib.sha256(json.dumps([ENGINE,obj], sort_keys=True).encode()).hexdigest()


def save(path, payload):
    raw = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    if len(raw.encode()) > MAX_OUTPUT:
        return
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as f:
        f.write(raw)
    os.replace(f.name, path)


def load(path):
    if not path.is_symlink() and path.is_file() and path.stat().st_size <= MAX_OUTPUT:
        try:
            return json.loads(path.read_bytes())
        except (ValueError,OSError):
            pass


def schema(tables, hint, version, skipped):
    # Stable table IDs survive ranking. A prompt can describe only a slice
    # of a wide source, whereas query execution always sees the full schema.
    from data_relation_hints import keywords
    terms, priorities = keywords(hint)

    def score(name):
        return len(terms.intersection(re.findall(r'[^\W_]+', name.casefold())))

    def relevance(tab):
        return priorities.get(tab['id'], 0), 4*score(tab['name']) + min(3,sum(score(c['name']) for c in tab['columns']))

    if len(tables) > 96 or priorities:
        tables = sorted(tables, key=relevance, reverse=True)
    views = []
    wide = False
    for t in tables[:96]:
        item = {k:v for k,v in t.items() if k!='fileVersion'}
        cols = t['columns']
        if len(cols)>160:
            wide = True
            cols = sorted(cols, key=lambda c:score(c['name']), reverse=True)
        item.update(columns=cols[:160],columnCount=len(cols))
        views.append(item)
    out = dict(tables=views,version=version,total=len(tables),skipped=skipped)
    if len(json.dumps(out).encode()) > MAX_OUTPUT-1024:
        views.sort(key=relevance, reverse=True)
        size = 1024
        for i, view in enumerate(views):
            size += len(json.dumps(view).encode())+2
            if size > MAX_OUTPUT:
                del views[i:]
                break
    check(views,'data_limit')
    out['partial'] = wide or len(views)<len(tables)
    return out


def required(file, index, plan):
    if not plan or plan.get('kind')=='overview':
        return True
    target = plan.get('table','')
    document = not file.get('live') and Path(file['name']).suffix.lower().lstrip('.') in data_readers.DOCUMENTS
    if plan.get('kind') in ('summary','search'):
        return document and target in ('','*',f't{index}')
    if document and plan.get('terms'):
        return True
    if plan.get('kind')=='investigate':
        return any(k.partition('_')[0]==f't{index}' for k in plan['tables'])
    if target=='*':
        return not document
    return any(isinstance(ref,str) and ref.partition('_')[0]==f't{index}'
               for ref in (target,plan.get('join')))


def peak_bytes():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform=='darwin' else 1024)


def inspection_result(out, start, cached):
    # Time the current request, including cache lookup and re-ranking.
    return dict(out, elapsedMs=int((time.monotonic()-start)*1000),
                peakBytes=peak_bytes(), cached=cached)


def bundled_catalog(tables, bundle, hint, version, skipped):
    out = schema(tables, hint, version, skipped)
    out['bundle'] = bundle
    # Reserve space for framing and timing. Trim only the schema preview,
    # never individual evidence or the per-record source bindings.
    while len(json.dumps(out, ensure_ascii=False).encode()) > MAX_OUTPUT-1024:
        if len(out['tables']) < 2:
            return None
        del out['tables'][len(out['tables'])//2:]
        out['partial'] = True
    return out


def frame(stream, limit):
    raw = stream.readline(limit)
    check(raw.endswith(b'\n'))
    return json.loads(raw)


def read_manifest(stream, info, names_only=False):
    # Only the local broker can supply this stream. Reject truncated,
    # oversized, mixed live/local or inconsistent lists before opening files.
    send({'requestManifest':True,'namesOnly':names_only})
    remaining = info['count']
    pdf = False
    while remaining:
        group = frame(stream, 4*MIB)
        check(isinstance(group,list) and 0 < len(group) <= min(256,remaining))
        remaining -= len(group)
        for item in group:
            if names_only:
                check(isinstance(item,str) and item.rpartition('.')[2].lower() in data_readers.DOCUMENTS)
                name = item
            else:
                check(isinstance(item,dict) and isinstance(item.get('name'),str) and not item.get('live'))
                name = item['name']
            pdf = pdf or name.lower().endswith('.pdf')
            yield item
    check(not stream.read(1) and info['pdf'] == pdf)


def document_catalog(names, count, hint, version, skipped):
    # Rank names in grant order and retain only the best 96. Never replace
    # native file slots with their positions in the preview.
    import heapq
    from data_relation_hints import keywords
    terms, priorities = keywords(hint)
    def score(pair):
        return priorities.get('t'+str(pair[0]), 0), len(terms.intersection(
            re.findall(r'[^\W_]+', pair[1].casefold())))
    top = heapq.nlargest(96, enumerate(names), key=score)
    tables = [dict(id='t'+str(i),name=name,kind='document',warnings=[],
                   columns=[dict(name=k,type='VARCHAR') for k in ('location','text')])
              for i,name in top]
    out = schema(tables,hint,version,skipped)
    out['total'] = count
    if len(out['tables']) < count:
        out.update(partial=True,hintKey=digest(hint))
    return out


def recheck(db, request, progress):
    """Regenerate one aggregate projection. Never accept SQL or relation names."""
    import decimal
    import datetime
    from data_query import comparison
    file, spec = request['file'], request['recipe']
    check(set(spec)=={'metrics','filters','header','binding','total','matched','values'},'data_plan')
    check(not file.get('live') and Path(file['name']).suffix.lower() in
          ('.csv','.tsv','.parquet','.arrow','.feather'), 'data_plan')
    tables = data_readers.register(db,file,'t0','',8192,progress)
    check(len(tables)==1 and tables[0]['id']=='t0' and tables[0]['kind']=='table' and
          tables[0].get('header') is spec['header'] and spec['header'] is not False,'data_schema')
    types = dict((name,kind) for name,kind,*_ in db.execute('DESCRIBE t0').fetchall())
    def field(item):
        key = item['column']
        check(key and key!='__row' and key in types and types[key]==item['type'],'data_schema')
        return ident(key)
    def numeric(kind):
        return re.fullmatch(r'U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|DECIMAL\(\d+,\d+\)',kind)
    conditions, args = [], []
    check(len(spec['filters'])<=16 and 0<len(spec['metrics'])<=64
          and spec['binding'] in ('literal','parameter'),'data_plan')
    for item in spec['filters']:
        check(set(item)=={'op','type','column','value'},'data_plan')
        col, op, value, kind = field(item),item['op'],item['value'],item['type']
        check(isinstance(value,str) and len(value)<=256,'data_filter')
        if op in ('is_null','not_null'):
            conditions.append(col+(' IS NULL' if op=='is_null' else ' IS NOT NULL'))
            continue
        if numeric(kind) and op!='contains':
            conditions.append(comparison(col,kind,op,value,args))
            continue
        if spec['binding']=='literal':
            if kind=='DATE':
                value=datetime.date.fromisoformat(value)
            elif kind=='BOOLEAN':
                check(value in ('TRUE','FALSE'),'data_filter')
                value=value=='TRUE'
            else:
                check(kind=='VARCHAR' and op in ('=','!='),'data_filter')
        args.append(value)
        ref='$'+str(len(args))
        if op=='contains':
            conditions.append(f'contains(lower(CAST({col} AS VARCHAR)),lower({ref}))')
        else:
            check(op in ('=','!=','<','>','<=','>='),'data_filter')
            conditions.append(f'{col} {op} {ref}')
    match=' AND '.join(conditions) or 'TRUE'
    mask=f' FILTER (WHERE {match})'
    projection=['count(*)','count(*)'+mask,f'count(*) FILTER (WHERE ({match}) IS NOT TRUE)']
    for item in spec['metrics']:
        check(set(item)=={'op','type','column'},'data_plan')
        op=item['op']
        all_rows=op=='count' and item['column']==''
        col='*' if all_rows else field(item)
        present=f'count({col})'+mask
        missing='0' if all_rows else f'count(*) FILTER (WHERE ({match}) AND {col} IS NULL)'
        if op in ('sum','min','max','avg'):
            check(numeric(item['type']),'data_schema')
            # A newly introduced currency column also requires an explicit filter.
            for key in types:
                if key.casefold() in ('currency','currency_code','ccy','מטבע','קוד מטבע'):
                    check(any(f['op']=='=' and f['column']==key for f in spec['filters']),'data_currency')
            fn='sum' if op=='avg' else op
            expr=f'{fn}({col})'+mask
        elif op=='distinct':
            expr=f'count(DISTINCT {col})'+mask
        else:
            check(op in ('count','missing'),'data_metric')
            expr=present if op=='count' else 'count(*)'+mask+'-'+present
        projection.extend([expr,present,missing])
    row=db.execute('SELECT '+','.join(projection)+' FROM t0',args).fetchone()
    total,matched,excluded=row[:3]
    check(total==matched+excluded,'data_changed')
    results=[]
    original=[]
    for i,m in enumerate(spec['metrics']):
        value,present,missing=row[3+3*i:6+3*i]
        check(present+missing==matched,'data_changed')
        # For means, retain the exact sum and divisor even when the
        # quotient has no finite decimal representation.
        results.append(dict(value=None if value is None else format(value,'f') if isinstance(value,decimal.Decimal)
                            else str(value),present=str(present),missing=str(missing)))
        original.append(value)
        if m['op']=='avg':
            if spec['binding']=='literal':
                original.append(present)
            elif present:
                from fractions import Fraction
                original[-1]=Fraction(value)/present
    if request['baseline']:
        check((str(total),str(matched))==(spec['total'],spec['matched']) and
              len(original)==len(spec['values']) and all(
                (v is None and prior is None) or (v is not None and prior is not None and v==decimal.Decimal(prior))
                for v,prior in zip(original,spec['values'])),'data_changed')
    return dict(version=request['version'],total=str(total),matched=str(matched),
                excluded=str(excluded),results=results)


def quality(db, file, version, progress):
    """One full scan. Never serialize cell values, SQL or document content."""
    suffix = Path(file['name']).suffix.lower()
    check(not file.get('live') and suffix in ('.csv','.tsv','.parquet','.arrow','.feather'), 'data_plan')
    tables = data_readers.register(db, file, 't0', '', 8192, progress)
    check(len(tables)==1 and tables[0]['kind']=='table' and tables[0]['id']=='t0')
    names = [c[0] for c in db.execute('DESCRIBE t0').fetchall()]
    header = None
    if suffix in ('.csv','.tsv'):
        # The delimited reader supplies the source row number separately.
        check(names and names.pop(0)=='__row')
        header = tables[0]['header']
    check(0 < len(names) <= 128 and len(set(names)) == len(names), 'data_columns')
    projection = ['count(*)']
    for name in names:
        check(len(name.encode()) <= 256 and name.isprintable(), 'data_column')
        col = ident(name)
        projection.extend((f'count({col})', f'count(*) FILTER (WHERE {col} IS NULL)'))
    row = db.execute('SELECT ' + ', '.join(projection) + ' FROM t0').fetchone()
    fields = []
    for i, name in enumerate(names):
        present, missing = row[1+2*i:3+2*i]
        check(present + missing == row[0], 'data_changed')
        fields.append(dict(name=name, present=str(present), missing=str(missing)))
    return dict(version=version, rows=str(row[0]), fields=fields, header=header)


def run(q,progress,stream=None):
    start = time.monotonic()
    if q['op']=='citation':
        from data_citation import render
        check(stream is None, 'data_plan')
        return render(q)
    if q['op']=='citation_quotes':
        from data_citation import quotes
        check(stream is None, 'data_plan')
        return quotes(q)
    if q['op'] in ('rules_read','rules_check'):
        # One literal file and a private scratch folder. No cache or database.
        import data_rules
        check(stream is None, 'data_plan')
        result = (data_rules.read if q['op']=='rules_read' else data_rules.recheck)(q,progress)
        return result | dict(peakBytes=peak_bytes())
    if q['op'] in ('quality','recheck'):
        # Native schedule only. No writable paths, spills, cached answers,
        # prompt, user-defined operations or connection to a database server.
        keys={'op','file','version'}
        if q['op']=='recheck':
            keys.update(('recipe','baseline'))
            check(type(q.get('baseline')) is bool,'data_plan')
        check(stream is None and set(q)==keys and q['version'], 'data_plan')
        if Path(q['file']['name']).suffix.lower() in ('.feather','.arrow'):
            import pyarrow
            pyarrow.set_cpu_count(1)
            pyarrow.set_io_thread_count(1)
        import duckdb
        with duckdb.connect(config={'threads':'1','memory_limit':'512MiB',
                'temp_directory':'','autoinstall_known_extensions':'false',
                'autoload_known_extensions':'false','allow_community_extensions':'false',
                'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
            db.execute('SET enable_progress_bar=false')
            db.execute('SET allowed_paths = ?', [[q['file']['path']]])
            db.execute('SET enable_external_access=false')
            db.execute('SET lock_configuration=true')
            if q['op']=='recheck':
                return recheck(db,q,progress)
            return quality(db, q['file'], q['version'], progress)
    cache = Path(q['cache'])
    if stream is None:
        files = q['files']
        check(files)
        live = any(f.get('live') for f in files)
    else:
        info = q['manifest']
        check('files' not in q and isinstance(info,dict) and type(info.get('pdf')) is bool
              and type(info.get('count')) is int and 0 < info['count'] <= 250_000+128)
        live = False
    version = q['version']
    batch = max(8192,min(65536,int(q.get('batch') or 32768)))
    plan = q.get('plan') if q['op']=='query' else None
    check(version and (q['op']=='inspect' or isinstance(plan,dict)))
    investigation = plan and plan.get('kind') == 'investigate'
    if plan and 'pdfTable' in plan:
        from data_pdf_table import validate
        validate(plan,live)
    if plan and ('articleTitle' in plan or 'articleField' in plan):
        from data_headings import validate_article
        validate_article(plan, live)
    if plan and plan.get('comparison')=='publication':
        import data_corpus
        check(not live and plan.get('kind')=='search' and plan.get('table')=='*' and
              not any(plan.get(k) for k in ('filters','join','group','metrics','sql','tables','program','inventory')),
              'data_plan')
        _,groups,either = data_corpus.parse(plan.get('terms'))
        check(either and len(set(groups))==2,'data_plan')
    # Validate the population before cache lookup, inspection or ingestion.
    # Neither an inventory nor a phrase distribution can apply SQL filters.
    if plan and (plan.get('kind')=='overview' or 'inventory' in plan or plan.get('comparison')=='frequency'):
        check(plan.get('table') in (None,'','*') and not any(plan.get(k) for k in (
            'filters','join','group','metrics','sql','tables','program')), 'data_plan')
        if plan.get('comparison')=='frequency':
            from data_frequency import parse
            check(not live and not plan.get('inventory'), 'data_plan')
            parse(plan)
        else:
            check(plan.get('kind')=='overview' and plan.get('inventory') in (None,'files','documents','collection')
                  and not plan.get('comparison') and not plan.get('terms') and
                  not (live and plan.get('inventory')), 'data_plan')
    # A source field named __row must be distinguishable from a row
    # locator added by a reader. Keep passage indexes and answers intact.
    reader = '' if plan else 'schema-row-locator-1'
    if plan and (plan.get('kind') in ('search','summary','overview') or plan.get('terms')) and (
            info['pdf'] if stream is not None else any(f.get('name','').lower().endswith('.pdf') for f in files)):
        import data_ocr
        # A change in the excerpt policy invalidates PDF answer receipts.
        # Existing passage indexes and unrelated calculations remain valid.
        reader = 'pdf-excerpts-5:' + (data_ocr.revision() or '')
    if plan and 'pdfTable' in plan:
        reader = 'pdf-table-1:' + reader
    if plan and 'articleTitle' in plan:
        reader = 'article-title-1:' + reader
    if plan and 'articleField' in plan:
        reader = 'article-field-1:' + reader
    if plan and plan.get('kind')=='overview':
        reader = ('collection-overview-1:' if plan.get('inventory')=='collection' else 'inventory-1:') + reader
    # Both forms of an unfiltered summary previously skipped documents
    # when the number of sources was smaller than the excerpt budget.
    if plan and (plan.get('kind')=='summary' or
                 plan.get('kind')=='search' and not (plan.get('terms') or '').strip()):
        reader = 'summary-2:' + reader
    if plan and plan.get('comparison')=='frequency':
        reader = 'distribution-1:' + reader
    if plan and plan.get('comparison')=='publication':
        reader = 'publication-8:' + reader
    if plan and plan.get('kind')=='query' and plan.get('filters'):
        reader = 'exact-filters-1:' + reader
    if stream is None:
        revisions = {data_readers.source_text_revision(file['name']) for file in files}
    else:
        # Older loose brokers did not give formats for framed queries. In
        # that case conservatively bypass their possibly stale text receipt.
        formats = info.get('formats', data_readers.SOURCE_TEXT_REVISIONS)
        revisions = {data_readers.SOURCE_TEXT_REVISIONS.get(kind, '') for kind in formats}
    revisions.discard('')
    if revisions:
        reader = ':'.join(sorted(revisions)) + ':' + reader
    key = digest([version,q.get('skipped',0),plan,reader] if reader else [version,q.get('skipped',0),plan])
    path = cache / ('answer-'+key+'.json')
    hint = ''
    if not plan:
        from data_relation_hints import bounded_hint
        hint = bounded_hint(q.get('hint'))
    previous = None if live or investigation else load(path)
    if not plan and previous and previous.get('version') == version and 'bundle' in previous:
        out = bundled_catalog(previous['tables'],previous['bundle'],hint,version,previous['skipped'])
        if out:
            return inspection_result(out,start,True)
        previous = None
    # Keep a single compact cache for ordinary sources and use a separate
    # slot for the most recent large-catalog selection.
    if previous and not plan and previous.get('partial') and previous.get('hintKey')!=digest(hint):
        previous = None
    if previous and previous.get('version')==version:
        if plan:
            previous.update(cached=True,elapsedMs=0,peakBytes=peak_bytes())
            if 'indexedFiles' in previous:
                previous['indexedFiles'] = 0
                previous['ingestMs'] = 0
            return previous
        return inspection_result(previous,start,True)
    threads = min(4,max(1,int(q['threads'])))
    memory = min(2048*MIB,int(q['memory']))
    check(memory>=64*MIB,'data_memory')
    if stream is not None:
        if q['op']=='inspect' and info.get('formats') and set(info['formats']) <= data_readers.DOCUMENTS:
            from data_bundle import MAX_FILES
            if info['count'] > MAX_FILES:
                names = read_manifest(stream, info, names_only=True)
                out = document_catalog(names,info['count'],hint,version,int(q.get('skipped') or 0))
                save(path,out)
                return inspection_result(out,start,False)
        files = list(read_manifest(stream, info))
    def document_query(selected, skipped, readers=1):
        import data_corpus
        # Only a native, offline, streamed collection may be resumed.
        limit = q.get('indexBudget')
        pause = None
        if (stream is not None and info['pdf'] and len(selected)==len(files) and
                type(limit) is int and 0 < limit <= memory):
            pause = lambda: peak_bytes() >= limit
        offset = q.get('indexOffset', 0) if pause else 0
        result = data_corpus.search(selected,plan,cache,version,skipped,progress,batch,readers,pause,offset)
        if 'resumeIndex' in result:
            result.update(peakBytes=peak_bytes(),elapsedMs=int((time.monotonic()-start)*1000))
        return result

    inventory = collection = None
    selected_slots = None
    if plan and plan.get('inventory')=='collection':
        from data_collection_overview import select
        selected_slots, collection = select(files)
    elif plan and plan.get('kind')=='overview':
        skipped = int(q.get('skipped') or 0)
        out = None
        if plan.get('inventory')=='files':
            import data_inventory
            out = data_inventory.files(files,plan,version,skipped)
        else:
            documents = [(i,f) for i,f in enumerate(files) if not f.get('live')
                         and f['name'].rpartition('.')[2].lower() in data_readers.DOCUMENTS]
            if documents:
                inventory = document_query(documents,skipped)
                if 'resumeIndex' in inventory:
                    return inventory
                if len(documents)==len(files) or plan.get('inventory')=='documents':
                    out = inventory
                else:
                    preview = {row[0]:row for row in inventory['rows']}
            elif plan.get('inventory')=='documents':
                raise ValueError('data_no_text')
        if out is not None:
            out.update(elapsedMs=int((time.monotonic()-start)*1000),peakBytes=peak_bytes())
            if not live:
                save(path,out)
            return out
    evidence_files = []
    if plan and not live and plan.get('kind') in ('search','summary'):
        import data_corpus
        selected = data_corpus.candidates(files, plan)
        if plan.get('comparison')=='frequency':
            check(selected, 'data_no_text')
        if selected:
            omitted = len(files)-len(selected) if plan.get('pdfTable') or plan.get('articleTitle') or plan.get('articleField') else 0
            out = document_query(selected,int(q.get('skipped') or 0)+omitted,threads)
            if 'resumeIndex' in out:
                return out
            out.update(elapsedMs=int((time.monotonic()-start)*1000),peakBytes=peak_bytes())
            save(path,out)
            return out
    if not plan and not live and not q.get('skipped'):
        from data_bundle import collect
        evidence = collect(files,Path(q['scratch']),progress)
        if evidence:
            tables,bundle = evidence
            out = bundled_catalog(tables,bundle,hint,version,0)
            if out:
                save(path,dict(tables=tables,bundle=bundle,version=version,skipped=0))
                return inspection_result(out,start,False)
    if not plan and not live and all(Path(f['name']).suffix.lower()[1:] in data_readers.DOCUMENTS for f in files):
        out = document_catalog((f['name'] for f in files),len(files),hint,version,int(q.get('skipped') or 0))
        save(path,out)
        return inspection_result(out,start,False)
    # A cache hit or a bounded inspection needs neither a SQL engine nor
    # the passage indexer. This process handles only one broker request.
    import duckdb
    from data_query import compute
    from data_passages import search
    spill = int(q['maxSpill'])
    db = duckdb.connect(config={'threads':str(threads),'memory_limit':str(memory)+'B',
        'temp_directory':q['scratch'],'max_temp_directory_size':str(spill)+'B',
        'autoinstall_known_extensions':'false','autoload_known_extensions':'false',
        'allow_community_extensions':'false','allow_unsigned_extensions':'false',
        'preserve_insertion_order':'true','python_enable_replacements':'false'})
    try:
        # The broker treats stdout as a strictly framed JSON event stream.
        # Console progress on a long query would corrupt the next frame.
        db.execute('SET enable_progress_bar_print=false')
        db.execute('SET enable_progress_bar=false')
        # Built-in codecs must be linked in the pinned wheel. Never download
        # code or allow a query to pick a path, extension, macro or setting.
        paths = [f['path'] for f in files]
        db.execute('SET allowed_paths = ?',[paths+[p+'.wal' for p in paths if p.lower().endswith('.duckdb')]])
        db.execute('SET allowed_directories = ?',[[str(cache)+'/',q['scratch']+'/']])
        db.execute('SET enable_external_access=false')
        db.execute('SET lock_configuration=true')
        required_plan = plan
        if investigation:
            from data_investigation import bind, execute
            validated = bind(db,plan)
            required_plan = {**plan, 'tables':validated[1]}
            # Key the actual validated statement, never a text rewrite. SQL
            # spelling can vary between model calls. Preserve every other
            # plan field, the authorized source versions and all exclusions.
            if not live:
                canonical = {**plan, 'sql':validated[0]}
                key = digest(['bound', version, q.get('skipped',0), canonical, reader])
                path = cache / ('answer-'+key+'.json')
                previous = load(path)
                if previous and previous.get('version') == version:
                    previous.update(plan=plan, cached=True, elapsedMs=0, peakBytes=peak_bytes())
                    if 'indexedFiles' in previous:
                        previous.update(indexedFiles=0, ingestMs=0)
                    return previous
        if plan and plan.get('kind') in ('query','investigate') and plan.get('terms'):
            # A structured operation can request document evidence as well.
            # Register only relations actually referenced by its SQL. The
            # shared index supplies evidence across the same checked grant.
            import data_corpus
            evidence_plan = dict(kind='search',table='*',terms=plan['terms'])
            evidence_files = data_corpus.candidates(files, evidence_plan)
            if evidence_files:
                required_plan = {**required_plan, 'terms':''}
        tables = []
        if (not live and not q.get('skipped') and len(files)>1 and
                all(f['name'].lower().endswith('.parquet') for f in files)):
            import data_partitions
            if not plan:
                out = data_partitions.describe(db,files,hint,version,progress)
                if out:
                    if out['partial']:
                        out['hintKey'] = digest(hint)
                    save(path,out)
                    return inspection_result(out,start,False)
            elif investigation or plan.get('kind')=='query':
                refs = (set(required_plan['tables']) if investigation else
                        {t for t in (plan.get('table'),plan.get('join')) if t})
                if data_partitions.PARTITION in refs:
                    # A query may scan the collection OR its member tables.
                    # Mixing them risks counting the same source twice.
                    check(len(refs)==1,'data_schema')
                    tables.append(data_partitions.register(db,files,version,progress))
        excluded = []
        for i,f in enumerate([] if tables else files):
            if (selected_slots is not None and i not in selected_slots) or not required(f,i,required_plan):
                continue
            progress('inspect',i,len(files))
            doc = (not f.get('live') and
                   Path(f['name']).suffix.lower().lstrip('.') in data_readers.DOCUMENTS)
            prefix = 't'+str(i)
            if doc and inventory:
                # Only the first 80 readable documents can appear in the
                # combined preview. Remaining documents count towards totals.
                if prefix in preview:
                    tables.append(dict(id=prefix,name=f['name'],kind='document',columns=['location','text'],
                                       warnings=[],liveRows=preview[prefix][2]))
                continue
            # Text extraction is unnecessary during discovery and could
            # otherwise duplicate an entire drive before the first question.
            if doc and not plan:
                tables.append(dict(id=prefix,name=f['name'],kind='document',warnings=[],
                                   columns=[dict(name=k,type='VARCHAR') for k in ('location','text')]))
                continue
            try:
                registered = data_readers.register(db,f,prefix,str(cache),batch,progress)
            except ValueError as err:
                unreadable = ('data_empty','data_encoding','data_locked')
                if collection is not None:
                    unreadable += ('data_invalid','data_record_limit','data_archive_limit')
                if not doc or str(err) not in unreadable:
                    raise
                excluded.append((f['name'], str(err)))
                continue
            for t in registered:
                columns = db.execute('DESCRIBE '+ident(t['id'])).fetchall()
                t['columns'] = [dict(name=k,type=ty) for k,ty,*_ in columns]
                t['fileVersion'] = f['version']
                if f.get('liveRows') is not None:
                    t['liveRows'] = f['liveRows']
                tables.append(t)
        if not tables and excluded:
            reason = excluded[0][1]
            raise ValueError('data_no_text' if reason=='data_empty' else reason)
        check(tables,'data_table' if plan else 'data_empty')
        skipped = int(q.get('skipped') or 0)+len(excluded)
        if not plan:
            out = schema(tables,hint,version,skipped)
            if out['partial']:
                out['hintKey'] = digest(hint)
        else:
            out = dict(version=version, plan=plan,columns=[],rows=[],matched='0',total='0',cached=False,
                       limited=False,complete=not skipped,warnings=[],citations=[],sql='',parameters=[],
                       sources=[],approximate=False)
            if skipped:
                out['warnings'].append(f'Skipped entries: {skipped}')
            if excluded:
                out['warnings'].extend(f'Excluded document ({reason}): {name}' for name,reason in excluded[:8])
            progress('query',0,1)
            kind = plan['kind']
            if collection is not None:
                from data_collection_overview import result
                result(db,tables,collection,plan,out,cache,batch)
            elif kind=='overview':
                total = len(tables)
                if inventory:
                    total += int(inventory['total'])-len(preview)
                    out['complete'] &= inventory['complete']
                    out['warnings'].extend(inventory['warnings'])
                    out['warnings'].append('Document records count extracted passages.')
                    for k in ('documentStats','indexedFiles','ingestMs','indexBytes','indexCheckpoint'):
                        out[k] = inventory[k]
                out.update(columns=['Source','Fields','Records'],sql='count(*) per source',
                           matched=str(min(80,total)),total=str(total),limited=total>80)
                if total>80:
                    out['complete'] = False
                    out['warnings'].append('Counts shown for the first 80 sources.')
                for t in tables[:80]:
                    n = t['liveRows'] if 'liveRows' in t else db.execute('SELECT count(*) FROM '+ident(t['id'])).fetchone()[0]
                    out['rows'].append([t['name'],str(len(t['columns'])),str(n)])
                    out['warnings'].extend(t['warnings'])
            elif kind in ('search','summary'):
                search(db,tables,plan,out,cache,batch)
            elif kind in ('query','investigate'):
                if live:
                    out['warnings'].append('Local database snapshot at query time. Separate sources can have different snapshot times.')
                    from data_database import apply_pushdown
                if kind=='investigate':
                    def count(tab):
                        slot = cache / ('count-'+digest([tab['fileVersion'],tab['id'],tab['name']])+'.json')
                        saved = None if live else load(slot)
                        if type(saved) is int and saved>=0:
                            return saved
                        n = db.execute('SELECT count(*) FROM '+ident(tab['id'])).fetchone()[0]
                        if not live:
                            save(slot,n)
                        return n
                    execute(db,tables,plan,validated,out,count,batch=batch,progress=progress)
                elif live and apply_pushdown(files,plan,out):
                    pass
                elif plan['table']=='*':
                    parts = [t for t in tables if t['kind']=='table']
                    check(not plan['join'], 'data_schema')
                    tables.append(data_readers.combine(db,parts))
                    compute(db,tables,{**plan,'table':'combined'},out)
                else:
                    compute(db,tables,plan,out)
                if evidence_files or plan.get('terms') and any(t['kind']=='document' for t in tables):
                    if evidence_files:
                        refs = data_corpus.search(evidence_files,evidence_plan,cache,version,0,progress,batch)
                        out['complete'] &= refs['complete']
                        for k in ('ingestMs','indexedFiles','indexBytes','indexCheckpoint'):
                            out[k] = refs[k]
                        if refs.get('ocrDocuments'):
                            out['ocrDocuments'] = refs['ocrDocuments']
                    else:
                        refs = dict(warnings=[],citations=[])
                        search(db,tables,dict(plan,kind='search',table='*'),refs,cache,batch)
                    out['citations'] = refs['citations']
                    out['coverage'] = refs['coverage']
                    out['limited'] |= refs['limited']
                    out['sources'] = list(dict.fromkeys(out['sources']+refs['sources']))
                    out['sql'] += '\n'+refs['sql']
                    out['warnings'] = refs['warnings']+out['warnings']
            else:
                raise ValueError('data_plan')
            if 'coverage' in out:
                if collection is None:
                    out['coverage']['documents'] += 0 if evidence_files else len(excluded)
                if not out.get('ocrDocuments'):
                    out['warnings'].append('Extracted text only. Image-only content is excluded.')
            out['warnings'] = list(dict.fromkeys(out['warnings']))[:24]
            out['elapsedMs'] = int((time.monotonic()-start)*1000)
            out['peakBytes'] = peak_bytes()
        if not live:
            save(path,out)
        return out if plan else inspection_result(out,start,False)
    finally:
        db.close()


def main(framed=False):
    os.umask(0o077)
    last = 0
    def progress(phase,current,total):
        nonlocal last
        now = time.monotonic()
        if now-last>.15:
            send(dict(phase=phase,current=current,total=total))
            last = now
    try:
        stream = sys.stdin.buffer if framed else None
        q = frame(stream, MIB) if framed else json.load(sys.stdin)
        send({'result':run(q,progress,stream)})
    except Exception as e:
        message = str(e)
        if not re.fullmatch('data_[a-z_]{1,48}',message):
            engine = sys.modules.get('duckdb')
            message = ('data_memory' if isinstance(e,MemoryError) or engine and isinstance(e,engine.OutOfMemoryException) else
                       'data_disk' if isinstance(e,OSError) and e.errno==28 else
                       'data_types' if engine and isinstance(e,engine.Error) else 'data_invalid')
        send({'error':message})


if __name__=='__main__':
    main()
