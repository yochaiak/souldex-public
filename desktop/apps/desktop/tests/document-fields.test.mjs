import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rolldown} from 'rolldown'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const source=fileURLToPath(new URL('../src/chat/',import.meta.url))
const bundle=await rolldown({input:'fields-entry',platform:'node',plugins:[{
  name:'fields-transport',resolveId(id){if(id==='fields-entry')return '\0fields';if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0fields')return ['agent','documentFields','documentContext'].map(name=>'export * from '+JSON.stringify(join(source,name+'.ts'))).join('\n');if(id==='\0ipc')return 'export class Channel{};export const invoke=(cmd,args)=>{throw Error(`Unexpected IPC ${cmd}`)}'}
}]})
const {output}=await bundle.generate({format:'es'});await bundle.close()
const api=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const uid=()=>crypto.randomUUID(),doc=(text,name='operations.docx')=>({name,format:'docx',text})
const user=(content,attachments=[])=>({id:uid(),role:'user',content,attachments,mode:'chat',localOnly:true})
const answer=content=>({id:uid(),role:'assistant',content,state:'done'})
const chat=(messages,fields={})=>({id:uid(),title:'Source lookup',updated:Date.now(),messages,versions:[],policy:'auto',...fields})
const hooks=()=>({signal:new AbortController().signal,installed:[],phase(){},delta(){}})
const work=()=>({characters:0,lines:0,lookups:0,indexWrites:0})

test('the normal no-model execute path returns multiple current literal records in the requesting language',async()=>{
  const file=doc('Operational notes\fMinimum interval: 17 seconds\fCutoff: 42 minutes\fשיעור דגימה: 60 הרץ')
  const q=user('Extract "Minimum interval" and "Cutoff" from the attached document.',[file]),c=chat([q])
  assert.equal(api.sourceFieldIntent(q,c),true)
  const r=await api.execute(c,'en',hooks())
  assert.equal(r.inputTokens+r.outputTokens,0)
  assert.equal(r.factualAudit.counts.source,2)
  assert.deepEqual(r.sources.map(s=>s.text),['Minimum interval: 17 seconds','Cutoff: 42 minutes'])
  const a={...answer(r.content),sources:r.sources}
  for(let i=1;i<=2;i++)assert.equal(api.resolveSource([q,a],a,i)?.source.text,r.sources[i-1].text)
  const next=user('מה הערך של "שיעור דגימה" במסמך המצורף?')
  const second=await api.execute(chat([q,a,next]),'en',hooks())
  assert.match(second.content,/הרשומות המתאימות/)
  assert.equal(second.sources[0].text,'שיעור דגימה: 60 הרץ')
  assert.equal(second.inputTokens+second.outputTokens,0)
})

test('new attachments supersede original values, and multiple current matches stay visible',async()=>{
  const old=user('Extract "Cutoff" from the attached document',[doc('Cutoff: 42 minutes')])
  const q=user('What is "Cutoff" in the attached documents?',[doc('Cutoff: 31 minutes'),doc('Cutoff: 48 minutes','backup.docx')])
  const c=chat([old,answer('Invented: 99 minutes'),q])
  const r=await api.execute(c,'en',hooks())
  assert.deepEqual(r.sources.map(s=>s.text),['Cutoff: 31 minutes','Cutoff: 48 minutes'])
  assert.ok(r.sources.every(s=>s.message===q.id))
  assert.match(r.content,/different recorded values/)
  assert.doesNotMatch(r.content,/42 minutes|99 minutes/)
})

test('missing, blank, oversized, and unsafe literal records are handled without invented or incomplete values',async()=>{
  const file=doc('Blank:\fOversize: '+'a'.repeat(601)+'\fUnsafe: 15\u202e9\f'+Array.from({length:11},(_,i)=>'Many: '+i).join('\f'))
  const run=q=>api.execute(chat([user(q,[file])]),'en',hooks())
  const missing=await run('Extract "Missing" from the attached document')
  assert.equal(missing.sources.length,0);assert.match(missing.content,/No standalone record line/)
  const blank=await run('Extract "Blank" from the attached document')
  assert.equal(blank.sources[0].text,'Blank:');assert.match(blank.content,/has no value after the label/)
  const partial=await api.execute(chat([user('Extract "Blank" from the attached document',[doc('Blank:\fBlank: 15 bar')])]),'en',hooks())
  assert.match(partial.content,/has no value after the label/);assert.doesNotMatch(partial.content,/different recorded values/)
  for(const label of ['Oversize','Unsafe']){
    const r=await run(`Extract "${label}" from the attached document`)
    assert.equal(r.sources.length,0);assert.match(r.content,/complete entry/)
  }
  assert.match((await run('Extract "Many" from the attached document')).content,/More than ten/)
})

test('literal lookup does not bypass revocation, fork, private, project or unsupported document scope',()=>{
  const old=user('Read the report',[doc('Limit: 7')]),q=user('Extract "Limit" from the attached document')
  const base=chat([old,answer('Limit: 999'),q])
  const run=(c,visible=c.messages)=>api.sourceFieldTurn(c,visible,'en',hooks().signal)
  assert.equal(run(base).sources[0].text,'Limit: 7')
  for(const fields of [{editBoundary:1},{editBoundary:-1},{cutoff:1},{cutoff:-1,editBoundary:0},{origin:'fork'},{selected:'version'},{writingId:'draft'},{project:true},{datasets:[{id:'d'}]}])assert.equal(run({...base,...fields}),undefined)
  assert.equal(run(base,[q]),undefined)
  assert.equal(run(chat([{...old,libraryRequest:true},q])),undefined)
  const hidden=chat([old,{...answer('Private receipt'),libraryAnswer:'private'}])
  assert.equal(api.documentFieldIntent(q,hidden),false)
  assert.equal(run(chat([old,user('Earlier PDF',[{name:'new.pdf',format:'pdf',text:'Limit: 8'}]),answer('ok'),q])),undefined)
  const semantic=user('What does the operational limit mean in the attached document?',[doc('Limit: 7')])
  assert.equal(run(chat([semantic])),undefined)
  const bare=user('What is the Limit in the attached document?',[doc('Limit: 7')])
  assert.equal(run(chat([bare])).sources[0].text,'Limit: 7')
  const padded=' '.repeat(150)+'Limit: 14'
  assert.equal(run(chat([user('Extract "Limit" from the attached document',[doc(padded)])])).sources[0].text,padded)
})

test('bounded adaptive index matches direct and optimized conventional caching after new labels and a changed extraction',()=>{
  const file=doc(Array.from({length:160},(_,i)=>`Field ${i}: ${i*i} ms`).join('\f'))
  const names=['direct','memo','indexed','adaptive'],engines=Object.fromEntries(names.map(n=>[n,new api.FieldCatalog()]))
  const counts=Object.fromEntries(names.map(n=>[n,work()]))
  for(const labels of [['Field 3'],['Field 3'],['Field 8'],['Field 120','Field 2'],['Missing'],['Field 120']]){
    const results=names.map(n=>engines[n].lookup(file,labels,n,counts[n]))
    for(const r of results.slice(1))assert.deepEqual(r,results[0])
  }
  assert.ok(counts.adaptive.characters<counts.memo.characters)
  assert.ok(counts.adaptive.characters<counts.direct.characters)
  assert.ok(counts.indexed.characters<counts.adaptive.characters)
  file.text='Field 3: 999 ms'
  for(const n of names){
    const [r]=engines[n].lookup(file,['Field 3'],n,work())
    assert.equal(file.text.slice(r.locations[0].offset,r.locations[0].offset+r.locations[0].length),'Field 3: 999 ms')
  }
})

test('exact source arithmetic uses current decimals without floating-point rounding or model calls',async()=>{
  const file=doc('Net receipts: 9007199254740993.125 USD\fCredit: 0.025 USD\fFee: -2.1 USD\fBefore: 2.75%\fAfter: 3.125%\fPhase: ٣٢.٥٠ ms\fCorrection: −0.050 ms')
  const run=question=>api.execute(chat([user(question,[file])]),'en',hooks())
  const minus=await run('Calculate "Net receipts" minus "Credit" in the attached document')
  assert.equal(minus.factualAudit.counts.computed,1)
  assert.match(minus.content,/9007199254740993\.1 USD/)
  assert.deepEqual(minus.sources.map(x=>x.text),['Net receipts: 9007199254740993.125 USD','Credit: 0.025 USD'])
  assert.deepEqual(api.sourceNumbers(minus.content,10),[1,2])
  const sum=await run('Sum "Net receipts", "Credit" and "Fee" from the attached document')
  assert.match(sum.content,/9007199254740991\.05 USD/)
  const diff=await run('What is the difference between "Before" and "After" in the attached document?')
  assert.match(diff.content,/0\.375 percentage points/);assert.match(diff.content,/-0\.375 percentage points/)
  for(const result of [minus,sum,diff])assert.equal(result.inputTokens+result.outputTokens,0)
  const hebrew=await api.execute(chat([user('חשב את ההפרש בין "Before" ו-"After" במסמך המצורף',[file])]),'en',hooks())
  assert.match(hebrew.content,/נקודות אחוז/);assert.equal(hebrew.factualAudit.counts.computed,1)
  const arabic=await run('Calculate "Phase" minus "Correction" in the attached document')
  assert.match(arabic.content,/32\.55 ms/);assert.equal(arabic.factualAudit.counts.computed,1)
})

test('current cross-document comparisons bind filenames and present all literal records',async()=>{
  const files=[doc('Balance: USD 1,220.50\fBalance: 1220.5 USD','June.docx'),doc('Balance: 1200.25 USD','July.docx'),doc('Balance: 1500 USD','August.docx')]
  const authored=user('Compare "Balance" across the attached documents?',files)
  const c=chat([authored]);assert.ok(api.documentFieldIntent(authored,c))
  const result=await api.execute(c,'en',hooks())
  assert.equal(result.factualAudit.counts.computed,1)
  assert.match(result.content,/Highest recorded value.*1500 USD/)
  assert.match(result.content,/299\.75 USD/)
  assert.deepEqual(result.sources.map(r=>r.name),['June.docx','June.docx','July.docx','August.docx'])
  const q=user('Calculate "Balance" in "August.docx" minus "Balance" in "June.docx" from the attached documents',files)
  const exact=await api.execute(chat([q]),'en',hooks())
  assert.match(exact.content,/279\.5 USD/)
  assert.deepEqual(exact.sources.map(r=>r.name),['August.docx','June.docx','June.docx'])
  const a={...answer(exact.content),sources:exact.sources}
  for(let i=1;i<=3;i++)assert.equal(api.resolveSource([q,a],a,i)?.source.text,exact.sources[i-1].text)
})

test('ambiguous quantities, incompatible units and missing sources produce literal evidence without a claimed calculation',async()=>{
  const run=(text,files)=>api.execute(chat([user(text,files)]),'en',hooks())
  const q='Calculate "A" minus "B" in the attached document'
  for(const text of ['A: 2 USD\fB: 1 EUR','A: 2 USD\fA: 3 USD\fB: 1 USD','A: 2 USD\fA:\fB: 1 USD','A: 1,234 USD\fB: 1 USD','A: approx 2\fB: 1','A: $200\fB: $100','A: 1.2 pending\fB: 1 pending','A: 2USD\fB: 1USD','A: 2 USD','A: 2–3 USD\fB: 1 USD','A: ١,٢٣٤ USD\fB: 1 USD','A: ١٬٢٣٤.٥ USD\fB: 1 USD','A: 32.٥ USD\fB: 1 USD']){
    const result=await run(q,[doc(text)])
    assert.equal(result.factualAudit.counts.computed,0,text)
    assert.equal(result.inputTokens+result.outputTokens,0)
    assert.match(result.content,/exact numeric calculation|insufficient record evidence/)
  }
  const duplicate=await run('Compare "A" in "same.docx" and "B" in "other.docx" from the attached documents',[doc('A: 2 USD','same.docx'),doc('A: 4 USD','same.docx'),doc('B: 1 USD','other.docx')])
  assert.match(duplicate.content,/does not identify exactly one/);assert.equal(duplicate.factualAudit.counts.computed,0)
  const nonNumeric=await run('Compare "Signal" across the attached documents',[doc('Signal: stable','a.docx'),doc('Signal: unstable','b.docx')])
  assert.match(nonNumeric.content,/different text/);assert.equal(nonNumeric.factualAudit.counts.computed,0)
})

test('duration conversion is exact and case-sensitive, including equivalent duplicate source records',async()=>{
  const run=(q,text)=>api.execute(chat([user(q,[doc(text)])]),'en',hooks())
  const difference='What is the difference between "A" and "B" in the attached document?'
  const mixed=await run(difference,'A: 37 s\fB: 2 min')
  assert.equal(mixed.factualAudit.counts.computed,1);assert.match(mixed.content,/83 s/);assert.match(mixed.content,/-83 s/)
  assert.match(mixed.content,/2 × 60 = 120 s/)
  const equivalent=await run('Compare "A" and "B" in the attached document','A: 60 s\fA: 1 min\fB: 1 דקה')
  assert.equal(equivalent.factualAudit.counts.computed,1);assert.match(equivalent.content,/All recorded numeric values are equal/)
  const tiny=await run(difference,'A: 1 µs\fB: 1 ns')
  assert.match(tiny.content,/0\.000000999 s/)
  for(const text of ['A: 1 S\fB: 1 s','A: 1 m\fB: 1 min','A: 2 min\fB: 2 USD','A: 3%\fB: 1 h','A: 1 min\fA: 59 s\fB: 2 min']){
    const r=await run(difference,text);assert.equal(r.factualAudit.counts.computed,0,text)
  }
})

test('arithmetic follows the same visible scope, and nonliteral or conditional requests fall through',async()=>{
  const old=user('Review the attached note',[doc('Amount: 100 USD\fTax: 15 USD')]),next=user('Calculate "Amount" minus "Tax" in the attached document')
  const c=chat([old,answer('Old answer: 999'),next])
  assert.equal(api.documentFieldIntent(next,c),true)
  assert.match((await api.execute(c,'en',hooks())).content,/85 USD/)
  for(const changed of [{...c,cutoff:1},{...c,origin:'branch'},{...c,editBoundary:2},{...c,writingId:'x'},{...c,datasets:[{id:'d'}]}])assert.equal(api.documentFieldIntent(next,changed),false)
  const fresh=user(next.content,[doc('Amount: 70 USD\fTax: 10 USD')])
  const r=await api.execute(chat([old,answer('Prior'),fresh]),'en',hooks())
  assert.match(r.content,/60 USD/);assert.ok(r.sources.every(s=>s.message===fresh.id))
  for(const question of ['Estimate the accounting impact of "Amount" from the attached document','Calculate "Amount" minus "Tax" in the attached document if the rate changes','Compare monthly revenue trends across the attached documents','Calculate "Amount" times "Tax" in the attached document']){
    const msg=user(question,[doc('Amount: 70 USD\fTax: 10 USD')]),conversation=chat([msg])
    assert.equal(api.sourceFieldTurn(conversation,conversation.messages,'en',hooks().signal),undefined)
  }
})

test('explicit ratios and percentages use exact quotients, ordered operands and zero inference',async()=>{
  const ratio='Calculate the ratio of "A" to "B" in the attached document'
  const percent='What percentage of "B" is "A" in the attached document?'
  const cases=[
    [ratio,'A: 8 USD\fB: 32 USD','0.25'],
    [percent,'A: 8 USD\fB: 32 USD','25%'],
    [ratio,'A: 2\fB: 6','1/3'],
    [percent,'A: 2\fB: 6','(100/3)%'],
    [percent,'A: 1 USD\fB: 8 USD','12.5%'],
    [ratio,'A: 9007199254740993.125 USD\fB: 0.125 USD','72057594037927945'],
    [ratio,'A: 0.0000000000000000001\fB: 0.4','0.00000000000000000025'],
    [ratio,'A: 6 USD\fB: -8 USD','-0.75'],
    [ratio,'A: -2\fB: 6','-1/3'],
    [ratio,'A: -6\fB: -8','0.75'],
    [ratio,'A: 0\fB: -3','0'],
    [percent,'A: 0\fB: 8','0%'],
    [percent,'A: 10\fB: 4','250%'],
    [ratio,'A: 1.5 min\fB: 120 s','0.75'],
    [percent,'A: ٣٢.٥٠ ms\fB: 65 ms','50%'],
    [percent,'A: 2.75%\fB: 3.125%','88%'],
    ['What percentage is "A" of "B" in the attached document?','A: 2\fB: 10','20%'],
    ['מהו האחוז של "A" מתוך "B" במסמך המצורף?','A: 8 USD\fB: 32 USD','25%'],
    ['חשב את היחס בין "A" ל-"B" במסמך המצורף','A: 2\fB: 6','1/3']
  ]
  for(const [question,text,expected] of cases){
    const authored=user(question,[doc(text)]),conversation=chat([authored])
    assert.ok(api.documentFieldIntent(authored,conversation),question)
    const result=await api.execute(conversation,'en',hooks())
    assert.equal(result.content.split('\n\n').at(-1).split(' · ').at(-1),'**'+expected+'**',text)
    assert.equal(result.factualAudit.counts.computed,1,text)
    assert.equal(result.factualAudit.counts.source,2,text)
    assert.equal(result.inputTokens+result.outputTokens,0,text)
    assert.deepEqual(result.sources.map(s=>s.text),text.split('\f'))
    assert.deepEqual(api.sourceNumbers(result.content,10),[1,2])
    const reply={...answer(result.content),sources:result.sources}
    for(let i=1;i<=2;i++)assert.equal(api.resolveSource([authored,reply],reply,i)?.source.text,result.sources[i-1].text)
    if(question.startsWith('מהו'))assert.match(result.content,/האחוז המחושב במדויק/)
    if(question.startsWith('חשב'))assert.match(result.content,/היחס המספרי המדויק/)
    if(text.includes(' min'))assert.match(result.content,/1\.5 × 60 = 90 s/)
    if(text.includes('2.75%'))assert.match(result.content,/recorded percentages themselves/)
  }
})

test('percentage and ratio requests preserve evidence when the requested division cannot be established',async()=>{
  const ratio='What is the ratio of "A" to "B" in the attached document?'
  const percent='What percentage of "B" is "A" from the attached document?'
  const cases=[
    [ratio,'A: 6 USD\fB: 0 USD',/denominator is zero/],
    [percent,'A: 0\fB: 0',/denominator is zero/],
    [percent,'A: -6\fB: 8',/nonnegative numerator and a positive denominator/],
    [percent,'A: 6\fB: -8',/nonnegative numerator and a positive denominator/],
    [ratio,'A: 20 °C\fB: 10 °C',/offset zero point/],
    [percent,'A: 20 °F\fB: 10 °F',/offset zero point/],
    [ratio,'A: 2 USD\fB: 4 EUR',/exact numeric calculation/],
    [percent,'A: 2%\fB: 4',/exact numeric calculation/],
    [percent,'A: 2 USD\fB: 4 USD\fB: 8 USD',/exact numeric calculation/],
    [ratio,'A: 1,234 USD\fB: 100 USD',/exact numeric calculation/],
    [ratio,'A: 2 USD\fB:',/exact numeric calculation/],
    [ratio,'A: 2 USD',/insufficient record evidence/]
  ]
  for(const [question,text,message] of cases){
    const result=await api.execute(chat([user(question,[doc(text)])]),'en',hooks())
    assert.match(result.content,message,text)
    assert.equal(result.factualAudit.counts.computed,0,text)
    assert.equal(result.inputTokens+result.outputTokens,0,text)
    assert.deepEqual(result.sources.map(s=>s.text),text.split('\f'))
  }
})

test('quoted percentages bind current distinct named records without broadening the authorized request',async()=>{
  const files=[doc('Total: 8 USD','current.docx'),doc('Total: 2 USD','prior.docx')]
  const authored=user('What percentage of "Total" in "current.docx" is "Total" in "prior.docx" in the attached documents?',files)
  const result=await api.execute(chat([authored]),'en',hooks())
  assert.match(result.content,/25%/)
  assert.deepEqual(result.sources.map(s=>[s.name,s.text]),[['prior.docx','Total: 2 USD'],['current.docx','Total: 8 USD']])
  const hebrew=user('מהו האחוז של "Total" ב "prior.docx" מתוך "Total" ב "current.docx" במסמכים המצורפים?',files)
  const localized=await api.execute(chat([hebrew]),'en',hooks())
  assert.match(localized.content,/25%/)
  assert.deepEqual(localized.sources.map(s=>s.name),['prior.docx','current.docx'])
  const duplicate=user(authored.content,[...files,doc('Total: 4 USD','current.docx')])
  const ambiguous=await api.execute(chat([duplicate]),'en',hooks())
  assert.match(ambiguous.content,/filename does not identify exactly one/)
  assert.equal(ambiguous.factualAudit.counts.computed,0)

  const next=user(authored.content),conversation=chat([authored,answer('Old answer: 999%'),next])
  assert.equal(api.documentFieldIntent(next,conversation),true)
  for(const changed of [{...conversation,editBoundary:2},{...conversation,origin:'fork'},{...conversation,project:true},{...conversation,datasets:[{id:'d'}]}])
    assert.equal(api.documentFieldIntent(next,changed),false)
  const replacement=user(authored.content,[doc('Total: 10 USD','current.docx'),doc('Total: 4 USD','prior.docx')])
  const fresh=await api.execute(chat([authored,answer('Old answer: 999%'),replacement]),'en',hooks())
  assert.match(fresh.content,/40%/);assert.ok(fresh.sources.every(s=>s.message===replacement.id))
  for(const q of [
    'What percentage change occurred between "A" and "B" in the attached document?',
    'What percentage of "B" is "A" in the attached document if tax increases?',
    'What percentage of A is B in the attached document?',
    'Calculate the ratio of "A" and "B" in the attached document',
    'Calculate the ratio of "A" to "B" across the attached documents',
    'What percentage of "A" is "A" in the attached document?'
  ]){
    const msg=user(q,[doc('A: 2 USD\fB: 8 USD')]),c=chat([msg])
    assert.equal(api.sourceFieldTurn(c,c.messages,'en',hooks().signal),undefined,q)
  }
})

test('the no-model composer saves a literal document lookup and reopens its original source receipt',{timeout:60000},async t=>{
  const {build}=await import('vite'),{chromium}=await import('playwright')
  const {output}=await build({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,logLevel:'error',build:{write:false,minify:false}})
  const assets=new Map(output.map(item=>['/'+item.fileName,item.code??item.source]))
  const browser=await chromium.launch(process.env.CHROMIUM_BIN?{executablePath:process.env.CHROMIUM_BIN,headless:true}:{channel:'chrome',headless:true})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1200,height:850},locale:'en-US'})
  t.after(()=>page.close())
  const errors=[],calls=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname==='/'?'/index.html':url.pathname
    if(url.origin!=='http://localhost'||!assets.has(path)){errors.push(path);return route.abort()}
    return route.fulfill({body:Buffer.from(assets.get(path)),contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'application/octet-stream'})
  })
  const literal='Valve limit: $12$ bar (AC) ~~x~~ [S2] \\(x\\) \\[y\\] `raw`'
  const original={...user('Local operations note',[doc(literal+'\fOperating mode: standby\fFuel: 150.25 USD\fCredit: 0.05 USD')]),id:uid().replaceAll('-','')}
  let saved={...chat([original,{...answer('I have the note.'),id:uid().replaceAll('-','')}]),id:uid().replaceAll('-',''),rev:0}
  await page.exposeFunction('cycle12Native',async(command,message)=>{
    calls.push(command+'.'+message.op)
    if(command==='infer'&&message.op==='models')return {models:[],localOnly:true}
    if(command==='studio'&&message.op==='list')return [saved]
    if(command==='studio'&&message.op==='save'){
      assert.equal(message.rev,saved.rev)
      saved={...message.chat,rev:saved.rev+1};return {rev:saved.rev}
    }
    throw Error('Unexpected document field transport '+command+'.'+message.op)
  })
  await page.addInitScript(id=>{
    localStorage.setItem('conversation',id);localStorage.setItem('ui_language','en')
    window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:(command,{message})=>window.cycle12Native(command,message)}
  },saved.id)
  await page.goto('http://localhost/')
  // Send stays off until the saved conversation opens.
  await page.getByText('I have the note.',{exact:true}).waitFor()
  const input=page.locator('.sdComposer textarea'),send=page.getByRole('button',{name:'Send message',exact:true})
  await input.fill('Extract "Valve limit" from the attached document')
  for(let i=0;i<50&&!await send.isEnabled();i++)await new Promise(r=>setTimeout(r,50))
  assert.ok(await send.isEnabled())
  await send.click()
  await page.getByText('Matching entries in the attached document text.',{exact:true}).waitFor()
  for(let i=0;i<50&&saved.messages.at(-1)?.sources?.[0]?.text!==literal;i++)await new Promise(r=>setTimeout(r,50))
  const published=saved.messages.at(-1)
  assert.equal(published.state,'done')
  assert.deepEqual(published.sources,[{message:original.id,attachment:0,name:'operations.docx',format:'docx',section:0,start:0,text:literal}])
  assert.deepEqual(api.sourceNumbers(published.content,10),[1])
  assert.equal(await page.locator('.sdSourceRecord').textContent(),literal)
  assert.equal(await page.locator('.sdCite').count(),1)
  assert.equal(await page.locator('.sdSourceRecord .katex').count(),0)
  assert.equal(published.inputTokens+published.outputTokens,0)
  assert.deepEqual(published.calls,[])
  await page.reload()
  await page.getByText('Matching entries in the attached document text.',{exact:true}).waitFor()
  assert.equal(await page.locator('.sdSourceRecord').textContent(),literal)
  assert.deepEqual(saved.messages.at(-1).sources,published.sources)
  await input.fill('Calculate "Fuel" minus "Credit" in the attached document')
  assert.ok(await send.isEnabled())
  await send.click()
  await page.getByText('First value minus second',{exact:false}).waitFor()
  for(let i=0;i<50&&saved.messages.at(-1)?.factualAudit?.counts.computed!==1;i++)await new Promise(r=>setTimeout(r,50))
  const computed=saved.messages.at(-1)
  assert.equal(computed.state,'done');assert.equal(computed.factualAudit.counts.computed,1);assert.match(computed.content,/150\.2 USD/)
  assert.deepEqual(computed.sources.map(s=>s.text),['Fuel: 150.25 USD','Credit: 0.05 USD'])
  assert.equal(computed.inputTokens+computed.outputTokens,0);assert.deepEqual(computed.calls,[])
  await input.fill('What percentage of "Fuel" is "Credit" in the attached document?')
  assert.ok(await send.isEnabled())
  await send.click()
  await page.getByText('Exact percentage of the recorded value',{exact:false}).waitFor()
  for(let i=0;i<50&&!saved.messages.at(-1)?.content?.includes('(20/601)%');i++)await new Promise(r=>setTimeout(r,50))
  const percentage=saved.messages.at(-1)
  assert.equal(percentage.state,'done');assert.equal(percentage.factualAudit.counts.computed,1)
  assert.match(percentage.content,/\(20\/601\)%/)
  assert.deepEqual(percentage.sources.map(s=>s.text),['Credit: 0.05 USD','Fuel: 150.25 USD'])
  assert.equal(percentage.inputTokens+percentage.outputTokens,0);assert.deepEqual(percentage.calls,[])
  await page.reload()
  await page.getByText('Exact percentage of the recorded value',{exact:false}).waitFor()
  assert.deepEqual(saved.messages.at(-1).sources,percentage.sources)
  assert.ok(calls.every(op=>['studio.list','studio.save','infer.models'].includes(op)),calls.join(', '))
  assert.deepEqual(errors,[])
})
