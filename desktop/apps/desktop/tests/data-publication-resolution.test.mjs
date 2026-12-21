import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const root=fileURLToPath(new URL('../../../',import.meta.url))
const build=await rolldown({input:'resolution',platform:'node',plugins:[{
  name:'publication-recovery',
  resolveId(id){if(id==='resolution'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0resolution')return ['agent','dataDocumentRequest'].map(name=>
      'export * from '+JSON.stringify(join(root,'apps/desktop/src/chat',name+'.ts'))).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(...args)=>globalThis.publicationJob(...args)'
  }
}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {documentRequest,documentAnswer,publicationFollowup,execute}=await import('data:text/javascript;base64,'+
  Buffer.from(output[0].code+'\n//# sourceURL=resolution.mjs').toString('base64'))

const left='Flood patterns in arid valleys',right='Sediment transport in shallow rivers'
const order=documentRequest('Which was published first, "'+left+'" or "'+right+'"?')
const days=publicationFollowup('How many days apart?',order)
const cite=(id,text,extra={})=>({id,name:id+'.pdf',location:'page 1',passage:1,section:1,text,...extra})
const base=cite('t1',right+'\nפורסם ב־4 במרץ 2024')
function receipt(citations,leftCount=1,rightCount=1){
  const n=new Set(citations.map(c=>c.id)).size
  return {complete:true,version:'v1',plan:order.plan,matched:String(n),total:String(n),warnings:[],citations,
    phraseDocuments:[leftCount,rightCount],coverage:{documents:n,matchedDocuments:n,representedDocuments:n,
      matchedPassages:n,passages:n,sections:n,representedSections:n}}
}
function answer(q,d,locale='en'){
  let withheld=0
  const text=documentAnswer(q,d,locale,()=>withheld++)
  return {text,withheld}
}

test('a source reference selects one complete heading, even after reordering, without trusting a stale date',()=>{
  const a=cite('t0',left+'\nPublished: 2024-03-02')
  const b=cite('t2',left+'\nPublished: 2024-03-06')
  const date=cite('t2','Published: 2024-03-06',{location:'page 2',section:2,passage:2})
  const d=receipt([a,base,b,date],2)
  const original=structuredClone(d)
  for(const locale of ['en','he']){
    const first=answer(order,d,locale)
    assert.equal(first.withheld,1)
    assert.ok(first.text.includes(locale==='he'?'באיזה קובץ להשתמש':'Which file should I use'))
    assert.match(first.text,/t0.pdf · (?:page|עמוד) 1 \[S1\]/u)
    assert.match(first.text,/t2.pdf · (?:page|עמוד) 1 \[S3\]/u)
    assert.doesNotMatch(first.text,/2024-03-0[26]/)
    for(const text of ['[S3]','Use [S3].','Please choose source 3','השתמש במקור 3','בחרי ב־[S3]']){
      const q=publicationFollowup(text,order,d)
      const fresh=receipt([b,a,date,base],2)
      const resolved=answer(q,fresh,locale)
      assert.equal(resolved.withheld,0)
      assert.ok(resolved.text.startsWith((locale==='he'?'פורסם קודם':'Published earlier')+' · “'+right+'”'))
      assert.match(resolved.text,/2024-03-06\*\* \[S1\]/)
      assert.doesNotMatch(resolved.text,/2024-03-02/)
      const next=publicationFollowup('מה ההפרש בימים?',q,fresh)
      assert.match(answer(next,fresh,'he').text,/^ימים בין תאריכי הפרסום · \*\*2\*\*/u)
      const switched=publicationFollowup('Use source 2',next,fresh)
      assert.match(answer(switched,fresh).text,/2024-03-02\*\* \[S2\]/)
      for(const changed of [{version:'v2'},{complete:false},{citations:[{...b,name:'other.pdf'},a,{...date,name:'other.pdf'},base]},
        {citations:[{...b,text:b.text+' '},a,date,base]},{citations:[b,a,{...date,text:'Published: 2024-04-03'},base]}])
        assert.equal(answer(q,{...fresh,...changed},locale).withheld,1)
    }
  }
  for(const bad of ['Use [S4]','Use [S2]','Use [S99]']){
    const result=answer(publicationFollowup(bad,order,d),d)
    assert.equal(result.withheld,1)
    assert.match(result.text,/That reference/)
  }
  assert.equal(publicationFollowup('Use [S3]',order),undefined)
  assert.equal(publicationFollowup('Use [S3] and assume 2019',order,d),undefined)
  assert.deepEqual(d,original)
})

test('a title in references cannot borrow a publication label from another excerpt',()=>{
  for(const intro of ['References','רשימת מקורות','Correction to: other article','Original article:']){
    const foreign=cite('t0',intro+'\n'+left)
    const date=cite('t0','Published: 2019',{location:'page 2',section:2,passage:2})
    const d=receipt([foreign,base,date])
    assert.equal(answer(order,d).withheld,1)
    const withOriginal=receipt([...d.citations,cite('t2',left+'\nPublished: 2025')],2)
    const verified=answer(order,withOriginal)
    assert.equal(verified.withheld,0)
    assert.doesNotMatch(verified.text,/2019/)
    assert.equal(answer(publicationFollowup('Use S1',order,withOriginal),withOriginal).withheld,1)
  }
})

test('a choice for each title still needs two distinct documents and all matching witnesses',()=>{
  const a=cite('t0',left+'\nPublished: 2020')
  const b=cite('t2',left+'\nPublished: 2018')
  const c=cite('t3',right+'\nPublished: 2017')
  const d=receipt([a,base,b,c],2,2)
  const choose=publicationFollowup('Use S3',order,d)
  assert.equal(answer(choose,d).withheld,1)
  const both=publicationFollowup('בחר במקור 4',choose,d)
  assert.equal(answer(both,d).withheld,0)
  assert.ok(answer(both,d).text.startsWith('Published earlier · “'+right+'”'))
  const incomplete={...d,coverage:{...d.coverage,matchedDocuments:5,documents:5,matchedPassages:5,passages:5},
    total:'5',matched:'5',phraseDocuments:[3,2]}
  assert.equal(answer(both,incomplete).withheld,1)
  const shared=receipt([a,base,b,{...c,id:'t2',name:'t2.pdf'}],2,2)
  const same=publicationFollowup('Use S4',publicationFollowup('Use S3',order,shared),shared)
  assert.equal(answer(same,shared).withheld,1)
  assert.match(answer(same,shared).text,/same document/)
})

test('a second label narrows an ambiguous date only in the same work, with both references',()=>{
  const numeric=cite('t0',left+'\nPublished: 02/03/2024')
  const month=cite('t0','תאריך הפרסום: מרץ 2024',{location:'page 2',section:2,passage:2})
  for(const locale of ['en','he']){
    const insufficient=answer(days,receipt([numeric,base]),locale)
    assert.equal(insufficient.withheld,1)
    assert.match(insufficient.text,/possible range in days|טווח הימים האפשרי/u)
    for(const pair of [[numeric,month],[month,numeric]]){
      const resolved=answer(days,receipt([...pair,base]),locale)
      assert.equal(resolved.withheld,0)
      assert.match(resolved.text,/· \*\*2\*\*/u)
      assert.match(resolved.text,/2024-03-02\*\* \[S[12]\] \[S[12]\]/)
    }
    const changed={...month,text:'תאריך הפרסום: אפריל 2024'}
    const no=answer(days,receipt([numeric,changed,base]),locale)
    assert.equal(no.withheld,1)
    assert.match(no.text,/2\/3\/2024 \[S1\].*2024-04 \[S2\]/)
    assert.doesNotMatch(no.text,/2024-0[23]-0[23]/)
    const unrelated={...month,id:base.id,name:base.name}
    assert.equal(answer(days,receipt([numeric,unrelated,base]),locale).withheld,1)
  }
})

test('date conflicts survive source preferences, with cited dates and a request for the publisher record',()=>{
  const a=cite('t0',left+'\nPublication year: 2024')
  const late=cite('t0','Received: October 3, 2023\nAccepted: January 15, 2024\nPublished: March 2, 2024',
    {location:'page 8',section:8,passage:8,editorial:'history'})
  const exact=answer(days,receipt([a,base,late]))
  assert.equal(exact.withheld,0)
  assert.match(exact.text,/2024-03-02\*\* \[S1\] \[S3\]/)
  const conflict=receipt([{...a,text:left+'\nPublished: 2024-03-01'},base,late])
  for(const locale of ['en','he'])for(const q of [days,publicationFollowup('Use S1',days,conflict)]){
    const result=answer(q,conflict,locale)
    assert.equal(result.withheld,1)
    assert.match(result.text,/2024-03-01 \[S1\].*2024-03-02 \[S3\]/)
    assert.match(result.text,/publisher’s dated record|רישום של המו״ל/u)
    assert.doesNotMatch(result.text,/\*\*2024-03-0[12]|Days between|ימים בין/u)
  }
})

// Minimal text PDFs exercise the real local extractor, index and worker.
// The native transport is replaced so this runs without a signed desktop build.
function pdf(lines){
  const stream='BT /F1 12 Tf 40 760 Td 16 TL '+lines.map(line=>'('+line+') Tj T*').join(' ')+' ET'
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream']
  let raw='%PDF-1.4\n',xref='xref\n0 6\n0000000000 65535 f \n'
  for(const [i,object] of objects.entries()){
    xref+=String(raw.length).padStart(10,'0')+' 00000 n \n'
    raw+=(i+1)+' 0 obj\n'+object+'\nendobj\n'
  }
  return raw+xref+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+raw.length+'\n%%EOF\n'
}
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
const ready=existsSync(python)&&existsSync(join(root,'.private/data-1/pypdf'))
test('a conversation recovers a duplicate PDF heading, recomputes the day gap and checks grant versions',
  {skip:!ready,timeout:30000},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'souldex-publication-'))
    t.after(()=>{delete globalThis.publicationJob;rmSync(dir,{recursive:true,force:true})})
    const files=[[left,'Published: 2021-03-02'],[right,'Published: 2024-03-04'],
      [left,'Published: 02/03/2024','Publication date: March 2024']].map((lines,i)=>{
        const name='paper-'+i+'.pdf',path=join(dir,name)
        writeFileSync(path,pdf(lines))
        return {id:'t'+i,name,path,bytes:statSync(path).size,version:String(i)}
      })
    const grant={id:crypto.randomUUID(),name:'papers',version:'local',formats:{pdf:3},files:3,
      bytes:files.reduce((s,f)=>s+f.bytes,0)}
    const c={id:crypto.randomUUID(),policy:'auto',messages:[],versions:[],datasets:[grant]}
    const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
    let calls=[]
    globalThis.publicationJob=async(cmd,{message})=>{
      assert.equal(cmd,'data')
      assert.deepEqual(message.sources,[grant.id])
      assert.deepEqual(message.versions,[grant.version])
      calls.push(message.op)
      if(message.op==='list')return [grant]
      assert.equal(message.op,'query')
      return JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
        join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:10000,encoding:'utf8',
        input:JSON.stringify({op:'query',plan:message.plan,version:grant.version,files,threads:1,memory:256*2**20,
          maxSpill:64*2**20,cache:dir,scratch:dir})}))
    }
    async function ask(content,locale){
      calls=[]
      c.messages.push({role:'user',id:crypto.randomUUID(),content,localOnly:true,datasets:[grant]})
      const m={role:'assistant',id:crypto.randomUUID(),state:'done'}
      const result=await execute(c,locale,{signal:new AbortController().signal,phase(){},delta(){},
        evidence:record=>Object.assign(m,record)})
      assert.equal(result.inputTokens+result.outputTokens,0)
      assert.deepEqual(calls,['query','list'])
      c.messages.push({...m,...result})
      c.messages=structuredClone(c.messages)
      return c.messages.at(-1)
    }
    const first=await ask('איזה מאמר פורסם קודם, "'+left+'" או "'+right+'"?','he')
    assert.equal(first.data.verification.publication.status,'withheld')
    assert.equal(first.objective.phase,'partial')
    const slot=first.data.citations.findIndex(r=>r.name===files[2].name&&r.text.includes(left))+1
    assert.ok(slot&&first.content.includes('paper-2.pdf · עמוד 1 [S'+slot+']'))
    const chosen=await ask('השתמש במקור '+slot,'he')
    assert.equal(chosen.data.verification.publication.status,'verified')
    assert.equal(chosen.objective.phase,'complete')
    assert.match(chosen.content,/^פורסם קודם/u)
    assert.match(chosen.content,/2024-03-02/)
    const result=await ask('How many days apart?','en')
    assert.equal(result.data.verification.publication.status,'verified')
    assert.match(result.content,/^Days between publication dates · \*\*2\*\*/)
    assert.doesNotMatch(result.content,/2021/)
  })

test('standalone journal categories are distinct from a reference to an original work',()=>{
  for(const label of ['Original Article','Original Paper']){
    const cover=cite('t0',label+'\n'+left+'\nPublished: 2019')
    assert.equal(answer(order,receipt([cover,base])).withheld,0)
    const cited=cite('t0',label+':\n'+left+'\nPublished: 2019')
    assert.equal(answer(order,receipt([cited,base])).withheld,1)
  }
})

test('a complete first-page author citation ties an exact title to a checked publication history',()=>{
  const text=['Citation: Soto, P.A.;',
    'Cohen, N. Flood patterns in arid','valleys.',
    'Journal of River Studies 2024, 12, 412. https://','doi.org/10.1234/sample.2021',
    'Academic Editors: Maya Cohen','and Amir Levi',
    'Received: 20 December 2023','Revised: 8 February 2024',
    'Accepted: 29 February 2024','Published: 2 March 2024'].join('\n')
  for(const locale of ['he','en']){
    for(const sample of [text,text.replace('https://\ndoi.org/','https://doi.org/\n'),
      text.replace('https://\n','https://').replace('Revised: 8 February 2024\n','')]){
      const result=answer(days,receipt([cite('t0',sample),base]),locale)
      assert.equal(result.withheld,0)
      assert.match(result.text,/2024-03-02\*\* \[S1\]/)
      assert.match(result.text,/\*\*2\*\*/)
    }
    for(const bad of [text.replace('Citation:', 'Related citation:'),'References\n'+text,
      text.replace('Soto, P.A.;','Soto,'),text.replace('valleys.', 'valleys. A study.'),
      text.replace('Journal of', 'Additional subtitle. Journal of'),
      text.replace('doi.org','example.org'),text.replace('2024, 12','2020, 12'),
      text.replace('29 February','30 February'),text.replace('8 February','1 March'),
      text.replace('8 February 2024','8 November 2023'),text.replace('2 March','8 February'),
      text.replace('Published:', 'Accepted:'),text.replace('Received:','Copyright:'),
      text.replace('and Amir Levi','Original article:'),text+'\nPublished: 3 March 2024'])
      assert.equal(answer(days,receipt([cite('t0',bad),base]),locale).withheld,1,bad)
    for(const location of ['page 2','page 1 · +8'])
      assert.equal(answer(days,receipt([cite('t0',text,{location}),base]),locale).withheld,1)
  }
})

test('publisher partnership is attribution and a semicolon imprint needs a verified image date',()=>{
  const cover=cite('t0',left)
  const attribution='Published in partnership with Example University'
  const imprint='Journal of River Studies (2024) 8:123 ; https://doi.org/10.1234/example.2015'
  const row=text=>cite('t0','cut excerpt\n'+text,{location:'page 1 · +2000',passage:3})
  const label='Published online: 2 March 2024'
  const image=cite('t0','Received: 10 May 2023; Accepted: 10 February 2024\n'+label,
    {location:'page 7',section:7,passage:20,stamp:{label,box:[10,20,160,30],
      readings:[216,360].map(dpi=>({text:label,confidence:97,dpi}))}})
  const years=documentRequest('Compare publication years of "'+left+'" and "'+right+'"')
  for(const locale of ['he','en']){
    const result=answer(days,receipt([cover,base,row(imprint),row(attribution),image]),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/2024-03-02\*\* \[S1\] \[S5\] \[S3\]/)
    assert.match(result.text,/\*\*2\*\*/)
    for(const extra of [[row(imprint)],[image],[row(attribution)],[row(imprint),image,row(attribution+' in 2020')],
      [row(imprint.replace('doi.org','private.test')),image],[row(imprint.replace('2024','2023')),image],
      [row(imprint),image,row(imprint.replace('2024','2021'))],[row('References\n'+imprint),image],
      [row(imprint),image,row('Published: 2023-03-02')]])
      assert.equal(answer(years,receipt([cover,base,...extra]),locale).withheld,1)
  }
})

const linkedBlock=['Journal of River Studies | https://doi.org/10.1234/example.rivers.00412 March 2, 2024 1 / 4',
  'OPEN ACCESS','Citation: Soto P, Cohen N, Levi A, et al. (2024) Flood patterns',
  'in arid valleys. Journal of River Stud 12(2): e00412. https://doi.org/10.1234/example.',
  'rivers.00412','Editor: Halima Patel, River Science Institute','Published: March 2, 2024'].join('\n')

test('a complete running journal link can corroborate a publication label without submission history',()=>{
  const source=text=>cite('t0','partial line\n'+text,{location:'page 1 · +311'})
  for(const locale of ['en','he']){
    const result=answer(days,receipt([source(linkedBlock),base]),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/2024-03-02\*\* \[S1\]/)
    assert.match(result.text,/\*\*2\*\*/)
    for(const bad of [linkedBlock.replace('March 2','March 3'),linkedBlock.replace('1 / 4','2 / 4'),
      linkedBlock.replace('OPEN ACCESS','References'),linkedBlock.replace('Citation:','Original article:'),
      linkedBlock.replace('(2024)','(2023)'),linkedBlock.replace('in arid valleys.', 'in arid valleys. A study.'),
      linkedBlock.replace('e00412.','e00512.'),linkedBlock.replace('Journal of River Stud 12','Other Journal 12'),
      linkedBlock.replace('rivers.00412','rivers.00512'),linkedBlock.replace('Editor:', 'Correction:'),
      linkedBlock.replace('Published:', 'Posted:'),linkedBlock+'\nPublished: March 3, 2024'])
      assert.equal(answer(days,receipt([source(bad),base]),locale).withheld,1,bad)
    const clipped={...source(linkedBlock),text:linkedBlock}
    assert.equal(answer(days,receipt([clipped,base]),locale).withheld,1)
    assert.equal(answer(days,receipt([{...source(linkedBlock),location:'page 2 · +1'},base]),locale).withheld,1)
  }
})

const masthead='Journal of River Studies 9 (2024) e54321'
const articleDOI='DOI: 10.1234/rivers.54321'
const timeline='Received 1 November 2023; received in revised form 1 January 2024; accepted 3 February 2024'
const frontMatter=[masthead,'ISSN: 1234-5678',articleDOI,left,'P. Soto and N. Cohen',timeline,'Abstract']

test('a locator bound to the title-page DOI and acceptance year supports year precision only',()=>{
  const years=documentRequest('Compare publication years of "'+left+'" and "'+right+'"')
  const block=frontMatter.join('\n')
  function sample({header=masthead,doi=articleDOI,history=timeline,shift=0,removeHistory=false}={}){
    const page=block.replace(articleDOI,doi).replace(timeline,history)
    const proof=(text,bibliography,offset)=>cite('t0',text,{bibliography,
      location:offset?'page 1 · +'+offset:'page 1'})
    const cover=cite('t0',page.slice(masthead.length+1),{location:'page 1 · +'+(masthead.length+1)})
    return receipt([cover,base,proof(header,'imprint',0),proof(doi,'identifier',page.indexOf(doi)+shift),
      ...(removeHistory?[]:[proof(history,'history',page.indexOf(history))])])
  }
  for(const locale of ['he','en']){
    const result=answer(years,sample(),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2024\*\* \[S1\] \[S3\] \[S4\] \[S5\]/)
    assert.match(result.text,/Bibliographic year only|שנה ביבליוגרפית בלבד/u)
    const exact=answer(days,sample(),locale)
    assert.equal(exact.withheld,1)
    assert.doesNotMatch(exact.text,/2024-02-03|2024-01-01/)
    for(const bad of [{shift:1},{removeHistory:true},{doi:'DOI: 10.1234/rivers.54521'},
      {header:masthead.replace('2024','2025')},{header:masthead.replace('2024','2023')},
      {header:masthead.replace('Journal', 'Related journal')},{header:masthead.replace('e54321','e54329')},
      {history:timeline.replace('January','March')},{history:timeline.replace('November 2023','November 2024')},
      {history:timeline.replace('3 February','30 February')}]){
      assert.equal(answer(years,sample(bad),locale).withheld,1,JSON.stringify(bad))
    }
  }
})

test('production PDF retrieval preserves both a repeated DOI block and the first-line volume',
  {skip:!ready,timeout:30000},t=>{
    const dir=mkdtempSync(join(tmpdir(),'publication-header-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const opening=Array.from({length:8},(_,n)=>'Paragraph '+n+' contains background on catchment areas and surface runoff.')
    const citation=linkedBlock.replace('Flood patterns\nin arid valleys',right.replace(' in ','\nin '))
    const blocks=[frontMatter,[...opening,...citation.split('\n'),'Footer']]
    const files=blocks.map((lines,i)=>{
      const name='work-'+i+'.pdf',path=join(dir,name)
      writeFileSync(path,pdf(lines))
      return {id:'t'+i,name,path,bytes:statSync(path).size,version:String(i)}
    })
    const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
    const run=()=>JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
      join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:10000,encoding:'utf8',
      input:JSON.stringify({op:'query',plan:order.plan,version:'fixture',files,threads:1,memory:256*2**20,
        maxSpill:64*2**20,cache:dir,scratch:dir})}))
    const fresh=run(),cached=run()
    assert.equal(fresh.cached,false)
    assert.equal(cached.cached,true)
    assert.deepEqual(fresh.citations,cached.citations)
    assert.ok(fresh.citations.some(c=>c.bibliography==='imprint'&&c.text===masthead))
    assert.ok(fresh.citations.some(c=>c.text.includes('Citation:')&&c.text.includes('Published:')&&c.text.includes('1 / 4')))
    const years=documentRequest('Compare publication years of "'+left+'" and "'+right+'"')
    assert.equal(answer(years,fresh).withheld,0)
    assert.equal(answer(days,cached).withheld,1)
  })

const journalYears=documentRequest('Compare publication years of "'+left+'" and "'+right+'"')
const authorPage=cite('t0',left+'\nP. Soto1, A. Rivera2\nIntroduction')
const bib=(text,bibliography,section,offset,passage=section)=>cite('t0',text,{bibliography,section,passage,
  location:'page '+section+(offset?' · +'+offset:'')})
const change=(row,a,b)=>({...row,text:row.text.replace(a,b)})

test('a late published label requires the same author, locator, date and issue on the first and last folios',()=>{
  const folio='Soto et al., Riv. Res. 7, eab1234 (2024) 2 March 2024 '
  const front=bib(folio+'1 of 8','imprint',1,771)
  const late=cite('t0',['Submitted 21 August 2023','Accepted 1 February 2024','Published 2 March 2024',
    '10.1234/rivres.ab1234',folio+'8 of 8'].join('\n'),{editorial:'history',location:'page 8 · +51',section:8,passage:14})
  const sample=(a=front,b=late,c=authorPage,...rest)=>receipt([c,base,a,b,...rest])
  for(const locale of ['he','en']){
    assert.throws(()=>answer(days,sample(front,late,{...authorPage,ocr:true}),locale),/data_verification/)
    const result=answer(days,sample(),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/2024-03-02\*\* \[S1\] \[S4\] \[S3\]/)
    assert.match(result.text,/\*\*2\*\*/)
    for(const bad of [sample(change(front,'March','April')),sample(front,change(late,'rivres','rivresearch')),
      sample(front,change(late,'8 of 8','7 of 8')),sample(front,change(late,'Published','Posted')),
      sample(front,change(late,'1 February','31 February')),sample(front,change(late,'1 February','3 March')),
      sample(front,change(late,'ab1234','ab1235')),sample(front,{...late,section:7}),
      sample(front,late,change(authorPage,'Soto','Sotos')),sample(front,late,authorPage,late),
      sample(front,late,authorPage,cite('t0','Published: 2023-03-02')),
      sample(front,late,authorPage,cite('t0','DOI: 10.1234/rivres.ab1235')),
      receipt([authorPage,base,late])])
      assert.equal(answer(journalYears,bad,locale).withheld,1,JSON.stringify(bad))
  }
})

test('a dated issue requires its article identifier on the same page as the complete submission history',()=>{
  const issuer=bib('University Press https://doi.org/10.1234/jrs.88001 1 of 9\nJ. River Stud. 2024 Vol. 9 No. 2 e88001','issue',1,510)
  const history=bib('Submitted: 4 May 2023\nRevised: 1 January 2024\nAccepted: 8 January 2024\nReferences','history',8,0)
  const id=bib('Soto et al. Journal of River Studies 8 of 9\nFlood patterns https://doi.org/10.1234/jrs.88001','identifier',8,880)
  const sample=(a=issuer,b=history,c=id,...rest)=>receipt([authorPage,base,a,b,c,...rest])
  for(const locale of ['he','en']){
    const result=answer(journalYears,sample(),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2024\*\* \[S1\] \[S3\] \[S4\] \[S5\]/)
    assert.equal(answer(days,sample(),locale).withheld,1)
    assert.doesNotMatch(answer(days,sample(),locale).text,/2024-01-08/)
    for(const bad of [sample(change(issuer,'2024','2025')),sample(change(issuer,'2024','2023')),
      sample(change(issuer,'e88001','e89001')),sample(issuer,change(history,'1 January','9 January')),
      sample(issuer,change(history,'References','Methods')),sample(issuer,history,change(id,'Studies','Sediment')),
      sample(issuer,history,change(id,'Soto','Rivera')),sample(issuer,history,change(id,'88001','88002')),
      sample(issuer,history,change(id,'8 of 9','8 of 10')),sample(issuer,history,{...id,location:'page 9 · +880'}),
      sample(issuer,history,id,history),receipt([authorPage,base,issuer,id])])
      assert.equal(answer(journalYears,bad,locale).withheld,1,JSON.stringify(bad))
  }
})

test('two facing issue footers corroborate a dated electronic imprint, never its first online day',()=>{
  const imprint=bib('JRS Glob Rev 2024;13: e23.00999\nDOI: 10.1234/JRSGlobal-D-23-00999\nCopyright 2024 The Authors. Published by','imprint',1,501)
  const field='Journal of RS Global Reviews\n----\nApril 2024, Vol 13, No 4\n----\n© Society of River Studies'
  const first=bib(field+' 1','issue',1,901),second=bib('2 '+field+'\n'+left,'issue',2,2111)
  const sample=(a=imprint,b=first,c=second,...rest)=>receipt([authorPage,base,a,b,c,...rest])
  for(const locale of ['he','en']){
    const result=answer(journalYears,sample(),locale)
    assert.equal(result.withheld,0)
    assert.match(result.text,/\*\*2024\*\* \[S1\] \[S3\] \[S4\] \[S5\]/)
    assert.equal(answer(days,sample(),locale).withheld,1)
    for(const bad of [sample(change(imprint,'2024','2025')),sample(change(imprint,'13','12')),
      sample(change(imprint,'e23','e24')),sample(change(imprint,'JRSGlobal','JSDGlobal')),
      sample(change(imprint,'Copyright 2024','Copyright 2023')),sample(change(imprint,'The Authors','Other authors')),
      sample(change(imprint,'Glob','Coast')),sample(imprint,change(first,'April','May')),
      sample(imprint,first,change(second,'April','May')),sample(imprint,first,change(second,left,right)),
      sample(imprint,first,change(second,'2 Journal','3 Journal')),sample(imprint,first,second,first),
      sample(imprint,first,{...second,location:'page 3 · +2111'}),receipt([authorPage,base,imprint,first])])
      assert.equal(answer(journalYears,bad,locale).withheld,1,JSON.stringify(bad))
  }
})

test('native indexed evidence stays inside one document and rejects a second publication claim',
  {skip:!ready,timeout:10000},t=>{
    const dir=mkdtempSync(join(tmpdir(),'publication-index-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const cover=authorPage.text
    const footer='Soto et al., Riv. Res. 7, eab1234 (2024) 2 March 2024 '
    const front=cover+'\n'+footer+'1 of 3'
    const tail='Submitted 21 August 2023\nAccepted 1 February 2024\nPublished 2 March 2024\n10.1234/rivres.ab1234\n'+footer+'3 of 3'
    const field='Journal of RS Global Reviews\n----\nApril 2024, Vol 13, No 4\n----\n© Society of River Studies'
    const rows=[
      [front,'Body',tail],
      [front,'Body',tail+'\nPublished online 12 February 2024'],
      [cover+'\nUniversity Press https://doi.org/10.1234/jrs.88001 1 of 3\nJ. River Stud. 2024 Vol. 9 No. 2 e88001','Body',
        'Submitted: 4 May 2023\nAccepted: 8 January 2024\nReferences\nCitations\nSoto et al. Journal of River Studies 3 of 3\nFlood patterns https://doi.org/10.1234/jrs.88001'],
      [cover+'\nJRS Glob Rev 2024;13: e23.00999\nDOI: 10.1234/JRSGlobal-D-23-00999\nCopyright 2024 The Authors. Published by\nPublisher\n'+field+' 1',
        'Body\n2 '+field+'\n'+left]]
    const bootstrap=[
      'import json,sys,pathlib',
      'sys.path.extend(sys.argv[2:])',
      'from data_corpus import initialize,member_key,write_document',
      'from data_editorial import evidence',
      'from data_bibliography import fields',
      'db=initialize(pathlib.Path(sys.argv[1]))',
      'output=[]',
      'for n,doc in enumerate(json.load(sys.stdin),1):',
      '    file=dict(name="t0.pdf",version=str(n))',
      '    db.execute("INSERT INTO docs(id,slot,stamp) VALUES (?,0,?)",(n,member_key(file).hex()))',
      '    write_document(db,n,[(f"page {i}",text) for i,text in enumerate(doc,1)])',
      '    output.append(evidence(db,n,0,file) or fields(db,n,0,file))',
      'print(json.dumps(output))'].join('\n')
    const found=JSON.parse(execFileSync(python,['-IBS','-c',bootstrap,join(dir,'proof.sqlite'),
      join(root,'apps/desktop/scripts'),join(root,'.private/data-1'),join(root,'.private/office-1')],
    {timeout:9000,encoding:'utf8',input:JSON.stringify(rows)}))
    assert.deepEqual(found.map(x=>x.length),[2,0,3,3])
    for(const [i,proof] of found.entries()){
      for(const c of proof){
        const index=Number(c.location.split(' · +')[1]??0)
        assert.equal(rows[i][c.section-1].slice(index,index+c.text.length),c.text)
      }
      const data=receipt([authorPage,base,...proof])
      assert.equal(answer(journalYears,data).withheld,Number(i===1))
      assert.equal(answer(days,data).withheld,Number(i!==0))
    }
  })

test('a complete first-page self-citation can resolve an already labeled numeric publication date',()=>{
  const doi='10.98765/river.426'
  const head=cite('t0',left+'\nPublished: 03/02/2024\nAuthor biography')
  const footer=cite('t0','\nArticle DOI: '+doi+'\nHow to cite this article\n'+
    'Noor R (March 2, 2024) '+left+'. Journal of Field Research\n4(1): e426. DOI '+doi,
    {passage:2,location:'page 1 · +1200'})
  for(const locale of ['en','he']){
    const confirmed=answer(days,receipt([head,base,footer]),locale)
    assert.equal(confirmed.withheld,0)
    assert.match(confirmed.text,/2024-03-02\*\* \[S1\] \[S3\]/)
    assert.match(confirmed.text,/· \*\*2\*\*/)
    const other=answer(days,receipt([head,base,{...footer,text:footer.text.replace('March 2, 2024','3 February 2024')}]),locale)
    assert.match(other.text,/2024-02-03\*\* \[S1\] \[S3\]/)
    for(const changed of [
      {location:'page 2 · +1200'},{id:'t5',name:'other.pdf'},{section:2},{headingMatch:'decoder'},
      {text:footer.text.replace('DOI: '+doi,'DOI: 10.98765/other')},
      {text:footer.text.replace('March 2','March 4')},
      {text:footer.text.replace('March 2','February 31')},
      {text:footer.text.replace('March 2, 2024','March 2, 2023')},
      {text:footer.text.replace('How to cite this article','References')},
      {text:footer.text.replace(left,left+' and northern plains')},
      {text:footer.text.slice(0,-1)},
      {text:footer.text+'\nPublished: 2025'}
    ]){
      const result=answer(days,receipt([head,base,{...footer,...changed}],changed.id?2:1,1),locale)
      assert.equal(result.withheld,1)
      assert.doesNotMatch(result.text,/2024-03-02|2024-02-03/)
    }
    for(const front of [left,left+'\nPublished: 2024',left+'\nPosted date: 03/02/2024',
      head.text+'\nDOI: 10.98765/conflict',head.text+'\nPublished 2025']){
      const result=answer(days,receipt([{...head,text:front},base,footer]),locale)
      assert.equal(result.withheld,1)
      assert.doesNotMatch(result.text,/2024-03-02/)
    }
    assert.equal(answer(days,receipt([head,base,footer,footer]),locale).withheld,1)
  }
})

test('one online release and a later issue keep only their shared precision without an edition',()=>{
  const cover=cite('t0','Research\nwww.thewaterreview.org Vol 32 April 7, 2024 146\n'+left+'\nA Rivers')
  const release=cite('t0','continued\nWater Review 2024; 32: 146–61\nPublished Online\nMarch 1, 2024\nAbstract',
    {passage:2,location:'page 1 · +4031'})
  const second=cite('t1',right+'\nPublished online: March 4, 2024\nPublished in print: April 2, 2024')
  const d=receipt([cover,release,second])
  const years=documentRequest('Compare publication years of "'+left+'" and "'+right+'"')
  for(const locale of ['en','he']){
    const shared=answer(years,d,locale)
    assert.equal(shared.withheld,0)
    assert.match(shared.text,/\*\*2024\*\* \[S1\] \[S2\]/u)
    const one=answer(order,d,locale)
    assert.equal(one.withheld,1)
    assert.match(one.text,/(?:Published online|פרסום מקוון) · 2024-03-01 \[S2\]/u)
    assert.match(one.text,/(?:Journal issue|גיליון כתב העת) · 2024-04-07 \[S1\]/u)
    assert.equal(answer(days,d,locale).withheld,1)
    const range=publicationFollowup('What is the possible range in days?',days)
    assert.match(answer(range,d,locale).text,/\*\*0–365\*\*/u)
    for(const [which,query,expected] of [
      ['online','Which was published online first, "'+left+'" or "'+right+'"?',left],
      ['print','Which was published first in print, "'+left+'" or "'+right+'"?',right],
      ['online','איזה מאמר פורסם קודם באינטרנט, "'+left+'" או "'+right+'"?',left],
      ['print','איזה מאמר פורסם בדפוס קודם, "'+left+'" או "'+right+'"?',right]
    ]){
      const selected=documentRequest(query)
      assert.equal(selected?.edition,which,query)
      const result=answer(selected,d,locale)
      assert.equal(result.withheld,0)
      assert.ok(result.text.startsWith((locale==='he'?'פורסם קודם':'Published earlier')+' · “'+expected+'”'))
      const after=publicationFollowup('How many days apart?',selected)
      assert.ok(answer(after,d,locale).text.includes(which==='print'?'**5**':'**3**'))
    }
    for(const [q,value] of [['Use print dates','**5**'],['השתמש בתאריכי הפרסום באינטרנט','**3**']]){
      const chosen=publicationFollowup(q,days,d)
      assert.ok(answer(chosen,d,locale).text.includes(value))
    }
  }
  const sameMonth=receipt([cover,{...release,text:release.text.replace('March 1','April 1')},base])
  assert.match(answer(order,sameMonth).text,/\*\*2024-04\*\*/u)
  const otherYear=receipt([cover,{...release,text:release.text.replace('March 1, 2024','December 8, 2023')},base])
  assert.match(answer(years,otherYear).text,/Online and print editions have different years/u)
  assert.equal(answer(years,otherYear).withheld,1)
})

test('edition-specific claims cannot use a date from the wrong page, journal, volume, article or identifier',()=>{
  const heading='Journal of Water Volume 17 3 April 2024 90\n'+left
  const cover=cite('t0',heading)
  const label='Journal of Water 2024; 17: 90-101\nPublished online: 2024-03-03'
  const second=cite('t1',right+'\nPrint publication date: 2024-04-02')
  const published=cite('t0','continue\n'+label,{passage:2,location:'page 1 · +900'})
  const q=publicationFollowup('Use print dates',days)
  assert.match(answer(q,receipt([cover,published,second])).text,/\*\*1\*\*/u)
  for(const change of [
    {name:'other.pdf'}, {section:2,location:'page 2 · +900'}, {text:label},
    {text:published.text.replace('Water','Wind')}, {text:published.text.replace('17:','18:')},
    {text:published.text.replace('90-101','80-89')}, {text:published.text.replace('2024;','2021;')},
    {text:'continued\nReferences\n'+label}, {text:'continued\nOriginal paper: another title\n'+label}
  ]){
    if(change.name){
      assert.throws(()=>answer(q,receipt([cover,{...published,...change},second])),/data_verification/)
      continue
    }
    const trial=answer(q,receipt([cover,{...published,...change},second]))
    assert.equal(trial.withheld,1,JSON.stringify(change))
    assert.doesNotMatch(trial.text,/\*\*2024-04-03\*\*/u)
  }
  for(const extra of ['\nPublished in print: 2024-04-10','\nPublished Online: 2024-03-22']){
    const clash=receipt([cover,{...published,text:published.text+extra},second])
    assert.equal(answer(q,clash).withheld,1)
    assert.match(answer(q,clash).text,/publication dates disagree/u)
  }
  const unspecified=cite('t0',left+'\nPublished: 2024-03-03 https://doi.org/10.1234/online')
  const online=publicationFollowup('Use online dates',days)
  assert.equal(answer(online,receipt([unspecified,cite('t1',right+'\nPublished Online: 2024-03-04')])).withheld,1)
  assert.equal(documentRequest('Which was published online in print first, "'+left+'" or "'+right+'"?'),undefined)
})

test('an attached date DOI must identify the article beside its full heading',()=>{
  const own='10.1234/streams.17',other='10.1234/related.82'
  const primary=left+'\nDOI: '+own+'\n'
  for(const locale of ['en','he']){
    for(const field of ['Published: 2021 https://doi.org/'+other,'Publication year: 2021 | DOI '+other,
      'Published: 2021 | DOI '+own+' | DOI '+other]){
      const result=answer(journalYears,receipt([cite('t0',primary+field),base]),locale)
      assert.equal(result.withheld,1,field)
      assert.doesNotMatch(result.text,/\*\*2021\*\*/)
    }
    const valid=answer(journalYears,receipt([cite('t0',primary+'Published: 2021 https://doi.org/'+own),base]),locale)
    assert.equal(valid.withheld,0)
    assert.match(valid.text,/\*\*2021\*\*/)
    // A date in a first-page running imprint also carries an identifier.
    const imprint='Water Review (2021) 3:102 https://doi.org/'+other
    assert.equal(answer(journalYears,receipt([cite('t0',primary+imprint),base]),locale).withheld,1)
  }
})

test('nearby exhibit labels prevent unrelated publication rows from replacing the article date',()=>{
  for(const locale of ['en','he']){
    for(const label of ['Table 1. Included studies','Figure 2. Prior articles','Supplementary Table S1. Records',
      'טבלה 1. רשומות','נספח א. קטלוג']){
      const body=label+'\nSource record\nPublished: 2019'
      const only=answer(journalYears,receipt([cite('t0',left+'\n'+body),base]),locale)
      assert.equal(only.withheld,1,label)
      assert.doesNotMatch(only.text,/\*\*2019\*\*/)
      const own=answer(journalYears,receipt([cite('t0',left+'\nPublished: 2022\n'+body),base]),locale)
      assert.equal(own.withheld,0,label)
      assert.match(own.text,/\*\*2022\*\*/)
      assert.doesNotMatch(own.text,/\*\*2019\*\*/)
      // A second excerpt begins inside the exhibit, so its own title
      // marker has been cut. The physical publication line is identical.
      const full=left+'\n'+body,at=full.indexOf('Source record')
      const clipped=cite('t0',full.slice(at),{location:'page 1 · +'+Array.from(full.slice(0,at)).length})
      const overlap=answer(journalYears,receipt([cite('t0',full),base,clipped]),locale)
      assert.equal(overlap.withheld,1,label)
      assert.doesNotMatch(overlap.text,/\*\*2019\*\*/)
    }
  }
})

test('editorial history cannot place the publication before submission or acceptance',()=>{
  for(const locale of ['en','he']){
    for(const body of ['Received: 2024-10-05 | Accepted: 2024-12-01 | Published: 2022-03-10',
      'Received: 2024-10-05\nAccepted: 2024-12-01\nPublished: 2022-03-10',
      'Received: 2024 | Accepted: 2023 | Published: 2024',
      'Received: November 2024 | Accepted: December 2024 | Published: October 2024']){
      assert.equal(answer(journalYears,receipt([cite('t0',left+'\n'+body),base]),locale).withheld,1,body)
    }
    // Columns may be in a nonchronological text order; partial dates
    // that can overlap the full publication date are not a conflict.
    for(const body of ['Accepted: 2020 | Received: 2019 | Published: 2020',
      'Received: March 2024 | Accepted: 2024 | Published: 2024-03-01',
      'Revised: 2025 | Published: 2024']){
      assert.equal(answer(journalYears,receipt([cite('t0',left+'\n'+body),base]),locale).withheld,0,body)
    }
  }
})

test('ambiguous numeric editorial dates must admit a complete chronological assignment',()=>{
  const later=cite('t1',right+'\nPublished: 2025-03-04')
  const impossible=[
    // Both day/month conventions put publication before acceptance.
    'Received: 2024-01-02 | Accepted: 2024-09-01 | Published: 03/04/2024',
    // Either interpretation of the revision is outside the editorial
    // interval. Pairwise min/max overlap alone would miss this.
    'Received: 2024-05-01 | Revised: 03/10/2024 | Accepted: 2024-06-01 | Published: 2024-07-01',
    'Received: 11/12/2024 | Accepted: 2024-07-01 | Published: 2024-12-31',
    'Received: 2024-06-01 | Accepted: 02/03/2024 | Published: 2024-09-01',
  ]
  for(const locale of ['en','he'])for(const question of [journalYears,order]){
    for(const body of impossible){
      const result=answer(question,receipt([cite('t0',left+'\n'+body),later]),locale)
      assert.equal(result.withheld,1,body)
      assert.doesNotMatch(result.text,/\*\*2024(?:-\d{2}-\d{2})?\*\*/)
    }
    for(const body of [
      'Received: 2024-01-01 | Accepted: 2024-03-15 | Published: 03/04/2024',
      'Received: 2024-05-01 | Revised: 03/10/2024 | Accepted: 2024-11-01 | Published: 2024-11-05',
      'Received: 11/12/2023 | Accepted: 2024-01-01 | Published: 2024-03-04',
    ]){
      const result=answer(question,receipt([cite('t0',left+'\n'+body),later]),locale)
      assert.equal(result.withheld,0,body)
      assert.match(result.text,/\*\*2024(?:-\d{2}-\d{2})?\*\*/)
      if(body.endsWith('03/04/2024'))assert.doesNotMatch(result.text,/\*\*2024-(?:03-04|04-03)\*\*/)
    }
  }
  // The numeric label alone admits April 3. A separate month witness
  // cannot subsequently resolve it to March 4, before acceptance.
  const numeric=cite('t0',left+'\nReceived: 2024-01-01\nAccepted: 2024-03-15\nPublished: 03/04/2024')
  for(const locale of ['en','he']){
    const month=cite('t0','Publication date: March 2024',{location:'page 2',section:2,passage:2})
    const bad=answer(days,receipt([numeric,month,later]),locale)
    assert.equal(bad.withheld,1)
    assert.doesNotMatch(bad.text,/\*\*2024-03-04\*\*/)
    const valid=answer(days,receipt([numeric,{...month,text:'Publication date: April 2024'},later]),locale)
    assert.equal(valid.withheld,0)
    assert.match(valid.text,/\*\*2024-04-03\*\*/)
  }
})

test('explicit partial online and print editions support years without inventing days',()=>{
  const a=cite('t0',left+'\nPublished online: 2023\nPrint publication year: 2024')
  const b=cite('t1',right+'\nOnline publication year: 2022\nPrint publication year: 2023')
  for(const locale of ['en','he']){
    const data=receipt([a,b])
    const combined=answer(journalYears,data,locale)
    assert.equal(combined.withheld,1)
    for(const [edition,year] of [['print','2024'],['online','2023']]){
      const request=publicationFollowup('Use '+edition+' dates',journalYears)
      const result=answer(request,data,locale)
      assert.equal(result.withheld,0)
      assert.match(result.text,new RegExp('\\*\\*'+year+'\\*\\*'))
      assert.equal(answer(publicationFollowup('How many days apart?',request),data,locale).withheld,1)
    }
    const common=receipt([cite('t0',left+'\nPublished online: 2024-03-02\nPrint publication year: 2024'),base])
    assert.equal(answer(journalYears,common,locale).withheld,0)
    const exact=answer(days,common,locale)
    assert.equal(exact.withheld,1)
    assert.doesNotMatch(exact.text,/\*\*2024-03-02\*\*/)
    const overlapping=receipt([cite('t0',left+'\nPublished online: 2024-03-02\nPrint publication date: March 2024'),base])
    assert.match(answer(order,overlapping,locale).text,/\*\*2024-03\*\*/)
  }
})

test('actual PDF excerpt preserves distant exhibit context and partial edition labels',{skip:!ready,timeout:15000},t=>{
  const dir=mkdtempSync(join(tmpdir(),'publication-adversarial-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const filler=Array.from({length:11},(_,i)=>'The survey describes distinct locations and the methodology for observations '+String(i+1)+'.')
  const exhibit=['Table 1. Included studies and their publication records',
    'Prior study title and bibliographic record from the comparison corpus.',
    'The selected record is a source quoted to describe prior work.','Published: 2019']
  const cases=[
    {front:[left,'DOI: 10.1234/local.01','Published: 2021 https://doi.org/10.1234/foreign.02'],withheld:1,year:null},
    {front:[left,...filler,...exhibit],withheld:1,year:null,exhibit:true},
    {front:[left,'Published: 2022',...filler,...exhibit],withheld:0,year:'2022',exhibit:true},
    {front:[left,'Received: 2024-10-05','Accepted: 2024-12-01','Published: 2022-03-10'],withheld:1,year:null},
    {front:[left,'Received: 2024-01-02','Accepted: 2024-09-01','Published: 03/04/2024'],withheld:1,year:null},
    {front:[left,'Received: 2024-05-01','Revised: 03/10/2024','Accepted: 2024-06-01','Published: 2024-07-01'],withheld:1,year:null},
    {front:[left,'Received: 2024-01-01','Accepted: 2024-03-15','Published: 03/04/2024'],withheld:0,year:'2024'},
    {front:[left,'Published online: 2023',...filler,'Print publication year: 2024'],withheld:0,year:'2024',print:true}
  ]
  const paths=['left.pdf','right.pdf'].map(name=>join(dir,name))
  const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
  for(const [i,entry] of cases.entries()){
    writeFileSync(paths[0],pdf(entry.front))
    writeFileSync(paths[1],pdf([right,entry.print?'Print publication year: 2023':'Published: 2024']))
    const files=paths.map((path,j)=>({id:'t'+j,name:j+'-paper.pdf',path,bytes:statSync(path).size,version:String(i)+':'+j}))
    const q={op:'query',plan:journalYears.plan,version:'case-'+i,files,threads:1,memory:128<<20,
      batch:8192,maxSpill:64<<20,cache:dir,scratch:dir}
    const result=JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
      join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:10000,encoding:'utf8',input:JSON.stringify(q)}))
    if(entry.exhibit)assert.ok(result.citations.some(c=>c.id==='t0'&&c.text.includes('Table 1.')&&c.text.includes('Published: 2019')))
    if(entry.print)assert.ok(result.citations.some(c=>c.id==='t0'&&c.text.includes('Print publication year: 2024')))
    for(const locale of ['en','he']){
      const request=entry.print?publicationFollowup('Use print dates',journalYears):journalYears
      const checked=answer(request,result,locale)
      assert.equal(checked.withheld,entry.withheld,JSON.stringify(entry))
      if(entry.year)assert.match(checked.text,new RegExp('\\*\\*'+entry.year+'\\*\\*'))
      if(entry.exhibit)assert.doesNotMatch(checked.text,/\*\*2019\*\*/)
    }
  }
})
