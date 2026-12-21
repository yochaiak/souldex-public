import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {selectPassages,selectPassagesAsync} from '../src/chat/documentSelection.ts'

const pdf=(name,...pages)=>({name:name+'.pdf',format:'pdf',text:pages.join('\f')})
const docx=(name,...parts)=>({name:name+'.docx',format:'docx',text:parts.join('\f')})
const manual=name=>readFileSync(new URL('../../../docs/'+name+'.md',import.meta.url),'utf8').split(/\n(?=## )/)
function passages(question,docs,budget){
  const original=structuredClone(docs)
  const result=selectPassages(question,docs,budget)
  assert.deepEqual(result,selectPassages(question,docs,budget),'deterministic')
  assert.deepEqual(original,docs,'source is immutable')
  assert.ok(result.length<=10)
  let bytes=0
  for(const [i,p] of result.entries()){
    assert.deepEqual(Object.keys(p).sort(),['file','section','start','text'])
    for(const x of [p.file,p.section,p.start])assert.ok(Number.isInteger(x)&&x>=0)
    const page=docs[p.file].text.split('\f')[p.section]
    assert.ok(p.text.trim()&&p.text.isWellFormed())
    assert.equal(p.text,page.slice(p.start,p.start+p.text.length))
    bytes+=Buffer.byteLength(p.text)
    for(const q of result.slice(0,i))if(p.file===q.file&&p.section===q.section){
      assert.ok(p.start+p.text.length<=q.start||q.start+q.text.length<=p.start,'overlapping quotes')
    }
  }
  assert.ok(bytes<=budget)
  return result
}

test('passages distinguish a fictional catalogue from a project guide with an example change log',()=>{
  const archive=readFileSync(new URL('./fixtures/archive-reading.md',import.meta.url),'utf8')
  const projectPages=manual('PROJECTS')
  projectPages.splice(Math.floor(projectPages.length/2),0,
    'Fictional change log. The modified files contribute their revised sizes to the byte totals. The previous sizes remain in the earlier inventory.')
  const docs=[pdf('Runtime',...archive.split(/\n(?=## )/)),docx('Projects',...projectPages)]
  const runtime=passages('How many bytes per channel on wasm32-unknown-unknown?',docs,280)
  assert.equal(runtime[0].file,0)
  assert.match(runtime[0].text,/64 bytes/)
  const project=passages('What happened to the modified files in byte totals? Projects.docx',docs,440)
  assert.equal(project[0].file,1)
  assert.ok(project.some(p=>p.text.includes('modified files')))
})

test('passages respect one-based page lists, ranges, file names and empty sections',()=>{
  const docs=[pdf('First','Reports','', 'No match','Appendix'),pdf('Last','Strong match','', 'Finding', 'Detailed results')]
  assert.deepEqual(passages('Pages 3–4 of LAST.PDF',docs,240).map(p=>[p.file,p.section]),[[1,2],[1,3]])
  assert.deepEqual(passages('בעמודים 1 ו-4 בקובץ 2',docs,240).map(p=>[p.file,p.section]),[[1,0],[1,3]])
  assert.deepEqual(passages('Strong match on page 2 of Last.pdf',docs,100),[])
  assert.deepEqual(passages('p. 58 of Last.pdf',docs,100),[])
  assert.deepEqual(passages('page 0 of FIRST.pdf',docs,100),[])
  const pair=passages('Compare page 4 of First.pdf with page 3 of Last.pdf',docs,200)
  assert.deepEqual(pair.map(p=>[p.file,p.section]),[[0,3],[1,2]])
  const mixed=[docs[0],docx('Record','Alpha','Beta')]
  assert.deepEqual(passages('page 1',mixed,220).map(p=>p.file),[0])
  assert.deepEqual(passages('בפסקה 2',mixed,220).map(p=>p.text),['Beta'])
  assert.deepEqual(passages('page 1 in Record.docx',mixed,220),[])
})

test('passages handle Hebrew prefixes, diacritics, technical names and exact numbers',()=>{
  const docs=[docx('עדכון','בדיקה 41','הסכום לקבוצה 4 הוא 17,200 ש״ח','לְבַד מאזן הָאֶנֶרְגִּיָה'),
    pdf('Notes','49.11 ms. beta is a common term.', 'The alpha.beta tool took 49.15 ms in May.')]
  assert.equal(passages('מה הסכום לקבוצה 4?',docs,96)[0].section,1)
  assert.equal(passages('מה מאזן האנרגיה?',docs,128)[0].section,2)
  const exact=passages('Which alpha.beta time was 49.15?',docs,80)[0]
  assert.equal(exact.file,1)
  assert.match(exact.text,/49\.15/)
  assert.equal(passages('what does the report say about prediction?',[
    docx('ממצאים','פרק ראשון','תחזיות')],24)[0].section,1)
})

test('quoted phrases and technical tokens outrank scattered ordinary terms',()=>{
  const docs=[pdf('Guide',
    'Le procès de reprise a débuté. Le délai est exprimé en jours. See section SEC 7 2.',
    'DÉLAI DE REPRISE. The retained record points to SEC/7.2.')]
  for(const query of ['Where is "délai de reprise"?', 'Find SEC/7.2']){
    const result=passages(query,docs,96)
    assert.equal(result[0].section,1)
    assert.match(result[0].text,/DÉLAI DE REPRISE/)
    assert.match(result[0].text,/SEC\/7\.2/)
  }
})

test('passages do not invent a source for an unavailable file or repeat irrelevant documents',()=>{
  const docs=[pdf('port','Trail','Conclusion',''),pdf('Other','Unrelated pages')]
  assert.deepEqual(passages('read report.pdf',docs,200),[])
  assert.deepEqual(passages('What is on the last page of port.pdf?',docs,200).map(p=>p.section),[1])
  assert.deepEqual(passages('מה כתוב בעמוד הראשון של port.pdf?',docs,200).map(p=>p.section),[0])
  const result=passages('Where is the conclusion?',docs,1000)
  assert.equal(result[0].text,'Conclusion')
  assert.ok(result.every(p=>p.file===0))
  const repeated=passages('Compare pages 1 and 2',[pdf('Proof','Matched terms','Matched terms')],80)
  assert.deepEqual(repeated.map(p=>p.section),[0,1])
})

test('passages preserve UTF-16 starts and UTF-8 budget near the end of long sections',()=>{
  const pre='🔍 אבג '.repeat(1000)
  const doc=pdf('Long','unrelated',pre+'artifactChecksum v28.62 declared in the final paragraph. '+'א'.repeat(70))
  for(const limit of [1,2,3,4,16,48,72,127,526]){
    const result=passages('artifactChecksum', [doc],limit)
    if(limit>=48){
      assert.ok(result[0].text.includes('artifactChecksum'))
      assert.equal(result[0].section,1)
      assert.equal(result[0].start+result[0].text.indexOf('artifactChecksum'),pre.length)
    }
  }
  assert.deepEqual(selectPassages('',[doc],NaN),[])
  assert.deepEqual(selectPassages('',[doc],0),[])
  assert.deepEqual(selectPassages('summary',[],10),[])
})

test('passages share limited space across selected documents while suppressing repeated sections',()=>{
  const a=pdf('First','Audit: '+ 'value '.repeat(200),'Audit only','Audit only')
  const b=docx('Second','Audit summary differs from the earlier result.')
  const result=passages('Compare both audit results',[a,b],184)
  assert.deepEqual(new Set(result.map(p=>p.file)),new Set([0,1]))
  const dup=passages('Audit',[pdf('Dup','Audit','Audit','Audit','Exception')],300)
  assert.equal(dup.filter(p=>p.text==='Audit').length,1)
  const identical=passages('Compare both',[pdf('A','Agreed'),pdf('B','Agreed')],180)
  assert.deepEqual(identical.map(p=>p.file),[0,1])
  const note='Read this. '.repeat(115)+'End'
  assert.deepEqual(passages('Summary',[pdf('Memo',note)],Buffer.byteLength(note)).map(p=>p.text),[note])
})

test('passages cover the document in summaries and locate a name at the end of a large extraction',()=>{
  const pages=Array.from({length:36},(_,i)=>'Chapter '+i+' '+('linked facts '.repeat(22)))
  const summary=passages('סכם את המסמך',[pdf('Bridge',...pages)],1100)
  assert.ok(summary.some(p=>p.section===0))
  assert.ok(summary.some(p=>p.section>=14&&p.section<=23))
  assert.ok(summary.some(p=>p.section===35))
  assert.equal(passages('Find sourceID_772',[pdf('Reference','a'.repeat(1024*1024-100)+' sourceID_772')],120)[0].text.endsWith('sourceID_772'),true)
})

const signal=new AbortController().signal
const question='How can employees get money back for business travel?'
const answer='Staff may claim reimbursement for airfare and hotel expenses within thirty days.'

test('a distinct semantic match can retrieve an unshared paraphrase while preserving exact anchors and byte limits',async()=>{
  for(const format of ['pdf','docx','xlsx','pptx']){
    const sections=Array.from({length:33},(_,i)=>i===17?answer:'Seasonal occupancy and attendance breakdown '+i)
    if(format==='xlsx')sections[17]='Policy\nA1: '+answer+'\tB1*: 52'
    const files=[{format,name:'Example.'+format,text:sections.join('\f')}]
    let batch
    const results=await selectPassagesAsync(question,files,140,async(q,rows)=>{
      batch=rows
      return {language:'en',scores:rows.map(s=>s.includes(answer)?.43:.085)}
    },signal)
    assert.equal(batch.length,33)
    assert.equal(results[0].section,17)
    assert.match(results[0].text,/Staff may claim reimbursement/)
    assert.ok(results.reduce((n,p)=>n+Buffer.byteLength(p.text),0)<=140)
    for(const p of results)assert.equal(sections[p.section].slice(p.start,p.start+p.text.length),p.text)
    if(format==='xlsx'){
      assert.ok(!batch.some(s=>s.includes('B1*')))
      assert.match(results[0].text,/B1\*: 52/)
    }
  }
})

test('semantic candidates stay inside the explicit file and page, and cannot override exact identifiers',async()=>{
  const first=pdf('Financial','Excluded first page',answer,'Other financial terms')
  const second=docx('Private','Excluded document')
  const calls=[]
  const rank=async(query,rows)=>{
    calls.push({query,rows})
    return {language:'en',scores:rows.map(s=>s.includes('reimbursement')?.99:.15)}
  }
  const results=await selectPassagesAsync('Review expense claims on pages 2-3 of Financial.pdf',[first,second],110,rank,signal)
  assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(calls),/Excluded|Private|Financial\.pdf/)
  assert.equal(results[0].section,1)
  assert.deepEqual(await selectPassagesAsync('Review expense claims on page 4 of Financial.pdf',[first,second],500,rank,signal),[])
  assert.equal(calls.length,1)
  const sheets={format:'xlsx',name:'Data.xlsx',text:'Rules\nB44: 78\fOther\nA2: '+answer}
  const direct=await selectPassagesAsync('What is the reimbursement value in B44?',[sheets],48,rank,signal)
  assert.match(direct[0].text,/B44: 78/)
  const code=await selectPassagesAsync('What is the reimbursement threshold for "Alpha Group"?',[
    pdf('Policy','Alpha Group pays a fixed sum.',answer)],58,rank,signal)
  assert.match(code[0].text,/Alpha Group/)
})

test('missing, malformed or uninformative semantic scores leave lexical selection intact, and cancellation wins',async()=>{
  const files=[pdf('Guide','Distribution centers','Employees work remotely.',answer)]
  const expected=selectPassages(question,files,96)
  const fallback=[
    async()=>null,
    async()=>{throw Error('unavailable')},
    async()=>({language:'en',scores:[1]}),
    async()=>({language:false,scores:[.1,.1,.91]}),
    async()=>({language:'en',scores:[NaN,.1,.9]}),
    async()=>({language:'en',scores:[.8,.81,.82]}),
    async()=>({language:'en',scores:[-.1,.05,.2]}),
  ]
  for(const rank of fallback)assert.deepEqual(await selectPassagesAsync(question,files,96,rank,signal),expected)
  const stop=new AbortController()
  const waiting=selectPassagesAsync(question,files,96,()=>new Promise(()=>{}),stop.signal)
  stop.abort()
  await assert.rejects(waiting,{name:'AbortError'})
  await assert.rejects(selectPassagesAsync(question,files,96,async()=>null,stop.signal),{name:'AbortError'})
})

test('bounded hybrid batches mix lexical hits with dispersed windows across the selected documents',async()=>{
  const files=['A','B'].map(name=>pdf(name,...Array.from({length:400},(_,i)=>name+' '+i+
    (i===197?' business travel expenses ':' seasonal trends '))))
  let sent
  await selectPassagesAsync(question,files,400,async(_q,rows)=>{sent=rows;return null},signal)
  assert.equal(sent.length,128)
  for(const name of ['A','B'])for(const index of [0,197,399])
    assert.ok(sent.some(row=>row.startsWith(name+' '+index+' ')))
})
