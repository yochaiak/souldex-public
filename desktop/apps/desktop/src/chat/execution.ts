// The model describes an argv and observable checks. Permission choices,
// workspace identity and network routing are owned by the application.
import {browserTool,modelLease,models,studio,uid,type Frame} from './tools'
import {withApproval,type ApprovalRequired} from './permissions'
import {previewTree,safeText} from './projectFiles'
import type {CallUsage,Files} from './kinds'

import {parseExecution,splitChecks,type ExecutionPlan} from './executionPlan'
import {positiveTestCount,testPasses,testRunner} from './executionTestEvidence'
import {readPackageEvidence,type PackageScriptEvidence} from './packageScripts'
export type Action='launch'|'run'|'install'|'discover'
export type {ExecutionPlan} from './executionPlan'
import {readImportEvidence,type ImportEvidence} from './projectDependencies'
type Result={importEvidence?:unknown,packageScript?:unknown,ok:boolean,exitCode:number,output:string,elapsedMs:number,peakRssBytes?:number}
type Discovery=Result&{tools:Record<string,string>,installed:string[],packages:string[]}
export type Receipt={
  action:Action|'browser'|'restart',stored?:number,command:string[],ok:boolean,elapsedMs:number,exitCode?:number,peakRssBytes?:number,testPasses?:number,
  controls?:{opened:number,remaining:number},importEvidence?:ImportEvidence,packageScript?:PackageScriptEvidence,
  output?:string,steps?:Frame['trace'],assertions?:number,image?:string,layout?:string[]
}
export type RunContext={
  signal:AbortSignal,model:string,phase:(en:string,he:string)=>void,
  record:(event:Receipt)=>void,onInference:(usage:CallUsage)=>void
}
const clean=(s:string)=>s.replace(/\b[0-9a-f]{32}\b/gi,'[private]').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ')
function recordResult(action:Action,command:string[],data:Result,files:Files={}){
  const output=clean(data.output).slice(-2400)
  // A process can print an arbitrary diagnostic. Only the supervisor's
  // separate field can carry corroboration. It confers no install authority.
  const evidence=action==='launch'&&data.ok===false&&data.exitCode===1&&
    readImportEvidence(data.importEvidence)
  const passes=action==='run'&&data.ok===true&&data.exitCode===0?testPasses(command,data.output,files):undefined
  return {action,command,...(evidence?{importEvidence:evidence}:{}),...(passes!==undefined?{testPasses:passes}:{}),
    ok:data.ok,output:safeText(output)?output:'Output withheld',exitCode:data.exitCode,
    elapsedMs:data.elapsedMs,peakRssBytes:data.peakRssBytes}
}

// An explicitly authored direct package script needs no environment or
// package installer. Native resolves the full manifest again on approval.
// A successful build additionally requires independently observed outputs.
export async function runPackageScript(files:Files,command:string[],w:RunContext):Promise<Receipt>{
  const id=uid()
  const end=()=>studio({op:'runtime_end',id})
  const cancel=()=>{void end().catch(()=>{})}
  w.signal.throwIfAborted()
  w.signal.addEventListener('abort',cancel,{once:true})
  try{
    w.phase('Running the local package script','הרצת פקודת החבילה המקומית')
    const packet={op:'execute',id,action:'run',command,files}
    const result=await withApproval<Result>(ticket=>studio<Result|ApprovalRequired>(ticket?{...packet,ticket}:packet),w.signal)
    const evidence=readPackageEvidence(result.packageScript,command,files)
    const receipt:Receipt={...recordResult('run',command,result,files),packageScript:evidence}
    if(!evidence){
      receipt.ok=false
      receipt.output='Could not verify the resolved package script.'
    }else if(result.ok&&result.exitCode===0&&evidence.kind==='test'){
      receipt.testPasses=testPasses(evidence.command,result.output,files)
      if(!positiveTestCount(receipt.testPasses)){
        receipt.ok=false
        receipt.output='The test script did not verify any passing tests.\n'+(receipt.output??'')
      }
    }else if(result.ok&&result.exitCode===0&&evidence.kind==='build'&&!evidence.artifacts?.length){
      receipt.ok=false
      receipt.output='No nonempty build artifacts were independently verified.'
    }
    if(result.exitCode!==0)receipt.ok=false
    w.record(receipt)
    return receipt
  }finally{
    w.signal.removeEventListener('abort',cancel)
    await end()
  }
}

export async function environment(w:RunContext){
  w.phase('Checking local tools','בדיקת הכלים המקומיים')
  w.signal.throwIfAborted()
  const id=uid()
  const [discovered,available]=await Promise.all([
    studio<Discovery>({op:'execute',id,action:'discover',command:[]}),models()
  ])
  w.signal.throwIfAborted()
  if(!discovered.ok||!available.includes(w.model))throw Error('runtime_unavailable')
  w.record(recordResult('discover',[],discovered))
  const facts='Detected locally '+JSON.stringify({tools:discovered.tools,models:available,selected:w.model})+
    '. Only Python standard library or Node built-ins are preinstalled in a fresh copy. Use browser-native assets. '+
    'Prefer built-in facilities over framework dependencies. Only list directly required packages in requirements.txt. The following is an availability catalog, never a list to install: '+discovered.packages.join(', ')+
    '. No CDN, hosted fonts, external scripts, npm installation or build tools. Only one local listener and process during checks. No child processes, shell or reloaders. '+
    'Use python or node with an entry script. Servers must bind 127.0.0.1 and read PORT from the environment with a standalone fallback. Serve the page and API from one origin at /. Use relative fetch URLs. Browser checks read the main page only, no frame navigation, workers, WebSockets, cookies or credential headers. HTTP responses are buffered. Use bounded JSON and polling for progress. Models are available to the backend via a local HTTP API.'
  const inference=' For inference, read LOCAL_MODEL (fallback '+w.model+') and the full OLLAMA_HOST environment variable, including its path prefix. Append the route to that base URL. Fall back to http://127.0.0.1:11434 only when absent. '+
    'Supported local Ollama HTTP API: GET /api/tags or POST /api/chat with model, messages and stream false. Read message.content. Allow 210 seconds for a buffered read. For structured data use format "json", specify the exact JSON shape in messages, parse and validate the result before use. Report failures without invented output. No credentials or admin endpoints.'
  return {facts,inference,packages:discovered.packages}
}

// Keep this in sync with the preview worker. Reject an unsupported step
// anywhere in the plan before installing packages or leasing a model.
const previewKeys=new Set(['Enter','Escape','Tab','Space','Backspace','Delete','ArrowDown',
  'ArrowLeft','ArrowRight','ArrowUp','Home','End','PageUp','PageDown'])
function validateExercise(plan:ExecutionPlan){
  if((plan.kind!=='server'&&plan.kind!=='static')||!plan.steps.length)return
  const seen=new Set<string>()
  for(const {action,target,value} of parseExecution(plan).steps){
    if(action==='press'&&!previewKeys.has(value))throw Error('project_plan_invalid')
    if(action==='restart')seen.clear()
    if(action!=='see'&&action!=='gone')continue
    const scoped=/^#[a-zA-Z_][\w-]*$/.test(target)&&value.trim()&&value!=='slow'
    const expected=scoped?value:target
    const key=JSON.stringify([scoped?target:'',expected])
    if(expected.trim().length<2||action==='gone'&&!seen.has(key))throw Error('project_plan_text')
    if(action==='see')seen.add(key)
  }
}

// Match complete Chromium geometry diagnostics only. Keep links, scripts,
// security errors and unfamiliar formats out of the diagnostic path.
const svgLengths=new Map([
  ['svg',['x','y','width','height']],['rect',['x','y','width','height','rx','ry']],
  ['circle',['cx','cy','r']],['ellipse',['cx','cy','rx','ry']],['line',['x1','x2','y1','y2']]
])
function svgGeometry(error:string){
  const match=/^(?:Error: )?<([a-z]+)> attribute (\w+): ([\w ()']+), "[\w.,%+() …-]{0,100}"\.$/.exec(error)
  if(!match||/(?:permission|denied|blocked|policy|csp|sandbox)/i.test(error))return false
  const [,tag,attr,message]=match
  if(message==='Expected length')return svgLengths.get(tag)?.includes(attr)===true
  if(tag==='path'&&attr==='d')return ['Expected number','Expected path command',
    "Expected moveto path command ('M' or 'm')","Expected arc flag ('0' or '1')"].includes(message)
  return message==='Expected number'&&(tag==='svg'&&attr==='viewBox'||
    (tag==='polyline'||tag==='polygon')&&attr==='points')
}
function diagnosticExercise(view:Frame,plan:ExecutionPlan){
  // A full error buffer may already have dropped a more serious diagnostic.
  return view.blank===false&&plan.steps.length>0&&view.errors.length>0&&view.errors.length<12&&
    view.errors.every(svgGeometry)
}

// Measurements describe the same bounded control list as this frame. They
// can guide a repair, but are neither execution errors nor proof of success.
function layoutNotes(view:Frame&{layout?:string[]}){
  if(!Array.isArray(view.layout))return []
  return view.layout.slice(0,3).filter(row=>{
    if(!safeText(row)||row.length>160||/[\n\r]/.test(row))return false
    const index=Number(/^Control ([1-9]\d?) /.exec(row)?.[1])
    return index<=view.controls.length
  }).map(clean)
}

async function checkPage(id:string,plan:ExecutionPlan,files:Files,w:RunContext,restored=false){
  const began=performance.now()
  const site=previewTree(files)
  if(plan.kind==='static'&&!site)return {ok:false,issue:'Missing browser entry index.html',progress:0}
  w.phase('Testing the interface','בדיקת הממשק')
  try{
    let view=await browserTool(plan.kind==='server'?{op:'open_service',session:id}:
      {op:'open',files:site!.assets,width:1120,height:760})
    w.signal.throwIfAborted()
    const opened=view.controls.length
    const opening=[...view.errors]
    const diagnostic=diagnosticExercise(view,plan)
    if(!view.blank&&(!opening.length||diagnostic)){
      if(plan.steps.length){
        const steps=plan.steps.map(s=>!plan.usesModel&&s.action==='see'&&s.value==='slow'?{...s,value:''}:s)
        try{view=await browserTool({op:'exercise',steps})}
        catch(error){
          if(!diagnostic||!(error instanceof Error)||error.message!=='preview_failed')throw error
          opening.unshift('The browser failed during the planned interaction.')
        }
      }else view=await browserTool({op:'inspect'})
    }
    w.signal.throwIfAborted()
    // Keep the first frame even if the worker returns only new messages.
    // Prioritize the failed action before the bounded diagnostic excerpt.
    const errors=[...opening.slice(0,1)]
    const failed=view.trace?.findIndex(step=>!step.ok)??-1
    if(view.trace&&failed>=0){
      const step=view.trace[failed]
      const label='Step '+(failed+1)+' failed: '+step.action+' '+step.target.slice(0,96)
      errors.push(view.errors.find(line=>line.startsWith(label))??label)
    }
    errors.push(...view.errors,...opening.slice(1))
    if(view.blank)errors.push('Empty browser view')
    // A new browser context cannot inherit local state. The first successful
    // assertion after a cold start must match the earlier submitted value.
    const persisted=restored&&view.trace?.[0]?.ok&&view.trace[0].action==='see'&&view.trace[0].target===plan.steps[0]?.target
    const assertions=(view.assertions??Number(!!view.inspection?.changed))+Number(!!persisted)
    if(plan.steps.length&&(!assertions||view.trace?.length!==plan.steps.length||view.trace.some(s=>!s.ok)))
      errors.push('The requested interaction did not reach its expected visible result.')
    if(!plan.steps.length&&!view.inspection?.changed)errors.push('No visible change after interacting with the page.')
    const issue=clean([...new Set(errors)].join('\n')).slice(0,1000)
    const diagnostics=issue&&plan.kind==='server'?
      await studio<{ok:boolean,output:string,peakRssBytes?:number}>({op:'runtime_diagnostics',id}).catch(()=>undefined):undefined
    w.signal.throwIfAborted()
    const log=diagnostics?.ok&&diagnostics.output?clean(diagnostics.output).slice(-1100):''
    const layout=layoutNotes(view)
    const caption=layout.length?'Measured layout\n'+layout.join('\n')+'\n':''
    const raw=clean((issue?issue+'\n':'')+(log?'Server output\n'+log+'\n':'')+
      'Visible controls '+JSON.stringify(view.controls).slice(0,420)+'\n'+(caption+view.text).slice(0,420))
    const output=safeText(raw)?raw:'Output withheld'
    w.record({action:'browser',command:[],ok:!issue,elapsedMs:Math.round(performance.now()-began),
      peakRssBytes:diagnostics?.peakRssBytes,output,steps:view.trace,
      controls:{opened,remaining:view.controls.length},
      assertions:diagnostic?0:assertions,image:view.image,...(layout.length?{layout}:{})})
    return {ok:!issue,issue:issue?output:'',progress:diagnostic?0:view.trace?.filter(s=>s.ok).length??0,
      steps:view.trace,assertions,diagnostic}
  }finally{
    await browserTool({op:'close'}).catch(()=>{})
  }
}

// CLI flags override PORT in most development servers. Bind the sandbox to
// that exact port, preserving argv and refusing reserved or ambiguous ports.
export function launchOptions(command:string[]):{port?:number}{
  const ports:number[]=[]
  for(const [i,arg] of command.entries()){
    const inline=/^--port=(.*)$/.exec(arg)
    if(!inline&&arg!=='--port'&&arg!=='-p')continue
    const value=inline?inline[1]:command[i+1]
    if(!/^\d{1,5}$/.test(value)||Number(value)<1024||Number(value)>65535)throw Error('runtime_port')
    ports.push(Number(value))
  }
  if(new Set(ports).size>1)throw Error('runtime_port')
  return ports.length?{port:ports[0]}:{}
}

// Metadata from a single clean server shutdown, never a pass condition.
// No paths or contents leave the disposable directory.
export type OutputCounts={files:number,sources:number,data:number,empty:number}
function readCounts(value:unknown):OutputCounts|undefined{
  if(!value||typeof value!=='object')return
  const {files,sources,data,empty}=value as OutputCounts
  if([files,sources,data,empty].every(n=>Number.isSafeInteger(n)&&n>=0)&&
      sources+data<=files&&files+empty<=4096)return {files,sources,data,empty}
}
export type ExecutionResult={ok:boolean,issue:string,progress:number,modelCalls:number,outputs?:OutputCounts}
export function deliveredCall(row:CallUsage){
  return row.purpose==='application'&&row.status==='done'&&row.delivered===true&&row.truncated===false&&
    Number.isSafeInteger(row.outputTokens)&&(row.outputTokens??0)>0
}

// A startup probe and a change on the page are independent observations.
// Count a browser workflow only when a complete local request took place
// between a control action and its new visible result. This is a necessary
// condition, not proof of the semantic correctness of the model's answer.
export function interactionCall(steps:Frame['trace'],calls:CallUsage[],mode:'saved'|'live'|'timing'='saved'){
  const time=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
  return !!steps?.some(({ok,action,startedAt,observedAt,lastReplyAt})=>ok&&action==='see'&&
    time(startedAt)&&time(observedAt)&&calls.some(row=>deliveredCall(row)&&
      time(row.startedAt)&&time(row.deliveredAt)&&startedAt<=row.startedAt&&
      row.startedAt<=row.deliveredAt&&row.deliveredAt<=observedAt&&
      // A browser response released before inference even began cannot
      // carry its outcome. A streamed reply can precede terminal delivery.
      // Historical receipts lack this bound. Live execution requires it.
      (mode==='timing'||(mode==='saved'&&lastReplyAt===undefined)||
       (time(lastReplyAt)&&row.startedAt<=lastReplyAt&&lastReplyAt<=observedAt))))
}

// Several effects can follow one click, and an entirely local action
// can follow a model action. Check each trigger for contradictory proof
// without demanding one model call per observation.
type Trace=NonNullable<Frame['trace']>
type ActionWindow={steps:Trace,start:number,end:number}
const incomplete='Incomplete execution evidence'
const untimed='No local model request completed between a user action and its new visible result.'
const disconnected='No server reply could be linked to the new browser result. Check that the interface waits for the response.'
const unconfirmed='Local model generated a reply but delivery to the application was unconfirmed. Check the client read timeout and response handling.'
export function interactionIssue(parts:{steps?:Trace,assertions?:number}[],calls:CallUsage[],fresh=false):string{
  const time=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0
  // A legacy receipt never carries a release timestamp. Do not mix
  // timestamped and historical entries within the same saved workflow.
  const bounded=fresh||parts.some(p=>p.steps?.some(s=>s?.lastReplyAt!==undefined))
  const windows:ActionWindow[]=[]
  let last=0
  for(const {steps,assertions} of parts){
    if(!steps||!Number.isSafeInteger(assertions))return incomplete
    let group:ActionWindow|undefined,trigger='',credited=0
    for(const [i,step] of steps.entries()){
      if(!step||!step.ok)return incomplete
      const {action,startedAt:start,observedAt:end,lastReplyAt:reply}=step
      if(action!=='see'&&action!=='gone'){
        group=undefined
        trigger=['click','press','select'].includes(action)?action:''
      }
      if(start===undefined&&end===undefined&&reply===undefined){
        // A repeated observation or an unchanged selection can be untimed.
        // A blur echo is also deliberately untimed before a reload.
        if(action==='see'&&trigger&&trigger!=='select'&&steps[i-1]?.action===trigger&&
           steps[i+1]?.action!=='reload')return incomplete
        continue
      }
      if(action!=='see'||!trigger||!time(start)||!time(end)||end<start||
         (group?group.start!==start||end<last:start<last))return incomplete
      if(bounded&&(!time(reply)||reply>end))return disconnected
      if(!group){
        group={steps:[],start,end}
        windows.push(group)
      }
      if(group.steps.some(s=>s.target===step.target&&s.expectedText===step.expectedText))return incomplete
      group.steps.push(step)
      group.end=last=end
      credited++
    }
    if(credited>(assertions??0))return incomplete
  }

  // A single local lease serves requests serially. Millisecond ties are
  // possible; duplicated nonzero delivery intervals are not.
  const spans=new Set<string>()
  for(const call of calls){
    if(!call)return incomplete
    if(!deliveredCall(call))continue
    const {startedAt:start,deliveredAt:end}=call
    if(!time(start)||!time(end)||end<start)return incomplete
    const key=start+'-'+end
    if(end>start&&spans.has(key))return incomplete
    spans.add(key)
  }
  let linked=false
  for(const {steps,start,end} of windows){
    if(interactionCall(steps,calls,bounded?'live':'saved')){linked=true;continue}
    // Only associate an otherwise unconfirmed attempt strictly inside the
    // action. Do not infer failure from a local step or millisecond tie.
    const inside=calls.filter(c=>time(c.startedAt)&&start<c.startedAt&&c.startedAt<end)
    if(interactionCall(steps,inside,'timing'))return disconnected
    // wallMs is rounded, so leave a millisecond on either side. A
    // background failure that finishes later is ambiguous.
    if(inside.some(c=>c.purpose==='application'&&c.status==='done'&&c.delivered===false&&
       c.truncated===false&&(c.outputTokens??0)>0&&time(c.startedAt)&&
       Number.isSafeInteger(c.wallMs)&&c.wallMs>=0&&c.startedAt+c.wallMs<end-1))return unconfirmed
  }
  return linked?'':windows.some(w=>interactionCall(w.steps,calls,'timing'))?disconnected:untimed
}

// A complete delivery during a failed assertion helps isolate the failing
// boundary. It is deliberately disjoint from interactionCall and never
// counts towards observed workflow success or grants any new authority.
export function deliveryOnMiss(steps:Frame['trace'],calls:CallUsage[]){
  const last=steps?.at(-1),action=steps?.at(-2),window=last?.missed
  if(!last||last.ok!==false||last.action!=='see'||!action?.ok||
     !['click','press','select'].includes(action.action)||!window)return false
  const valid=(t:unknown):t is number=>typeof t==='number'&&Number.isSafeInteger(t)&&t>0
  return valid(window.begin)&&valid(window.end)&&window.end>window.begin&&
    calls.some(row=>deliveredCall(row)&&valid(row.startedAt)&&valid(row.deliveredAt)&&
      window.begin<=row.startedAt&&row.startedAt<=row.deliveredAt&&row.deliveredAt<=window.end)
}
// Include only bounded adapter observations. Never include model-generated
// keys, values, prompts or a guessed pairing when multiple requests overlap.
export function missedResponseHint(calls:CallUsage[]){
  const [row]=calls
  if(calls.length!==1||!deliveredCall(row)||typeof row.formatRequested!=='boolean')return ''
  const names={object:'a JSON object',array:'a JSON array',scalar:'a JSON scalar',
    non_json:'not a strict JSON value',empty:'empty'}
  if(!row.responseShape||!Object.hasOwn(names,row.responseShape))return ''
  return ' The complete buffered output was '+names[row.responseShape]+
    (row.formatRequested?' with':' without')+' JSON mode. Check the caller’s expected format.'
}

export async function runProgram(files:Files,plan:ExecutionPlan,w:RunContext):Promise<ExecutionResult>{
  const id=uid()
  let leased=false,modelCalls=0
  const parts:{steps:Trace,assertions:number}[]=[]
  const calls:CallUsage[]=[]
  let outputs:OutputCounts|undefined,observed=false
  const end=(inspect=false)=>studio<{ok:boolean,outputs?:unknown}>({
    op:'runtime_end',id,...(inspect?{observeOutputs:true}:{})})
  const cancel=()=>{void end().catch(()=>{})}
  const request=async(action:Action,command:string[])=>{
    const packet={op:'execute',id,action,command,files,...(action==='launch'?launchOptions(command):{})}
    const result=await withApproval<Result>(ticket=>studio<Result|ApprovalRequired>(ticket?{...packet,ticket}:packet),w.signal)
    const event=recordResult(action,command,result,files)
    w.record(event)
    return event
  }
  let progress=0,issue='',diagnostic=false
  w.signal.throwIfAborted()
  validateExercise(plan)
  w.signal.addEventListener('abort',cancel,{once:true})
  try{
    for(const [index,segment] of splitChecks(plan).entries()){
      if(index>0){
        w.signal.throwIfAborted()
        w.phase('Restarting with saved data','הפעלה מחדש עם הנתונים שנשמרו')
        const began=performance.now()
        const stored=await studio<{ok:boolean,stored:number}>({op:'runtime_store',id})
        const ok=stored.ok&&Number.isSafeInteger(stored.stored)&&stored.stored>0
        w.record({action:'restart',command:[],ok,stored:stored.stored,elapsedMs:Math.round(performance.now()-began)})
        if(!ok){issue='No eligible saved data was available to verify after restart.';break}
        progress++
      }
      if(plan.kind!=='static'){
        if(!plan.command.length)return {ok:false,issue:'No executable check was planned.',progress,modelCalls}
        if(files['requirements.txt']?.replace(/#.*$/gm,'').trim()){
          w.phase('Installing project dependencies','התקנת תלויות בפרויקט')
          const install=await request('install',[])
          if(!install.ok||install.exitCode!==0)return {ok:false,issue:'requirements.txt — '+install.output,progress,modelCalls}
        }
        progress++
        if(plan.usesModel&&!leased){
          w.signal.throwIfAborted()
          await modelLease(id,w.model)
          leased=true
        }
        const launch=plan.kind==='server'
        w.phase(launch?'Starting the local app':'Running the project',launch?'הפעלת האפליקציה המקומית':'הרצת הפרויקט')
        const run=await request(launch?'launch':'run',plan.command)
        if(!run.ok||run.exitCode!==0){issue=plan.command.join(' ')+' exited '+run.exitCode+'\n'+run.output;break}
        if(!launch&&testRunner(plan.command)&&!positiveTestCount(run.testPasses)){
          issue='The planned test command did not verify any passing tests.\n'+run.output
          break
        }
      }
      progress++
      if(plan.kind==='static'||plan.kind==='server'){
        const check=await checkPage(id,segment,files,w,index>0)
        observed=plan.kind==='server'&&!plan.steps.some(s=>s.action==='restart')
        if(check.steps)parts.push({steps:check.steps,assertions:check.assertions})
        diagnostic=!!check.diagnostic
        progress+=check.progress
        issue=check.issue
        if(issue)break
      }
    }
  }finally{
    w.signal.removeEventListener('abort',cancel)
    try{
      const inspect=observed&&!w.signal.aborted
      const stopped=await end(inspect)
      if(inspect&&stopped?.ok===true)outputs=readCounts(stopped.outputs)
    }finally{
      if(leased){
        calls.push(...await modelLease(id))
        for(const row of calls){
          w.onInference(row)
          if(deliveredCall(row))modelCalls++
        }
      }
    }
  }
  w.signal.throwIfAborted()
  // A clean model completion can still be lost in transit. Keep its
  // expense and any primary fault, but don't misdiagnose an unused API or
  // let an apparently successful browser response stand in for delivery.
  if(plan.usesModel&&!modelCalls&&calls.some(row=>row.purpose==='application'&&
      row.status==='done'&&row.truncated===false&&row.delivered===false&&(row.outputTokens??0)>0)){
    issue=issue?unconfirmed+'\n'+issue:unconfirmed
  }else if(plan.usesModel&&(!issue||diagnostic)){
    const missing=!modelCalls?'The workflow never completed a request to the selected local model.':
      plan.kind==='server'?interactionIssue(parts,calls,true):''
    if(missing)issue=issue?missing+'\n'+issue:missing
  }
  return {ok:!issue,issue,progress,modelCalls,...(outputs?{outputs}:{})}
}
