import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

const bundled=await rolldown({input:'soul-policy-test',platform:'node',plugins:[{
  name:'transport',
  resolveId(name){if(name==='soul-policy-test'||name==='@tauri-apps/api/core')return '\0'+name},
  load(id){
    if(id==='\0soul-policy-test')return ['soulPolicy','dataPolicy','soulDocument','documentContext','strategy','experience','executionSoul','tools','researchRetrieval'].map(name=>
      'export '+(name==='experience'?'{decide}':'*')+' from '+
        JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))).join('\n')
    if(id==='\0@tauri-apps/api/core')return 'export class Channel{};export const invoke=(cmd,q)=>globalThis.soulDecision(cmd,q)'
  }
}]})
const bundle=await bundled.generate({format:'es'})
await bundled.close()
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.output[0].code+'\n//# sourceURL=soul-policy.mjs').toString('base64'))
const {adaptTools,toolHistory,toolOutcome,selectFiles,chooseRepair,replayChannels}=api

// Independent bounded dyadic reference for the context transport. No project
// code, receipt filtering, selection or scheduling is stubbed here.
function reference(channels){
  let nonlinear=0
  function contact(driver,spin){
    const d=driver-spin,s=Math.abs(d)
    if(s>4/3)nonlinear++
    const t=Math.sign(d)*(s<=4/3?.75*s:s<=12/7?2-.75*s:Math.min(s-1,1))
    return [driver-t,spin+t]
  }
  const states=channels.map(channel=>{
    let a=0,b=0
    for(const p of channel){
      const [carrier,first]=contact(p/8,a)
      a=first
      b=contact(carrier,b)[1]
    }
    return {vote:a*b>0?b/2:0}
  })
  return {states,contacts:2*channels.flat().length,nonlinear,version:api.layer,ok:true}
}

function transport(t,web){
  const calls=[]
  globalThis.soulDecision=(cmd,q)=>{
    calls.push([cmd,q])
    if(cmd==='studio'&&q.message.op==='verify')return {matches:true}
    if(cmd==='studio'&&web&&q.message.op.startsWith('web_'))return web(q.message)
    if(cmd==='soul_state')return {ok:true,version:'weak.local.contact/1/edit-scope/1',active:true,
      state:{scope:'logic',signal:'7/8',observations:2,contacts:4}}
    assert.equal(cmd,'context_state')
    return reference(q.observation.channels)
  }
  t.after(()=>delete globalThis.soulDecision)
  return calls
}

const user=i=>({id:'q'+i,role:'user',content:'private prompt '+i})
function chat(events){
  const c={id:'local-chat',policy:'auto',model:'current',versions:[],messages:[]}
  for(const [i,[tool,status]] of events.entries()){
    c.messages.push(user(i))
    const e={...toolOutcome(c,tool,status),at:i+1}
    c.messages.push({role:'assistant',id:'answer'+i,state:'done',model:c.model,
      content:'private response',soulOutcomes:[e]})
  }
  c.messages.push(user(events.length))
  return c
}
const wins=tool=>[[tool,'verified'],[tool,'verified']]

test('scheduled independent work retains the planner set and retracts a failed preference',async t=>{
  const calls=transport(t)
  const c=chat(wins('research'))
  const ids=['photo','research','math']
  const picked=await adaptTools(c,ids)
  assert.deepEqual(picked.order,['research','photo','math'])
  assert.equal(picked.sourceOrder[0],'web')
  assert.equal(picked.contacts,4)
  assert.deepEqual(calls[0][1],{observation:{channels:[[8,8]]}})
  const failed=toolOutcome(c,'research','failed')
  const replan=await adaptTools(c,ids,[failed])
  assert.equal(replan.effort,'deep')
  assert.equal(replan.parallelism,1)
  assert.ok(replan.nonlinear>0)
  assert.deepEqual(replan.order,ids)
  const restored=await adaptTools(c,ids,[failed,toolOutcome(c,'research','verified')])
  assert.deepEqual(restored.order,picked.order)
  assert.equal(restored.observations,3)
  assert.doesNotMatch(JSON.stringify(calls),/private|local-chat|current|research/)
})

test('a slow opposing preparation delays context contraction after a recent recovery',async t=>{
  const calls=transport(t)
  const recent=Array(6).fill(['writing','verified'])
  const clean=await adaptTools(chat(recent),['writing'])
  assert.equal(clean.strategy,'direct')
  assert.equal(clean.effort,'compact')
  const history=[...Array(8).fill(['writing','failed']),...recent]
  const changed=await adaptTools(chat(history),['writing'])
  assert.equal(changed.strategy,'verify')
  assert.ok(changed.contextBytes>clean.contextBytes)
  assert.deepEqual(calls.at(-1)[1].observation.channels,[[-8,-8,8,8,8,8,8,8],[-8,-8]])
  const reset=await adaptTools({...chat(history),cutoff:8},['writing'])
  assert.deepEqual(reset,clean)
})

test('a single reversal and recovery reaches a different scheduling branch from the linear law',async t=>{
  const calls=transport(t)
  const c=chat([['research','verified'],['research','failed'],['research','verified']])
  const choice=await adaptTools(c,['research'])
  assert.deepEqual(calls[0][1].observation.channels,[[8,-8,8]])
  assert.equal(choice.nonlinear,1)
  assert.equal(choice.strategy,'standard')
  // Unit drives (+1,-1,+1). The middle slip is 7/4. Its actual transfer
  // is -3/4; linear extrapolation gives -21/16. Use the same sign gate,
  // histories and downstream policy, replacing only the transfer law.
  const control=await adaptTools(c,['research'],[],async channels=>{
    const states=channels.map(pulses=>{
      let a=0,b=0
      for(const pulse of pulses){
        const d=pulse/8
        b=b/4+(3*d+9*a)/16
        a=(a+3*d)/4
      }
      assert.deepEqual([a,b],[39/64,-15/256])
      return {vote:a*b>0?b/2:0}
    })
    return {states,contacts:6,nonlinear:0}
  })
  assert.equal(control.strategy,'verify')
  assert.equal(choice.observations,control.observations)
  assert.equal(choice.contacts,control.contacts)
  assert.deepEqual(choice.order,control.order)
})

test('retrieval transfers between turns, abstract failures affect only effort, no operation is inferred',async t=>{
  transport(t)
  const context=await adaptTools(chat(wins('recall')),['chat'])
  assert.equal(context.sourceOrder[0],'memory')
  assert.deepEqual(context.order,['chat'])
  const transfer=await adaptTools(chat([['writing','truncated']]),['draw'])
  assert.equal(transfer.strategy,'replan')
  assert.equal(transfer.contextBytes,10000)
  assert.deepEqual(transfer.order,['draw'])
  const unrelated=await adaptTools(chat([['writing','truncated']]),['math'])
  assert.equal(unrelated.reason,'cold')
})

test('acquisition learns an order while the next research question retains independent evidence coverage',async t=>{
  const topic='Lunar ice survey'
  const pages=['surface','shadow','thermal','radar','spectral'].map((name,i)=>({
    url:`https://${name}.study.org/report`,title:`${topic} ${name}`,
    text:`${topic} reports ${name} conditions and an observation count of ${i+11}. This ${name} investigation covers a separate site.`,
    retrievedAt:100,links:[]
  }))
  const calls=transport(t,({op,value})=>op==='web_search'?pages.map(({url,title})=>({url,title})):pages.find(p=>p.url===value))
  const c=chat(wins('research'))
  c.messages.at(-1).content=topic
  const policy=await adaptTools(c,['research'])
  assert.equal(policy.sourceLimit,5)
  assert.equal(policy.contextBytes,14200)
  assert.deepEqual(policy.order,['research'])
  assert.deepEqual(calls[0][1].observation.channels,[[8,8]])
  const plan={kind:'search',query:topic}
  const hooks={deep:true,signal:new AbortController().signal,phase(){},ui:en=>en}
  const delivered=await api.retrieve(plan,topic,{...hooks,limit:policy.sourceLimit})
  const contracted=await api.retrieve(plan,topic,{...hooks,limit:4})
  assert.equal(delivered.length,5)
  assert.equal(contracted.length,4)
  assert.equal(new Set(delivered.map(p=>p.url)).size,5)
  assert.ok(delivered.some(p=>!contracted.some(other=>other.url===p.url)))
  const cold=await adaptTools(chat([]),['research'])
  const interrupted=await adaptTools(chat([['research','truncated']]),['research'])
  assert.equal(interrupted.strategy,'replan')
  assert.equal(interrupted.sourceLimit,cold.sourceLimit)
  assert.equal(interrupted.contextBytes,cold.contextBytes)
  const photo=await adaptTools(chat(wins('photo')),['photo'])
  assert.equal(photo.sourceLimit,cold.sourceLimit)
})

test('local image edits do not confer confidence or transfer failures to other media tools',async t=>{
  const calls=transport(t)
  const c=chat(wins('imageEdit'))
  const plan=await adaptTools(c,['draw','imageEdit'])
  assert.deepEqual(plan.order,['imageEdit','draw'])
  assert.equal(plan.contacts,4)
  for(const tool of ['draw','photo','chat','writing','read']){
    assert.equal((await adaptTools(c,[tool])).reason,'cold')
    assert.equal((await adaptTools(chat([[tool,'failed']]),['imageEdit'])).reason,'cold')
  }
  const failed=toolOutcome(c,'imageEdit','failed')
  const guarded=await adaptTools(c,['imageEdit'],[failed])
  assert.equal(guarded.effort,'deep')
  assert.equal(guarded.nonlinear,1)
  assert.doesNotMatch(JSON.stringify(calls),/imageEdit|private|draw/)
})

test('twelve tool histories and the shared slow readout fit in one bounded native packet',async t=>{
  const calls=transport(t)
  const ids=['research','photo','draw','imageEdit','math','project','build','writing','inspect','chat','read','recall']
  const c=chat(Array(22).fill(['read','verified']))
  for(let i=0;i<22;i++){
    const answer=c.messages[2*i+1]
    const sample=answer.soulOutcomes[0]
    answer.soulOutcomes=ids.map((tool,j)=>{
      const bit=i>=16&&i<20&&(j&(1<<(i-16)))
      // No project snapshot was produced. Only failed or truncated
      // project/build attempts can be credited to this history.
      const status=tool==='project'||tool==='build'?(bit?'truncated':'failed'):(bit?'failed':'verified')
      return {...sample,tool,status}
    })
  }
  const plan=await adaptTools(c,ids)
  assert.equal(calls.length,1)
  const {channels}=calls[0][1].observation
  assert.equal(channels.length,14)
  assert.equal(channels.flat().length,120)
  assert.deepEqual(channels.at(-1),[-8,-8,-8])
  assert.ok(channels.slice(0,-1).every(row=>row.length===9))
  assert.equal(plan.observations,12*18)
  assert.equal(plan.contacts,240)
  assert.deepEqual(new Set(plan.order),new Set(ids))
})

function dataChat(...peaks){
  const c=chat(peaks.map(()=>['data','verified']))
  c.datasets=['north','south'].map(id=>({id,version:id+'-revision',name:id+'.xlsx',bytes:73400320,files:1}))
  for(const [i,m] of c.messages.entries()){
    if(m.role==='user'){
      m.datasets=structuredClone(c.datasets)
      continue
    }
    m.objective={owner:c.id,request:c.messages[i-1].id,strategy:'standard',
      steps:['data'],completed:['data'],failed:[],phase:'complete'}
    m.data={version:c.datasets.map(g=>g.version).join(':'),plan:{kind:'query'},total:'1000000',matched:'726001',
      verification:{operations:1,identities:0,sourceTables:1},executionBudget:{threads:2,batch:32768,constrained:false,rssWatchdogBytes:3*1024**3},
      approximate:false,cached:false,complete:true,limited:true,elapsedMs:40,peakBytes:peaks[(i-1)/2]*1024*1024}
  }
  return c
}

const ordinary={threads:2,batch:32768,passages:8}
const wide={threads:4,batch:65536,passages:10}
const load=(c,version='north-revision:south-revision',kind='query')=>api.dataPolicy(c,version,kind)
test('only consecutive complete, non-cached worker receipts can widen data processing',async t=>{
  const calls=transport(t)
  assert.deepEqual(await load(dataChat(256)),ordinary)
  assert.deepEqual(await load(dataChat(128,256)),wide)
  assert.deepEqual(await load(dataChat(128,256,1024)),{threads:1,batch:8192,passages:8})
  assert.deepEqual(await load(dataChat(128,256,512)),ordinary)
  assert.deepEqual(await load(dataChat(1024,256,256)),ordinary)
  assert.deepEqual(await load(dataChat(1024,256,256,256)),wide)
  const c=dataChat(64,128)
  assert.deepEqual(await load(c,undefined,'search'),ordinary)
  for(const m of c.messages)if(m.data)m.data.plan.kind='search'
  assert.deepEqual(await load(c,undefined,'search'),wide)
  const missing=structuredClone(c)
  missing.messages[3].data.plan.comparison='frequency'
  assert.deepEqual(await load(missing,undefined,'search'),ordinary)
  assert.deepEqual(await load(c,'other','search'),ordinary)
  assert.deepEqual(calls.map(([,q])=>q.observation.channels),[[[8,8]],[[-8,8,8]],[[-8,8,8,8]],[[8,8]]])
  assert.doesNotMatch(JSON.stringify(calls),/private|north|revision|xlsx|local-chat|128|query/)
  const policy=await adaptTools(c,['data'])
  assert.equal(policy.effort,'normal')
  for(const tool of ['read','chat','math'])assert.equal((await adaptTools(c,[tool])).reason,'cold')
  globalThis.soulDecision=()=>{throw Error('unavailable')}
  assert.deepEqual(await load(c,undefined,'search'),ordinary)
})

test('verified queries can reuse a saved schema independently of resource votes',async t=>{
  const calls=transport(t)
  const small={threads:1,batch:8192,constrained:true}
  const save=c=>api.rememberSchema(c,{version:c.messages[1].data.version,total:1,skipped:0,partial:false,
    tables:[{id:'t0',kind:'table',name:'values',columns:[{name:'n',type:'INTEGER'}],columnCount:1,warnings:[]}]})
  for(const limited of [1,3])for(const budget of [undefined,small,{threads:2,batch:32768,constrained:false}]){
    const c=dataChat(64,128)
    c.messages[limited].data.executionBudget=budget
    assert.deepEqual(await api.dataRecommendation(c,c.messages[1].data.version,'query'),{budget:ordinary,reuseSchema:false})
    save(c)
    assert.deepEqual(await api.dataRecommendation(c,c.messages[1].data.version,'query'),{budget:ordinary,reuseSchema:true})
  }
  const protective={threads:1,batch:8192,passages:8}
  for(const [peaks,expected] of [[[96,97],ordinary],[[97,96],ordinary],[[96,256],protective],[[256,96],ordinary]]){
    const c=dataChat(...peaks)
    for(const m of c.messages)if(m.data)m.data.executionBudget={...small,rssWatchdogBytes:384*1024**2}
    save(c)
    assert.deepEqual(await api.dataRecommendation(c,c.messages[1].data.version,'query'),{budget:expected,reuseSchema:true})
  }
  for(const incomplete of [{indexedFiles:16},{fallback:true}]){
    const c=dataChat(64,128)
    Object.assign(c.messages[3].data,incomplete)
    save(c)
    assert.deepEqual(await api.dataRecommendation(c,c.messages[1].data.version,'query'),{budget:ordinary,reuseSchema:false})
  }
  assert.deepEqual(calls,[])
  const recovered=dataChat(64,128,128)
  recovered.messages[1].data.executionBudget=small
  assert.deepEqual(await load(recovered),wide)
  const high=dataChat(128,1024)
  high.messages[3].data.executionBudget=small
  assert.deepEqual(await load(high),{threads:1,batch:8192,passages:8})
})

test('worker memory feedback uses the actual admitted RSS watchdog on smaller machines',async t=>{
  const calls=transport(t),MiB=1024**2,protective={threads:1,batch:8192,passages:8}
  const measured=(peaks,watchdog)=>{
    const c=dataChat(...peaks)
    for(const m of c.messages)if(m.data)m.data.executionBudget.rssWatchdogBytes=watchdog
    return c
  }
  const weak=384*MiB
  assert.deepEqual(await load(measured([96,96],weak)),wide)
  assert.deepEqual(await load(measured([95,97],weak)),ordinary)
  assert.deepEqual(await load(measured([96,255],weak)),ordinary)
  assert.deepEqual(await load(measured([96,256],weak)),protective)
  assert.deepEqual(await load(measured([96,256],3*1024**3)),wide)
  assert.deepEqual(await load(measured([96,768],1152*MiB)),protective)
  for(const invalid of [0,-1,384*MiB-1,3*1024**3+1,384*MiB+.5,NaN,Infinity,'402653184',null]){
    const c=measured([64,64],weak)
    c.messages[3].data.executionBudget.rssWatchdogBytes=invalid
    assert.deepEqual(await load(c),ordinary)
    const high=measured([64,1024],weak)
    high.messages[3].data.executionBudget.rssWatchdogBytes=invalid
    assert.deepEqual(await load(high),protective)
  }
  assert.deepEqual(calls.map(([,q])=>q.observation.channels),[[[8,8]],[[8,8]]])
})

test('data memory rejects superseded grants, malformed receipts and non-executed requests',async t=>{
  const calls=transport(t)
  for(const change of [
    c=>c.policy='off',c=>c.policy='recent',c=>c.model='different',c=>c.id='other',
    c=>c.selected='project',c=>c.writingId='draft',c=>c.cutoff=5,c=>c.editBoundary=2,
    c=>c.datasets.reverse(),c=>c.datasets=[],c=>c.messages.at(-1).datasets.reverse(),
    c=>c.messages.at(-1).datasets[1].version='new',c=>c.messages[2].datasets[0].id='replaced',
    c=>c.messages[2].id=c.messages[0].id,c=>c.messages[3].id=c.messages[1].id,
    c=>c.messages[3].soulOutcomes[0].status='failed',c=>c.messages[3].soulOutcomes[0].at=Date.now()+10000,
    c=>delete c.messages[3].objective,c=>c.messages[3].objective.owner='fork',c=>c.messages[3].objective.completed=[],
    c=>c.messages[3].objective.phase='partial',c=>c.messages[3].state='stopped',c=>c.messages[3].state='error',
    c=>delete c.messages[3].data.verification,c=>c.messages[1].data.verification.operations=0,
    c=>c.messages[3].data.verification.identities=-1,c=>c.messages[3].data.matched='1000001',
    c=>delete c.messages[3].data,c=>c.messages[3].data.plan.kind='overview',c=>c.messages[3].data.plan.kind='search',
    ...[{cached:true},{decision:{files:2}},{complete:false},{approximate:true},{fallback:true},{total:900},{elapsedMs:-1},
      {version:'stale'},{peakBytes:0},{peakBytes:1.5},{peakBytes:Infinity}].map(fields=>c=>Object.assign(c.messages[3].data,fields))
  ]){
    const c=dataChat(64,128)
    change(c)
    assert.deepEqual(await load(c),ordinary,String(change))
  }
  assert.deepEqual(calls,[])
  const c=dataChat(64,128)
  c.messages[3].data.cached=true
  assert.equal(toolHistory(c).length,1)
  assert.equal(toolHistory(c,[toolOutcome(c,'data','verified')]).length,1)
  assert.deepEqual(await load(dataChat(64,128,1024,64,128,64,128)),wide)
  assert.ok(calls.every(([,q])=>q.observation.channels[0].length<=6))
})

test('only complete, versioned schemas survive on their original grant list and branch',()=>{
  const c=dataChat(64,128),version=c.messages[1].data.version
  const table={id:'t0',kind:'table',name:'values',columns:[{name:'n',type:'INTEGER'}],columnCount:1,warnings:[]}
  const full={version,tables:[table],total:1,skipped:0,partial:false}
  const saved=()=>api.previousSchema(c,version)
  for(const change of [{partial:undefined},{partial:true},{skipped:1},{bundle:{complete:true}},
    {total:2},{tables:[{...table,columnCount:2}]}]){
    api.rememberSchema(c,{...full,peakBytes:256,rows:[['sensitive']]})
    assert.deepEqual(saved(),full)
    api.rememberSchema(c,{...full,...change})
    assert.equal(saved(),undefined)
  }
  api.rememberSchema(c,full)
  assert.equal(api.previousSchema(c,'stale'),undefined)
  for(const change of [{model:'other'},{id:'other'},{policy:'off'},{cutoff:1},{editBoundary:1},
    {datasets:structuredClone(c.datasets)}])
    assert.equal(api.previousSchema({...c,...change},version),undefined)
  for(const change of [{live:true},{skipped:1},{id:'another-grant'},{version:'stale'}]){
    const original=c.datasets[0]
    c.datasets[0]={...original,...change}
    assert.equal(saved(),undefined)
    c.datasets[0]=original
  }
  c.datasets.reverse()
  assert.equal(saved(),undefined)
})

test('the bounded data replay can change a resource decision at fixed information',async t=>{
  const calls=transport(t)
  const c=dataChat(64,1024,64,1024,64,64)
  assert.deepEqual(await load(c),wide)
  const pulses=calls[0][1].observation.channels[0]
  assert.deepEqual(pulses,[8,-8,8,-8,8,8])
  const nonlinear=reference([pulses])
  assert.equal(nonlinear.states[0].vote,10599/32768)
  let a=0,b=0
  for(const pulse of pulses){
    const d=pulse/8
    b=b/4+(3*d+9*a)/16
    a=(a+3*d)/4
  }
  const vote=a*b>0?b/2:0
  assert.equal(vote,4071/16384)
  globalThis.soulDecision=()=>({...nonlinear,states:[{vote}],nonlinear:0})
  assert.deepEqual(await load(c),ordinary)
})

test('upstream failures change downstream effort without giving another tool credit',async t=>{
  transport(t)
  const c=chat(wins('writing'))
  const passed=toolOutcome(c,'photo','verified')
  const failed=toolOutcome(c,'photo','failed')
  const normal=await adaptTools(c,['writing'])
  assert.equal(normal.effort,'compact')
  assert.deepEqual(await adaptTools(c,['writing'],[passed]),normal)
  const guarded=await adaptTools(c,['writing'],[failed])
  assert.equal(guarded.effort,'deep')
  assert.equal(guarded.observations,3)
  assert.deepEqual(guarded.order,['writing'])
  assert.deepEqual(await adaptTools(c,['writing'],[failed,passed]),normal)
  assert.deepEqual(await adaptTools(chat([...wins('writing'),['photo','failed']]),['writing']),normal)
})

function measuredChat(...clips){
  const c=chat([])
  for(const truncated of clips){
    c.messages.push({role:'assistant',content:'a reply',model:c.model,state:'done',calls:[
      {purpose:'chat',inputTokens:524,outputTokens:truncated?2048:100,status:'done',truncated}]},user(c.messages.length))
  }
  return c
}

test('ordinary measured turns adapt only chat capacity and never establish successful tool use',async t=>{
  const calls=transport(t)
  const c=measuredChat(false,false)
  const light=await adaptTools(c,['chat'])
  assert.equal(light.effort,'compact')
  assert.equal(light.chatBudget,'compact')
  assert.equal((await adaptTools(c,['writing'])).reason,'cold')
  assert.equal((await adaptTools({...c,editBoundary:4,cutoff:123},['chat'])).reason,'cold')
  assert.equal((await adaptTools({...c,origin:'other'},['chat'])).reason,'cold')
  const clipped=await adaptTools(measuredChat(false,false,true),['chat'])
  assert.equal(clipped.strategy,'replan')
  assert.equal(clipped.contextBytes,10000)
  assert.equal(clipped.chatBudget,undefined)
  assert.equal(toolHistory(c).length,0)
  assert.deepEqual(calls.map(([,q])=>q.observation.channels),[[[8,8]],[[8,8,-8]]])
})

test('a chat budget follows demand through clipping, reversal, recovery and rewind',async t=>{
  const calls=transport(t)
  const budget=async(...clips)=>(await adaptTools(measuredChat(...clips),['chat'])).chatBudget
  assert.equal(await budget(false),undefined)
  assert.equal(await budget(true),'recover')
  assert.equal(await budget(false,false,true,true),'recover')
  assert.equal(await budget(true,false,false),undefined)
  assert.equal(await budget(true,false,false,false),'compact')
  const c=measuredChat(true,false,true)
  const recovery=await adaptTools(c,['chat'])
  assert.equal(recovery.chatBudget,'recover')
  assert.equal(recovery.nonlinear,1)
  assert.deepEqual(calls.at(-1)[1].observation.channels,[[-8,8,-8]])
  // Sign reflection of (+1,-1,+1) above. The linear control gives
  // (-39/64,15/256), a zero vote and the default generation ceiling.
  const neutral=await adaptTools(c,['chat'],[],async channels=>{
    assert.deepEqual(channels,[[-8,8,-8]])
    return {states:[{vote:0}],contacts:6,nonlinear:0}
  })
  assert.equal(neutral.chatBudget,undefined)
  assert.equal(neutral.strategy,recovery.strategy)
  c.messages.splice(-3,2)
  assert.equal((await adaptTools(c,['chat'])).chatBudget,undefined)
})

test('generation never contracts on tool success alone, malformed demand or unrelated work',async t=>{
  transport(t)
  assert.equal((await adaptTools(chat(wins('chat')),['chat'])).chatBudget,undefined)
  for(const edit of [
    c=>c.policy='off', c=>c.policy='recent', c=>c.model='changed', c=>c.editBoundary=2,
    c=>c.messages[0].id=c.messages[2].id, c=>c.messages[2].id=c.messages.at(-1).id,
    c=>c.messages[3].calls.push(c.messages[3].calls[0]), c=>c.messages[3].state='stopped',
    c=>c.messages[3].calls[0].delivered=false, c=>c.messages[3].calls[0].outputTokens=0,
    c=>c.messages[3].calls[0].inputTokens=925, c=>c.messages[3].calls[0].truncated=undefined,
    c=>c.messages[3].imageEdit={}, c=>c.messages.at(-1).attachments=[{text:'new'}],
    c=>c.messages.at(-1).content='x'.repeat(769), c=>c.project=true, c=>c.writingId='draft'
  ]){
    const c=measuredChat(false,false)
    edit(c)
    assert.equal((await adaptTools(c,['chat'])).chatBudget,undefined,String(edit))
  }
  const c=measuredChat(false,false)
  for(const candidates of [['writing'],['inspect'],['read','chat'],['chat','research']])
    assert.equal((await adaptTools(c,candidates)).chatBudget,undefined)
  assert.equal((await adaptTools(c,['chat'],[toolOutcome(c,'photo','failed')])).chatBudget,undefined)
  const down=await adaptTools(c,['chat'],[],async()=>{throw Error('no native runtime')})
  assert.equal(down.reason,'unavailable')
  assert.equal(down.chatBudget,undefined)
})

function revisited(){
  const c=chat(wins('read'))
  const [first,a,second,b,next]=c.messages
  const text=readFileSync(new URL('./fixtures/archive-reading.md',import.meta.url),'utf8')
  first.attachments=[{name:'Runtime.docx',format:'docx',text:text.split('\n\n').join('\f')}]
  first.content='Explain the telescoping equation for discarded energy.'
  const select=messages=>api.documentTurns(messages,api.documentInputs(messages),14200)
  const sources=select([first]).sources
  const position=sources.findIndex(s=>s.text.includes('supplied ='))
  assert.ok(position>=0)
  Object.assign(a,api.referencedAnswer('The energy equation [S'+(position+1)+'].',sources))
  second.content='Explain source 1.'
  b.sources=select(c.messages.slice(0,3)).sources
  b.content='This equation balances all the energies [S1].'
  next.content='איך זה עובד?'
  return c
}

test('a revisited citation anchors an ambiguous follow-up within the same document budget',async t=>{
  const calls=transport(t),c=revisited()
  const policy=await adaptTools(c,['read','chat'])
  assert.equal(policy.contacts,4)
  assert.ok(policy.documentFocus)
  assert.doesNotMatch(JSON.stringify([policy,calls]),/discarded|Runtime.docx|supplied =/)
  const input=api.documentInputs(c.messages)
  const {sources}=api.documentTurns(c.messages,input,policy.contextBytes)
  const selected=sources.map(({section,start,text})=>({file:0,section,start,text}))
  const budget=Math.floor(Math.floor(policy.contextBytes*.78)*.8)
  const focus=()=>api.focusedSelection(selected,input,budget,c.messages,policy.documentFocus)
  const out=focus()
  assert.ok(!selected.some(p=>p.text.includes('supplied =')))
  assert.equal(out[0],selected[0])
  assert.match(out[1].text,/supplied =/)
  assert.ok(out.length<=10&&out.reduce((n,p)=>n+Buffer.byteLength(p.text),0)<=budget)
  const signal=new AbortController().signal
  const actual=await api.documentTurnsAsync(c.messages,input,policy.contextBytes,signal,policy.documentFocus)
  assert.deepEqual(actual.sources[1],c.messages.at(-2).sources[0])
  assert.ok(actual.turns.reduce((n,t)=>n+Buffer.byteLength(t.content),0)<=policy.contextBytes)
  const next=c.messages.map((m,i)=>i===4?{...m,content:'Explain paragraph 1.'}:m)
  const narrow=await api.documentTurnsAsync(next,input,policy.contextBytes,signal,policy.documentFocus)
  assert.ok(narrow.sources.length>0&&narrow.sources.every(s=>s.section===0))
  assert.equal(api.focusedSelection(out,input,budget,c.messages,policy.documentFocus),out)
  assert.equal(api.focusedSelection(selected,input,125,c.messages,policy.documentFocus),selected)
  input[0].file.text=input[0].file.text.replace('supplied =','adjusted =')
  assert.equal(focus(),selected)
  assert.equal((await adaptTools(c,['read','chat'])).documentFocus,undefined)
})

test('passive reads, new uploads, lost citations and old branches confer no document focus',async t=>{
  transport(t)
  assert.equal((await adaptTools(chat(wins('read')),['read'])).contextBytes,14200)
  const recovering=revisited()
  const prior={...user('older'),id:'older'}
  recovering.messages.unshift(prior,{id:'olderAnswer',role:'assistant',state:'done',model:recovering.model,
    content:'',soulOutcomes:[{v:1,owner:recovering.id,turn:prior.id,tool:'read',status:'failed',at:1}]})
  const held=await adaptTools(recovering,['read','chat'])
  assert.equal(held.nonlinear,1)
  assert.equal(held.documentFocus,undefined)
  for(const edit of [c=>c.messages[2].content='Tell me more.',c=>c.messages[2].content='Explain source 9.',
    c=>c.messages[1].content='Uncited.',c=>c.messages[3].content='Literal `[S1]`.',
    c=>c.messages[3].soulOutcomes[0].status='failed',c=>c.messages[4].attachments=c.messages[0].attachments,
    c=>c.origin='earlier',c=>c.policy='off',c=>c.editBoundary=2,c=>c.model='new']){
    const c=revisited()
    edit(c)
    assert.equal((await adaptTools(c,['read','chat'])).documentFocus,undefined)
  }
})

test('a chat call serving another tool cannot reduce the ordinary chat budget',async t=>{
  transport(t)
  const c={...chat([]),origin:'previous'}
  for(let i=0;i<2;i++){
    const request=c.messages.at(-1).id
    c.messages.push({role:'assistant',content:'reply',state:'done',model:c.model,
      objective:{owner:c.id,request,phase:'complete',strategy:'standard',steps:['chat'],completed:[],failed:[]},
      calls:[{purpose:'chat',inputTokens:560,outputTokens:61,status:'done',truncated:false}]},user(i+1))
  }
  assert.equal((await adaptTools(c,['chat'])).effort,'compact')
  const answer=c.messages.at(-2),objective=answer.objective
  for(const changes of [{owner:c.origin},{request:'old'},{phase:'partial'},{steps:['inspect']},
    {steps:['chat','research']},{steps:['chat','chat']},{steps:['read']}]){
    answer.objective={...objective,...changes}
    assert.equal((await adaptTools(c,['chat'])).reason,'cold')
  }
})

test('restoring a parent or failing a recheck retracts project credit',()=>{
  const c=chat([['project','verified']])
  const parent={id:'before',model:c.model,owner:c.id,created:1,project:true}
  const v={...parent,id:'after',parent:parent.id,created:2,report:{ok:true,tests:1}}
  c.versions=[parent,v]
  c.selected=v.id
  c.messages[0].inputVersion=parent.id
  c.messages[1].version=v.id
  assert.equal(toolHistory(c).length,1)
  assert.equal(toolHistory({...c,selected:parent.id}).length,0)
  v.report.ok=false
  assert.equal(toolHistory(c).length,0)
  v.report={ok:true,tests:0}
  assert.equal(toolHistory(c).length,0)
  v.report={ok:true,tests:0,workflow:{status:'passed',ok:true}}
  assert.equal(toolHistory(c).length,0)
  v.report={ok:true,tests:1,retained:[null]}
  assert.equal(toolHistory(c).length,0)
})

test('receipt boundaries discard invalid, stale, repeated, copied or interrupted events',async t=>{
  const calls=transport(t)
  const c=chat([['research','verified']])
  const [q,m,active]=c.messages,[event]=m.soulOutcomes
  const history=changes=>toolHistory({...c,messages:[q,{...m,...changes},active]})
  assert.deepEqual(history({soulOutcomes:[event,event]}),[event])
  for(const extra of [{owner:'other'},{turn:'old'},{v:0},{raw:'secret'},{tool:'shell'},
    {at:Date.now()+10000},{tool:'toString'},{status:'ok'}])
    assert.deepEqual(history({soulOutcomes:[{...event,...extra}]}),[])
  for(const extra of [{role:'user'},{state:'stopped'},{state:'error'},{model:'old'},{version:'other'}])
    assert.deepEqual(history(extra),[])
  const objective={owner:c.id,request:q.id,phase:'complete',strategy:'standard',
    steps:['research'],completed:['research'],failed:[]}
  assert.deepEqual(history({objective}),[event])
  for(const extra of [{owner:'other'},{request:'old'},{completed:[]},{failed:['research']},{phase:'executing'}])
    assert.deepEqual(history({objective:{...objective,...extra}}),[])
  assert.deepEqual(toolHistory({...c,editBoundary:2}),[])
  assert.deepEqual(toolHistory({...c,id:'copied'}),[])
  assert.equal(toolOutcome(c,'shell','verified'),undefined)
  assert.equal(toolOutcome({...c,policy:'off'},'math','failed'),undefined)
  const off=await adaptTools({...c,policy:'off',get messages(){throw Error('read while off')}},['research'])
  assert.equal(off.reason,'off')
  const down=await adaptTools(c,['research'],[],()=>{throw Error('absent')})
  assert.equal(down.reason,'unavailable')
  assert.deepEqual(calls,[])
})

test('newer evidence can displace a historical tactic average until a failed local check',async t=>{
  transport(t)
  const history=['regressed','regressed','regressed','regressed','passed','passed','passed'].map((status,i)=>({
    v:2,id:i.toString(16).padStart(32,'0'),kind:'syntax',tactic:'rewrite',status,at:i+1
  }))
  const input={mode:'auto',candidates:['edit','rewrite'],issue:'SyntaxError: bad token',history}
  const result=await chooseRepair(input,replayChannels)
  assert.equal(result.ordinary,'edit')
  assert.equal(result.tactic,'rewrite')
  assert.equal(result.reason,'adaptive')
  const stalled=api.repairOutcome(result,'stalled',input.issue)
  assert.equal((await chooseRepair({...input,run:[stalled]},replayChannels)).tactic,'edit')
})

test('verified file recovery can change the selected provider independently, never explicit paths',async t=>{
  transport(t)
  const goal='round ledger'
  const hash=i=>String(i).repeat(64)
  const files=[{path:'a.ts',hash:hash(4)},{path:'b.ts',hash:hash(3)}]
  const history=Array.from({length:7},(_,i)=>({
    id:'event'+i,project:'repo',goal,ok:i>=4,files:[{path:'b.ts',hash:hash(Math.max(0,i-3)),beforeHash:hash(Math.max(0,i-4))}]
  }))
  const input={project:'repo',goal,history,files,limit:1}
  assert.deepEqual((await selectFiles({...input,mode:'recent'})).selected,['a.ts'])
  const selected=await selectFiles({...input,mode:'auto'})
  assert.equal(selected.reason,'adaptive')
  assert.deepEqual(selected.selected,['b.ts'])
  assert.deepEqual((await selectFiles({...input,mode:'auto',intent:goal+' in a.ts'})).selected,['a.ts'])
})

test('two distinct verified scripts can narrow a logic edit until its control regresses',async t=>{
  const calls=transport(t)
  const c=chat([])
  for(const [i,script] of ['button.value++','button.value+=2'].entries()){
    const files={'app.js':script,'style.css':'','index.html':'<button>Next</button>'}
    c.versions.push({id:String(i+1),owner:c.id,model:c.model,created:i+1,layer:'web-edit/1',
      parent:c.selected,hash:await api.digest(files),files,browser:{button:'Next',changed:true},
      evidence:[{scope:'logic',ok:true}]})
    c.selected=String(i+1)
  }
  assert.equal((await api.decide(c,'logic')).decision.route,'logic')
  c.versions[1].blocked={logic:'failed'}
  assert.equal((await api.decide(c,'logic')).decision.route,'structure')
  delete c.versions[1].blocked
  c.versions[1].browser.changed=false
  assert.equal((await api.decide(c,'logic')).decision.route,'structure')
  assert.equal(calls.filter(([op])=>op==='soul_state').length,1)
})

test('investigations only reuse resource feedback from entirely measured computations',async t=>{
  transport(t)
  const c=dataChat(64,128)
  for(const m of c.messages)if(m.data){
    m.data.plan.kind='investigate'
    m.data.investigation={steps:Array.from({length:88},(_,i)=>({sql:'SELECT count(*) FROM t0 WHERE month = '+(i+1),
      counts:[{id:'t0',rows:'89'}],cached:false,approximate:false}))}
  }
  assert.deepEqual(await load(c,undefined,'investigate'),wide)
  for(const change of [
    d=>d.investigation.steps[0].cached=true,d=>d.investigation.steps[1].approximate=true,
    d=>d.investigation.steps[0].counts=[],d=>d.investigation.stop='limit',d=>d.fallback=true,
    d=>d.investigation.steps[87].cached=true,d=>d.investigation.steps[62].approximate=true,
    d=>d.investigation.offset=700,d=>d.investigation.remaining=1,
    d=>d.investigation.steps[81].counts[0].rows='unknown',d=>d.investigation.steps=[],
    d=>d.investigation.steps.push(d.investigation.steps[0])
  ]){
    const saved=structuredClone(c)
    change(saved.messages[3].data)
    assert.deepEqual(await load(saved,undefined,'investigate'),ordinary)
  }
})

test('the data budget verifies only the six candidate requests while retaining full history ownership',async t=>{
  const calls=transport(t)
  const c=dataChat(...Array(12).fill(64))
  let steps=0
  for(const m of c.messages)if(m.data){
    m.data.plan.kind='investigate'
    m.data.investigation={steps:Array.from({length:3},(_,i)=>({
      sql:'SELECT count(*) FROM t0 WHERE month = '+i,counts:[{id:'t0',rows:'89'}],
      get cached(){steps++;return false},approximate:false
    }))}
  }
  const budget=()=>load(c,undefined,'investigate')
  assert.deepEqual(await budget(),wide)
  assert.equal(steps,6*3)
  assert.deepEqual(calls.pop()[1].observation.channels,[[8,8,8,8,8,8]])
  assert.equal(toolHistory(c).length,12)
  assert.equal(steps,(6+12)*3)

  // A valid earlier pair outside the six slots still claims this ID.
  // Slicing only the tail would incorrectly promote the later receipt.
  const first=c.messages[0],q=c.messages.at(-3),m=c.messages.at(-2)
  q.id=m.objective.request=m.soulOutcomes[0].turn=first.id
  assert.deepEqual(await budget(),ordinary)
  assert.equal(calls.length,0)
  c.messages[1].data.cached=true
  assert.deepEqual(await budget(),ordinary)
  c.editBoundary=2
  assert.deepEqual(await budget(),wide)
  q.datasets[0].id='replaced'
  assert.deepEqual(await budget(),ordinary)
})

test('scheduling counts only verified data turns toward its 22-request horizon',async t=>{
  const calls=transport(t)
  const c=dataChat(...Array(31).fill(64))
  const q=i=>c.messages[2*i],m=i=>c.messages[2*i+1],seen=new Set()
  for(let i=0;i<31;i++){
    m(i).data.plan.kind='investigate'
    m(i).data.investigation={steps:[{sql:'SELECT count(*) FROM t0',approximate:false,
      get cached(){seen.add(i);return false},counts:[{id:'t0',rows:'89'}]}]}
  }
  m(30).data.recovery={retries:1,worker:1,model:0,waitedMs:1000}
  m(29).data.cached=true
  q(28).datasets[0].version='superseded'
  m(27).data.fallback=true
  m(26).state='error'
  q(25).id=m(25).objective.request=m(25).soulOutcomes[0].turn=q(0).id
  m(24).data.investigation.steps[0].counts[0].rows='unknown'
  const decision=await adaptTools(c,['data'])
  assert.equal(decision.observations,22)
  assert.deepEqual(calls.pop()[1].observation.channels,[Array(10).fill(8),Array(4).fill(8)])
  for(let i=0;i<24;i++)assert.equal(seen.has(i),i>=2,'request '+i)
  assert.equal(seen.has(25),false)
  seen.clear()
  assert.equal((await adaptTools(c,['writing'])).reason,'cold')
  assert.equal(seen.size,0)
  assert.deepEqual(toolHistory(c).map(e=>e.turn),Array.from({length:24},(_,i)=>q(i).id))
  assert.ok(seen.has(0)&&seen.has(1))
  const failure=toolOutcome(c,'research','truncated')
  const mixed=await adaptTools(c,['data','writing'],[failure])
  assert.equal(mixed.reason,'recover')
  assert.equal(mixed.observations,23)
  assert.ok(calls.at(-1)[1].observation.channels.some(row=>row.at(-1)===-4))
})

test('scheduling unrelated work skips project suites while preserving recall and same-family outcomes',async t=>{
  const calls=transport(t)
  const c=chat([['project','verified'],...wins('recall'),...wins('chat')])
  let checks=0
  const plan={kind:'command',command:['python','main.py'],steps:[],usesModel:false}
  const w={status:'passed',ok:true,issue:'',kind:'command',usesModel:false,calls:[],modelCalls:0,
    receipts:[{action:'run',command:plan.command,ok:true,exitCode:0}]}
  const v={id:'project',model:c.model,owner:c.id,created:1,project:true,executionPlan:plan,
    get executionSuite(){checks++;return [plan]},report:{ok:true,tests:0,workflow:w,workflows:[w]}}
  c.versions=[v]
  c.messages[1].version=c.selected=v.id
  const other=await adaptTools(c,['writing'])
  assert.equal(other.sourceOrder[0],'memory')
  assert.equal(other.observations,4)
  assert.deepEqual(calls.at(-1)[1].observation.channels,[[8,8]])
  assert.equal(checks,0)
  assert.equal((await adaptTools(c,['build'])).observations,3)
  assert.ok(checks>0)
  assert.equal(toolHistory(c).length,5)
  w.receipts[0].exitCode=1
  assert.equal((await adaptTools(c,['project'])).observations,2)
  assert.equal(toolHistory(c).length,4)
  assert.deepEqual(await adaptTools(c,['writing']),other)
  v.parent=v.id
  assert.equal((await adaptTools(c,['writing'])).reason,'cold')
})

test('filtered families still own duplicate IDs and current upstream retries retain their proof',async t=>{
  transport(t)
  const c=chat([['project','verified'],['chat','verified']])
  const m=c.messages[1],first=c.messages[0].id
  const v={id:'v',model:c.model,owner:c.id,created:1,project:true,report:{ok:true,tests:1}}
  c.versions=[v]
  m.version=c.selected=v.id
  c.messages[2].id=c.messages[3].soulOutcomes[0].turn=first
  assert.equal((await adaptTools(c,['chat'])).reason,'cold')
  c.messages.at(-1).id=first
  m.soulOutcomes.unshift({...m.soulOutcomes[0],status:'failed'})
  const active=[toolOutcome(c,'photo','failed')]
  assert.equal((await adaptTools(c,['chat'],active)).reason,'cold')
  v.report.ok=false
  assert.equal((await adaptTools(c,['chat'],active)).reason,'recover')
  m.objective={owner:'foreign'}
  assert.equal((await adaptTools(c,['chat'],active)).reason,'observing')
})

test('project and data proof limits count distinct verified requests independently',async t=>{
  const calls=transport(t),n=30,checks=new Set()
  const c=chat(Array.from({length:n},()=>['project','verified']))
  const plan={kind:'command',command:['python','main.py'],steps:[],usesModel:false}
  for(let i=0;i<n;i++){
    const m=c.messages[2*i+1]
    const w={status:'passed',ok:true,issue:'',kind:'command',usesModel:false,calls:[],modelCalls:0,
      receipts:[{action:'run',command:plan.command,ok:true,exitCode:i>=28?1:0}]}
    c.versions.push({id:'v'+i,parent:c.selected,model:c.model,owner:c.id,created:i+1,project:true,executionPlan:plan,
      report:{ok:true,tests:0,get workflow(){checks.add(i);return w}}})
    c.selected=m.version='v'+i
    if(i===28||i===27)m.soulOutcomes.unshift({...m.soulOutcomes[0],status:'failed'})
  }
  const d=dataChat(...Array(n).fill(64))
  c.datasets=d.datasets
  for(const m of d.messages){
    if(m.role==='user'){m.id='data-'+m.id;m.inputVersion=c.selected}
    else {
      m.objective.request=m.soulOutcomes[0].turn='data-'+m.objective.request
      m.objective.version=c.selected
    }
  }
  c.messages.splice(-1,1,...d.messages)
  const decision=await adaptTools(c,['project','data'])
  assert.equal(decision.observations,44)
  assert.ok(calls.at(-1)[1].observation.channels.some(row=>row.at(-1)===-8))
  assert.ok(!checks.has(0)&&checks.has(6)&&checks.has(28)&&checks.has(29))
  const all=toolHistory(c)
  assert.equal(all.length,n*2-1)
  assert.equal(all[27].status,'verified')
  assert.equal(all[28].status,'failed')
  assert.ok(checks.has(0))
})
