import test from 'node:test'
import assert from 'node:assert/strict'
import {Script} from 'node:vm'
import {execFileSync,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {rolldown} from 'rolldown'

// Run the desktop executor through a failed check, a stalled edit and a
// successful replacement. Only the IPC boundary is scripted. The small
// command expressions below are evaluated locally by Node.
const compiler=await rolldown({input:'transfer',platform:'node',plugins:[{
  name:'transfer',
  resolveId(id){if(id==='transfer'||id==='@tauri-apps/api/core')return '\0'+id},
  load(id){
    if(id==='\0transfer')return ['agent','soulTransfer','editMemory','journal'].map(name=>
      'export * from '+JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))).join('\n')
    if(id==='\0@tauri-apps/api/core')
      return 'export class Channel{}; export const invoke=(cmd,p)=>globalThis.transferIPC(cmd,p.message??p.observation)'
  }
}]})
const {output}=await compiler.generate({format:'es'})
await compiler.close()
const {execute,sharedRepairs,sharedRepairExperience,localRepairTransitions,prepareTransfer,transferSettings,setTransfer,forgetEdits,compact,expand}=
  await import('data:text/javascript;base64,'+Buffer.from(output[0].code+'\n//# sourceURL=transfer.mjs').toString('base64'))

const settings={enabled:true,since:0}
const target={id:'next',model:'local',policy:'auto',messages:[],versions:[]}
const collect=(source,destination=target,options=settings)=>
  sharedRepairs([source],destination,destination.model,options)

function replayFixture(channels){
  let nonlinear=0
  function contact(a,b){
    const u=a-b,s=Math.abs(u)
    if(s>4/3)nonlinear++
    const t=Math.sign(u)*(s<=4/3?3*s/4:s<=12/7?2-3*s/4:Math.min(s-1,1))
    return [a-t,b+t]
  }
  const states=channels.map(pulses=>{
    let a=0,b=0
    for(const p of pulses){const [carrier,first]=contact(p/8,a);a=first;b=contact(carrier,b)[1]}
    return {vote:a*b>0?b/2:0}
  })
  return {version:'weak.local.contact/1/context/1',ok:true,contacts:2*channels.flat().length,nonlinear,states}
}

async function repair(t,id='source',sources=[],{past,reverse=false,python=false,profiled=false,realProgram=false,
  chained=false,primitive=false,transitions=true,complex=false}={}){
  const variable=id==='source'?'privateCount':'itemCount'
  const path=python?'sum.py':'sum.js'
  const program=expression=>!realProgram?expression:python?'print('+expression+')':'console.log('+expression+')'
  const filePlan={summary:'Calculate a total',files:[{path,purpose:'Print the total'}],
    execution:{kind:'command',command:[python?'python':'node',path],usesModel:false,steps:[]}}
  const prior=past?.messages??[]
  const c={...target,id,versions:past?.versions??[],messages:[...prior,
    {id:'request'+prior.length,role:'user',content:'Build a Node CLI project to total the items.'},
    {id:'checkpoint'+prior.length,role:'assistant',content:'',state:'stopped',model:'local',
      filePlan,draftFiles:{[path]:program(variable+(chained||primitive?' + ':' + 1'))}},
    {id:'resume'+prior.length,role:'user',content:'Continue',mode:'auto',localOnly:true,attachments:[]}
  ]}
  const reply={id:'result'+prior.length,role:'assistant',state:'done',model:'local'}
  const generated=[],results=[]
  let syntax=false
  globalThis.transferIPC=async(cmd,q)=>{
    if(cmd==='infer'&&q.op==='models')return {models:['local']}
    if(cmd==='infer'&&q.op==='generate'){
      generated.push(q.purpose)
      assert.ok(['project_patch','project_file'].includes(q.purpose))
      const edit=syntax?(primitive?{find:variable+' + )',content:'41 + 1)'}:{find:'+ )',content:'+ 1)'}):
        reverse?{find:variable,content:'41'}:{find:'+ 1',content:'+ 2'}
      const rewrite=syntax?(primitive?'41 + 1':variable+' + 1'):reverse?variable+' + 2':'20 + 22'
      return {type:'done',inputTokens:2,outputTokens:1,truncated:false,text:q.purpose==='project_patch'?
        JSON.stringify({edits:[edit]}):program(rewrite)}
    }
    if(cmd==='context_state'){
      const recovered=q.channels[1]?.length===2
      if(!complex)assert.deepEqual(q.channels,[[-4],recovered?[8,8]:[8]])
      const binary=process.env.SOULDEX_REPAIR_TEST_BINARY
      if(binary){
        const frame=execFileSync(binary,['--ignored','--exact','soul::tests::offline_replay','--nocapture','--test-threads=1'],{
          input:JSON.stringify({op:'context',observation:q})+'\n',encoding:'utf8',timeout:15000})
        return JSON.parse(frame.match(/SOUL_RESULT=(\{[^\n]+\})/)[1])
      }
      if(complex)return replayFixture(q.channels)
      // The bounded and linear votes coincide on these short channels.
      return {version:'weak.local.contact/1/context/1',ok:true,contacts:recovered?6:4,nonlinear:0,
        states:[{vote:-3/64},{vote:recovered?21/64:3/32}]}
    }
    assert.equal(cmd,'studio')
    const pass={ok:true,output:'',exitCode:0,elapsedMs:1}
    if(q.op==='execute'&&q.action==='discover')return {...pass,tools:{},packages:[]}
    if(q.op==='check'){
      try{
        if(python)execFileSync('python3',['-I','-S','-c','import ast,sys; ast.parse(sys.argv[1])',q.files[path]])
        else new Script(q.files[path])
        syntax=false
      }catch(error){
        if(!chained&&!primitive)throw error
        syntax=true;results.push('SyntaxError')
        return {ok:false,kind:'syntax',syntax:0,tests:0,errors:[path+': '+String(error)]}
      }
      return {ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
    }
    if(q.op==='execute'&&q.action==='run'){
      const code=q.files[path].trim()
      assert.ok([variable+' + 1',variable+' + 2','20 + 22','41 + 1'].map(program).includes(code))
      if(realProgram){
        const checked=spawnSync(python?'python3':process.execPath,python?['-I','-S','-c',code]:['-e',code],{
          encoding:'utf8',timeout:15000})
        if(checked.status===0){results.push(Number(checked.stdout.trim()));return pass}
        const kind=python?'NameError':'ReferenceError'
        const error=checked.stderr.split('\n').find(line=>line.startsWith(kind+':'))
        assert.ok(error,checked.stderr)
        results.push(kind)
        return {...pass,ok:false,output:error,exitCode:1}
      }
      try{
        results.push(new Script(code).runInNewContext())
        return pass
      }catch(error){
        results.push(error.name)
        return {...pass,ok:false,output:String(error),exitCode:1}
      }
    }
    if(q.op==='commit')return {path:'saved',matches:true}
    if(q.op==='runtime_end')return {}
    assert.fail('unexpected operation '+q.op)
  }
  t.after(()=>delete globalThis.transferIPC)
  const out=await execute(c,'en',{signal:new AbortController().signal,phase(){},delta(){},
    evidence:fields=>Object.assign(reply,fields),...(profiled?
      {priorRepairExperience:()=>{
        const memory=sharedRepairExperience(sources,c,c.model,settings)
        return transitions?memory:{repairs:memory.repairs,profiles:memory.profiles}
      }}:
      {priorRepairs:()=>sharedRepairs(sources,c,c.model,settings)})})
  assert.equal(out.version.report.ok,true)
  assert.equal(reply.objective.phase,'complete')
  assert.ok(reply.objective.completed.includes('project'))
  const finished={...c,selected:out.version.id,project:true,versions:[...c.versions,out.version],
    messages:[...c.messages,{...reply,content:out.content,version:out.version.id}]}
  const source=expand(JSON.parse(JSON.stringify(compact(finished))))
  return {source,generated,results}
}

test('the desktop transfers checked tactics after journal restoration and respects the next executor',async t=>{
  const {source,generated,results}=await repair(t)
  assert.deepEqual(generated,['project_patch','project_file'])
  assert.deepEqual(results,['ReferenceError','ReferenceError',42])
  const events=collect(source)
  assert.deepEqual(events.map(e=>[e.kind,e.tactic,e.status]),
    [['binding','edit','stalled'],['binding','rewrite','passed']])
  for(const e of events)assert.deepEqual(Object.keys(e).sort(),['at','id','kind','status','tactic','v'])
  assert.doesNotMatch(JSON.stringify(events),/sum\.js|privateCount|source|local|ReferenceError/)
  const next=await repair(t,'next',[source])
  assert.deepEqual(next.generated,['project_file'])
  assert.deepEqual(next.results,['ReferenceError',42])
  const [decision]=next.source.messages.at(-1).repairDecisions
  assert.equal(decision.reason,'corroborated')
  assert.equal(decision.linear,decision.soul)
  assert.ok(decision.candidates.includes(decision.tactic))
  assert.deepEqual(sharedRepairs([source,structuredClone(source)],target,target.model,settings),events)
})

test('a verified repair transfers to a comparable source without teaching a different language to repeat its tactic',async t=>{
  const {source}=await repair(t,'source',[],{profiled:true,realProgram:true})
  const experience=sharedRepairExperience([source],target,target.model,settings)
  assert.equal(experience.profiles.length,2)
  for(const {profile} of experience.profiles)assert.deepEqual(profile,{v:1,stage:'program',execution:'command',usesModel:false,
    language:'javascript',target:'complete'})
  assert.doesNotMatch(JSON.stringify(experience.profiles),/sum\.js|privateCount|source|local|ReferenceError/)
  const comparable=await repair(t,'next',[source],{profiled:true,realProgram:true})
  const cold=await repair(t,'next',[],{profiled:true,realProgram:true})
  assert.deepEqual(comparable.generated,['project_file'])
  assert.deepEqual(comparable.results,['ReferenceError',42])
  assert.deepEqual(cold.generated,['project_patch','project_file'])
  assert.deepEqual(cold.results,['ReferenceError','ReferenceError',42])
  const preferred=comparable.source.messages.at(-1).repairDecisions[0]
  assert.equal(preferred.profileExcluded,0)
  for(const field of ['ordinary','recent','linear','soul','tactic'])assert.equal(preferred[field],'rewrite')

  // Identical Python execution and proposal fixtures for both policies.
  // Under pooled memory a formerly useful JS replacement fails on this
  // independent Python binding problem; the viable targeted edit passes.
  const pooled=await repair(t,'next',[source],{python:true,reverse:true,realProgram:true})
  const conditioned=await repair(t,'next',[source],{python:true,reverse:true,profiled:true,realProgram:true})
  assert.deepEqual(pooled.generated,['project_file','project_patch'])
  assert.deepEqual(pooled.results,['NameError','NameError',42])
  assert.deepEqual(conditioned.generated,['project_patch'])
  assert.deepEqual(conditioned.results,['NameError',42])
  const changed=conditioned.source.messages.at(-1).repairDecisions[0]
  assert.equal(changed.profile.language,'python')
  assert.equal(changed.profileExcluded,2)
  assert.equal(changed.contacts,0)
  assert.equal(changed.tactic,'edit')
  assert.equal(changed.reason,'cold')

  // Under the existing opt-out, privacy boundary and source revocation
  // the profile receives exactly the same removal as its checked event.
  assert.deepEqual(sharedRepairExperience([source],target,target.model,{enabled:false,since:0}),{repairs:[],profiles:[]})
  const invalid=structuredClone(source)
  invalid.messages.at(-1).repairDecisions.at(-1).profile.language='python'
  assert.equal(sharedRepairExperience([invalid],target,target.model,settings).profiles.length,1)
  assert.equal(sharedRepairExperience([source,structuredClone(source)],target,target.model,settings).profiles.length,2)
})

test('a completed syntax-to-runtime trajectory supplies a reusable checked recovery operation',async t=>{
  let clock=Date.now()
  t.mock.method(Date,'now',()=>++clock)
  const options={profiled:true,realProgram:true,complex:true}
  const chains=[]
  for(const id of ['first-path','second-path']){
    const learned=await repair(t,id,[],{...options,chained:true})
    assert.deepEqual(learned.results,['SyntaxError','ReferenceError','ReferenceError',42])
    assert.deepEqual(learned.source.messages.at(-1).repairs.map(e=>[e.kind,e.status]),
      [['syntax','progress'],['binding','stalled'],['binding','passed']])
    const experience=sharedRepairExperience([learned.source],target,target.model,settings)
    assert.equal(experience.repairs.length,2)
    assert.equal(experience.transitions.length,2)
    assert.ok(experience.transitions.every(e=>e.origin.kind==='syntax'&&e.origin.tactic==='edit'))
    chains.push(learned.source)
  }
  const direct=[]
  for(const id of ['direct-1','direct-2','direct-3','direct-4']){
    const learned=await repair(t,id,[],{...options,reverse:true})
    assert.deepEqual(learned.results,['ReferenceError',42])
    direct.push(learned.source)
  }
  const simple=[]
  for(const id of ['primitive-1','primitive-2']){
    const learned=await repair(t,id,[],{...options,primitive:true})
    assert.deepEqual(learned.results,['SyntaxError',42])
    simple.push(learned.source)
  }
  const training=[...chains,...direct,...simple]
  const fixed=await repair(t,'held-out',[],{...options,chained:true})
  const pooled=await repair(t,'held-out',training,{...options,chained:true,transitions:false})
  const acquired=await repair(t,'held-out',training,{...options,chained:true})
  assert.deepEqual(fixed.generated,['project_patch','project_patch','project_file'])
  assert.deepEqual(pooled.generated,fixed.generated)
  assert.deepEqual(acquired.generated,['project_patch','project_file'])
  assert.deepEqual(fixed.results,['SyntaxError','ReferenceError','ReferenceError',42])
  assert.deepEqual(pooled.results,fixed.results)
  assert.deepEqual(acquired.results,['SyntaxError','ReferenceError',42])
  const decision=acquired.source.messages.at(-1).repairDecisions[1]
  assert.equal(decision.transition.completions,2)
  assert.equal(decision.transition.observations,2)
  assert.equal(decision.transition.contacts,4)
  for(const field of ['ordinary','recent','linear','soul','tactic'])assert.equal(decision[field],'rewrite')
  assert.equal(decision.transition.shadow.predecessorVote,21/64)
  assert.equal(decision.transition.shadow.pulse,5)
  assert.equal(decision.transition.shadow.seeded,'rewrite')
  assert.equal(decision.transition.shadow.linear,'rewrite')
  assert.doesNotMatch(JSON.stringify(sharedRepairExperience(training,target,target.model,settings).transitions),
    /sum\.js|privateCount|itemCount|first-path|ReferenceError/)

  // An isolated progress event never becomes a transferable operation.
  // Rewind, final verification loss, or a broken exact before/after
  // receipt also retires both learned transition outcomes.
  for(const change of [
    s=>s.messages.at(-1).repairDecisions[0].episode.result.after.receipts=[0,1],
    s=>s.messages.at(-1).repairDecisions[2].episode.before.receipts=[2,3],
    s=>s.versions[0].report.ok=false,
    s=>s.messages.at(-1).objective.phase='partial'
  ]){
    const s=structuredClone(chains[0]);change(s)
    assert.equal(sharedRepairExperience([s],target,target.model,settings).transitions,undefined,String(change))
  }
  const firstProgress=chains[0].messages.at(-1).repairs[0].at
  assert.equal(sharedRepairExperience([chains[0]],target,target.model,{enabled:true,since:firstProgress}).transitions,undefined)
  assert.deepEqual(sharedRepairExperience(training,target,target.model,{enabled:false,since:0}),{repairs:[],profiles:[]})
  const first=sharedRepairExperience([chains[0]],target,target.model,settings)
  assert.deepEqual(sharedRepairExperience([chains[0],structuredClone(chains[0])],target,target.model,settings).transitions,first.transitions)
  assert.deepEqual(localRepairTransitions(chains[0],first.repairs,chains[0].model),first.transitions)
  assert.deepEqual(localRepairTransitions(forgetEdits(chains[0]),first.repairs,chains[0].model),[])
})

test('one foreign stall does not undo a locally checked recovery on the next project task',async t=>{
  let clock=Date.now()
  t.mock.method(Date,'now',()=>++clock)
  const first=await repair(t,'local-work')
  const second=await repair(t,'local-work',[],{past:first.source})
  assert.deepEqual(first.generated,['project_patch','project_file'])
  assert.deepEqual(second.generated,['project_file'])
  const foreign=await repair(t,'other-work',[first.source],{reverse:true})
  assert.deepEqual(foreign.generated,['project_file','project_patch'])
  assert.deepEqual(foreign.results,['ReferenceError','ReferenceError',42])
  assert.deepEqual(collect(foreign.source).map(e=>[e.tactic,e.status]),[['rewrite','stalled'],['edit','passed']])
  const next=await repair(t,'local-work',[foreign.source],{past:second.source})
  assert.deepEqual(next.generated,['project_file'])
  assert.deepEqual(next.results,['ReferenceError',42])
  const [decision]=next.source.messages.at(-1).repairDecisions
  assert.equal(decision.baseline,'edit')
  assert.equal(decision.observations,3)
  for(const field of ['tactic','ordinary','recent','linear','soul'])assert.equal(decision[field],'rewrite')

  // If the local conditions have changed, rotate immediately after the
  // first observed stall and verify the alternative under the same limits.
  const changed=await repair(t,'local-work',[foreign.source],{past:second.source,reverse:true})
  assert.deepEqual(changed.generated,['project_file','project_patch'])
  assert.deepEqual(changed.results,['ReferenceError','ReferenceError',42])
  assert.equal(changed.source.messages.at(-1).repairDecisions[1].tactic,'edit')
})

test('both conversations, the model, completion and all three removal cutoffs gate transfer',async t=>{
  const {source}=await repair(t)
  const events=collect(source)
  assert.equal(events.length,2)
  const last=events.at(-1).at
  for(const patch of [{policy:'off'},{policy:undefined},{origin:'branch'},{id:''},{cutoff:last}]){
    assert.deepEqual(collect({...source,...patch}),[])
    assert.deepEqual(collect(source,{...target,...patch}),[])
  }
  assert.deepEqual(collect(source,source),[])
  assert.deepEqual(collect(source,{...target,model:'other'}),[])
  assert.deepEqual(collect(source,target,{enabled:false,since:0}),[])
  assert.deepEqual(collect(source,target,{enabled:true,since:last}),[])
  assert.deepEqual(collect(source,target,{enabled:true,since:NaN}),[])
  assert.deepEqual(sharedRepairs([source],target,target.model,settings,events[0].at-1),[])
  const forgotten=forgetEdits(source)
  assert.ok(forgotten.versions.length&&forgotten.messages.length===source.messages.length)
  assert.deepEqual(collect(forgotten),[])
  for(const change of [
    c=>c.versions=[],
    c=>c.versions.push(structuredClone(c.versions[0])),
    c=>c.selected='another',
    c=>c.versions[0].parent='another',
    c=>c.versions[0].project=false,
    c=>c.versions[0].owner='another',
    c=>c.versions[0].model='another',
    c=>c.versions[0].created=Date.now()+30000,
    c=>c.versions[0].created=events[0].at-1,
    c=>c.versions[0].pendingMilestones=1,
    c=>c.versions[0].ignored=true,
    c=>c.versions[0].report.ok=false,
    c=>delete c.versions[0].report.workflow,
    c=>c.versions[0].report.workflow.receipts=[],
    c=>c.versions[0].report.retained=[{after:{status:'fail'}}],
    c=>c.messages.at(-2).undo=true,
    c=>c.messages.at(-1).state='stopped',
    c=>c.messages.at(-1).state='error',
    c=>c.messages.at(-1).objective.request='other',
    c=>c.messages.at(-1).objective.owner='other',
    c=>c.messages.at(-1).objective.version='other',
    c=>c.messages.at(-1).objective.draft='other',
    c=>c.messages.at(-1).objective.steps=['chat'],
    c=>c.messages.at(-1).objective.phase='partial',
    c=>c.messages.at(-1).objective.failed=['project'],
    c=>c.messages.at(-1).objective.completed=['chat'],
    c=>c.messages.at(-1).repairDecisions=[],
    c=>c.messages.at(-1).soulOutcomes=[],
    c=>c.messages.at(-1).execution=[]
  ]){
    const invalid=structuredClone(source)
    change(invalid)
    assert.deepEqual(collect(invalid),[],String(change))
  }
})

test('only an unambiguous checked episode can contribute its matching result',async t=>{
  const {source}=await repair(t)
  const [stall]=collect(source)
  for(const change of [
    (m,d)=>m.repairDecisions.push(d),
    (m,d)=>d.mode='off',
    (m,d)=>d.tactic='edit',
    (m,d)=>d.candidates=['edit'],
    (m,d)=>d.kind='syntax',
    (m,d)=>d.episode.v=0,
    (m,d)=>d.episode.result.state='unverified',
    (m,d)=>d.episode.result.additionalObservation=true,
    (m,d)=>d.episode.result.lostControls=true,
    (m,d)=>d.episode.result.after.stage='program',
    (m,d)=>d.episode.result.after.receipts=[999,1000],
    (m,d)=>d.episode.result.after.receipts=[1,2],
    (m,d)=>d.episode.result.after.receipts=[2,2],
    (m,d)=>delete d.episode.change,
    (m,d,e)=>e.status='progress',
    (m,d,e)=>e.status='regressed',
    (m,d,e)=>e.v=1,
    (m,d,e)=>e.path='private.js',
  ]){
    const c=structuredClone(source),m=c.messages.at(-1)
    change(m,m.repairDecisions.at(-1),m.repairs.at(-1))
    const result=collect(c)
    assert.ok(!result.length||result.length===1&&result[0].id===stall.id,String(change))
  }
})

function replace(t,key,value){
  const original=Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{configurable:true,value})
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,key,original)
    else delete globalThis[key]
  })
}

test('idle indexing preserves exact order and cannot revive revoked, forgotten or deleted events',async t=>{
  const {source}=await repair(t)
  let saved=null,n=0
  const queue=new Map()
  replace(t,'localStorage',{getItem:()=>saved,setItem:(_,v)=>{saved=v}})
  replace(t,'window',{requestIdleCallback:f=>{queue.set(++n,f);return n},cancelIdleCallback:i=>queue.delete(i)})
  const run=ms=>{
    const [[i,f]]=queue
    queue.delete(i)
    f({timeRemaining:()=>ms})
  }
  const read=chats=>sharedRepairs(chats,target,target.model)
  assert.deepEqual(transferSettings(),settings)
  const original=read([source]),restored=structuredClone(source)
  const stop=prepareTransfer([restored])
  run(0)
  assert.equal(queue.size,1)
  stop()
  assert.equal(queue.size,0)
  prepareTransfer([restored])
  run(50)
  assert.equal(queue.size,0)
  assert.deepEqual(read([restored]),original)
  assert.deepEqual(read([]),[])
  assert.deepEqual(read([forgetEdits(restored)]),[])
  const copied=read([restored])
  copied[0].status='passed'
  assert.deepEqual(read([restored]),original)
  prepareTransfer([restored])
  setTransfer({enabled:false,since:original.at(-1).at})
  run(50)
  assert.equal(queue.size,0)
  assert.deepEqual(read([restored]),[])
  assert.equal(prepareTransfer([restored]),undefined)
  setTransfer({enabled:true,since:original.at(-1).at})
  assert.deepEqual(read([restored]),[])
  for(const bad of ['{','null','{"enabled":true,"since":-1}','{"enabled":"yes","since":0}']){
    saved=bad
    assert.equal(transferSettings().enabled,false)
    assert.deepEqual(read([source]),[])
  }
})

test('a restored project walks its ancestry once and rechecks each answer and each new selection',async t=>{
  const source={...target,id:'source',versions:[],messages:[]}
  const expected=[]
  // Chain independently executed repairs. Preserve their actual check
  // results and lesson IDs, linking each pair to the preceding version.
  for(let i=0;i<4;i++){
    const {source:entry}=await repair(t)
    expected.push(collect(entry))
    const [q,m]=entry.messages.slice(-2),[v]=entry.versions
    q.inputVersion=m.objective.version=v.parent=source.selected
    q.id=m.objective.request=m.soulOutcomes[0].turn='request-'+i
    m.id='answer-'+i
    source.selected=v.id
    source.versions.push(v)
    source.messages.push(q,m)
  }
  const c=expand(JSON.parse(JSON.stringify(compact(source))))
  let visits=0
  for(const v of c.versions){
    const parent=v.parent
    Object.defineProperty(v,'parent',{get(){visits++;return parent}})
  }
  assert.deepEqual(collect(c),expected.flat())
  // One ancestry traversal and one parent/input check per answer.
  assert.ok(visits<=2*c.versions.length)
  c.selected=c.versions[1].id
  assert.deepEqual(collect(c),expected.slice(0,2).flat())
  c.selected=source.selected
  c.versions[1].report.workflow.receipts=[]
  assert.deepEqual(collect(c),[...expected[0],...expected[2],...expected[3]])
  c.editBoundary=4
  assert.deepEqual(collect(c),expected.slice(2).flat())
  c.versions.push(c.versions[0])
  assert.deepEqual(collect(c),[])
  source.versions[0].parent=source.selected
  assert.deepEqual(collect(source),[])
})
