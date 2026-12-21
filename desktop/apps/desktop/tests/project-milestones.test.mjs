import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

// Run the shipped planner, assembler, patcher, checkpoint and verification
// loops in memory. Script only generation and the native message boundary.
const bundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'milestone-bridge',enforce:'pre',
  resolveId(name){if(name==='@tauri-apps/api/core')return '\0milestone-bridge'},
  load(id){
    if(id==='\0milestone-bridge')return 'export class Channel{}; export const invoke=(name,packet)=>globalThis.milestoneBridge(name,packet.message)'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'src/chat/projectWork.ts',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const source=bundle.output[0].code+'\n//# sourceURL=milestone-engine.test-bundle.mjs'
const {createProject,resumable}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))

const goal=['Build a field guide for the local bird club.',
  '- Browse a catalog of bird species.',
  '- Keep each observation card in its own file.',
  '- Group birds by their usual habitat.',
  '- Compare the wingspans of two species.'].join('\n')
const roadmap={architecture:'Observation cards shared across views.',design:'Compact labeled catalog.',
  milestones:[
    {title:'Catalog',objective:'Inspect a species card.',proof:'Find the first bird.',requirements:[1,2]},
    {title:'Habitats',objective:'Browse birds by landscape.',proof:'Find a marsh bird.',requirements:[3]},
    {title:'Comparison',objective:'Contrast two species.',proof:'Read side by side lengths.',requirements:[4]}
  ]}
const names=['Browse','Group','Compare']
const answers=['Little egret','Marsh birds','Wingspans in cm']
const cards=Array.from({length:16},(_,n)=>'cards/'+(n+1)+'.json')
const paths=[['index.html','tests/catalog.test.js',...cards],
  ['habitats.json','index.html','groups.css'],['measurements.json','index.html']]
const surface=n=>'<button onclick="document.getElementById(\'result'+n+'\').hidden=false">'+names[n]+
  '</button><p hidden id="result'+n+'">'+answers[n]+'</p>'
const page=indices=>'<main>'+indices.map(surface).join('')+'</main>'
const manifest=n=>({connections:[],summary:roadmap.milestones[n].title,
  files:paths[n].map(path=>({path,purpose:'Support '+roadmap.milestones[n].title})),
  execution:{kind:'static',command:[],usesModel:false,steps:[
    {action:'click',target:names[n]},{action:'see',expectedText:answers[n]}]}})
const patch=(find,content)=>JSON.stringify({edits:[{find,content}]})
const nextMessages=prior=>[{role:'user',content:goal},...(prior?[prior,{role:'user',content:'Continue'}]:[])]
const conversation=prior=>({model:'local',policy:'off',messages:nextMessages(prior)})

function harness(t,options={}){
  const controller=new AbortController()
  const routes=[],manifests=[],writes=[],updates=[],repairs=[],checks=[],journeys=[],diagnostics=[],snapshots=[]
  const answer={role:'assistant',model:'local',state:'stopped'}
  let tree
  // The double observes the exact files submitted to each workflow. A
  // missing control or output in the current revision fails that journey.
  globalThis.milestoneBridge=async(name,q)=>{
    if(name==='infer'&&q.op==='models')return {models:['local']}
    if(name==='studio'&&q.op==='execute'&&q.action==='discover')
      return {ok:true,exitCode:0,output:'',tools:{},packages:[],elapsedMs:1}
    if(name==='studio'&&q.op==='runtime_end')return {ok:true}
    assert.equal(name,'browser_tool')
    if(q.op==='close'){tree=undefined;return {ok:true}}
    const frame={ok:true,blank:false,text:'Catalog',errors:[],controls:names,image:'ephemeral'}
    if(q.op==='open'){
      assert.equal(tree,undefined)
      tree=q.files
      return frame
    }
    assert.equal(q.op,'exercise')
    const n=names.indexOf(q.steps[0].target)
    assert.ok(n>=0)
    assert.equal(q.steps[1].target,answers[n])
    const ok=tree['index.html'].includes(surface(n))
    journeys.push([Object.keys(tree).length,n,ok])
    return {...frame,assertions:Number(ok),errors:ok?[]:['Step 1 failed: click '+names[n]],
      trace:q.steps.slice(0,ok?2:1).map(({action,target})=>({action,target,ok}))}
  }
  t.after(()=>{delete globalThis.milestoneBridge})
  async function call(purpose,turns){
    const text=turns.at(-1).content
    if(purpose==='project_roadmap'){
      routes.push(text)
      return JSON.stringify(options.roadmap?.(routes.length)??roadmap)
    }
    if(text.includes('\nExecution contract\n')){
      repairs.push(JSON.parse(text.split('\nExecution contract\n')[1].split('\n')[0]))
      if(options.repair&&purpose==='project_patch'&&repairs.length===1)return options.repair
      throw Error('empty_model_output')
    }
    const n=roadmap.milestones.findIndex(m=>text.includes(m.objective))
    assert.ok(n>=0,'The active objective must reach generation')
    if(purpose==='project_blueprint'){
      manifests.push({n,text})
      const response=options.manifest?.(n)??manifest(n)
      return typeof response==='string'?response:JSON.stringify(response)
    }
    if(purpose==='project_extend'){
      const path=/\nExtend ([^\n]+?) (?:with these changes:|as planned\.\nCurrent source )/.exec(text)?.[1]
      assert.equal(path,'index.html')
      updates.push({n,path,text})
      return options.update?.(n)??patch('</main>',surface(n)+'</main>')
    }
    assert.equal(purpose,'project_file')
    const path=/ Write only "([^"]+)" now\./.exec(text)?.[1]
    assert.ok(paths[n].includes(path))
    writes.push([n,path])
    if(path===options.interruptOnWrite)controller.abort()
    if(path==='index.html')return options.initial??page([0])
    if(path.endsWith('.test.js'))return 'export const countCards = files => files.filter(x => x.startsWith("cards/")).length'
    if(path.endsWith('.css'))return 'main { display: grid }'
    return JSON.stringify({catalog:path})
  }
  const work={call,signal:controller.signal,phase(){},ui:en=>en,diagnostic:s=>diagnostics.push(s),
    evidence:row=>Object.assign(answer,row),
    checkpoint:async files=>{
      answer.draftFiles=files
      snapshots.push(structuredClone(answer))
      if(options.stop?.(answer))controller.abort()
    }}
  const check=async files=>{
    checks.push(structuredClone(files))
    return {ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
  }
  const run=prior=>{
    const chat=conversation(prior)
    return createProject(chat,chat.messages,work,check,()=>{})
  }
  const fromChat=chat=>createProject(chat,chat.messages,work,check,()=>{})
  return {run,fromChat,answer,routes,manifests,writes,updates,repairs,checks,journeys,diagnostics,snapshots}
}

test('three increments produce 21 files with exact updates and replay every earlier journey on each revision',async t=>{
  const h=harness(t)
  const built=await h.run()
  assert.equal(built.pending,0)
  assert.equal(built.result.stage,'verified')
  assert.equal(built.rounds,3)
  assert.deepEqual(h.manifests.map(r=>r.n),[0,1,2])
  assert.match(h.manifests[1].text,/Group birds by their usual habitat/)
  assert.doesNotMatch(h.manifests[1].text,/Compare the wingspans of two species/)
  assert.match(h.manifests[1].text,/Existing paths[\s\S]*cards\/16.json/)
  assert.deepEqual(h.checks.map(files=>Object.keys(files).length),[18,20,21])
  assert.deepEqual(h.journeys,[[18,0,true],[20,0,true],[20,1,true],[21,0,true],[21,1,true],[21,2,true]])
  assert.deepEqual(h.writes.map(([,path])=>path),[...new Set(paths.flat())])
  assert.deepEqual(h.updates.map(r=>[r.n,r.path]),[[1,'index.html'],[2,'index.html']])
  assert.ok(h.updates[0].text.includes(page([0])))
  assert.ok(h.updates[1].text.includes(page([0,1])))
  assert.equal(built.files['index.html'],page([0,1,2]))
  for(const path of paths[0].slice(1))assert.equal(built.files[path],h.checks[0][path])
  assert.deepEqual(built.suite.map(p=>p.steps[0].target),names)
  assert.deepEqual(built.plan.execution,built.suite.at(-1))
  assert.deepEqual(built.result.report.workflows.map(w=>w.status),['passed','passed','passed'])
})

test('an uncovered requirement gets one precise correction before any manifest or file',async t=>{
  const partial={...roadmap,milestones:roadmap.milestones.slice(0,2)}
  const h=harness(t,{roadmap:()=>partial})
  await assert.rejects(h.run(),/project_plan_invalid/)
  assert.equal(h.routes.length,2)
  assert.match(h.routes[1],/missing requirement numbers 4/)
  assert.deepEqual([h.manifests,h.writes,h.checks,h.snapshots],[[],[],[],[]])
  const fixed=harness(t,{roadmap:attempt=>attempt===1?partial:roadmap})
  assert.equal((await fixed.run()).pending,0)
  assert.equal(fixed.routes.length,2)
})

test('an unverified first increment never begins another plan',async t=>{
  const h=harness(t,{initial:page([])})
  const result=await h.run()
  assert.equal(result.pending,3)
  assert.equal(result.result.report.ok,false)
  assert.equal(result.result.stage,'program')
  assert.deepEqual(h.manifests.map(r=>r.n),[0])
  assert.deepEqual(h.journeys,[[18,0,false]])
})

for(const lost of [0,1])test('a failed '+names[lost]+' check in the second revision restores the first tree',async t=>{
  const h=harness(t,{update:n=>n===1?patch(page([0]),lost===0?page([1]):page([0])+'<aside>Habitats</aside>'):undefined})
  const built=await h.run()
  assert.equal(built.pending,2)
  assert.equal(built.result.stage,'review')
  assert.equal(built.result.report.ok,false)
  assert.deepEqual(built.files,h.checks[0])
  assert.equal(built.suite.length,1)
  assert.deepEqual(h.manifests.map(r=>r.n),[0,1])
  assert.deepEqual(h.journeys,lost===0?[[18,0,true],[20,0,false]]:
    [[18,0,true],[20,0,true],[20,1,false]])
  assert.ok(h.repairs.length)
  assert.ok(h.repairs.every(p=>p.steps[0].target===names[lost]))
})

test('correcting a regression must pass both checks before a third increment can start',async t=>{
  const h=harness(t,{update:n=>n===1?patch(page([0]),page([1])):undefined,
    repair:patch('<main>','<main>'+surface(0))})
  const built=await h.run()
  assert.equal(built.pending,0)
  assert.equal(built.rounds,4)
  assert.deepEqual(h.repairs.map(p=>p.steps[0].target),['Browse'])
  assert.deepEqual(h.journeys,[[18,0,true],[20,0,false],[20,0,true],[20,1,true],
    [21,0,true],[21,1,true],[21,2,true]])
})

test('a later regression of the middle journey restores the second tree, including its earlier proofs',async t=>{
  const h=harness(t,{update:n=>n===2?patch(page([0,1]),page([0,2])):undefined})
  const built=await h.run()
  assert.equal(built.pending,1)
  assert.equal(built.result.report.ok,false)
  assert.deepEqual(h.journeys,[[18,0,true],[20,0,true],[20,1,true],[21,0,true],[21,1,false]])
  assert.deepEqual(built.files,h.checks[1])
  assert.deepEqual(built.suite.map(p=>p.steps[0].target),['Browse','Group'])
  assert.equal(built.plan.execution.steps[0].target,'Group')
  assert.deepEqual(built.result.report.workflows.map(w=>w.status),['passed','passed'])
})

for(const [reason,change] of [
  ['repeats an earlier workflow',p=>p.execution=manifest(0).execution],
  ['changes the entry point',p=>p.execution={...p.execution,kind:'server',command:['python','main.py']}],
  ['tries to change an earlier test',p=>p.files.push({path:'tests/catalog.test.js',purpose:'Remove checks'})]
])test('a second plan that '+reason+' cannot displace the verified revision',async t=>{
  const h=harness(t,{manifest:n=>{
    const p=manifest(n)
    if(n===1)change(p)
    return p
  }})
  const built=await h.run()
  assert.equal(built.pending,2)
  assert.equal(built.result.report.ok,false)
  assert.deepEqual(h.manifests.map(r=>r.n),[0,1,1])
  assert.deepEqual(h.writes.map(([,path])=>path),paths[0])
  assert.deepEqual(h.updates,[])
  assert.deepEqual(h.journeys,[[18,0,true]])
  assert.deepEqual(built.files,h.checks[0])
})

test('two malformed JSON replies for a later manifest preserve the earlier verified tree',async t=>{
  const h=harness(t,{manifest:n=>n===1?'{':undefined})
  const built=await h.run()
  assert.equal(built.pending,2)
  assert.equal(built.result.stage,'review')
  assert.equal(built.result.report.ok,false)
  assert.deepEqual(h.manifests.map(r=>r.n),[0,1,1])
  assert.deepEqual(h.writes.map(([,path])=>path),paths[0])
  assert.deepEqual(h.journeys,[[18,0,true]])
  assert.deepEqual(built.files,h.checks[0])
})

test('an unapplied amendment cannot be marked complete or reach a later workflow',async t=>{
  const h=harness(t,{update:()=>patch('missing anchor','new content')})
  const built=await h.run()
  assert.equal(built.pending,2)
  assert.equal(built.result.report.ok,false)
  assert.ok(h.updates.length>0)
  assert.equal(h.snapshots.some(({buildProgress:b})=>
    b.passed.length===1&&b.completedPaths.includes('index.html')),false)
  assert.deepEqual(h.journeys,[[18,0,true]])
  assert.deepEqual(built.files,h.checks[0])
})

test('resumption at a verified boundary plans the next increment and keeps the earlier proof',async t=>{
  const before=harness(t,{stop:a=>a.buildProgress.nextStage===true})
  await assert.rejects(before.run(),{name:'AbortError'})
  const stopped=JSON.parse(JSON.stringify(before.snapshots.at(-1)))
  assert.equal(stopped.buildProgress.nextStage,true)
  assert.deepEqual(stopped.buildProgress.passed,[stopped.filePlan.execution])
  assert.deepEqual(stopped.buildProgress.completedPaths,[])
  assert.deepEqual(stopped.buildProgress.base,stopped.draftFiles)
  assert.deepEqual(before.manifests.map(r=>r.n),[0])
  assert.equal(resumable(conversation(stopped)),true)
  const after=harness(t)
  const built=await after.run(stopped)
  assert.equal(built.pending,0)
  assert.equal(built.result.stage,'verified')
  assert.deepEqual(after.routes,[])
  assert.deepEqual(after.manifests.map(r=>r.n),[1,2])
  assert.ok(after.writes.every(([n])=>n>0))
  assert.deepEqual(after.journeys,[[20,0,true],[20,1,true],[21,0,true],[21,1,true],[21,2,true]])
})

test('resuming an interrupted second increment skips only completed work and repeats all checks',async t=>{
  const before=harness(t,{interruptOnWrite:'groups.css'})
  await assert.rejects(before.run(),{name:'AbortError'})
  const stopped=JSON.parse(JSON.stringify(before.snapshots.at(-1)))
  assert.deepEqual(before.writes.at(-1),[1,'groups.css'])
  assert.ok(!Object.hasOwn(stopped.draftFiles,'groups.css'))
  assert.deepEqual(stopped.buildProgress.completedPaths,['habitats.json','index.html'])
  assert.equal(stopped.draftFiles['index.html'],page([0,1]))
  assert.equal(stopped.buildProgress.base['index.html'],page([0]))
  assert.equal(resumable(conversation(stopped)),true)
  const after=harness(t)
  const built=await after.run(stopped)
  assert.equal(built.pending,0)
  assert.equal(built.result.stage,'verified')
  assert.equal(after.routes.length,0)
  assert.deepEqual(after.manifests.map(r=>r.n),[2])
  assert.deepEqual(after.writes,[[1,'groups.css'],[2,'measurements.json']])
  assert.deepEqual(after.updates.map(r=>r.n),[2])
  assert.deepEqual(after.journeys,[[20,0,true],[20,1,true],[21,0,true],[21,1,true],[21,2,true]])
  assert.equal(built.files['index.html'],page([0,1,2]))
})

test('a forged duplicate check in an active checkpoint cannot stand in for a new journey',async t=>{
  const before=harness(t,{interruptOnWrite:'groups.css'})
  await assert.rejects(before.run(),{name:'AbortError'})
  const stopped=structuredClone(before.snapshots.at(-1))
  stopped.filePlan.execution=structuredClone(stopped.buildProgress.passed[0])
  const after=harness(t)
  await assert.rejects(after.run(stopped),/project_plan_invalid/)
  assert.deepEqual([after.routes,after.manifests,after.writes,after.updates,after.journeys],[[],[],[],[],[]])
})

test('a resumed draft with a broken earlier action must reverify the saved tree before restoring it',async t=>{
  const before=harness(t,{update:()=>patch(page([0]),page([1])),
    stop:a=>a.buildProgress.passed.length===1&&a.buildProgress.completedPaths.includes('index.html')})
  await assert.rejects(before.run(),{name:'AbortError'})
  const stopped=structuredClone(before.snapshots.at(-1))
  const after=harness(t)
  const built=await after.run(stopped)
  assert.equal(built.pending,2)
  assert.equal(built.result.stage,'review')
  assert.equal(built.result.report.ok,false)
  assert.deepEqual(after.journeys,[[20,0,false],[18,0,true]])
  assert.deepEqual(built.files,before.checks[0])
  assert.equal(built.files['index.html'],page([0]))
  assert.deepEqual(after.manifests,[])
})


test('a continuation after a saved partial version extends the verified tree without regenerating it',async t=>{
  const interrupted=harness(t,{manifest:n=>n===1?'invalid-json':undefined})
  const partial=await interrupted.run()
  assert.equal(partial.pending,2)
  const {draftFiles,buildProgress,...saved}=structuredClone(interrupted.answer)
  const prior={...saved,buildProgress:{...buildProgress,base:undefined},state:'done',version:'v1'}
  const chat=conversation(prior)
  chat.messages.at(-1).inputVersion='v1'
  chat.selected='v1'
  chat.id='thread'
  chat.versions=[{owner:'thread',id:'v1',files:partial.files,pendingMilestones:partial.pending}]
  assert.equal(resumable(chat),true)
  assert.equal(resumable({...chat,selected:'other'}),false)
  const resumed=harness(t)
  const result=await resumed.fromChat(chat)
  assert.equal(result.result.stage,'verified')
  assert.equal(result.pending,0)
  assert.deepEqual(resumed.routes,[])
  assert.deepEqual(resumed.manifests.map(row=>row.n),[1,2])
  assert.deepEqual(resumed.journeys.map(row=>row[1]),[0,1,0,1,2])
})

test('an interrupted commit can verify its final files without new model calls',async t=>{
  const first=harness(t)
  const built=await first.run()
  const prior={...first.answer,draftFiles:built.files}
  assert.equal(prior.buildProgress.passed.length,3)
  assert.equal(resumable(conversation(prior)),true)
  const resumed=harness(t)
  const result=await resumed.run(prior)
  assert.equal(result.pending,0)
  assert.equal(result.result.stage,'verified')
  assert.deepEqual(resumed.writes,[])
  assert.deepEqual(resumed.routes,[])
  assert.deepEqual(resumed.manifests,[])
  assert.deepEqual(resumed.updates,[])
  assert.deepEqual(resumed.journeys.map(row=>row[1]),[0,1,2])
})
