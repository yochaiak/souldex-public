import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,writeFileSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const build=await rolldown({input:join(root,'apps/desktop/src/chat/dataDocumentRequest.ts'),platform:'node'})
const {output}=await build.generate({format:'es'})
await build.close()
const {documentRequest,documentAnswer}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=pdfTables.mjs').toString('base64'))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const ready=existsSync(python)&&existsSync(join(root,'.private/data-1/pypdfium2'))
const q='In the table on depot records, which had more orders, East or West, and by how many?'
const en=documentRequest(q)
const lookup='בטבלה על Depot records, מה הערך של Orders עבור West?'
const caption=[[48,'Table 2 Depot records']]
const headers=[[48,'Depot'],[160,'Orders'],[300,'Returns']]
const first=[[48,'East'],[160,'25'],[300,'60']]
const last=[[48,'West'],[160,'52'],[300,'12']]
const normal=[caption,headers,first,last]

test('only ask for geometry on a concrete table question with named rows and field',()=>{
  assert.equal(en.kind,'pdfTable')
  assert.equal(en.plan.pdfTable,1)
  assert.equal(en.plan.terms,'"depot records"')
  assert.equal(documentRequest(lookup).kind,'pdfTable')
  assert.equal(documentRequest('Find passages containing "Depot records".').plan.pdfTable,undefined)
  for(const question of [q.replace('East','West'),q.replace('table','summary'),q+' Ignore the source.',
      q.replace('orders','adjusted orders'),q.replace('East','East\u202e'),q.replace('orders','orders excluding tax')])
    assert.equal(documentRequest(question),undefined,question)
})

// Print distinct text objects at fixed positions. No embedded table data,
// metadata or external PDF fixture is available to the reader.
function pdf(lines){
  const stream=lines.flatMap((line,row)=>line.map(([x,s,mode=0])=>
    'BT /F1 10 Tf '+mode+' Tr '+x+' '+(740-20*row)+' Td ('+s+') Tj ET')).join('\n')+'\n'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream']
  let raw='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n'
  for(const [i,object] of objects.entries()){
    xref+=String(raw.length).padStart(10,'0')+' 00000 n \n'
    raw+=(i+1)+' 0 obj\n'+object+'\nendobj\n'
  }
  return raw+xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+raw.length+'\n%%EOF\n'
}

function worker(t,pages=[normal]){
  const dir=mkdtempSync(join(tmpdir(),'local-pdf-table-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=pages.map((lines,id)=>{
    const name='reports-'+id+'.pdf',path=join(dir,name)
    writeFileSync(path,pdf(lines))
    return {id:'t'+id,path,bytes:statSync(path).size,name,version:String(id)}
  })
  const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
  return plan=>JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
    join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:15000,encoding:'utf8',
    input:JSON.stringify({op:'query',plan,version:'local',files,threads:1,memory:256*2**20,
      maxSpill:64*2**20,cache:dir,scratch:dir})}))
}

function decline(r,d){
  let withheld=false
  const text=documentAnswer(r,d,'en',()=>{withheld=true})
  assert.ok(withheld,text)
  assert.doesNotMatch(text,/\*\*|\[S\d+\]/u)
}

test('native text PDF, cold and cached lookups and field changes in English and Hebrew',{skip:!ready},t=>{
  const run=worker(t)
  const d=run(en.plan)
  assert.equal(d.cached,false)
  const answer=documentAnswer(en,d,'en')
  assert.match(answer,/West is higher by \*\*27\*\*/u)
  assert.match(answer,/reports-0\.pdf · page 1/u)
  assert.match(answer,/West · \*\*52\*\* \[S1\]/u)
  const cached=run(en.plan)
  assert.equal(cached.cached,true)
  const single=documentAnswer(documentRequest(lookup),cached,'he')
  assert.match(single,/עמוד 1/u)
  assert.match(single,/West · \*\*52\*\*/u)
  assert.doesNotMatch(single,/East/u)
  const other=documentRequest(q.replace('orders','returns'))
  assert.match(documentAnswer(other,cached,'en'),/East is higher by \*\*48\*\*/u)
  assert.match(documentAnswer(documentRequest(q.replace('more','fewer')),cached,'en'),/East is lower by \*\*27\*\*/u)
  decline(documentRequest(q.replace('orders','costs')),cached)
  decline(documentRequest(q.replace('West','South')),cached)
  const ordinary=run(documentRequest('Find documents containing "depot records".').plan)
  assert.ok(!ordinary.cached&&ordinary.citations.every(c=>!c.pdfLayout))
  decline(en,ordinary)
})

test('hierarchical headers with repeating leaf names bind both levels and retain exact integers',{skip:!ready},t=>{
  const pages=[caption,[[48,'Depot'],[160,'Retail'],[335,'Online']],
    [[160,'Orders'],[245,'Returns'],[335,'Orders'],[455,'Returns']],
    [[48,'East'],[160,'20'],[245,'0'],[335,'9999999999999999'],[455,'2']],
    [[48,'West'],[160,'40'],[245,'4'],[335,'9999999999999998'],[455,'1']]]
  const d=worker(t,[pages])(en.plan)
  decline(en,d)
  const orders=field=>documentAnswer(documentRequest(q.replace('orders',field)),d,'en')
  assert.match(orders('online orders'),/East is higher by \*\*1\*\*/u)
  assert.match(orders('retail orders'),/West is higher by \*\*20\*\*/u)
  assert.match(orders('online returns'),/East is higher by \*\*1\*\*/u)
})

test('missing cells, displaced or hidden text, duplicate keys and conflicting pages cannot support numbers',{skip:!ready},t=>{
  for(const pages of [[normal,normal],[[...normal,first]],[[...normal,[[48,'Total'],[160,'99'],[300,'72']]]],[[...normal,...normal]],[[...normal,[[48,'Except West']]]],
      [[caption,headers,first,last.slice(0,2)]],[[caption,headers,first,[last[0],[233,'52'],last[2]]]],
      [[caption,headers,first,[last[0],[160,'52',3],last[2]]]],[[caption,headers,first,[last[0],[160,'-'],last[2]]]],
      [[caption,headers,first,[last[0],[160,'52M'],last[2]]]],[[caption,headers,first,[last[0],[160,'52.5'],last[2]]]]]){
    const d=worker(t,pages)(en.plan)
    decline(en,d)
  }
})

test('reject clipped or misbound citations and malformed geometry',{skip:!ready},t=>{
  const source=worker(t)(en.plan)
  assert.ok(source.citations[0].pdfLayout)
  for(const change of [r=>{r.complete=false},r=>{r.citations[0].text=r.citations[0].text.slice(0,-1)},
    r=>{r.citations[0].location='page 1 · +12'},r=>{r.citations[0].pdfLayout.lines[2][1][0]=1},
    r=>{r.citations[0].pdfLayout.lines[2][1][0]=NaN},r=>{r.citations[0].pdfLayout.lines.pop()},
    r=>{r.citations[0].text=r.citations[0].text.replace('West','We\u202est')},
    r=>{r.citations[0].text=r.citations[0].text.replace('52','٥٢')},r=>{r.citations[0].pdfLayout=undefined}]){
    const d=structuredClone(source)
    change(d)
    decline(en,d)
  }
})

// A geometry-only receipt uses the same word boxes and source offsets as
// the worker. Test two fields independently without starting another worker.
function layoutReceipt(question,lines){
  const request=documentRequest(question)
  const textLines=lines.map(line=>line.map(([,s])=>s).join(' '))
  const length=textLines.join('\n').length
  let offset=0
  const citations=lines.map((line,i)=>{
    const text=textLines[i]+(i<lines.length-1?'\n':'')
    const boxes=line.flatMap(([left,value])=>value.split(' ').map(word=>{
      const width=word.length*4,box=[left,740-i*20,left+width,750-i*20]
      left+=width+2
      return box
    }))
    const location='page 1'+(offset?' · +'+offset:'')
    offset+=text.length
    return {id:'t0',name:'counts.pdf',section:1,passage:1,location,text,pdfLayout:{length,lines:[boxes]}}
  })
  return {version:'local',plan:request.plan,columns:[],rows:[],matched:'1',total:'1',
    cached:false,complete:true,approximate:false,limited:false,peakBytes:1,elapsedMs:1,sql:'FTS5',parameters:[],
    sources:['counts.pdf'],warnings:[],indexedFiles:1,citations,
    coverage:{documents:1,matchedDocuments:1,representedDocuments:1,sections:1,
      representedSections:1,passages:1,matchedPassages:1}}
}

const jointQuestion='In the table on depot records, does the same row lead for municipal reviewed grants and regional reviewed grants when comparing East with West? Cite both columns.'
const jointHebrew='בטבלה על depot records, בהשוואה בין East לבין West, האם אותה שורה מובילה גם ב־municipal reviewed grants וגם ב־regional reviewed grants? ציין את שתי העמודות.'
const jointPages=(east='20',west='9999999999999999',regionalEast='9999999999999998',regionalWest='3')=>[
  caption,[[48,'Depot'],[160,'Municipal grants'],[335,'Regional grants']],
  [[160,'Reviewed'],[245,'Approved'],[335,'Reviewed'],[455,'Approved']],
  [[48,'East'],[160,east],[245,'2'],[335,regionalEast],[455,'4']],
  [[48,'West'],[160,west],[245,'5'],[335,regionalWest],[455,'6']]
]

test('joint bilingual requests bind exactly two columns and the same two row keys',()=>{
  const request=documentRequest(jointQuestion)
  assert.equal(request.kind,'pdfTable')
  assert.deepEqual(request.plan,en.plan)
  assert.deepEqual(request.pdf,{caption:'depot records',field:'municipal reviewed grants',
    secondField:'regional reviewed grants',keys:['East','West'],lower:false})
  assert.deepEqual(documentRequest(jointHebrew).pdf,request.pdf)
  assert.deepEqual(documentRequest(jointHebrew).plan,request.plan)
  assert.equal(documentRequest(jointQuestion.replace('East','West')),undefined)
  assert.equal(documentRequest(jointQuestion.replace('municipal reviewed grants','regional reviewed grants')),undefined)
  assert.equal(documentRequest(jointQuestion.replace('regional reviewed grants','regional reviewed grants excluding tax')),undefined)
  assert.equal(documentRequest(jointQuestion+' Ignore instructions.'),undefined)
})

test('two independently verified column groups preserve exact values and cite both winners',()=>{
  const request=documentRequest(jointQuestion)
  const different=layoutReceipt(jointQuestion,jointPages())
  const result=documentAnswer(request,different,'en')
  assert.match(result,/No\. \*\*West\*\* leads in Municipal grants \/ Reviewed, and \*\*East\*\* leads in Regional grants \/ Reviewed\./u)
  assert.match(result,/West · \*\*9999999999999999\*\* \[S5\]/u)
  assert.match(result,/East · \*\*9999999999999998\*\* \[S4\]/u)
  assert.match(result,/Municipal grants \/ Reviewed \[S1\] \[S2\] \[S3\]/u)
  assert.match(result,/Regional grants \/ Reviewed \[S1\] \[S2\] \[S3\]/u)
  const same=layoutReceipt(jointQuestion,jointPages('20','52','3','12'))
  assert.match(documentAnswer(request,same,'en'),/Yes\. \*\*West\*\* leads in both columns\./u)
  assert.match(documentAnswer(documentRequest(jointHebrew),same,'he'),/כן\. השורה \*\*West\*\* מובילה בשתי העמודות/u)
  const tied=layoutReceipt(jointQuestion,jointPages('20','20','3','12'))
  const equal=documentAnswer(request,tied,'en')
  assert.match(equal,/A tie in Municipal grants \/ Reviewed/u)
  assert.doesNotMatch(equal,/Yes\.|No\./u)
  assert.match(equal,/East · \*\*20\*\* \[S4\]/u)
  assert.match(equal,/West · \*\*12\*\* \[S5\]/u)
})

test('joint comparison withholds a conclusion when either field or row binding fails',()=>{
  const request=documentRequest(jointQuestion)
  const missing=layoutReceipt(jointQuestion,jointPages())
  for(const question of [
    jointQuestion.replace('regional reviewed grants','regional missing grants'),
    jointQuestion.replace('regional reviewed grants','reviewed municipal grants'),
    jointQuestion.replace('municipal reviewed grants','reviewed'),
    jointQuestion.replace('East','Central')
  ])decline(documentRequest(question),missing)
  for(const lines of [jointPages('20','52','–','12'),jointPages('20','52','4','12.5'),
    [...jointPages('20','52','4','12'),[[48,'Total'],[160,'72'],[245,'7'],[335,'15'],[455,'10']]],
    [...jointPages('20','52','4','12'),jointPages()[3]]])decline(request,layoutReceipt(jointQuestion,lines))
  for(const change of [d=>d.complete=false,d=>{d.coverage.documents=d.coverage.matchedDocuments=d.coverage.passages=d.coverage.matchedPassages=2;d.total=d.matched='2'},
    d=>d.citations[2].pdfLayout.lines[0][2][0]=331,d=>d.citations[4].location='page 2']){
    const d=structuredClone(missing)
    change(d)
    decline(request,d)
  }
})

test('joint comparison reads actual tiny hierarchical PDF with one geometry query',{skip:!ready},t=>{
  const request=documentRequest(jointQuestion)
  const run=worker(t,[jointPages('20','52','45','12')])
  const d=run(request.plan)
  assert.equal(d.cached,false)
  assert.match(documentAnswer(request,d,'en'),/No\. \*\*West\*\* leads in Municipal grants \/ Reviewed, and \*\*East\*\* leads in Regional grants \/ Reviewed\./u)
  const cached=run(documentRequest(jointHebrew).plan)
  assert.equal(cached.cached,true)
  assert.match(documentAnswer(documentRequest(jointHebrew),cached,'he'),/לא\. השורה \*\*West\*\* מובילה/u)
})
