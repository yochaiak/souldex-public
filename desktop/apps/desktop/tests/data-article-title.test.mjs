import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const build=await rolldown({input:'article-fixture',platform:'node',plugins:[{
  name:'article-fixture',
  resolveId(id){if(id==='article-fixture'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{}; export const invoke=(cmd,{message})=>globalThis.articleIPC(cmd,message)'
    if(id==='\0article-fixture')return ['dataDocumentRequest','dataVerification','dataTurn'].map(name=>
      'export * from '+JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))).join('\n')
  }
}]})
const {output}=await build.generate({format:'es'})
await build.close()
const {documentRequest,documentAnswer,articleTitleFollowup,DataVerifier,analyzeData}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=article-title.mjs').toString('base64'))
const phrase='The river gauges recorded steady levels'
const title='Measured changes in river flow during seasonal rainfall'
const direct='What is the full title of the paper containing "'+phrase+'"?'
const directHe='מהי הכותרת המלאה של המאמר שמכיל את הקטע "'+phrase+'"?'
const find='Find passages containing "'+phrase+'".'
const follow='What is the full title of the paper that contains this passage?'
const followHe='מה הכותרת המלאה של המאמר שממנו נלקח הקטע הזה?'
const plan=documentRequest(direct).plan
const grant={id:'a'.repeat(32),name:'Local documents',version:'v1',files:1,bytes:6000,formats:{pdf:1}}
function receipt(operation=plan){
  const article=operation.articleTitle===1
  const citations=[{id:'t0',name:'paper.pdf',section:2,passage:2,location:'page 2',text:phrase}]
  if(article)citations.push({id:'t0',name:'paper.pdf',section:1,passage:1,location:'page 1 · +25',
    text:'Measured changes in river flow\nduring seasonal rainfall'})
  return {version:grant.version,plan:operation,columns:[],rows:[],matched:'1',total:'2',
    cached:false,complete:true,peakBytes:1,elapsedMs:1,limited:true,approximate:false,sql:'FTS5',parameters:[],
    sources:['paper.pdf'],warnings:['Extracted text only. Image-only content is excluded.'],
    indexedFiles:1,coverage:{documents:1,matchedDocuments:1,representedDocuments:1,sections:2,
      representedSections:article?2:1,passages:2,matchedPassages:1},citations,
    ...(article?{titleProof:{heading:2,passage:1,info:title,xmp:title}}:{})}
}
test('direct English and Hebrew title requests carry the same bounded exact phrase plan',()=>{
  assert.deepEqual(documentRequest(directHe).plan, plan)
  assert.equal(plan.articleTitle,1)
  const d=receipt()
  new DataVerifier(grant.version,false).verify(d,plan)
  for(const locale of ['he','en']){
    assert.ok(documentAnswer(documentRequest(direct),d,locale).includes('**'+title+'** [S2]'))
    assert.ok(documentAnswer(documentRequest(direct),d,locale).includes('[S1]'))
  }
  assert.equal(documentRequest(direct.replace('containing','not containing')),undefined)
  assert.equal(documentRequest(direct.replace('?', ' before 2000?')),undefined)
})
test('printed-only receipt needs independent source text, article label, author and size evidence',()=>{
  const d=receipt()
  d.titleProof={heading:2,passage:1,secondaryHeading:title,
    layout:{marker:'Original Research Article',byline:'Lina Kay, PhD',affiliation:'Department of Geography',
      before:8,size:18,after:11}}
  new DataVerifier(grant.version,false).verify(d,plan)
  assert.ok(documentAnswer(documentRequest(direct),d,'en').includes(title))
  for(const mutate of [p=>p.layout.marker='Newsletter',p=>p.layout.size=11,p=>p.layout.affiliation='Contents',
    p=>p.secondaryHeading='Other title',p=>p.info=title]){
    const bad=structuredClone(d); mutate(bad.titleProof)
    assert.throws(()=>new DataVerifier(grant.version,false).verify(bad,plan),/data_verification/)
  }
})
test('metadata-only, crossed-source, incomplete and ambiguous results cannot publish a title',()=>{
  for(const mutate of [d=>d.citations[1].text='Another title',d=>d.citations[1].id='t1',
    d=>d.titleProof.xmp='Wrong title',d=>d.complete=false,d=>d.coverage.matchedDocuments=2]){
    const d=receipt();mutate(d)
    assert.throws(()=>new DataVerifier(grant.version,false).verify(d,plan),/data_verification/)
  }
  const d=receipt()
  delete d.titleProof
  d.citations.pop();d.coverage.representedSections=1
  let withheld=false
  assert.match(documentAnswer(documentRequest(direct),d,'en',()=>withheld=true),/could not be verified/)
  assert.equal(withheld,true)
  const original=documentRequest(find),prior=receipt(original.plan)
  for(const m of [d=>d.complete=false,d=>d.coverage.matchedDocuments=2,d=>d.fallback=true])
    {const incomplete=structuredClone(prior);m(incomplete);assert.equal(articleTitleFollowup(follow,original,incomplete),undefined)}
})
test('restored bilingual follow-up rechecks the same grant/version through query and list',async()=>{
  const original=documentRequest(find)
  const prior=receipt(original.plan)
  const history=[{role:'user',content:find,datasets:[grant]},{role:'assistant',state:'done',content:'A passage [S1]',data:prior}]
  const c={id:'owner',policy:'off',datasets:[grant],versions:[],messages:[...history,{role:'user',content:followHe,datasets:[grant]}]}
  const operations=[]
  globalThis.articleIPC=async(cmd,q)=>{
    assert.equal(cmd,'data')
    assert.deepEqual(q.sources,[grant.id])
    assert.deepEqual(q.versions,[grant.version])
    operations.push(q.op)
    if(q.op==='query'){assert.deepEqual(q.plan,plan);return receipt(q.plan)}
    assert.equal(q.op,'list');return [grant]
  }
  const hooks={signal:new AbortController().signal,phase(){},ui:a=>a,hasModel:true,
    call(){throw Error('Unexpected local inference')}}
  try{
    const answer=await analyzeData(JSON.parse(JSON.stringify(c)),'he',hooks)
    assert.ok(answer.content.includes(title),answer.content)
    assert.deepEqual(operations,['query','list'])
    assert.equal(answer.data.titleProof.heading,2)
    operations.length=0
    const repeated={...c,messages:[...c.messages,{role:'assistant',state:'done',content:answer.content,data:answer.data},
      {role:'user',content:follow,datasets:[grant]}]}
    const second=await analyzeData(JSON.parse(JSON.stringify(repeated)),'en',hooks)
    assert.ok(second.content.includes(title),second.content)
    assert.deepEqual(operations,['query','list'])
    operations.length=0
    const changed={...grant,version:'v2'}
    const stale={...c,datasets:[changed],messages:[...history,{role:'user',content:follow,datasets:[changed]}]}
    const rejected=await analyzeData(stale,'en',hooks)
    assert.doesNotMatch(rejected.content,new RegExp(title))
    assert.equal(operations.length,0)
  }finally{delete globalThis.articleIPC}
})
