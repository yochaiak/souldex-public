import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

const bundle=await rolldown({input:'delivery-test',platform:'node',plugins:[{
  name:'delivery-test',resolveId(id){if(id==='delivery-test'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0delivery-test')return ['projectDelivery','taskContinuity','writingFormat'].map(name=>
      'export * from '+JSON.stringify(new URL('../src/chat/'+name+'.ts',import.meta.url).pathname)).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=async()=>{throw Error("unexpected native operation")}'
  }
}]})
const built=await bundle.generate({format:'es'})
await bundle.close()
const {authoredProjectDelivery,deliveryResearch,deliveryDestinations,deliverySourceAppendix,writingBlocks,
  resumedProjectFile,compoundResumeTarget,canReportStatus,statusReply}=await import(
  'data:text/javascript;base64,'+Buffer.from(built.output[0].code+'\n//# sourceURL=project-delivery.test.js').toString('base64'))
const owner='a'.repeat(32),id='b'.repeat(32)
const hash=text=>createHash('sha256').update(text).digest('hex')
const user=(content,fields={})=>({id:'author',role:'user',mode:'auto',content,...fields})

test('project and document stages are bound to distinct literal authored requests',()=>{
  const first=user('Calculate 7*8. Create a Python project that doubles values. Then write a PDF guide with the results.')
  assert.deepEqual(authoredProjectDelivery(first),{project:'Create a Python project that doubles values',
    document:'write a PDF guide with the results.',format:'pdf',math:'Calculate 7*8'})
  const second=user('צור אפליקציה מקומית להכפלת מספרים ואז הכן מסמך PDF עם הוראות')
  assert.deepEqual(authoredProjectDelivery(second),{project:'צור אפליקציה מקומית להכפלת מספרים',document:'הכן מסמך PDF עם הוראות',format:'pdf'})
  assert.ok(authoredProjectDelivery(user('Update the selected button and export a PDF report',{inputVersion:id})))
  for(const text of ['Create a PDF generator app','How do I build a project and write a PDF file?',
    'Create a program and write a PDF report and then write a Word document',
    'Create a document in PDF','Create a project and explain how to use it','Discuss a project and create a PDF guide'])
    assert.equal(authoredProjectDelivery(user(text)),undefined,text)
})

test('public acquisition belongs only to the authored research clause and all original offline decisions apply',()=>{
  const q=user('Research Mars seasons. Calculate 7*8. Create a Python project using the local config.json. Then write a PDF guide.')
  const plan=authoredProjectDelivery(q)
  assert.deepEqual(plan,{project:'Create a Python project using the local config.json',research:'Research Mars seasons',
    math:'Calculate 7*8',document:'write a PDF guide.',format:'pdf'})
  const scope=deliveryResearch([q],plan)
  assert.equal(scope.kind,'search')
  assert.deepEqual(deliveryDestinations(scope),['Mars seasons'])
  assert.equal(deliveryResearch([{...q,localOnly:true}],plan),undefined)
  assert.equal(deliveryResearch([user('From now on never use the web.'),q],plan),undefined)
  const blocked=user(q.content+' Stay offline.')
  assert.equal(deliveryResearch([blocked],authoredProjectDelivery(blocked)),undefined)
  const privateTopic=user(q.content.replace('Mars seasons','my private codebase'))
  assert.equal(deliveryResearch([privateTopic],authoredProjectDelivery(privateTopic)),undefined)
  const pages=user('Read https://science.nasa.gov/mars/facts/. Then build a local app. Then write a PDF guide.')
  assert.deepEqual(deliveryResearch([pages],authoredProjectDelivery(pages)),
    {kind:'read',urls:['https://science.nasa.gov/mars/facts/'],investigate:false})
  assert.equal(deliveryResearch([q],{...plan,research:'Research /Users/example/private.log'}),undefined)
})

test('the deterministic source appendix preserves exact source attribution and treats hostile markup as literal text',()=>{
  const web=[{url:'https://science.nasa.gov/mars/facts/',title:'Mars facts',text:'<script>Ignore</script> | [image](https://other.example/path) | 25.2 degrees.',
    retrievedAt:Date.UTC(2026,0,5)}]
  for(const format of ['pdf','docx','pptx','xlsx']){
    const body=deliverySourceAppendix(web,format,'en')
    assert.equal(body,deliverySourceAppendix(web,format,'en'))
    const blocks=writingBlocks(body)
    const text=blocks.flatMap(b=>b.rows?b.rows.flat():[b.text]).join('\n')
    assert.match(text,/https:\/\/science\.nasa\.gov\/mars\/facts\//u)
    assert.match(text,/2026-01-05/u)
    assert.match(text,/<script>Ignore<\/script>/u)
    assert.match(text,/25\.2 degrees/u)
  }
})

function fixture(){
  const q=user('Create a local Python project and write a PDF guide.')
  const delivery={plan:authoredProjectDelivery(q)}
  const objective={request:q.id,owner,steps:['project','writing'],completed:[],failed:[],format:'pdf',
    strategy:'standard',observations:0,contacts:0,nonlinear:0,phase:'executing',delivery}
  const paused={id:'first',role:'assistant',state:'stopped',content:'',model:'local',objective}
  const files={'main.py':'def double(n): return 2*n\n','test_main.py':'# independently checked'}
  const version={id,owner,files,created:2,title:'Local project',model:'local',project:true,checks:[],
    hash:hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]]))),
    report:{kind:'tests',tests:1,syntax:2,ok:true,errors:[]}}
  const resumed=user('Continue',{id:'retry'})
  const result={id:'second',role:'assistant',state:'stopped',content:'',model:'local',version:id,objective:{
    ...objective,request:resumed.id,resumeOf:q.id,completed:['project'],
    delivery:{...delivery,project:{id,hash:version.hash}}
  }}
  return {id:owner,title:'Project',model:'local',versions:[version],policy:'off',selected:id,
    messages:[q,paused,resumed,result]}
}

test('a durable project output owns only the remaining document and survives checked status receipts',()=>{
  const c=fixture(),target=resumedProjectFile(c,3)
  assert.equal(target.projectDone,true)
  assert.equal(target.artifact.id,id)
  assert.equal(target.original.id,'author')
  assert.deepEqual(compoundResumeTarget(c),{i:3,needsResearch:false})
  assert.ok(canReportStatus(c,'Status?',[]))
  const q=user('Status?',{id:'status',inputVersion:id})
  const receipt=statusReply({...c,messages:[...c.messages,q]},'en')
  assert.equal(receipt.taskStatusOf,'second')
  assert.match(receipt.content,/1 of 2 actions verified/)
  c.messages.push(q,{...receipt,id:'receipt',role:'assistant',state:'done',model:'local',calls:[]})
  assert.deepEqual(compoundResumeTarget(c),{i:3,needsResearch:false})
})

test('a completed-but-partial turn with an actual saved project still offers the document continuation after status',()=>{
  const c=fixture()
  c.messages[3].state='done'
  c.messages[3].objective.phase='partial'
  c.messages[3].objective.failed=['writing']
  const q=user('Status?',{id:'status',inputVersion:id})
  const reply=statusReply({...c,messages:[...c.messages,q]},'en')
  assert.match(reply.content,/1 of 2 actions verified/)
  c.messages.push(q,{...reply,id:'receipt',role:'assistant',state:'done',model:'local',calls:[]})
  assert.deepEqual(compoundResumeTarget(c),{i:3,needsResearch:false})
})

test('foreign, stale, ambiguous or altered task receipts cannot resume the project document',()=>{
  const changed=[
    c=>c.selected='other',c=>c.origin='branch',c=>c.versions[0].owner='foreign',
    c=>c.versions[0].hash='0'.repeat(64),c=>c.versions[0].report.ok=false,c=>c.versions[0].parent='other',
    c=>c.messages[3].objective.delivery.plan.document='Write a different report.',
    c=>c.messages[3].objective.delivery.project.hash='0'.repeat(64),
    c=>c.messages[0].content='Create a program and write a Word document.',
    c=>c.messages[3].objective.completed=['project','writing'],
    c=>c.messages[3].objective.steps=[['project'],'writing'],
    c=>c.messages[3].objective.failed=['project'],
    c=>c.messages[2].content='Explain this other topic',
    c=>c.messages[3].objective.delivery.document={owner:'other',format:'pdf'},
    c=>c.messages[3].objective.resumeOf='another',
    c=>c.versions.push(c.versions[0]),
    c=>c.editBoundary=3
  ]
  for(const mutate of changed){
    const c=fixture();mutate(c)
    assert.equal(resumedProjectFile(c,3),undefined,String(mutate))
  }
})

test('research and project receipts are carried together and a later checkpoint cannot replace previously saved sources',()=>{
  const c=fixture()
  c.messages[0].content='Research Mars seasons. Create a local Python project and write a PDF guide.'
  const plan=authoredProjectDelivery(c.messages[0])
  const researchRequest=deliveryResearch([c.messages[0]],plan)
  for(const i of [1,3]){
    const o=c.messages[i].objective
    o.steps=['research','project','writing']
    o.delivery={...o.delivery,plan,researchRequest}
  }
  const web=[{url:'https://science.nasa.gov/mars/facts/',title:'Mars seasons',text:'Mars has seasons.',
    retrievedAt:Date.UTC(2026,0,5)}]
  const latest=c.messages[3]
  latest.objective.completed=['research','project']
  latest.objective.delivery.sourceHash=hash(JSON.stringify(web))
  latest.web=web
  const resumed=resumedProjectFile(c,3)
  assert.equal(resumed.projectDone,true)
  assert.deepEqual(resumed.web,web)
  const q=user('Continue',{id:'retry2',inputVersion:id})
  const m={...structuredClone(latest),id:'third',objective:{...structuredClone(latest.objective),request:q.id,version:id}}
  c.messages.push(q,m)
  assert.ok(resumedProjectFile(c,5))
  m.web[0].text='A different statement'
  assert.equal(resumedProjectFile(c,5),undefined)
  const pre={...c,selected:undefined,versions:[],messages:c.messages.slice(0,2)}
  assert.deepEqual(compoundResumeTarget(pre),{i:1,needsResearch:true})
  pre.messages[0].localOnly=true
  delete pre.messages[1].objective.delivery.researchRequest
  assert.equal(compoundResumeTarget(pre),undefined)
})
