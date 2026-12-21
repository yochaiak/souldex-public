import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'

const {output}=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,
  rollupOptions:{input:fileURLToPath(new URL('../src/chat/soulKnowledge.ts',import.meta.url)),
    preserveEntrySignatures:'strict',output:{format:'es'}}}})
const {soulKnowledge}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8')
const native=read('../src-tauri/src/soul.rs')
const core=read('../../../vendor/soul-runtime/src/lib.rs')
const layer=native.match(/"version":"([^"]+\/context\/\d+)"/)[1]
const scopeProtocol=native.match(/"version":"([^"]+\/edit-scope\/\d+)"/)[1]
const c={policy:'auto',model:'private-model',id:'my-chat',messages:[],versions:[]}
const version={id:'choice',owner:c.id,model:c.model,created:4,layer:'repository/1',project:true,
  route:{choice:{layer,method:'auto',contacts:6,nonlinear:1,observations:3,reason:'corroborated'}}}
const prior={version:scopeProtocol,active:true,state:{scope:'style',observations:1,contacts:2}}
const site={id:'site',owner:c.id,model:c.model,created:4,layer:'web-edit/1',
  decision:{scope:'style',mode:'auto',prior}}

test('the runtime description follows the portable replay bound and wire protocol',()=>{
  const text=soulKnowledge(c)
  const steps=Number(core.match(/pub const STEPS: usize = (\d+)/)[1])
  assert.ok(text.includes('Up to '+steps+' ordered observations'))
  assert.ok(text.includes(layer))
  assert.match(core,/3 \* s > 4 \* q/)
  assert.match(core,/7 \* s <= 12 \* q/)
  assert.match(core,/2 \* q - x/)
  assert.match(core,/\(s - q\).min\(q\)/)
  assert.match(text,/3s\/4 through 4\/3.*2−3s\/4 through 12\/7.*min\(s−1,1\)/)
  assert.match(text,/No distinct nonlinear advantage/)
  assert.ok(text.length<1800)
})

test('current receipts are scoped, bounded and never quote the conversation',()=>{
  const event={v:2,id:'a'.repeat(32),at:3,kind:'syntax',tactic:'edit',status:'passed'}
  const message={role:'assistant',model:c.model,content:'secret user text',repairs:[event]}
  const chat={...c,messages:[message,message],versions:[version],selected:'choice'}
  const text=soulKnowledge(chat)
  assert.match(text,/1 retained repair/)
  assert.match(text,/recorded 6 contacts for file selection/)
  assert.doesNotMatch(text,/secret|my-chat|private-model/)
  for(const changes of [{cutoff:4},{model:'different'},{policy:'off'}]){
    const other=soulKnowledge({...chat,...changes})
    assert.doesNotMatch(other,/1 retained repair|recorded 6 contacts/)
  }
  for(const changes of [{owner:'other'},{route:{choice:{layer,contacts:'secret'}}},
    {route:{choice:{layer,contacts:777}}},{route:{choice:{layer:'old',contacts:6}}}]){
    const other=soulKnowledge({...chat,versions:[{...version,...changes}]})
    assert.doesNotMatch(other,/recorded|secret/)
  }
  assert.match(soulKnowledge({...chat,cutoff:4}),/forget cutoff/)
  assert.match(soulKnowledge({...chat,policy:'off'}),/no reuse/)
  assert.match(soulKnowledge({...chat,versions:[site],selected:site.id}),/recorded 2 contacts for edit scope/)
})

test('withdrawn, stale or internally inconsistent receipts give no contact counts',()=>{
  const text=v=>soulKnowledge({...c,versions:[v],selected:v.id})
  for(const item of [{version:'obsolete'},{active:'secret'},{state:undefined},
    ...[{scope:'logic'},{contacts:3},{contacts:34,observations:17},{contacts:6,observations:2},
      {contacts:-2,observations:-1}].map(s=>({state:{...prior.state,...s}}))]){
    const d={...site.decision,prior:{...prior,...item}}
    assert.doesNotMatch(text({...site,decision:d}),/recorded|secret/)
  }
  for(const item of [{layer:'obsolete'},{nonlinear:7},{method:'off'},{contacts:257},{contacts:7},
    {observations:17},{observations:0},{representedContacts:3},{representedContacts:4},
    {reason:'unavailable'},{reason:'unregistered'}]){
    assert.doesNotMatch(text({...version,route:{choice:{...version.route.choice,...item}}}),/recorded/)
  }
  assert.doesNotMatch(text({...site,learned:[{version:'retired'}]}),/recorded/)
  for(const item of [site,version]){
    assert.doesNotMatch(text({...item,created:Date.now()+100000}),/recorded/)
    assert.doesNotMatch(soulKnowledge({...c,versions:[item,item],selected:item.id}),/recorded/)
  }
})

test('offline Hebrew describes the mathematics and only the selected receipt',()=>{
  const chat={...c,versions:[version,site],selected:site.id}
  const hebrew=soulKnowledge(chat,'he')
  assert.match(hebrew,/שני ספינים/)
  assert.match(hebrew,/3s\/4.*2−3s\/4.*min\(s−1,1\)/)
  assert.match(hebrew,/טרם הוכח יתרון/)
  assert.match(hebrew,/תועדו 2 מגעים לצורך קביעת היקף העריכה/)
  assert.doesNotMatch(hebrew,/תועדו 6|This chat|private-model/)
  assert.match(soulKnowledge({...chat,selected:version.id},'he'),/תועדו 6 מגעים לצורך בחירת קבצים/)
  assert.match(soulKnowledge({...chat,cutoff:5},'he'),/לאיפוס הזיכרון/)
  assert.doesNotMatch(soulKnowledge({...chat,policy:'off'},'he'),/תועדו/)
  assert.equal(soulKnowledge(chat),soulKnowledge(chat,'en'))
})

test('scheduling counts describe only the prior bound pass in both languages',()=>{
  const q={id:'question',role:'user',content:'private'}
  const objective={owner:c.id,request:q.id,steps:['research'],completed:[],failed:['research'],
    strategy:'replan',phase:'partial',observations:3,contacts:6,nonlinear:1}
  const answer={role:'assistant',state:'done',model:c.model,objective}
  const now={...q,id:'current'}
  const chat={...c,messages:[q,answer,now]}
  assert.match(soulKnowledge(chat),/last scheduling pass used the replan strategy.*3 observations and 6 contacts, including 1 nonlinear/)
  assert.match(soulKnowledge(chat,'he'),/תכנון מחדש.*3 תצפיות ו־6 מגעים, מהם 1 לא־ליניאריים/)
  const hidden=changes=>assert.doesNotMatch(soulKnowledge({...chat,...changes}),/scheduling pass|private/)
  for(const changes of [{policy:'off'},{policy:'recent'},{id:'other'},{model:'other'},
    {selected:'other'},{writingId:'other'},{cutoff:1},{cutoff:1,editBoundary:2}])hidden(changes)
  for(const changes of [{state:'stopped'},{state:'error'},{undo:true},{version:'other'},
    ...[{owner:'other'},{request:'unknown'},{phase:'executing'},{draft:'other'},{version:'other'},
      {steps:['private']},{strategy:'private'},{observations:0},{observations:265},{contacts:7},
      {contacts:0},{contacts:20},{contacts:250},{nonlinear:-1},{nonlinear:3}].map(s=>({objective:{...objective,...s}}))]){
    hidden({messages:[q,{...answer,...changes},now]})
  }
  hidden({messages:[q,answer,now,{...answer,objective:undefined}]})
})
