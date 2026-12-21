import {ready,refs,files,mixed,local} from './collection-worker.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const build=await rolldown({input:'check',platform:'node',plugins:[{name:'check',
  resolveId:id=>id==='check'?'\0check':undefined,load:id=>id==='\0check'?
    ['dataCollectionQuery','dataFileQuestion','dataVerification'].map(k=>'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',k+'.ts'))).join('\n'):undefined}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {collectionQuery,collectionAnswer,DataVerifier,fileExtensions}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=check-collection.mjs').toString('base64'))
const ask=text=>collectionQuery(text,true)
const phrases='"Parquet", "SOULDEX", "מה חסר"'
const question='How many documents mention at least two of these phrases: '+phrases+'?'

test('file format requests use the picker catalog even when the selection has no documents',()=>{
  const rust=readFileSync(join(root,'apps/desktop/src-tauri/src/studio/data.rs'),'utf8')
  const catalog=/const FORMATS:\s*&\[&str\]\s*=\s*&\[([^\]]+)\]/u.exec(rust)[1]
  const expected=new Set([...catalog.matchAll(/"([a-z0-9]+)"/g)].map(m=>m[1]))
  assert.deepEqual(fileExtensions,expected)
  for(const ext of expected){
    const q=collectionQuery('How many .'+ext+' files are attached?',false)
    assert.deepEqual(q.files,{metric:'count',formats:[ext]})
    assert.equal(q.plan.inventory,'files')
  }
  for(const [text,metric,formats] of [
    ['How many PDFs, XLSX and CSV files?', 'count',['pdf','xlsx','csv']],
    ['How many of the selected files are PDFs?', 'count',['pdf']],
    ['How many files of type JSON are there?', 'count',['json']],
    ['How many files with the extension HTML?', 'count',['html']],
    ['How many Markdown files?', 'count',['md','markdown']],
    ['How many PDF files have I attached?', 'count',['pdf']],
    ['How many .xls, .xlsx, and .xlsm files are there in this folder?', 'count',['xls','xlsx','xlsm']],
    ['כמה קובצי PDF, XLSX ו־CSV יש בתיקייה?', 'count',['pdf','xlsx','csv']],
    ['כמה קבצים מסוג CSV צירפתי?', 'count',['csv']],
    ['כמה מתוך הקבצים הם PDF?', 'count',['pdf']],
    ['כמה קבצי אקסל יש לי?', 'count',['xls','xlsx','xlsm']],
    ['What is the total size of the attached PDFs?', 'size',['pdf']],
    ['What’s the combined size of my PDFs?', 'size',['pdf']],
    ['How much space do these CSV files take up?', 'size',['csv']],
    ['כמה מקום תופסים קובצי CSV?', 'size',['csv']],
    ['מה הגודל הכולל של קובצי ה-PDF המצורפים?', 'size',['pdf']],
    ['מה הנפח הכולל של קבצי ה־PDF וה-CSV?', 'size',['pdf','csv']],
    ['What percentage of all files are PDFs?', 'countShare',['pdf']],
    ['איזה אחוז מהקבצים הם קובצי PDF?', 'countShare',['pdf']],
    ['מה אחוז קובצי ה-PDF מכלל הקבצים?', 'countShare',['pdf']],
    ['What share of the total size do the CSV files take up?', 'sizeShare',['csv']],
    ['איזה אחוז מהנפח הכולל תופסים קבצי CSV?', 'sizeShare',['csv']],
    ['Show relative shares by type', 'breakdown',[]],
    ['What are the relative shares by file type?', 'breakdown',[]],
    ['Show file counts and sizes by format', 'breakdown',[]],
    ['מה התפלגות הקבצים לפי סוג?', 'breakdown',[]],
    ['מה החלק היחסי של כל סוג קובץ?', 'breakdown',[]]
  ])assert.deepEqual(collectionQuery(text,false)?.files,{metric,formats},text)
  for(const text of ['How many PDFs in 2025?', 'How many files are .png files?', 'How many PNGs?',
    'How many new PDFs?', 'Count CSV files larger than 100 MB', 'How many PDFs mention "climate"?',
    'How many CSV and .csv files?', 'How many CSV or XLSX files?', 'How many filtered rows in CSV?',
    'What share of active files are PDFs?', 'How many CSV files in the second folder?', 'Count PDFs; delete them',
    'Distribution by type', 'Show percentages by type', 'What percentage of all rows are CSV?',
    'כמה קובצי PDF יש בתיקייה השנייה?', 'כמה קבצי PDF מלפני שנה?', 'מה הגודל של קבצי HTML עד 2 MB?'])
    assert.equal(ask(text),undefined,text)
})

test('file counts, bytes and relative shares agree with real mixed grants and cached receipts',{skip:!ready},t=>{
  const run=local(t,'local',mixed)
  const md=refs[0].bytes,json=mixed.at(-1).bytes,bytes=md+json
  const grant={formats:{md:2,json:1},formatBytes:{md,json},bytes,files:mixed.length}
  const first=ask('How many MD, JSON and PDF files?'),receipt=run(first)
  const answer=check(first,receipt,'en',[grant])
  assert.match(answer,/Combined · \*\*3 files\*\*/)
  assert.match(answer,/MD · \*\*2 files\*\*/)
  assert.match(answer,/JSON · \*\*1 file\*\*/)
  assert.match(answer,/PDF · \*\*0 files\*\*/)
  assert.equal(receipt.indexedFiles,undefined)
  const size=ask('What is the total size of the attached MD files?')
  const warm=run(size)
  assert.equal(warm.cached,true)
  assert.ok(check(size,warm,'en',[grant]).includes(md.toLocaleString('en-US')+' bytes'))
  const count=ask('איזה אחוז מהקבצים הם קובצי MD?')
  assert.match(check(count,warm,'he',[grant]),/2 קבצים \/ 3 קבצים \(≈66\.67%\)/)
  const fraction=ask('What percentage of the total size is JSON?')
  const content=check(fraction,warm,'en',[grant])
  assert.ok(content.includes(bytes.toLocaleString('en-US')+' bytes'))
  assert.ok(content.includes(new Intl.NumberFormat('en-US',{style:'percent',maximumFractionDigits:2}).format(json/bytes)))
  const all=ask('Show relative shares by type')
  assert.match(check(all,warm,'en',[grant]),/JSON · \*\*1 file \(≈33\.33%\)/)
  assert.match(check(all,warm,'he',[grant]),/MD · \*\*2 קבצים \(≈66\.67%\)/)
  const older={...grant,formatBytes:undefined}
  assert.equal(check(size,warm,'en',[older]),check(size,warm,'en',[grant]))
  const split=[refs[0],{files:1,formats:{json:1},bytes:json}]
  assert.equal(check(size,warm,'en',split),check(size,warm,'en',[grant]))
  const current=[{...split[0],formatBytes:{md}},{...split[1],formatBytes:{json}}]
  assert.equal(check(size,warm,'en',current),check(size,warm,'en',[grant]))
  for(const i of [1,2]){
    const copy=structuredClone(warm)
    copy.rows[0][i]=String(Number(copy.rows[0][i])+1)
    copy.rows[1][i]=String(Number(copy.rows[1][i])-1)
    for(const grants of [[grant],split,current])assert.throws(()=>check(size,copy,'en',grants),/data_verification/)
  }
  assert.throws(()=>check(size,warm,'en',[{...grant,formatBytes:{md:md+1,json:json-1}}]),/data_verification/)
  const partial={...warm,complete:false}
  assert.match(check(first,partial,'en',[{...grant,skipped:1}]),/^Partial coverage/)
})

test('direct requests recognize full English and Hebrew counts without taking over open investigations',()=>{
  assert.equal(collectionQuery('How big is this folder?',false).plan.inventory,'files')
  assert.equal(ask('כמה קבצים צירפתי?').plan.inventory,'files')
  assert.equal(ask('כמה מסמכים זמינים לחיפוש?').plan.inventory,'documents')
  assert.equal(ask('How many documents required OCR?').plan.inventory,'documents')
  assert.equal(collectionQuery(question,false),undefined)
  const q=ask(question)
  assert.deepEqual(q.selection,{mode:'minimum',n:2})
  assert.deepEqual(ask('כמה מסמכים מזכירים לפחות שניים מהביטויים '+phrases+'?'),q)
  assert.deepEqual(ask('Show the distribution of documents by distinct phrases: '+phrases).selection,
    {mode:'distribution',n:0})
  assert.deepEqual(ask('בכמה מאמרים מופיעים “Parquet” ו־״SOULDEX״?').selection,{mode:'all',n:2})
  assert.deepEqual(ask('How many files mention "Parquet" or "SOULDEX"?').selection,{mode:'any',n:1})
  for(const tail of ['"Parquet" and "SOULDEX" in 2025','"Parquet" or "SOULDEX" and "SQL"',
    '"Parquet" vs "SOULDEX"','"Parquet" and "parquet"','"Parquet" and "PÁRQUET"',
    'allof "Parquet"','at least four of '+phrases,'both '+phrases,'""','"Parquet" in this subfolder',
    '"SQL" and summarize the evidence','"\u202eSQL"','"Parquet", "SQL"','all of "SQL" or "Parquet"'])
    assert.equal(ask('How many documents mention '+tail+'?'),undefined,tail)
  for(const text of ['כמה מסמכים מכילים "SQL" אחרי 2020?', 'Explain the differences between '+phrases,
    'How many files did I attach yesterday?', 'What about all of them?','How many files are there by month?'])
    assert.equal(ask(text),undefined,text)
})

function check(q,d,locale='en',grants=refs){
  const verify=new DataVerifier('local',false)
  verify.verify(d,q.plan)
  d.verification=verify.summary()
  return collectionAnswer(q,d,grants,locale)
}
function reject(q,d,changes){
  for(const change of changes){
    const copy=structuredClone(d)
    change(copy)
    assert.throws(()=>check(q,copy),/data_verification/,String(change))
  }
}

test('real documents verify from the manifest through indexed counts and restored follow-ups',{skip:!ready},t=>{
  const run=local(t)
  const size=ask('How many files did I attach?'),inventory=run(size)
  assert.match(check(size,inventory),/Selected files · \*\*2/)
  reject(size,inventory,[d=>d.rows[0][1]='1',d=>d.rows[0][2]='1',d=>d.rows[0][0]='txt'])
  const native={...inventory,manifestOnly:true,peakBytes:0}
  assert.equal(check(size,native),check(size,inventory))
  reject(size,native,[d=>d.peakBytes=1,d=>d.manifestRead=true,d=>d.cached=true,
    d=>d.indexedFiles=1,d=>d.executionBudget={threads:1}])
  const stats=ask('How many indexed passages are there?'),overview=run(stats)
  assert.match(check(stats,overview,'he'),/מסמכים זמינים לחיפוש · \*\*2 \/ 2/)
  assert.equal(overview.indexedFiles,2)
  reject(stats,overview,[d=>d.manifestOnly=true,d=>d.manifestRead=false])
  reject(stats,overview,[d=>d.rows[0][2]='0',d=>d.documentStats.readable--,d=>d.documentStats.passages++,
    d=>d.documentStats.ocr++,d=>d.rows[0][0]=d.rows[1][0]])
  const q=ask(question),d=run(q)
  assert.match(check(q,d),/At least 2 · \*\*2 \/ 2/)
  assert.equal(d.indexedFiles,0)
  assert.deepEqual(d.frequency.counts,[1,2,1])
  assert.deepEqual(d.rows,[['0','0'],['1','0'],['2','2'],['3','0']])
  assert.deepEqual(d.citations.map(c=>files[Number(c.id.slice(1))].name),d.citations.map(c=>c.name))
  reject(q,d,[r=>r.rows[2][1]='1',r=>r.rows[2][0]='0',r=>r.frequency.counts.splice(0,2,2,1),r=>r.frequency.byMatches[0].splice(0,2,1,0),
    r=>r.frequency.readable++,r=>r.coverage.matchedPassages--,r=>r.citations[0].text='',
    r=>r.parameters[0]='"SOULDEX"',r=>r.frequency.refs[0]=null,r=>r.frequency.readers=5,
    r=>{r.frequency.readers=2;r.executionBudget={threads:1}}])
  assert.throws(()=>check(q,d,'en',[{...refs[0],formats:{md:1}}]),/data_verification/)
  const restored=JSON.parse(JSON.stringify(d))
  for(const [text,result] of [['ומה לגבי כולם?',0],['And how many mention exactly two?',2],
    ['What about all of them?',0],['What about at most one?',0],['What about any of them?',2],
    ['Which phrase appears in the most documents?',2],['איזה ביטוי מופיע בהכי מעט מסמכים?',1],
    ['How many documents mention "Parquet" but none of the others?',0],
    ['כמה מסמכים מכילים את "מה חסר" ולפחות ביטוי אחד נוסף?',1]]){
    const next=collectionQuery(text,true,restored)
    assert.deepEqual(next.plan,d.plan)
    const cached=run(next)
    assert.equal(cached.cached,true)
    const content=check(next,cached,'he')
    assert.ok(content.includes('**'+result+' / 2**'),text)
    if(next.selection.mode==='fewest')assert.match(content.split('\n')[0],/“Parquet”, “מה חסר”/)
  }
  assert.equal(collectionQuery('How many documents mention "DuckDB" but none of the others?',true,restored),undefined)
  for(const bad of [{complete:false},{verification:undefined},{fallback:true},{plan:{...d.plan,terms:'"test"'}}])
    assert.equal(collectionQuery('What about all of them?',true,{...d,...bad}),undefined)
})

test('restored file questions reuse only the verified display choice and run another inventory',{skip:!ready},t=>{
  const run=local(t,'local',mixed),md=refs[0].bytes,json=mixed.at(-1).bytes
  const grants=[{files:mixed.length,bytes:md+json,formats:{md:2,json:1},formatBytes:{md,json}}]
  const restored=d=>JSON.parse(JSON.stringify(d))
  function turn(text,prior,metric,formats,locale='en'){
    const q=collectionQuery(text,false,prior)
    assert.deepEqual(q?.files,{metric,formats},text)
    assert.deepEqual(q.plan,ask('How many files are attached?').plan)
    if(prior)assert.notEqual(q.plan,prior.plan)
    const result=run(q)
    assert.equal(result.fileQuestion,undefined)
    const content=check(q,result,locale,grants)
    assert.deepEqual(result.fileQuestion,{metric,formats})
    assert.notEqual(result.fileQuestion.formats,q.files.formats)
    return {receipt:restored(result),content}
  }
  const first=turn('How many MD files?',undefined,'count',['md'])
  assert.match(first.content,/2 files/)
  const absent=turn('And CSV?',first.receipt,'count',['csv'])
  assert.match(absent.content,/CSV · \*\*0 files/)
  const next=turn('ומה לגבי קובצי JSON?',absent.receipt,'count',['json'],'he')
  assert.match(next.content,/קובץ אחד/)
  const size=turn('And their total size?',next.receipt,'size',['json'])
  assert.ok(size.content.includes(json.toLocaleString('en-US')+' bytes'))
  const alternate=turn('What about MD files?',size.receipt,'size',['md'])
  assert.ok(alternate.content.includes(md.toLocaleString('en-US')+' bytes'))
  const storage=turn('איזה אחוז מהנפח הכולל תופסים קובצי JSON?',undefined,'sizeShare',['json'])
  assert.match(turn('And MD?',storage.receipt,'sizeShare',['md']).content,/%/)
  const share=turn('And what percentage of the selected files?',storage.receipt,'countShare',['json'])
  assert.match(share.content,/33\.33%/)
  const pdf=turn('ומה לגבי קובצי PDF?',share.receipt,'countShare',['pdf'],'he')
  assert.match(pdf.content,/0%/)
  assert.match(turn('What is their share of total size?',share.receipt,'sizeShare',['json']).content,/%/)
  assert.match(turn('ומה לגבי האחוז מכלל הקבצים?',storage.receipt,'countShare',['json'],'he').content,/33\.33%/)
  const both=turn('How big are the MD and JSON files?',undefined,'size',['md','json'])
  assert.match(turn('וכמה קבצים?',both.receipt,'count',['md','json'],'he').content,/3 קבצים/)
  const prior=first.receipt
  for(const text of ['CSV?', 'And what percentage?', 'And CSV files over 1 MB?', 'How about CSV from 2020?',
    'And .exe?', 'What about CSV or PDF?', 'And "MD"?', 'What about all the others?',
    'ומה לגבי קבצים מהחודש האחרון?', 'ומה לגבי קובצי PDF בתיקייה השנייה?', 'ומה האחוז?'])
    assert.equal(collectionQuery(text,true,prior),undefined,text)
  assert.equal(collectionQuery('And CSV?',true),undefined)
  for(const change of [
    d=>d.fileQuestion=undefined,d=>d.fileQuestion.metric='breakdown',d=>d.fileQuestion.formats=[],
    d=>d.fileQuestion.formats=['md','md'],d=>d.fileQuestion.formats=['jpg'],d=>d.fileQuestion.formats='md',
    d=>d.fileQuestion.formats=['../private'],d=>d.fileQuestion.filters=['older'],d=>d.verification=undefined,
    d=>d.verification.operations=0,d=>d.verification.identities++,d=>d.limited=true,d=>d.approximate=true,
    d=>d.fallback=true,d=>d.complete=false,d=>d.plan=undefined,d=>d.plan.inventory='documents',
    d=>d.plan.table='t0',d=>d.plan.filters=[{op:'=',value:'private'}],d=>d.total='999',d=>d.rows=[]
  ]){
    const bad=restored(prior)
    change(bad)
    assert.equal(collectionQuery('And CSV?',true,bad),undefined,String(change))
    assert.equal(collectionQuery('And their size?',true,bad),undefined,String(change))
  }
  const generic=ask('How many files are attached?')
  const result=run(generic)
  check(generic,result,'en',grants)
  assert.equal(result.fileQuestion,undefined)
  assert.equal(collectionQuery('And CSV?',true,result),undefined)
  const incomplete={...prior,complete:false}
  check(ask('How many MD files?'),incomplete,'en',grants)
  assert.equal(incomplete.fileQuestion,undefined)
})
