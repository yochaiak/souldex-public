import assert from 'node:assert/strict'
import {test} from 'node:test'
import {build} from 'vite'

// Exercise runProgram, the permission broker and the actual receipt parser.
// Only the native bridge is replaced. No project, browser or model starts.
const bundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'workflow-check-ipc',enforce:'pre',
  resolveId(name){if(name==='@tauri-apps/api/core')return '\0workflow-ipc'},
  load(id){
    if(id==='\0workflow-ipc')return 'export class Channel{}; export const invoke=(name,packet)=>globalThis.workflowIPC(name,packet.message)'
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'src/chat/workflowCheck.ts',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {runWorkflows,checkWorkflow,workflowFor,addRecheckUsage}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))
const files={'main.py':'print(42)'}
const step=(action,target,value='')=>({action,target,value})
const plan=(name,usesModel=false)=>({command:['python','main.py'],kind:'server',usesModel,
  steps:[step('click',name),step('see',name+' done')]})
const checks={ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
const version=plans=>({files,executionSuite:plans,executionPlan:plans.at(-1)})
const delivery={status:'done',delivered:true,truncated:false,inputTokens:11,outputTokens:3,
  startedAt:101,deliveredAt:120,wallMs:19}

function runtime(t,results=[]){
  const packets=[],receipts=[],usage=[]
  const controller=new AbortController()
  let index=0
  globalThis.workflowIPC=async(name,q)=>{
    packets.push([name,q])
    const next=results[index]??{}
    if(name==='studio'){
      if(q.op==='runtime_end')return {ok:true,outputs:results[index-1]?.outputs}
      if(q.op==='runtime_diagnostics')return {ok:true,output:next.log??''}
      assert.equal(q.op,'execute')
      if(q.action==='install')return {ok:true,exitCode:0,output:'',elapsedMs:1,...next.install}
      index++
      if(next.deny)throw Error('permission_denied')
      return {ok:true,exitCode:0,output:'',elapsedMs:1,...next.launch}
    }
    if(name==='infer'){
      if(q.op==='lend')return {type:'leased'}
      assert.equal(q.op,'release')
      return {type:'released',calls:results[index-1]?.calls??[delivery]}
    }
    assert.equal(name,'browser_tool')
    if(q.op==='close')return {ok:true}
    const frame={ok:true,blank:false,errors:[],controls:['Action'],image:'private screenshot',text:'Page'}
    if(q.op==='open_service')return frame
    assert.equal(q.op,'exercise')
    const opts=results[index-1]??{}
    const trace=q.steps.map(({action,target})=>({action,target,ok:true,
      ...(action==='see'?{startedAt:100,observedAt:140,lastReplyAt:Object.hasOwn(opts,'release')?opts.release:128}:{})}))
    if(opts.wrong)trace[0].target='Unrelated'
    if(opts.fail)trace[1].ok=false
    return {...frame,trace,assertions:opts.fail?0:1,errors:opts.fail?['Failed interaction']:[]}
  }
  t.after(()=>{delete globalThis.workflowIPC})
  const run={signal:controller.signal,model:'local',record:r=>receipts.push(r),onInference:c=>usage.push(c),phase(){}}
  return {run,packets,receipts,usage,controller,ops:op=>packets.map(([,q])=>q).filter(q=>q.op===op)}
}

test('ordered checks run in fresh sessions and forward each receipt and call exactly once',async t=>{
  const plans=[plan('Save',true),plan('Remove'),plan('Export',true)]
  const ipc=runtime(t)
  const result=await runWorkflows(files,plans,ipc.run)
  assert.equal(result.workflow,result.workflows[2])
  assert.equal(result.issue,'')
  assert.equal(result.progress,4+1+4+1+4)
  assert.equal(result.modelCalls,2)
  assert.deepEqual(result.workflows.map(w=>[w.status,w.modelCalls,w.calls.length]),
    [['passed',1,1],['passed',0,0],['passed',1,1]])
  const ids=ipc.ops('execute').map(q=>q.id)
  assert.equal(new Set(ids).size,3)
  assert.deepEqual(ipc.ops('runtime_end').map(q=>q.id),ids)
  assert.deepEqual(ipc.ops('lend').map(q=>q.id),[ids[0],ids[2]])
  assert.deepEqual(ipc.ops('release').map(q=>q.id),[ids[0],ids[2]])
  assert.deepEqual(ipc.ops('exercise').map(q=>q.steps),plans.map(p=>p.steps))
  assert.deepEqual(ipc.receipts.map(r=>r.action),['launch','browser','launch','browser','launch','browser'])
  assert.equal(ipc.usage.length,2)
  assert.ok(ipc.receipts.some(r=>r.image))
  assert.ok(!JSON.stringify(result).includes('private screenshot'))
})

test('first failure stops later leases and retains the full issue for repair but a bounded saved copy',async t=>{
  const plans=[plan('Save'),plan('Remove'),plan('Export',true)]
  const output='A'.repeat(1700)+'terminal fact'
  const ipc=runtime(t,[{}, {launch:{ok:false,exitCode:1,output}}])
  const result=await runWorkflows(files,plans,ipc.run)
  assert.equal(result.progress,4+1+1)
  assert.deepEqual(result.workflows.map(w=>w.ok),[true,false])
  assert.equal(result.workflow,result.workflows[1])
  assert.equal(result.workflow.issue.length,1000)
  assert.equal(result.issue,'python main.py exited 1\n'+output)
  assert.equal(ipc.ops('execute').length,2)
  assert.equal(ipc.ops('lend').length,0)
  assert.equal(workflowFor({...version(plans),report:result})?.status,'failed')
})

test('a wrong trace cannot pass or advance the suite even if the worker reported success',async t=>{
  const ipc=runtime(t,[{wrong:true}])
  const result=await runWorkflows(files,[plan('Read'),plan('Publish',true)],ipc.run)
  assert.equal(result.workflow.ok,false)
  assert.equal(result.issue,'Incomplete execution evidence')
  assert.equal(ipc.ops('execute').length,1)
  assert.equal(ipc.ops('lend').length,0)
})

test('contradictory installer output is never offered for autonomous repair',async t=>{
  const ipc=runtime(t,[{install:{ok:true,exitCode:126,output:'invalid version'}}])
  const result=await runWorkflows({...files,'requirements.txt':'click'},[plan('Read'),plan('Publish',true)],ipc.run)
  assert.equal(result.issue,'Incomplete execution evidence')
  assert.equal(result.workflow.ok,false)
  assert.deepEqual(ipc.ops('execute').map(q=>q.action),['install'])
})

test('no plan can borrow a local model response from an earlier check',async t=>{
  const ipc=runtime(t,[{},{calls:[]}])
  const plans=[plan('Search',true),plan('Summarize',true),plan('Export',true)]
  const result=await runWorkflows(files,plans,ipc.run)
  assert.deepEqual(result.workflows.map(w=>w.modelCalls),[1,0])
  assert.equal(result.workflow.status,'failed')
  assert.match(result.issue,/never completed/)
  assert.equal(ipc.ops('lend').length,2)
})

test('a serialized suite requires current evidence for every entry and the exact primary plan',async t=>{
  const v=version([plan('Save'),plan('Archive'),plan('Publish')])
  const report=await checkWorkflow(v,checks,runtime(t).run)
  assert.equal(report.ok,true)
  const saved=JSON.parse(JSON.stringify({...v,report}))
  assert.equal(workflowFor(saved)?.ok,true)
  for(const corrupt of [
    v=>delete v.report.workflows,
    v=>v.report.workflows.shift(),
    v=>v.report.workflows.reverse(),
    v=>v.report.workflows[0].receipts.pop(),
    v=>v.report.workflows[1].receipts[1].steps[1].ok=false,
    v=>v.report.workflows[1].status='pending',
    v=>v.executionSuite[0].steps[1].target='Changed',
    v=>v.executionPlan.steps[1].target='Not the final plan',
    v=>v.pendingMilestones=1
  ]){
    const bad=structuredClone(saved)
    corrupt(bad)
    assert.equal(workflowFor(bad),undefined,String(corrupt))
  }
})

test('incomplete projects preserve verified steps without declaring overall success',async t=>{
  const v={...version([plan('Save'),plan('Archive')]),pendingMilestones:2}
  const report=await checkWorkflow(v,checks,runtime(t).run)
  assert.deepEqual(report.workflows.map(w=>w.ok),[true,true])
  assert.equal(report.ok,false)
  assert.equal(workflowFor({...v,report})?.status,'unavailable')
})

test('a required install receipt and successful final audit cannot be inferred from passing interactions',async t=>{
  const v={...version([plan('Save'),plan('Archive')]),files:{...files,'requirements.txt':'# packages\nclick'}}
  const ipc=runtime(t)
  const report=await checkWorkflow(v,checks,ipc.run)
  assert.equal(workflowFor({...v,report})?.ok,true)
  assert.equal(report.workflows[0].receipts.shift().action,'install')
  assert.equal(workflowFor({...v,report}),undefined)
  const unfinished={...v,files:{'main.py':'def archive():\n    raise NotImplementedError()'}}
  const audited=await checkWorkflow(unfinished,checks,ipc.run)
  assert.equal(audited.ok,false)
  assert.equal(workflowFor({...unfinished,report:audited}).status,'failed')
})

test('replay charges all attempts once and keeps the first failed check inspectable',async t=>{
  const v=version([plan('First',true),plan('Second',true),plan('Third')])
  const ipc=runtime(t,[{}, {fail:true,calls:[{status:'failed',wallMs:2,inputTokens:7}]}])
  const report=await checkWorkflow(v,checks,ipc.run)
  const shown=workflowFor({...v,report})
  assert.equal(report.ok,false)
  assert.equal(shown.status,'failed')
  assert.equal(shown.calls.length,1)
  assert.deepEqual(report.workflows.map(w=>w.modelCalls),[1,0])
  assert.deepEqual(addRecheckUsage(undefined,shown),{runs:1,wallMs:shown.recheck.wallMs,
    calls:2,inputTokens:18,outputTokens:3,unmeteredCalls:1})
  assert.equal(ipc.ops('execute').length,2)
})

test('denial after a completed check preserves usage and prevents later execution',async t=>{
  const v=version([plan('First',true),plan('Second'),plan('Third',true)])
  const ipc=runtime(t,[{}, {deny:true}])
  const report=await checkWorkflow(v,checks,ipc.run)
  assert.deepEqual(report.workflows.map(w=>w.status),['passed','denied'])
  assert.equal(workflowFor({...v,report}).status,'denied')
  assert.equal(report.workflow.calls.length,0)
  assert.equal(addRecheckUsage(undefined,report.workflow).calls,1)
  assert.equal(ipc.ops('lend').length,1)
})

test('cancellation during release preserves measured calls and stops the remaining suite',async t=>{
  const ipc=runtime(t)
  const v=version([plan('First'),plan('Second',true),plan('Third',true)])
  const report=await checkWorkflow(v,checks,{...ipc.run,onInference:()=>ipc.controller.abort()})
  assert.equal(report.ok,false)
  assert.deepEqual(report.workflows.map(w=>w.status),['passed','cancelled'])
  assert.equal(workflowFor({...v,report}).status,'cancelled')
  assert.equal(addRecheckUsage(undefined,report.workflow).calls,1)
  assert.equal(ipc.ops('lend').length,1)
  assert.equal(ipc.ops('release').length,1)
})

test('invalid, missing or mismatched plans and unavailable model fail before a first lease',async t=>{
  const first=plan('First',true),last=plan('Last',true)
  const ipc=runtime(t)
  for(const invalid of [[],[first,{...last,command:['python','other.py']}],
    [first,{...last,kind:'static'}],[first,undefined]]){
    await assert.rejects(runWorkflows(files,invalid,ipc.run),/project_plan_invalid/)
  }
  const v=version([first,last])
  for(const broken of [{...v,executionPlan:first},{...v,executionPlan:undefined},
    {...v,executionSuite:[]},{...v,executionSuite:Array(13).fill(last)}]){
    const report=await checkWorkflow(broken,checks,ipc.run)
    assert.equal(report.ok,false)
  }
  assert.equal((await checkWorkflow(v,checks,{...ipc.run,model:''})).ok,false)
  assert.deepEqual(ipc.packets,[])
})

test('single plan replay and versions without execution retain their existing behavior',async t=>{
  const ipc=runtime(t)
  assert.equal(await checkWorkflow({files},checks,ipc.run),checks)
  const v={files,executionPlan:plan('Read',true)}
  const report=await checkWorkflow(v,checks,ipc.run)
  assert.equal(report.ok,true)
  assert.equal(report.workflows,undefined)
  assert.equal(report.workflow.recheck.suiteUsage,undefined)
  assert.equal(workflowFor({...v,report}).ok,true)
  assert.equal(addRecheckUsage(undefined,report.workflow).calls,1)
  assert.equal(ipc.ops('execute').length,1)
})

test('model work lost in transit is charged and cannot certify a visible result',async t=>{
  const ipc=runtime(t,[{calls:[{...delivery,delivered:false,deliveredAt:undefined}]}])
  const result=await runWorkflows(files,[plan('Compose',true)],ipc.run)
  assert.equal(result.workflow.ok,false)
  assert.equal(result.modelCalls,0)
  assert.equal(result.workflow.calls[0].outputTokens,3)
  assert.match(result.issue,/delivery to the application was unconfirmed/)
  assert.doesNotMatch(result.issue,/never completed/)
})

test('an unconfirmed reply does not hide the actual browser failure',async t=>{
  const ipc=runtime(t,[{fail:true,calls:[{...delivery,delivered:false}]}])
  const result=await runWorkflows(files,[plan('Compose',true)],ipc.run)
  assert.equal(result.workflow.ok,false)
  assert.match(result.issue,/delivery to the application was unconfirmed/)
  assert.match(result.issue,/Failed interaction/)
})

test('an optimistic result without an eligible browser reply cannot certify inference',async t=>{
  for(const release of [undefined,null,0,100,141,121.5]){
    const ipc=runtime(t,[{release}])
    const result=await runWorkflows(files,[plan('Process',true)],ipc.run)
    assert.equal(result.workflow.ok,false)
    assert.equal(result.modelCalls,1)
    assert.equal(result.workflow.calls.length,1)
    assert.equal(ipc.ops('release').length,1)
    assert.match(result.issue,/server reply/)
  }
})

test('a streamed result may reach the browser before the final transport receipt',async t=>{
  const ipc=runtime(t,[{release:110}])
  const result=await runWorkflows(files,[plan('Process',true)],ipc.run)
  assert.equal(result.workflow.ok,true)
  const prior=structuredClone(result.workflow)
  delete prior.receipts.at(-1).steps[1].lastReplyAt
  const saved={files,executionPlan:plan('Process',true),report:{...checks,workflow:prior}}
  assert.equal(workflowFor(saved)?.ok,true)
})

test('live multi-action evidence preserves all attempts and counts usage once',async t=>{
  const api={checkWorkflow,workflowFor,addRecheckUsage}
  const request=plan('Store',true)
  request.steps.push(step('click','Export'),step('see','Export done'))
  const a={...delivery,startedAt:110,deliveredAt:162,wallMs:52}
  const b={...delivery,startedAt:210,deliveredAt:270,wallMs:60}
  const lost={...b,delivered:false};delete lost.deliveredAt
  const retry={...b,startedAt:272,deliveredAt:276,wallMs:4}
  const examples=[
    ['normal',[a,b],280,true],
    ['local additional action',[a],180,true],
    ['lost in second action',[a,lost],280,false],
    ['lost and retried',[a,lost,retry],280,true],
    ['lost background call ends later',[a,{...lost,wallMs:280}],280,true],
    ['lost at exact rounded edge',[a,{...lost,wallMs:80}],280,true],
    ['lost at exact start',[a,{...lost,startedAt:200}],280,true],
    ['first delivery cannot certify second',[a,b],180,false],
    ['preserve streaming',[a,b],225,true],
    ['multiple successful calls',[a,b,retry],280,true],
    ['multiple successful calls in first, second local',[a,{...a,startedAt:165,deliveredAt:170}],180,true],
  ]
  for(const [label,calls,lastReplyAt,ok] of examples){
    const ipc=runtime(t,[{calls}]),invoke=globalThis.workflowIPC
    globalThis.workflowIPC=async(name,msg)=>{
      const reply=await invoke(name,msg)
      if(name==='browser_tool'&&msg.op==='exercise'){
        Object.assign(reply.trace[1],{startedAt:100,observedAt:190,lastReplyAt:180})
        Object.assign(reply.trace[3],{startedAt:200,observedAt:290,lastReplyAt})
        reply.assertions=2
      }
      return reply
    }
    const v={files,executionPlan:request}
    const report=await api.checkWorkflow(v,checks,ipc.run)
    const workflow=report.workflow
    assert.equal(workflow.ok,ok,label)
    assert.equal(report.ok,ok,label)
    assert.equal(workflow.modelCalls,calls.filter(x=>x.delivered).length,label)
    assert.equal(workflow.calls.length,calls.length,label)
    assert.equal(ipc.usage.length,calls.length,label)
    assert.equal(ipc.ops('release').length,1,label)
    assert.equal(ipc.ops('execute').length,1,label)
    const cost=api.addRecheckUsage(undefined,workflow)
    assert.equal(cost.calls,calls.length,label)
    assert.equal(cost.outputTokens,3*calls.length,label)
    assert.equal(cost.inputTokens,11*calls.length,label)
    if(label==='lost in second action')assert.match(workflow.issue,/delivery to the application was unconfirmed/)
    assert.equal(api.workflowFor(JSON.parse(JSON.stringify({...v,report})))?.ok,ok,label)
  }
})



test('two saved actions cannot share a copied delivery window',()=>{
  const command=['node','service.js']
  const steps=[
    {action:'click',target:'Add',ok:true},
    {action:'see',target:'First',ok:true,startedAt:100,observedAt:190,lastReplyAt:180},
    {action:'click',target:'Send',ok:true},
    {action:'see',target:'Second',ok:true,startedAt:200,observedAt:290,lastReplyAt:280}
  ]
  const executionPlan={kind:'server',usesModel:true,command,steps:steps.map(({action,target})=>step(action,target))}
  const call=(startedAt,deliveredAt)=>({...delivery,purpose:'application',startedAt,deliveredAt,wallMs:deliveredAt-startedAt})
  const saved={files,executionPlan,report:{ok:true,workflow:{
    kind:'server',usesModel:true,checkedAt:315,status:'passed',issue:'',ok:true,modelCalls:2,
    calls:[call(110,170),call(210,270)],
    receipts:[{action:'launch',ok:true,command,exitCode:0,elapsedMs:10},
      {action:'browser',ok:true,command:[],assertions:2,steps,elapsedMs:200}]
  }}}
  const accepts=(edit=()=>{})=>{
    const v=structuredClone(saved)
    const w=v.report.workflow
    edit(w.receipts.at(-1).steps,w.calls,w)
    return workflowFor(v)?.ok===true
  }
  assert.ok(accepts())
  assert.ok(accepts(s=>{delete s[1].lastReplyAt;delete s[3].lastReplyAt}))
  assert.ok(accepts(s=>s[3].startedAt=190))
  assert.ok(accepts((s,c,w)=>{c.pop();w.modelCalls--})) // The last action can be local.
  for(const i of [1,3]){
    const j=4-i
    assert.ok(!accepts(s=>delete s[i]))
    assert.ok(!accepts(s=>{delete s[i].startedAt;delete s[i].observedAt;delete s[i].lastReplyAt}))
    assert.ok(!accepts(s=>delete s[i].lastReplyAt))
    assert.ok(!accepts(s=>s[i]={...s[j],target:s[i].target}))
    assert.ok(!accepts((s,c)=>c[(i-1)/2]={...c[(j-1)/2]}))
    assert.ok(!accepts((s,c,w)=>{
      const lost=c[(i-1)/2]
      lost.delivered=false
      delete lost.deliveredAt
      w.modelCalls--
    }))
  }
})

test('only bounded numeric output counts survive a fresh server check, with no verification credit',async t=>{
  const outputs={files:4,sources:2,data:1,empty:1}
  const ipc=runtime(t,[{fail:true,outputs:{...outputs,name:'Private detail'}}])
  const result=await runWorkflows(files,[plan('Save')],ipc.run)
  assert.equal(ipc.ops('runtime_end').length,1)
  assert.equal(ipc.ops('runtime_end')[0].observeOutputs,true)
  assert.equal(result.workflow.ok,false)
  assert.deepEqual(result.workflow.outputs,outputs)
  assert.doesNotMatch(JSON.stringify(result),/Private detail/)
  assert.equal(result.progress,3)
})

test('an inconclusive output count cannot be changed to zero or block a valid interaction',async t=>{
  for(const outputs of [undefined,null,{},{files:1,data:1,sources:1,empty:0},
    {files:0,data:-1,sources:0,empty:0},{files:1,data:0,sources:0,empty:4096},
    {files:1.5,data:1,sources:0,empty:0}]){
    const ipc=runtime(t,[{outputs}])
    const result=await runWorkflows(files,[plan('Read')],ipc.run)
    assert.equal(result.workflow.ok,true)
    assert.equal(result.workflow.outputs,undefined)
  }
})

test('failed launches and non-server checks close without requesting a workspace inventory',async t=>{
  const outputs={files:1,data:0,sources:1,empty:0}
  const ipc=runtime(t,[{outputs,launch:{ok:false,exitCode:1,output:'NameError'}}])
  const failure=await runWorkflows(files,[plan('Start')],ipc.run)
  assert.equal(failure.workflow.ok,false)
  assert.equal(ipc.ops('runtime_end')[0].observeOutputs,undefined)
  assert.equal(failure.workflow.outputs,undefined)
  const other=runtime(t,[{outputs}])
  const result=await runWorkflows(files,[{...plan('Read'),kind:'command',steps:[]}],other.run)
  assert.equal(other.ops('runtime_end')[0].observeOutputs,undefined)
  assert.equal(result.workflow.outputs,undefined)
})
