import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'
import {repairHistory} from '../src/chat/executionSoul.ts'
import {changeSpan,gainedEffect,lostInterface,visibleEffects,repairContext,observePrompt} from '../src/chat/repairEpisode.ts'

const runtime=await build({configFile:false,logLevel:'error',plugins:[{
  name:'episode-test',enforce:'pre',resolveId(name){
    if(name==='episode')return '\0episode'
    if(name==='@tauri-apps/api/core')return '\0ipc'
  },
  load(id){
    if(id==='\0episode')return 'export {createProject} from "/src/chat/projectWork.ts";export {forgetEdits} from "/src/chat/editMemory.ts"'

    if(id==='\0ipc')return 'export class Channel{}; export const invoke=(name,packet)=>globalThis.episodeTest(name,packet.message??packet.observation)'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'episode',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {createProject,forgetEdits}=await import('data:text/javascript;base64,'+
  Buffer.from(runtime.output[0].code+'\n//# sourceURL=episode-test.mjs').toString('base64'))
const broken={ok:false,exitCode:1,output:'NameError: privateSymbol is not defined'}
const edit=(find,content)=>JSON.stringify({edits:[{find,content}]})
const promptCursor=ledger=>()=>{
  const last=ledger.at(-1)
  return last&&{index:ledger.length-1,purpose:last.purpose,truncated:last.truncated}
}
const scenario=async(t,{files={'main.py':'old'},replies,mode='auto',runs=[broken],ledger=[],cursor=true,
                      valid=()=>true,observe=()=>{},stop=false,priorRepairs,browser,frame})=>{
  const shots=[],cmd=[],prompts=[],checks=[],controller=new AbortController()
  globalThis.episodeTest=async(name,q)=>{
    if(name==='infer'&&q.op==='models')return {models:['m']}
    if(name==='context_state'){
      assert.deepEqual(q.channels,[[8]])
      return {version:'weak.local.contact/1/context/1',ok:true,contacts:2,nonlinear:0,states:[{vote:3/32}]}
    }
    if(browser&&name==='browser_tool'){
      if(q.op==='close')return {ok:true}
      const page={ok:true,blank:false,errors:[],controls:[],text:'',image:''}
      if(frame)return {...page,...frame(q,cmd.length)}
      if(q.op==='open_service')return page
      assert.equal(q.op,'exercise')
      const passed=cmd.length
      const trace=q.steps.slice(0,passed+1).map(({action,target},i)=>({action,target,ok:i<passed,
        ...(i<passed&&action==='see'?{startedAt:50,observedAt:70}:{})}))
      return {...page,trace,assertions:passed-1}
    }
    assert.equal(name,'studio')
    if(q.op==='runtime_diagnostics')return {ok:true,output:''}
    if(q.op==='runtime_end')return {}
    assert.equal(q.op,'execute')
    const good={ok:true,output:'',exitCode:0,elapsedMs:1}
    if(q.action==='discover')return {...good,tools:{},packages:[]}
    assert.equal(q.action,browser?'launch':'run')
    cmd.push(q.files)
    return {...good,...runs[cmd.length-1]}
  }
  t.after(()=>delete globalThis.episodeTest)
  const filePlan={summary:'privateGoal',execution:browser??{kind:'command',command:['python','main.py'],usesModel:false,steps:[]},
    files:Object.keys(files).map(path=>({path,purpose:'privatePurpose'}))}
  const prior={role:'assistant',state:'stopped',model:'m',draftFiles:files,filePlan}
  const messages=[{role:'user',content:'privateGoal'},prior,{role:'user',content:'Continue'}]
  const check=async files=>{
    checks.push(files)
    const ok=valid(files)
    return {ok,kind:'syntax',syntax:1,tests:0,errors:ok?[]:['main.py: invalid syntax']}
  }
  const work={priorRepairs,signal:controller.signal,ui:en=>en,phase(){},evidence:e=>{shots.push(e);observe(e)},
    repairCursor:cursor?promptCursor(ledger):undefined,
    call:async(purpose,turns)=>{
      const next=replies[prompts.length]
      assert.ok(next!==undefined,'unexpected attempt')
      prompts.push({purpose,bytes:turns.reduce((n,t)=>n+Buffer.byteLength(t.content),0)})
      const row=next.usage??{purpose,status:'done',truncated:false}
      assert.equal(row.purpose,purpose)
      ledger.push(row)
      if(stop){controller.abort();controller.signal.throwIfAborted()}
      if(next.error)throw Error(next.error)
      return typeof next==='string'?next:next.body
    }}
  const result=await createProject({model:'m',policy:mode,messages},messages,work,check,()=>{})
  return {result,ledger,prompts,checks,cmd,shots,evidence:shots.at(-1)}
}
const episodes=e=>e.repairDecisions.map(d=>d.episode)
const truncated={usage:{purpose:'project_patch',status:'done',truncated:true},error:'context_limit'}

test('a capped proposal has exact call evidence, no measured failure, and leaves the prior check in force',async t=>{
  const old=Array.from({length:7},()=>({purpose:'project_blueprint',status:'done'}))
  const x=await scenario(t,{ledger:old,replies:[truncated,'corrected']})
  const [a,b]=episodes(x.evidence)
  assert.equal(x.shots.find(row=>row.repairDecisions?.length===1).repairDecisions[0].episode,undefined)
  assert.deepEqual(a.before,{stage:'program',receipts:[1,2]})
  assert.deepEqual(a.prompts,[{...x.prompts[0],call:7,truncated:true}])
  assert.deepEqual(a.result,{state:'unapplied',reason:'truncated'})
  assert.deepEqual(b.before,a.before)
  const rows=x.evidence.repairDecisions
  assert.deepEqual(rows.map(d=>d.candidates),[['edit','rewrite','replan'],['rewrite','replan']])
  assert.ok(rows.every(d=>d.candidates[0]===d.initial&&d.candidates.includes(d.tactic)))
  assert.equal(a.change,undefined)
  assert.deepEqual(b.change,{operation:'rewrite',created:false,previousLines:1,nextLines:1,removedSpan:1,addedSpan:1})
  assert.deepEqual(b.context,{usesModel:false})
  assert.deepEqual(b.prompts,[{...x.prompts[1],call:8}])
  assert.deepEqual(b.result,{state:'checked',after:{stage:'verified',receipts:[2,3]},lesson:0})
  assert.deepEqual(x.evidence.repairs.map(r=>[r.tactic,r.status]),[['rewrite','passed']])
  assert.equal(x.checks.length,2)
  assert.equal(x.cmd.length,2)
  assert.equal(x.result.result.stage,'verified')
  assert.doesNotMatch(JSON.stringify(episodes(x.evidence)),/private|main\.py|corrected|NameError|old/)
  const message={role:'assistant',model:'m',...x.evidence}
  assert.deepEqual(repairHistory([message],'m'),x.evidence.repairs)
  assert.deepEqual(repairHistory([{...message,repairs:undefined}],'m'),[])
  assert.equal(forgetEdits({messages:[message],versions:[]}).messages[0].repairDecisions,undefined)
})

test('malformed proposals, no-op replacements and two calls inside one replan stay separate',async t=>{
  const x=await scenario(t,{files:{'main.py':'old','else.py':'second'},
    replies:['{','old',JSON.stringify({path:'else.py',purpose:'privatePurpose'}),'fixed']})
  const [a,b,c]=episodes(x.evidence)
  assert.deepEqual(a.result,{state:'unapplied',reason:'rejected'})
  assert.deepEqual(b.result,a.result)
  assert.equal(c.target.retargeted,true)
  assert.deepEqual(x.evidence.repairDecisions.map(d=>d.candidates),
    [['edit','rewrite','replan'],['rewrite','replan'],['replan']])
  assert.deepEqual(c.prompts.map(p=>[p.purpose,p.call]),[['project_replan',2],['project_file',3]])
  assert.equal(c.result.lesson,0)
  assert.equal(x.checks.length,2)
  assert.deepEqual(x.evidence.repairs.map(r=>r.tactic),['replan'])
})

test('a checked regression is distinct from a rejected proposal and cannot replace the baseline',async t=>{
  const x=await scenario(t,{valid:f=>f['main.py']!=='broken',replies:[edit('old','broken'),'good']})
  const [a,b]=episodes(x.evidence)
  assert.deepEqual(a.result,{state:'checked',after:{stage:'syntax',receipts:[2,2]},lesson:0})
  assert.deepEqual(b.before,a.before)
  assert.equal(b.result.lesson,1)
  assert.deepEqual(x.evidence.repairs.map(r=>r.status),['regressed','passed'])
  assert.equal(x.checks.length,3)
  assert.equal(x.cmd.length,2)
})

test('a checked failure records its own receipt, separate from its follow-up recovery',async t=>{
  const x=await scenario(t,{runs:[broken,broken],replies:[edit('old','bad'),'good']})
  const [a,b]=episodes(x.evidence)
  assert.deepEqual(a.result,{state:'checked',after:{stage:'program',receipts:[2,3]},lesson:0})
  assert.deepEqual(b.before,a.before)
  assert.deepEqual(b.result.after.receipts,[3,4])
  assert.deepEqual(x.evidence.repairs.map(r=>r.status),['stalled','passed'])
})

test('permission failure, cancellation and missing ledger never imply a learned rejection',async t=>{
  const denied=await scenario(t,{runs:[broken,{ok:false,exitCode:126,output:'Operation not permitted'}],replies:[edit('old','new')]})
  assert.deepEqual(episodes(denied.evidence)[0].result,{state:'unverified',receipts:[2,3]})
  assert.deepEqual(denied.evidence.repairs,[])
  let last
  await assert.rejects(scenario(t,{stop:true,replies:['unused'],observe:e=>last=e}),{name:'AbortError'})
  assert.deepEqual(episodes(last)[0].result,{state:'unapplied',reason:'interrupted'})
  assert.deepEqual(last.repairs,[])
  const missing=await scenario(t,{cursor:false,replies:[truncated,'fixed']})
  const [a]=episodes(missing.evidence)
  assert.equal(a.result.reason,'limit')
  assert.equal(a.prompts[0].call,undefined)
})

test('disabled learning neither observes a cursor nor stores episodes',async t=>{
  const x=await scenario(t,{mode:'off',replies:[truncated,'fixed']})
  assert.ok(x.shots.every(s=>!s.repairDecisions&&!s.repairs))
  const result=await observePrompt(undefined,()=>{throw Error('must not read')},'project_patch',[],async()=>'ok')
  assert.equal(result,'ok')
})

test('a stale or unrelated usage row cannot be linked to the prompt',async()=>{
  for(const last of [{index:0,purpose:'project_patch'},{index:1,purpose:'project_file'},{index:2,purpose:'project_patch'}]){
    const capture={prompts:[]}
    let finished=false
    const cursor=()=>finished?{...last,truncated:true}:{index:0,purpose:'project_plan'}
    await observePrompt(capture,cursor,'project_patch',[{role:'user',content:'☀'}],async()=>{finished=true;return ''})
    assert.deepEqual(capture.prompts,[{purpose:'project_patch',bytes:3}])
  }
})

test('existing control votes stay attached to the actually measured choice only',async t=>{
  const event={v:2,id:'c'.repeat(32),at:3,kind:'binding',tactic:'rewrite',status:'passed'}
  const x=await scenario(t,{replies:['corrected'],priorRepairs:()=>[event]})
  const d=x.evidence.repairDecisions[0]
  assert.deepEqual([d.initial,d.baseline,d.tactic,d.ordinary,d.linear,d.soul],
    ['edit','edit','rewrite','rewrite','rewrite','rewrite'])
  assert.equal(d.episode.prompts[0].purpose,'project_file')
  assert.equal(d.episode.result.after.stage,'verified')
  assert.deepEqual(x.evidence.repairs.map(r=>r.tactic),['rewrite'])
})

test('an accepted progress step becomes the before-state for the next check',async t=>{
  const x=await scenario(t,{valid:f=>f['main.py']!=='old',runs:[broken],
    replies:[edit('old','intermediate'),edit('intermediate','corrected')]})
  const [a,b]=episodes(x.evidence)
  assert.deepEqual(a.before,{stage:'syntax',receipts:[1,1]})
  assert.deepEqual(a.result.after,{stage:'program',receipts:[1,2]})
  assert.deepEqual(b.before,a.result.after)
  assert.deepEqual(x.evidence.repairs.map(r=>r.status),['progress','passed'])
})

test('a repair distinguishes planned inference and remaining checks only on an exact prefix',()=>{
  const plan={kind:'server',usesModel:true,steps:[{action:'click',target:'Send'},{action:'see',target:'Ready'}]}
  const steps=plan.steps.map((s,i)=>({...s,ok:i===0}))
  const ev={kind:'server',usesModel:true,status:'failed',receipts:[{action:'browser',ok:false,steps}]}
  assert.deepEqual(repairContext(plan,ev).context,{usesModel:true,hasFurtherSteps:false})
  assert.deepEqual(repairContext({...plan,steps:[...plan.steps,{action:'click',target:'Next'}]},ev).context,
    {usesModel:true,hasFurtherSteps:true})
  for(const extra of [{usesModel:false},{steps:[]},{steps:[...plan.steps,{action:'restart'}]}]){
    assert.equal(repairContext({...plan,...extra},ev).context.hasFurtherSteps,undefined)
  }
  steps[0].target='different'
  assert.equal(repairContext(plan,ev).context.hasFurtherSteps,undefined)
})
test('outer spans distinguish insertions and replacements without retaining file text',()=>{
  assert.deepEqual(changeSpan('a\nz','a\nprivate\nz','edit'),
    {created:false,operation:'edit',previousLines:2,nextLines:3,removedSpan:0,addedSpan:1})
  assert.deepEqual(changeSpan(undefined,'new','rewrite'),
    {created:true,operation:'rewrite',previousLines:0,nextLines:1,removedSpan:0,addedSpan:1})
  assert.equal(changeSpan('a\nb\nc','A\nb\nC','edit').removedSpan,3)
})

test('control reach cannot teach a visible outcome, and a new outcome cannot erase earlier effects',()=>{
  const plan={kind:'server',usesModel:false,steps:['fill','click','see','see','click','see'].map((action,i)=>
    ({action,target:'item'+i,value:''}))}
  const probe=(indices,assertions=indices.length,steps=plan.steps)=>{
    const trace=steps.map(({action,target},i)=>({ok:true,action,target,
      ...(indices.includes(i)?{startedAt:100,observedAt:130}:{})}))
    return visibleEffects(plan,{kind:plan.kind,usesModel:false,receipts:[{action:'browser',steps:trace,assertions}]})
  }
  const empty=probe([],0,[]),reached=probe([],0,plan.steps.slice(0,2))
  assert.equal(gainedEffect(empty,reached),false)
  const partial=probe([2,3],2,plan.steps.slice(0,4))
  assert.deepEqual(partial,{actions:2,observations:12})
  assert.equal(gainedEffect(reached,partial),true)
  assert.equal(gainedEffect(partial,probe([2,3,5])),true)
  assert.equal(gainedEffect(partial,probe([2,5])),false)
  assert.equal(gainedEffect(partial,partial),false)
  assert.equal(probe([2],0),undefined)
  assert.equal(probe([2],1,[{...plan.steps[0],target:'wrong'}]),undefined)
  assert.equal(probe([2],1,[...plan.steps,{action:'see',target:'extra'}]),undefined)
})

test('a success label followed by a missing result can guide diagnosis without training the next task',async t=>{
  const browser={kind:'server',command:['python','main.py'],usesModel:false,
    steps:[['click','Post'],['see','Saved'],['see','Receipt 18']].map(([action,target])=>({action,target,value:''}))}
  const x=await scenario(t,{browser,runs:[],replies:[edit('old','toast'),edit('toast','record')]})
  const [first,last]=episodes(x.evidence)
  assert.equal(first.result.state,'checked')
  assert.equal(first.result.additionalObservation,true)
  assert.deepEqual(first.result.after.effects,{actions:1,observations:2})
  assert.equal(first.result.lesson,undefined)
  assert.equal(last.result.lesson,0)
  assert.deepEqual(x.evidence.repairs.map(r=>r.status),['passed'])
  assert.equal(x.result.result.stage,'verified')
})

test('losing the interface before the first action must not replace a usable draft',async t=>{
  const browser={kind:'server',command:['python','main.py'],usesModel:false,
    steps:[['click','Search'],['see','Page 2']].map(([action,target])=>({action,target,value:''}))}
  const frame=(q,n)=>{
    const controls=n===2?[]:['Search']
    if(q.op==='open_service')return {controls,errors:n===1?['GET /theme.css returned 404']:[]}
    return n===2?{controls,trace:[{action:'click',target:'Search',ok:false}],assertions:0}:
      {controls,trace:[{action:'click',target:'Search',ok:true},
        {action:'see',target:'Page 2',ok:true,startedAt:50,observedAt:70}],assertions:1}
  }
  const x=await scenario(t,{browser,frame,runs:[],replies:[edit('old','empty'), 'recovered']})
  assert.equal(x.result.result.stage,'verified')
  assert.equal(x.prompts.length,2)
  const [rejected,retested]=episodes(x.evidence)
  assert.deepEqual(retested.before,rejected.before)
  assert.equal(rejected.result.lostControls,true)
  assert.equal(rejected.result.lesson,undefined)
  assert.deepEqual(x.evidence.repairs.map(e=>e.status),['passed'])
})

test('control loss excludes changed checks, restarts, incomplete counts and completed actions',()=>{
  const first={action:'click',target:'Send',value:''}
  const plan={kind:'server',usesModel:false,steps:[first,{action:'see',target:'Posted',value:''}]}
  const page=(opened,patch={})=>({kind:'server',status:'failed',usesModel:false,
    receipts:[{action:'browser',ok:false,assertions:0,controls:{opened,remaining:opened},...patch}]})
  assert.equal(lostInterface(plan,page(1),page(0)),true)
  for(const change of [{ok:true},{controls:undefined},{controls:{opened:1,remaining:0}},
    {assertions:1},{steps:[{...first,ok:true}]},{steps:[{...first,ok:false,target:'Cancel'}]},
    {steps:[{...first,ok:true},{...plan.steps[1],ok:false}]}]){
    assert.equal(lostInterface(plan,page(1),page(0,change)),false)
  }
  assert.equal(lostInterface(plan,page(0),page(0)),false)
  assert.equal(lostInterface(plan,page(1),{...page(0),status:'passed'}),false)
  assert.equal(lostInterface({...plan,steps:[...plan.steps,{action:'restart'}]},page(1),page(0)),false)
})

test('an entire server script proposed for an interactive page is never launched or taught',async t=>{
  const browser={kind:'server',command:['python','main.py'],usesModel:false,
    steps:[['click','Add'],['see','Total 7']].map(([action,target])=>({action,target,value:''}))}
  const frame=(q,n)=>q.op==='open_service'?{controls:['Add'],errors:n===1?['GET /calc.js returned 404']:[]}:
    {controls:['Add'],trace:[{action:'click',target:'Add',ok:true},
      {action:'see',target:'Total 7',ok:true,startedAt:50,observedAt:70}],assertions:1}
  const html='<button>Add</button>'
  const files={'page.html':html,'main.py':'old'}
  const script='import os\ndef serve():\n    return os.getcwd()'
  const change=JSON.stringify({path:'main.py',purpose:'Bind the requested route'})
  const x=await scenario(t,{files,browser,frame,runs:[],replies:[truncated,script,change,'new']})
  assert.equal(x.result.result.stage,'verified')
  assert.equal(x.cmd.length,2)
  assert.ok(x.cmd.every(f=>f['page.html']===html))
  assert.deepEqual(episodes(x.evidence)[1].result,{state:'unapplied',reason:'rejected'})
  assert.deepEqual(x.evidence.repairs.map(e=>e.status),['passed'])
})
