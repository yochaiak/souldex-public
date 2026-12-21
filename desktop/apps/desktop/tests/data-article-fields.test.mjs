import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const build=await rolldown({input:'fields-fixture',platform:'node',plugins:[{
  name:'fields-fixture',
  resolveId(id){if(id==='fields-fixture'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.fieldsIPC(cmd,message)'
    if(id==='\0fields-fixture')return ['dataDocumentRequest','dataVerification','dataTurn'].map(n=>
      'export * from '+JSON.stringify(fileURLToPath(new URL('../src/chat/'+n+'.ts',import.meta.url)))).join('\n')
  }
}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {documentRequest,documentAnswer,DataVerifier,analyzeData}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=article-fields.mjs').toString('base64'))
const title='Measured changes in river flow during seasonal rainfall'
const author='Who is the first listed author of "'+title+'"?'
const authorHe='מי המחבר הראשון ברשימת המחברים של "'+title+'"?'
const journal='Which journal published "'+title+'"?'
const journalHe='באיזה כתב עת פורסם "'+title+'"?'
const AUTHORS='Lina Kay, Omar Reed',venue='Journal of River Studies',doi='10.1234/river.2026.1'
const titleLocation=17
const grant={id:'a'.repeat(32),name:'Local articles',version:'v1',files:1,bytes:6000,formats:{pdf:1}}
const cite=(text,page=1,start=0)=>({id:'t0',name:'article.pdf',section:page,passage:page,
  location:'page '+page+(start?' · +'+start:''),text})
const footer=page=>venue.toUpperCase()+'\n'+venue+' | https://doi.org/'+doi+' May 2, 2026 '+page+' / 2'
function receipt(request){
  const first=request.plan.articleField==='firstAuthor'
  const citations=[cite(title),cite(title,1,titleLocation)]
  if(first)citations.push(cite('Lina KayID1*, Omar Reed2',1,titleLocation+Array.from(title).length+1))
  else citations.push(cite(footer(1),1,500),cite(footer(2),2,400))
  return {version:grant.version,plan:request.plan,columns:[],rows:[],matched:'1',total:'2',
    cached:false,complete:true,approximate:false,limited:true,peakBytes:1,elapsedMs:1,sql:'FTS5',parameters:[],
    sources:['article.pdf'],warnings:[],indexedFiles:1,citations,
    coverage:{documents:1,matchedDocuments:1,representedDocuments:1,sections:2,
      representedSections:first?1:2,passages:2,matchedPassages:1},
    titleProof:{heading:2,passage:1,info:title,xmp:title},
    articleFieldProof:first?{kind:'firstAuthor',info:AUTHORS,creators:[AUTHORS],refs:[3]}:{kind:'journal',refs:[3,4]}}
}
test('direct bilingual author and journal questions request one exact title',()=>{
  for(const [en,he,field] of [[author,authorHe,'firstAuthor'],[journal,journalHe,'journal']]){
    const r=documentRequest(en)
    assert.deepEqual(documentRequest(he).plan,r.plan)
    assert.equal(r.plan.articleField,field)
    assert.equal(r.plan.terms,'"'+title+'"')
    assert.equal(documentRequest(en.replace('?', ' before 2020?')),undefined)
  }
  assert.equal(documentRequest('Who is the first listed author of "'+title+'" and "Another article"?'),undefined)
})
test('first printed author is checked against two ordered metadata fields',()=>{
  const r=documentRequest(author),d=receipt(r)
  new DataVerifier(grant.version,false).verify(d,r.plan)
  assert.match(documentAnswer(r,d,'en'),/First listed author · \*\*Lina Kay\*\* \[S3\]/u)
  assert.match(documentAnswer(documentRequest(authorHe),d,'he'),/המחבר הראשון ברשימת המחברים · \*\*Lina Kay\*\* \[S3\]/u)
  for(const mutate of [d=>d.articleFieldProof.creators=['Omar Reed, Lina Kay'],d=>d.citations[2].text='Omar Reed1, Lina Kay2',
    d=>d.citations[2].text='Lina Kay, Omar Reed',d=>d.citations[2].text='Lina Kay1, Another Author2',d=>d.citations[2].location='page 1 · +500',
    d=>d.citations[2].id='t1',d=>d.articleFieldProof.refs=[2]]){
    const bad=structuredClone(d);mutate(bad)
    assert.throws(()=>new DataVerifier(grant.version,false).verify(bad,r.plan),/data_verification/)
  }
})
test('journal answer uses matching printed name, DOI and advancing folios on the same PDF',()=>{
  const r=documentRequest(journal),d=receipt(r)
  new DataVerifier(grant.version,false).verify(d,r.plan)
  assert.match(documentAnswer(r,d,'en'),/Publication journal · \*\*Journal of River Studies\*\* \[S3\] \[S4\]/u)
  assert.match(documentAnswer(documentRequest(journalHe),d,'he'),/כתב העת לפרסום · \*\*Journal of River Studies\*\* \[S3\] \[S4\]/u)
  for(const mutate of [d=>d.citations[3].text=footer(2).replace(doi,'10.1234/different'),
    d=>d.citations[3].text=footer(1),d=>d.citations[3].text='Reference citation\n'+footer(2).split('\n')[1],
    d=>d.citations[3].text=footer(2).replace('May 2','May 3'),d=>d.citations[3].id='t1',
    d=>d.citations[3].text=footer(2).replace('2 / 2','2 / 3'),d=>d.complete=false]){
    const bad=structuredClone(d);mutate(bad)
    assert.throws(()=>new DataVerifier(grant.version,false).verify(bad,r.plan),/data_verification/)
  }
})
test('missing field and unrelated exact passage withhold the claimed author or journal',()=>{
  const r=documentRequest(author),d=receipt(r)
  delete d.articleFieldProof;d.citations.pop()
  let withheld=false
  assert.match(documentAnswer(r,d,'en',()=>withheld=true),/first listed author could not be verified/)
  assert.equal(withheld,true)
  const wrong=documentRequest(author.replace(title,'An unrelated passage')),misbound=receipt(wrong)
  withheld=false
  const answer=documentAnswer(wrong,misbound,'en',()=>withheld=true)
  assert.equal(withheld,true)
  assert.doesNotMatch(answer,/Lina Kay/u)
})
test('direct article fields query and recheck grant without model calls',async()=>{
  for(const [question,locale,expected] of [[authorHe,'he','Lina Kay'],[journal,'en',venue]]){
    const request=documentRequest(question),operations=[]
    const c={id:'owner',policy:'off',datasets:[grant],versions:[],messages:[{role:'user',content:question,datasets:[grant]}]}
    globalThis.fieldsIPC=async(cmd,q)=>{
      assert.equal(cmd,'data');assert.deepEqual(q.sources,[grant.id]);assert.deepEqual(q.versions,[grant.version])
      operations.push(q.op)
      if(q.op==='query'){assert.deepEqual(q.plan,request.plan);return receipt(request)}
      assert.equal(q.op,'list');return [grant]
    }
    const hooks={signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:true,
      call(){throw Error('Unexpected model inference')}}
    try{
      const result=await analyzeData(JSON.parse(JSON.stringify(c)),locale,hooks)
      assert.ok(result.content.includes('**'+expected+'**'),result.content)
      assert.deepEqual(operations,['query','list'])
    }finally{delete globalThis.fieldsIPC}
  }
})
