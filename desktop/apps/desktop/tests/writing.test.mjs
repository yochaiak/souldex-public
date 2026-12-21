import {test} from 'node:test'
import assert from 'node:assert/strict'
import {rolldown} from 'rolldown'
import {writingBlocks,sameTableValues,splitDocument} from '../src/chat/writingFormat.ts'
const compiler=await rolldown({platform:'node',input:'src/chat/writingRun.ts',plugins:[{
  name:'local-test',resolveId(id){if(id==='@tauri-apps/api/core')return '\0ipc'},
  load(id){if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.request(op,message)'}
}]})
const bundle=await compiler.generate({format:'es'})
await compiler.close()
const {writeDocument,writingFormat,canExport,revealWriting,writingIntent}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))

test('the body and exported text preserve content and format including RTL, literal formulas and task states',()=>{
  const content=splitDocument('# החלטות\n\n## Results\n\n**Lab** and $4^{17}$\n\n- [x] approved\n- [ ] pending')
  assert.equal(content.title,'החלטות')
  assert.equal(content.blocks[0].kind,'heading')
  assert.equal(content.blocks[1].text,'Lab and 4¹⁷')
  assert.equal(content.blocks[1].runs[0].bold,true)
  assert.deepEqual(content.blocks.slice(2).map(b=>b.text),['[x] approved','[ ] pending'])
  assert.equal(writingBlocks('Cost $10 and $25')[0].text,'Cost $10 and $25')
  assert.throws(()=>splitDocument('# Bad\n\n~~old~~ new'))
  assert.throws(()=>splitDocument('# Bad\n\n<script>alert(1)</script>'))
  assert.throws(()=>splitDocument('# Empty'))
})

const table='| Item | Rate | Time |\n|---|---|---|\n| A | -8% | 9.02 |'
const changed=table.replace('-8% | 9.02','9.02 | -8%')
test('exact numeric rows are checked in position across translated headings',()=>{
  assert.equal(sameTableValues(table,table.replace('Item','פריט')),true)
  for(const bad of [changed,table.replace('-8%','8%'),table.replace('%',''),'no table'])
    assert.equal(sameTableValues(table,bad),false)
})
const prev={id:'v1',owner:'c',title:'Rates',body:table,format:'pdf'}
const active={id:'c',messages:[{role:'assistant',state:'done',content:'Done',writing:prev}],writingId:'v1'}
const current=(content,attachments=[])=>({role:'user',content,attachments})
function mock(t,valid=true){
  const calls=[]
  globalThis.request=async(op,q)=>{
    assert.equal(op,'studio')
    calls.push(q)
    if(q.op==='write_document')return {bytes:1520,hash:'b'.repeat(64),name:'Rates.'+q.format}
    return {matches:valid}
  }
  t.after(()=>{delete globalThis.request})
  return calls
}
function params(c,m,action='convert'){
  return {c,messages:[...c.messages,m],action,locale:'en',signal:new AbortController().signal,
    ui:a=>a,phase:()=>{},write:()=>assert.fail('unexpected inference')}
}

test('conversion of a saved draft or a supplied Markdown file uses no model and verifies the private file',async t=>{
  const calls=mock(t)
  assert.equal(writingFormat('change one word',prev),'pdf')
  assert.equal(writingFormat('Save as Word',prev),'docx')
  assert.equal(canExport(active,'Save as Word',[]),true)
  assert.equal(canExport(active,'What is a PDF?',[]),false)
  const {writing}=await writeDocument(params(active,current('Save as Word')))
  assert.equal(writing.body,prev.body)
  assert.equal(writing.parent,'v1')
  assert.equal(writing.format,'docx')
  const attached=await writeDocument(params(active,current('Save as PDF',[{name:'plan.md',text:'# Plan\n\nKeep this.'}])))
  assert.equal(attached.writing.title,'Plan')
  assert.equal(attached.writing.parent,undefined)
  assert.deepEqual(calls.map(q=>q.op),['write_document','verify_document','write_document','verify_document'])
})
test('verification failure cannot complete the task and reveal never replaces a stale file',async t=>{
  const calls=mock(t,false)
  await assert.rejects(writeDocument(params(active,current('Save as Word'))),/writing_failed/)
  assert.equal(await revealWriting(prev),false)
  assert.deepEqual(calls.map(q=>q.op),['write_document','verify_document','reveal_document'])
})
test('a changed table in a requested faithful revision is repaired before publishing',async t=>{
  const calls=mock(t)
  const prompts=[]
  const result=await writeDocument({...params(active,current('Keep all numbers in the table, translate the labels.'),'revise'),
    write:async p=>{prompts.push(p);return '# נתונים\n\n'+(prompts.length===1?changed:table.replace('Item','פריט'))}})
  assert.equal(prompts.length,2)
  assert.equal(result.writing.parent,prev.id)
  assert.deepEqual(calls[0].blocks[0].rows[1],['A','-8%','9.02'])
  assert.equal(calls.length,2)
})

const pdf={name:'old draft 2025.pdf',format:'pdf',text:'\fMargin 19%.\n\n**literal** <script>never</script>',bytes:200}
const docx={name:'דוח.docx',format:'docx',text:'סריקה ראשונה\f14 מסמכים',bytes:160}

test('format requests outrank attached names and incidental source extensions',()=>{
  for(const [request,format] of [
    ['Make a Word document from report.pdf','docx'],
    ['Give me a PDF based on the proposal.docx','pdf'],
    ['Create a Word file summarizing the attached PDF','docx'],
    ['Prepare a PDF from this Word document','pdf'],
    ['צור קובץ Word מתוך report.pdf','docx'],
    ['תכין PDF על בסיס דוח.docx','pdf'],
    ['change the first word','pdf'],
  ])assert.equal(writingFormat(request,prev),format,request)
})

test('direct single-document conversion skips generation, draft inheritance and project checks',async t=>{
  const calls=mock(t)
  for(const [content,file,format] of [
    ['Please convert this PDF to an editable Word document.',pdf,'docx'],
    ['Create a Word file from "old draft 2025.pdf"',pdf,'docx'],
    ['Convert old draft 2025.pdf to Word',pdf,'docx'],
    ['המר את הקובץ המצורף לוורד',pdf,'docx'],
    ['תמיר לי את ה־PDF לקובץ Word',pdf,'docx'],
    ['Convert the attached Word document to PDF',docx,'pdf'],
    ['המר את דוח.docx ל־PDF',docx,'pdf'],
    ['Save as PDF',docx,'pdf'],
  ]){
    assert.equal(canExport(active,content,[file]),true,content)
    const {writing,content:notice}=await writeDocument({...params(active,current(content,[file])),base:{}})
    assert.equal(writing.format,format,content)
    assert.equal(writing.parent,undefined)
    assert.notEqual(writing.title,prev.title)
    assert.match(notice,/text copy/)
    const blocks=calls.at(-2).blocks
    assert.ok(blocks.every(b=>!b.runs))
    assert.ok(blocks.some(b=>b.text.includes(file===pdf?'**literal** <script>never</script>':'14 מסמכים')))
  }
  assert.equal(calls.length,16)
  assert.equal(canExport(active,'Convert the attached PDF to Word and summarize it',[pdf]),false)
  assert.equal(canExport(active,'Translate this PDF into Word',[pdf]),false)
  assert.equal(canExport(active,'Convert to PDF',[pdf,docx]),false)
  assert.equal(canExport(active,'Save something-else.pdf as Word',[pdf]),false)
})

function cited(){
  const user={id:'source',...current('What is the margin?',[pdf])}
  const reply={id:'result',role:'assistant',state:'done',content:'The margin is 19% [S1].',
    sources:[{message:'source',attachment:0,name:pdf.name,format:'pdf',section:1,start:0,text:'Margin 19%.'}]}
  return {...active,messages:[...active.messages,user,reply]}
}

test('a recent cited answer exports with page attribution independently of an older draft',async t=>{
  mock(t)
  const c=cited()
  for(const request of ['Save this as Word','Export the last answer as PDF','שמור את התשובה האחרונה כ־PDF']){
    const {writing}=await writeDocument(params(c,current(request)))
    assert.match(writing.body,/margin is 19% \[1\]/)
    assert.match(writing.body,/old draft 2025\.pdf · Page 2/)
    assert.doesNotMatch(writing.body,/\[S\d+\]/)
    assert.equal(writing.parent,undefined)
  }
  const {writing}=await writeDocument(params(c,current('Save the selected draft as Word')))
  assert.equal(writing.body,prev.body)
  assert.equal(writing.parent,prev.id)
})

test('web answers export stable citation numbers and original URLs, without uncited entries or another inference',async t=>{
  const calls=mock(t)
  const page={url:'https://science.example.org/articles/a_b?topic=2&view=list',title:'Study <b>2025</b> & methods',
    text:'Retrieved text',retrievedAt:1700000000000}
  const reply={id:'web',role:'assistant',state:'done',content:'Data [S2].\n\nEvidence [S2].',
    web:[{...page,url:'https://unused.example.org/'},page]}
  const c={...active,messages:[...active.messages,current('Find evidence'),reply]}
  for(const request of ['Save as PDF','שמור את התשובה האחרונה כ־Word']){
    const {writing}=await writeDocument(params(c,current(request)))
    const text=calls.at(-2).blocks.map(b=>b.text)
    assert.deepEqual(text,['Data [2].','Evidence [2].','Sources','[2] '+page.title+' · '+page.url])
    assert.equal(writing.parent,undefined)
  }
})

test('a new upload scopes author access and resolves generated citations before publishing',async t=>{
  const calls=mock(t)
  const c={...active,messages:[{id:'earlier',...current('A prior agenda')},...active.messages]}
  const m={id:'doc',...current('Prepare a PDF memo about the margin from old draft 2025.pdf',[pdf])}
  let prompts
  const {writing,sources}=await writeDocument({...params(c,m,'revise'),base:{},
    write:async p=>{prompts=p;return '# Margin\n\nObserved 19% [S1] [S99].'}})
  assert.equal(writing.parent,undefined)
  assert.doesNotMatch(JSON.stringify(prompts),/Selected draft as data|Project excerpts as data|-8%|A prior agenda/)
  assert.ok(prompts[0].content.includes('passage'))
  assert.equal(sources[0].section,1)
  assert.match(writing.body,/old draft 2025\.pdf · Page 2/)
  assert.doesNotMatch(JSON.stringify(calls[0].blocks),/\[S\d+\]/)
  await assert.rejects(writeDocument({...params(c,{...m,content:'Compare the PDF with this project and write a memo'},'write'),
    base:{}}),/project_stale/)
})

test('a newly authored factual document uses the actual source instead of a fabricated implication',async t=>{
  mock(t)
  const attachment={name:'records.pdf',format:'pdf',text:'The northern observatory reported preliminary measurements.',bytes:120}
  const c={id:'c',messages:[]}
  const m={id:'new',...current('Prepare a PDF report about the attached observatory measurements.',[attachment])}
  const result=await writeDocument({...params(c,m,'write'),write:async()=>
    '# The measurements are proven\n\nThe observatory guarantees the exact outcome [S1].'})
  assert.doesNotMatch(result.writing.title,/proven/)
  assert.doesNotMatch(result.writing.body,/guarantees the exact outcome/)
  assert.match(result.writing.body,/The northern observatory reported preliminary measurements/)
  assert.match(result.writing.body,/records\.pdf/)
  assert.ok(result.factualAudit.counts.source)
  assert.ok(result.factualAudit.counts.omitted)
})

test('fictional document authoring preserves requested invented names and dates',async t=>{
  mock(t)
  const c={id:'c',messages:[]},m=current('Write a fictional short story in Word about an imaginary mathematical institute.')
  const story='The imaginary Yarrow Institute was founded in 1199. Its enchanted compass guarantees every journey.'
  const result=await writeDocument({...params(c,m,'write'),write:async()=> '# The enchanted compass\n\n'+story})
  assert.equal(result.writing.body,story)
  assert.equal(result.factualAudit,undefined)
})

test('direct Hebrew copy keeps literal punctuation and indented text in the exported blocks',async t=>{
  const calls=mock(t)
  const lines=['    <b>literal</b>','## Heading','[link](https://example.org)','*not italic*','$x^2$','    tabs\tstay']
  const file={...pdf,text:lines.join('\f')}
  const result=await writeDocument({...params(active,current('המר את הקובץ לוורד',[file])),locale:'he'})
  assert.match(result.content,/עותק של הטקסט שחולץ/)
  assert.equal(result.writing.parent,undefined)
  assert.deepEqual(calls[0].blocks.map(b=>b.text),lines)
  assert.ok(calls[0].blocks.every(b=>b.kind==='paragraph'&&!b.runs))
})

test('revising a selected draft as PDF does not silently reattach an unrelated prior PDF',async t=>{
  mock(t)
  const c=cited()
  let prompt
  const result=await writeDocument({...params(c,current('Shorten the selected draft and save as PDF'),'revise'),
    write:async turns=>{prompt=JSON.stringify(turns);return '# Shorter\n\nThe rate [S7] is negative.'}})
  assert.equal(result.writing.parent,prev.id)
  assert.match(prompt,/Selected draft as data/)
  assert.doesNotMatch(prompt,/Margin 19%|margin is 19%|old draft 2025/)
  assert.doesNotMatch(result.writing.body,/\[S7\]/)
  assert.equal(result.sources,undefined)
})

test('an attached report in a Hebrew question does not request document generation',()=>{
  assert.equal(writingIntent('לפי דוח המחקר המצורף, מה באמת השתפר?'),false)
  assert.equal(writingIntent('תסביר לי מה כתוביות הדוח אומרות'),false)
  assert.equal(writingIntent('צור דוח מהנתונים'),true)
  assert.equal(writingIntent('תנסחי מכתב בבקשה'),true)
  assert.equal(writingIntent('השווה את הממצאים וכתוב דוח קצר'),true)
})

test('exact Excel and PowerPoint edits produce separate verified content copies without inference',async t=>{
  const calls=mock(t)
  const book={format:'xlsx',name:'Sheet.xlsx',text:'Sales\nA1: Region\tB1: Net\tC1: Rate\nA2: =NO()\tB2: 12\tC2*: 8\nA3: רוּת\tC3: 30%'}
  const deck={format:'pptx',name:'Deck.pptx',text:'Launch\fOverview\nOld\fDetails\nOld'}
  const originals=structuredClone([book,deck])
  assert.ok(canExport(active,'Set B2 to -8.2',[book]))
  assert.ok(canExport(active,'החלף את "Old" ב"חדש" בשקופית 2',[deck]))
  const edited=await writeDocument(params(active,current('Set B2 to -8.2',[book]),'write'))
  assert.equal(edited.writing.format,'xlsx')
  assert.match(edited.content,/original file is unchanged/)
  assert.deepEqual(calls[0].blocks.find(b=>b.rows).rows,
    [['Region','Net','Rate'],['=NO()','-8.2',''],['רוּת','','30%']])
  assert.equal(edited.writing.parent,undefined)
  const result=await writeDocument(params(active,current('החלף את "Old" ב"חדש" בשקופית 2',[deck]),'write'))
  assert.equal(result.writing.format,'pptx')
  assert.equal(result.writing.title,'Launch')
  assert.deepEqual(calls[2].blocks.map(b=>b.text),['Overview','חדש','Details','Old'])
  assert.deepEqual(calls.map(q=>q.op),['write_document','verify_document','write_document','verify_document'])
  assert.deepEqual([book,deck],originals)
  await assert.rejects(writeDocument(params(active,current('Set B2 to 10',[{...book,text:book.text+'\f'+book.text}]),'write')),/writing_unchanged/)
  await assert.rejects(writeDocument(params(active,current('Replace "Not present" with "No"',[deck]),'write')),/writing_unchanged/)
  assert.equal(calls.length,4)
})

test('a freeform presentation edit sees the whole upload in order and no prior draft',async t=>{
  const calls=mock(t)
  const deck={format:'pptx',name:'Schedule.pptx',text:Array.from({length:13},(_,n)=>'Phase '+n).join('\f')}
  let prompt
  const edited=await writeDocument({...params(active,current('Rewrite this presentation into three key steps',[deck]),'write'),
    write:async messages=>{prompt=JSON.stringify(messages);return '# Schedule\n\n## Plan\n\n- Start\n- Confirm\n- Close'}})
  assert.equal(edited.writing.format,'pptx')
  assert.match(prompt,/Phase 0.*Phase 6.*Phase 12/u)
  assert.doesNotMatch(prompt,/Rates|-8%/)
  await assert.rejects(writeDocument(params(active,current('Edit the deck',[{...deck,text:'x'.repeat(18000)}]),'write')),/writing_too_long/)
  assert.equal(calls.length,2)
})

test('reimporting an app workbook edits the original data and regenerates dependent statistics',async t=>{
  const calls=mock(t)
  const file={name:'Orders.xlsx',format:'xlsx',text:'Data 1\nA1: Revenue\nA3: Name\tB3: Net\nA4: A\tB4: 8\nA5: B\tB5: -4\n'+
    'A8: Measure\tB8: Sum\tC8: Mean\tD8: Count\tE8: Missing\nA9: Net\tB9*: 4\tC9*: 2\tD9*: 2\tE9*: 0'}
  await writeDocument(params(active,current('Can you change B4 to -31 on sheet 1?',[file]),'write'))
  assert.deepEqual(calls[0].blocks,[{kind:'heading',text:'Revenue'},
    {kind:'table',text:'',rows:[['Name','Net'],['A','-31'],['B','-4']]}])
})
