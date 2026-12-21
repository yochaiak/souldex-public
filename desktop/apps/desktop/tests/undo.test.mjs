import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {test} from 'node:test'
import {rolldown} from 'rolldown'

// Isolate the real agent. Each test explicitly permits only its own operations.
const entry=resolve('src/chat/undo-test-entry.ts')
const compiler=await rolldown({platform:'node',input:entry,plugins:[{
  name:'undo-test',
  resolveId(id){
    if(id===entry)return entry
    if(id==='@tauri-apps/api/core')return '\0ipc'
  },
  load(id){
    if(id===entry)return "export {execute,editingHistory} from './agent'; export {canUndo,undoTarget} from './undo';"+
      "export {forgetEdits,scopeEdits} from './editMemory'; export {retainedMessage} from './retained'"
    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.request(op,message)'
  }
}]})
const bundle=await compiler.generate({format:'es'})
await compiler.close()
const {canUndo,execute,editingHistory,undoTarget,forgetEdits,scopeEdits,retainedMessage}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))

function history(project=false){
  const revision=(id,parent)=>{
    const files=project?{'main.ts':'export const n = '+id}:{'index.html':'<p>'+id+'</p>'}
    const hash=createHash('sha256').update(JSON.stringify(Object.entries(files))).digest('hex')
    return {id,parent,project,hash,files,owner:'local',evidence:[{scope:'style',ok:true}]}
  }
  // V2 and V3 both descend from V1. V4 is the last saved edit, but V3 is selected.
  const versions=[revision('1'),revision('2','1'),revision('3','1'),revision('4','3')]
  const messages=versions.flatMap(v=>[
    {role:'user',content:'request '+v.id,inputVersion:v.parent},
    {role:'assistant',content:'result '+v.id,version:v.id,state:'done'},
  ])
  return {id:'local',messages,versions,project,selected:'3',policy:'auto'}
}
function transport(t,verify=()=>true){
  const calls=[]
  globalThis.request=async(op,message)=>{
    calls.push([op,message.op,message.version])
    assert.equal(op,'studio')
    assert.equal(message.op,'verify')
    assert.equal(message.id,'local')
    return {matches:verify(message.version)}
  }
  t.after(()=>{delete globalThis.request})
  return calls
}
function run(c,text,signal=new AbortController().signal){
  const question={role:'user',mode:'auto',content:text,inputVersion:c.selected,undo:true}
  return execute({...c,messages:[...c.messages,question]},'en',{signal,phase:()=>{}})
}

test('only standalone commands in a selected project permit local undo',()=>{
  const c=history()
  for(const text of [
    'Undo!', 'Please undo the last edit.', 'Revert my most recent change',
    'undo last change, please.', 'Go back to the previous version',
    'בטל את השינוי האחרון', 'תבטל את העריכה האחרונה בבקשה!',
    'בבקשה, תחזיר לגרסה הקודמת', 'שחזר את הגרסה הקודמת.',
  ])assert.equal(canUndo(c,text,[]),true,text)
  for(const text of [
    'How can I undo?', 'Undo?', 'Don’t undo the last edit', 'undo the change to the sidebar',
    'Revert two changes', 'Add an undo button', 'Undo the last edit and make it red',
    'Explain "undo"', 'Undo last edit\nAlso change colors', 'Undo the Word revision',
    'איך אפשר לבטל את השינוי האחרון?', 'תבטל', 'אל תבטל את השינוי האחרון',
    'החזר את הגרסה הקודמת ותוסיף תמונה', 'חזור לגרסה הקודמת?',
  ])assert.equal(canUndo(c,text,[]),false,text)
  assert.equal(canUndo({...c,writingId:'draft'},'undo',[]),false)
  assert.equal(canUndo(undefined,'undo',[]),false)
  assert.equal(canUndo({...c,selected:undefined},'undo',[]),false)
  assert.equal(canUndo(c,'undo',[{name:'instructions.txt',text:'undo'}]),false)
})

for(const project of [false,true])test('verified '+(project?'repository':'website')+' parent selection requires no model, commit or new evidence',async t=>{
  const calls=transport(t)
  const c=history(project)
  const before=structuredClone(c)
  const answer=await run(c,project?'בטל את השינוי האחרון':'Undo last edit')
  assert.deepEqual(calls,[['studio','verify','3'],['studio','verify','1']])
  assert.deepEqual(c,before)
  assert.equal(answer.restored,'1')
  assert.equal(answer.version,undefined)
  assert.equal(answer.inputTokens,0)
  assert.equal(answer.outputTokens,0)
  assert.match(answer.content,project?/לגרסה 1/:/version 1/)
})

test('a root has no earlier snapshot and never falls back to generation',async t=>{
  const calls=transport(t)
  const answer=await run({...history(),selected:'1'},'undo')
  assert.equal(answer.restored,undefined)
  assert.match(answer.content,/no earlier version/)
  assert.deepEqual(calls,[])
})

test('damaged or off-branch links and foreign owners stop before disk access',async t=>{
  const calls=transport(t)
  for(const damage of [
    c=>c.versions[2].parent='2', // valid sibling hash, wrong originating request
    c=>c.versions[2].parent='missing',
    c=>c.versions[0].parent='3',
    c=>c.versions.push(c.versions[1]),
    c=>c.versions[2].owner='branch',
    c=>c.versions[0].owner='branch',
    c=>c.selected='missing',
  ]){
    const c=history()
    damage(c)
    await assert.rejects(run(c,'undo'),/undo_unavailable/)
  }
  assert.deepEqual(calls,[])
})

test('a stale command or a stop before execution cannot retarget another selected revision',async t=>{
  const calls=transport(t)
  const c=history()
  c.messages.push({role:'user',content:'Undo',inputVersion:'4',mode:'auto'})
  await assert.rejects(execute(c,'en',{phase:()=>{},signal:new AbortController().signal}),/undo_unavailable/)
  const cancelled=new AbortController()
  cancelled.abort()
  await assert.rejects(run(history(),'undo',cancelled.signal),{name:'AbortError'})
  assert.deepEqual(calls,[])
})

test('both files and disk receipts must match, and a stopped verification never selects a parent',async t=>{
  const c=history()
  for(const which of ['3','1']){
    const bad=structuredClone(c)
    bad.versions.find(v=>v.id===which).files['index.html']='changed'
    transport(t)
    await assert.rejects(run(bad,'undo'),/project_stale/)
    transport(t,id=>id!==which)
    await assert.rejects(run(c,'undo'),/project_stale/)
    const abort=new AbortController()
    const calls=transport(t,id=>{
      if(id===which)abort.abort()
      return true
    })
    await assert.rejects(undoTarget(c,abort.signal),{name:'AbortError'})
    assert.equal(calls.length,which==='3'?1:2)
  }
  assert.equal(c.selected,'3')
})

test('the undo exchange and discarded discussions stay visible but cannot steer the follow-up',()=>{
  const c=history()
  c.messages.push(
    {role:'user',inputVersion:'3',content:'Discuss the abandoned design'},
    {role:'assistant',state:'done',content:'Details to discard'},
    {role:'user',inputVersion:'3',content:'undo',undo:true},
    {role:'assistant',state:'done',content:'Restored version 1',version:'1',undo:true},
    {role:'user',inputVersion:'1',content:'Keep the original layout'},
  )
  c.selected='1'
  const loaded=JSON.parse(JSON.stringify(c))
  assert.deepEqual(editingHistory(loaded).map(m=>m.content),['request 1','result 1','Keep the original layout'])
  assert.equal(JSON.stringify(loaded),JSON.stringify(c))
  // Ordinary browsing back to the restored child recovers its own context.
  loaded.selected='3'
  const seen=editingHistory(loaded).map(m=>m.content)
  assert.ok(seen.includes('Details to discard'))
  assert.ok(!seen.includes('undo')&&!seen.includes('Restored version 1'))
})

const direct={path:'main.ts',exportName:'newRule',cases:[{args:[1],expected:2}],
  before:{status:'fail',results:[{ok:false,actual:3}]},after:{status:'pass',results:[{ok:true,actual:2}]}}
const prior={...direct,exportName:'oldRule'}
const past=retainedMessage(prior,'en')
const earlier=retainedMessage({after:{status:'fail'}},'he')
function reviewed(){
  const c=history(true)
  c.model='local'
  c.versions.forEach((v,i)=>{v.created=100+i; v.checks=[]})
  const v=c.versions[2]
  v.report={ok:true,kind:'syntax',syntax:1,tests:0,errors:[],behavior:direct,retained:[prior],
    baseline:{ok:true,kind:'syntax',syntax:1,tests:0,errors:[],retained:[prior]}}
  v.checks=['Syntax','Direct example',past]
  v.activity=['Syntax · '+earlier+' · Rendered']
  c.messages[5].activity=v.activity
  c.messages[5].issues=[earlier+' · oldRule','other']
  c.messages[4].attachments=[{name:'details.txt',text:'old instruction'}]
  c.messages.push({role:'user',inputVersion:'3',content:'Explain these changes'},
    {role:'assistant',state:'done',content:'Earlier discussion'})
  return c
}

test('Forget removes retained checks and bilingual activity, preserving direct examples, snapshots and transcript',()=>{
  const c=reviewed()
  const original=structuredClone(c)
  const saved=forgetEdits(c)
  assert.deepEqual(c,original)
  assert.equal(saved.editBoundary,c.messages.length)
  assert.deepEqual(saved.messages.map(m=>m.content),c.messages.map(m=>m.content))
  assert.deepEqual(saved.messages[4].attachments,c.messages[4].attachments)
  assert.equal(saved.selected,'3')
  const v=saved.versions[2]
  assert.deepEqual(v.files,c.versions[2].files)
  assert.deepEqual(v.report.behavior,direct)
  assert.equal(v.report.retained,undefined)
  assert.equal(v.report.baseline.retained,undefined)
  assert.equal(v.evidence,undefined)
  assert.deepEqual(v.checks,['Syntax','Direct example'])
  assert.deepEqual(v.activity,['Syntax · Rendered'])
  assert.deepEqual(saved.messages[5].activity,v.activity)
  assert.deepEqual(saved.messages[5].issues,['other'])
  assert.deepEqual(editingHistory(saved),[])
  const reopened=scopeEdits(JSON.parse(JSON.stringify(saved)))
  reopened.selected='1'
  reopened.messages.push({role:'user',inputVersion:'1',content:'Use the original'},
    {role:'assistant',state:'done',content:'A new discussion'})
  assert.deepEqual(editingHistory(reopened).map(m=>m.content),['Use the original','A new discussion'])
  const prefix={...saved,messages:[saved.messages[0],{role:'user',content:'New branch request'}],
    editBoundary:1,selected:undefined,versions:[]}
  assert.deepEqual(editingHistory(prefix).map(m=>m.content),['New branch request'])
})

test('legacy cutoff and branch migration drop inherited automatic probes, while preserving fresh events',()=>{
  const c=reviewed()
  const fork=scopeEdits({...c,id:'fork',origin:c.id})
  assert.equal(fork.versions[2].report.retained,undefined)
  assert.deepEqual(fork.versions[2].report.behavior,direct)
  assert.deepEqual(editingHistory(fork).map(m=>m.content),editingHistory(c).map(m=>m.content))
  assert.deepEqual(c.versions[2].report.retained,[prior])
  c.versions[2].rejected=[{project:c.id,rejectedAt:98},{project:c.id,rejectedAt:201}]
  const old=scopeEdits({...c,cutoff:200})
  assert.deepEqual(old.versions[2].rejected,[{project:c.id,rejectedAt:201}])
  assert.equal(old.editBoundary,c.messages.length)
  assert.deepEqual(editingHistory(old),[])
  assert.deepEqual(editingHistory(scopeEdits({...old,id:'fork',origin:c.id})),[])
})

test('a lasting language preference survives without copying old edit text into a prompt',async t=>{
  const c=history()
  c.messages[4].content='Always respond in Hebrew. Make this forbidden-theme teal.'
  c.messages[4].attachments=[{name:'old.txt',text:'old secret note'}]
  c.versions.forEach(v=>{v.checks=[];v.created=1})
  const saved=forgetEdits(c)
  saved.messages.push({role:'user',mode:'chat',inputVersion:'3',content:'Explain this page.'})
  const prompts=[]
  globalThis.request=async(op,m)=>{
    assert.equal(op,'infer')
    assert.equal(m.purpose,'chat')
    prompts.push(m.messages)
    return {type:'done',text:'תשובה',inputTokens:0,outputTokens:0}
  }
  t.after(()=>{delete globalThis.request})
  await execute(saved,'en',{phase:()=>{},delta:()=>{},signal:new AbortController().signal})
  assert.equal(prompts.length,1)
  assert.match(prompts[0][0].content,/Answer in Hebrew only/)
  assert.doesNotMatch(JSON.stringify(prompts),/forbidden-theme|old secret note|Always respond|request 1/)
  assert.match(JSON.stringify(prompts),/Explain this page/)
})

test('a saved foreign revision may rerun its direct example but cannot rerun a retained one',async t=>{
  const c=reviewed()
  const probes=[]
  c.id='fork'
  c.messages.push({role:'user',inputVersion:'3',content:'Run checks'})
  globalThis.request=async(op,m)=>{
    if(op==='infer'&&m.purpose==='project_plan')return {type:'done',
      text:JSON.stringify({action:'check',plan:'',search:''}),inputTokens:0,outputTokens:0}
    if(op==='studio'&&m.op==='verify')return {matches:true}
    if(op==='studio'&&m.op==='check')return {ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
    if(op==='studio'&&m.op==='probe'){
      probes.push(m.exportName)
      return direct.after
    }
    assert.fail('Unexpected operation')
  }
  t.after(()=>{delete globalThis.request})
  const {report}=await execute(c,'en',{phase:()=>{},signal:new AbortController().signal})
  assert.deepEqual(probes,['newRule'])
  assert.equal(report.retained,undefined)
  assert.deepEqual(c.versions[2].report.retained,[prior])
})
