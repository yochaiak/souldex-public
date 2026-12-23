import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

const build=await rolldown({input:'pdf-group',platform:'node',plugins:[{name:'bridge',
  resolveId:id=>id==='pdf-group'?'\0app':id==='@tauri-apps/api/core'?'\0ipc':undefined,
  load:id=>id==='\0app'?['dataTurn','dataPdfFrequency','dataCollectionQuery','documentContext','journal'].map(name=>
    'export * from '+JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))).join('\n'):
    id==='\0ipc'?'export class Channel{}; export const invoke=(cmd,{message,events})=>globalThis.pdfGroupIpc(cmd,message,events)':undefined}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {analyzeData,collectionQuery,expand,onlyPdfs,pdfFrequencyQuestions,pdfFrequencyScope,phraseRule,readableAnswer}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))

const id='a'.repeat(32),version='c'.repeat(64),owner='b'.repeat(32)
const ref={id,version,name:'Grant',bytes:128,files:2,formats:{pdf:2}}
const english=['How many documents mention "Lunar"?','How many documents contain "Solar"?']
const hebrew=['כמה מסמכים מזכירים "Lunar"?','בכמה מאמרים מופיע "Solar"?']

function receipt(plan,documents=2){
  const solar=plan.terms==='"Solar"',phrase=solar?'Solar':'Lunar'
  return {version,plan,columns:['Distinct phrases','Documents'],rows:[['0',String(documents-1)],['1','1']],matched:'1',total:String(documents*2),
    frequency:{counts:[1],readable:documents,refs:[1],readers:1,byMatches:[[1]]},
    coverage:{documents,matchedDocuments:1,representedDocuments:1,sections:documents*2,representedSections:1,passages:documents*2,matchedPassages:1},
    citations:[{id:solar?'t1':'t0',name:phrase+'.pdf',text:phrase+' sample passage.',location:'Page 1',section:1,passage:1}],
    indexedFiles:0,cached:false,complete:true,warnings:[],sources:[phrase+'.pdf'],sql:'Distinct documents per phrase',parameters:[plan.terms],
    approximate:false,limited:false,elapsedMs:2,peakBytes:2048}
}

async function turn(lines,locale,change,scope=ref){
  const events=[]
  globalThis.pdfGroupIpc=(cmd,m)=>{
    if(cmd==='studio'&&m.op==='data_pressure')return {memoryPressure:'unknown'}
    assert.equal(cmd,'data')
    events.push(m.op)
    assert.equal(m.owner,owner)
    assert.deepEqual(m.sources,[id])
    assert.deepEqual(m.versions,[version])
    if(m.op==='list')return change==='changed-list'?[{...scope,version:'d'.repeat(64)}]:[scope]
    assert.equal(m.op,'query')
    const last=events.filter(op=>op==='query').length===lines.length
    if(last&&change==='changed')throw Error('data_changed')
    if(last&&change==='revoke')throw Error('data_revoked')
    if(last&&change==='missing-reply')return undefined
    const reply=receipt(last&&change==='swapped'?{...m.plan,terms:'"Lunar"'}:m.plan,scope.files)
    if(last&&change==='wrong-citation')reply.citations[0].text='Another phrase.'
    return reply
  }
  const c={id:owner,datasets:[scope],policy:'auto',messages:[{role:'user',content:lines.join('\n'),datasets:[scope]}]}
  const answer=await analyzeData(c,locale,{signal:new AbortController().signal,phase:()=>{},ui:(en,he)=>locale==='he'?he:en,
    call:()=>assert.fail('unexpected model'),hasModel:false,checkpoint:()=>assert.fail('unexpected partial save')})
  return {answer,events}
}

test('only full literal-frequency clauses against bounded homogeneous offline PDF grants are admitted',()=>{
  assert.deepEqual(pdfFrequencyQuestions(english.join('\n'),[ref]).map(q=>q.query.plan.terms),['"Lunar"','"Solar"'])
  assert.deepEqual(pdfFrequencyQuestions(hebrew.join('\r\n\r\n'),[ref]).map(q=>q.query.plan.terms),['"Lunar"','"Solar"'])
  for(const q of [english[0],english.join(' '),english.join('\n')+'\nSummarize the findings.',
    english[0]+'\n'+english[1].replace('?',' in 2025?'),Array(9).fill(english[0]).join('\n')])
    assert.equal(pdfFrequencyQuestions(q,[ref]),undefined)
  for(const bad of [{...ref,skipped:1},{...ref,live:true},{...ref,formats:{pdf:1,txt:1}}])
    assert.equal(pdfFrequencyQuestions(english.join('\n'),[bad]),undefined)
})

test('PDF wording and list markers keep the exact questions, and a mixed folder is never counted as PDFs',()=>{
  const terms=(lines,refs=[ref])=>pdfFrequencyQuestions(lines.join('\n'),refs)?.map(q=>q.query.plan.terms)
  const pdfs=['How many PDFs mention "Lunar"?','Count the PDF files that contain "Solar"?']
  const hebrewPdfs=['כמה קובצי PDF מזכירים "Lunar"?','בכמה קבצי PDF מופיע "Solar"?']
  for(const questions of [english,hebrew,pdfs,hebrewPdfs]){
    const expected=['"Lunar"','"Solar"']
    assert.deepEqual(terms(questions),expected)
    for(const mark of [i=>i+1+'. ',i=>i+1+') ',()=>'- ',()=>'* ',()=>'• '])
      assert.deepEqual(terms(questions.map((q,i)=>mark(i)+q)),expected)
    for(const [i,question] of questions.entries())
      assert.equal(collectionQuery(question,true,undefined,true)?.plan.terms,expected[i])
  }
  // Quoted words are search terms, even when they name a format.
  assert.equal(collectionQuery('How many PDFs mention "PDF files"?',true,undefined,true).plan.terms,'"PDF files"')
  const mixed={...ref,formats:{pdf:1,txt:1}}
  assert.equal(onlyPdfs([ref]),true)
  assert.equal(onlyPdfs([ref,mixed]),false)
  for(const question of [...pdfs,...hebrewPdfs])assert.equal(collectionQuery(question,true,undefined,onlyPdfs([mixed])),undefined)
  for(const lines of [[english[0],'2.'],[english[0],'2. '+english[1]+' Explain why.'],['Answer these:',...english]])
    assert.equal(terms(lines),undefined)
})

test('each question keeps its own verified receipt and citation order in both languages',async()=>{
  for(const [locale,questions] of [['en',english],['he',hebrew]])for(const files of [2,24577]){
    const scope={...ref,files,formats:{pdf:files}}
    const {answer,events}=await turn(questions,locale,undefined,scope)
    assert.deepEqual(events,['query','query','list'],answer.content)
    assert.equal(answer.content.split(pdfFrequencyScope([scope],locale)).length,2)
    assert(answer.content.startsWith(pdfFrequencyScope([scope],locale)))
    assert.equal(answer.content.split(phraseRule(locale)).length,2)
    assert(answer.content.endsWith(phraseRule(locale)))
    assert.match(answer.content,/Lunar[^\n]*\[S1\][\s\S]+Solar[^\n]*\[S2\]/u)
    const saved=JSON.parse(JSON.stringify(answer.data))
    assert.equal(saved.complete,true)
    assert.equal(saved.plan.comparison,undefined)
    assert.equal(saved.verification.operations,2)
    assert.deepEqual(saved.citations.map(c=>c.id),['t0','t1'])
    assert.deepEqual(saved.investigation.steps.map(s=>s.passageIds),[[1],[2]])
    assert.deepEqual(saved.pdfFrequency.receipts.map(d=>d.frequency.refs),[[1],[1]])
    assert.deepEqual(saved.pdfFrequency.receipts.map(d=>d.frequency.readable),[files,files])
    const copied=readableAnswer([],{role:'assistant',content:answer.content,data:saved},locale,owner)
    assert.equal((copied.match(/Distinct phrases/gu)??[]).length,2)
    const restored=expand({messages:[{role:'user',content:questions.join('\n'),datasets:[scope]},
      {role:'assistant',state:'done',content:answer.content,data:saved}]}).messages[1]
    assert.equal(restored.content,answer.content)
    assert.deepEqual(JSON.parse(JSON.stringify(restored.data)),saved)
  }
})

test('PDF scope distinguishes text layers from OCR and preserves non-PDF and wholly OCR cases',()=>{
  assert.match(pdfFrequencyScope([ref],'en',1),/selectable text/u)
  assert.match(pdfFrequencyScope([ref],'he',1),/שכבת הטקסט בלבד/u)
  assert.equal(pdfFrequencyScope([ref],'en',2),'')
  assert.equal(pdfFrequencyScope([{...ref,formats:{txt:2}}],'en'),'')
})

test('restoring a journal rebuilds corrupt display fields and rejects corrupt member evidence or a changed authored scope',async()=>{
  const {answer}=await turn(english,'en')
  const user={role:'user',content:english.join('\n'),datasets:[ref]}
  const {data}=answer
  const saved=JSON.parse(JSON.stringify({messages:[user,{role:'assistant',state:'done',...answer}]}))
  saved.messages[1].data.citations.reverse()
  saved.messages[1].data.investigation.steps[1].rows[1][1]='999'
  saved.messages[1].data.recovery={retries:1,waitedMs:120,worker:1,model:0}
  saved.messages[1].content='An unrelated numeric claim [S2]'
  const rebuilt=expand(saved).messages[1]
  assert.equal(rebuilt.content,answer.content)
  assert.deepEqual(rebuilt.data.citations,data.citations)
  assert.deepEqual(rebuilt.data.investigation.steps,data.investigation.steps)
  assert.deepEqual(rebuilt.data.recovery,saved.messages[1].data.recovery)
  assert.equal(rebuilt.data.fallback,true)
  for(const invalid of [null,false,0,'']){
    const malformed=structuredClone(saved)
    malformed.messages[1].data.pdfFrequency=invalid
    assert.equal(expand(malformed).messages[1].data,undefined)
  }
  const mismatched=structuredClone(saved)
  mismatched.messages[0].datasets[0].version='d'.repeat(64)
  assert.equal(expand(mismatched).messages[1].data,undefined)
  saved.messages[1].data.pdfFrequency.receipts[1].rows[1][1]='999'
  const rejected=expand(saved).messages[1]
  assert.equal(rejected.data,undefined)
  assert.doesNotMatch(rejected.content,/\[S\d+\]/u)
})

test('a stale source, revoked grant, reordered receipt or incorrect excerpt publishes no group',async()=>{
  for(const change of ['changed','revoke','changed-list','swapped','wrong-citation','missing-reply']){
    const {answer,events}=await turn(english,'en',change)
    assert.equal(answer.data,undefined)
    assert.doesNotMatch(answer.content,/\[S\d+\]/u)
    assert.deepEqual(events,change==='changed-list'?['query','query','list']:['query','query'],change)
  }
})

// Real one-page PDFs, the real data service and a known answer.
function page(lines){
  const text='BT /F1 12 Tf 60 760 Td 16 TL '+lines.map(line=>'('+line+') Tj T*').join(' ')+' ET'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length '+text.length+' >>\nstream\n'+text+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const at=[]
  let pdf='%PDF-1.4\n'
  for(const [i,object] of objects.entries()){at.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+object+'\nendobj\n'}
  return pdf+'xref\n0 6\n0000000000 65535 f \n'+at.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n'
}

const native=process.env.SOULDEX_DATA_TEST_BINARY
test('a list over real PDFs matches the known counts and the same questions asked alone',{skip:!native,timeout:120000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'souldex-pdf-list-'))),corpus=join(dir,'files'),work=join(dir,'work')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const folder of [corpus,work])mkdirSync(folder,{mode:0o700})
  for(let i=0;i<7;i++)writeFileSync(join(corpus,'report-'+i+'.pdf'),page(['Field report '+i+' for the northern station.',
    i%2?'The team measured rainfall at noon.':'The team measured solar storage at noon.',
    i%3?'No problems were seen.':'Battery capacity was within limits.']),{mode:0o600})
  const env={...process.env,SOULDEX_LOCAL_ONLY:'1',SOULDEX_TEST_DOCUMENT_DIR:corpus,SOULDEX_TEST_DOCUMENT_WORK:work}
  for(const key of ['SOULDEX_TEST_DOCUMENT_SESSION','SOULDEX_TEST_DOCUMENT_SESSION_MODE','SOULDEX_TEST_DOCUMENT_SESSION_HOME',
    'SOULDEX_TEST_DOCUMENT_INDEX_WORKSPACE','SOULDEX_TEST_DUAL_LAW'])delete env[key]
  const broker=spawn(native,['--ignored','--exact','studio::data::tests::local_collection_session','--nocapture','--test-threads=1'],
    {stdio:['pipe','pipe','inherit'],env}),closed=once(broker,'close')
  const frames=createInterface({input:broker.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  async function read(){
    while(true){
      const {done,value}=await frames.next()
      assert.ok(!done,'native session closed')
      const raw=value.match(/SD_RESULT=(.*)/)?.[1]
      if(raw)return JSON.parse(raw)
    }
  }
  try{
    const {owner,grant}=await read()
    globalThis.pdfGroupIpc=async(cmd,{id:_id,...message})=>{
      if(cmd==='studio')return {memoryPressure:'normal'}
      broker.stdin.write(JSON.stringify(message)+'\n')
      const {error,answer}=await read()
      if(error)throw Error(error)
      return answer
    }
    const ask=(content,locale)=>analyzeData({id:owner,model:'',datasets:[grant],policy:'auto',
      messages:[{role:'user',content,datasets:[grant]}]},locale,{signal:new AbortController().signal,phase:()=>{},
      ui:(en,he)=>locale==='he'?he:en,call:()=>assert.fail('unexpected model'),hasModel:false,checkpoint:()=>{}})
    for(const [locale,questions] of [['en',['How many PDFs mention "solar storage"?','How many documents mention "battery capacity"?','How many PDFs mention "lunar"?']],
      ['he',['כמה קובצי PDF מזכירים "solar storage"?','כמה מסמכים מזכירים "battery capacity"?','כמה קובצי PDF מזכירים "lunar"?']]]){
      const content=questions.map((q,i)=>(i+1)+'. '+q).join('\n')
      const list=await ask(content,locale)
      const receipts=list.data?.pdfFrequency?.receipts
      assert.deepEqual(receipts?.map(d=>[d.frequency.counts[0],d.frequency.readable]),[[4,7],[3,7],[0,7]],list.content)
      assert.equal(list.data.complete,true)
      for(const [i,question] of questions.entries()){
        const {data}=await ask(question,locale)
        assert.deepEqual([data.frequency.counts,data.rows],[receipts[i].frequency.counts,receipts[i].rows],question)
      }
      const saved=JSON.parse(JSON.stringify({messages:[{role:'user',content,datasets:[grant]},{role:'assistant',state:'done',...list}]}))
      assert.equal(expand(saved).messages[1].content,list.content)
    }
  }finally{
    broker.stdin.end()
    const [status]=await closed
    assert.equal(status,0,'native session failed')
  }
})
