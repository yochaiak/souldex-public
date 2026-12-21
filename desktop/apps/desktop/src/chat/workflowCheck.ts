import {deliveredCall,interactionIssue,runProgram,type ExecutionResult,type Receipt,type RunContext} from './execution'
import {parseExecution,splitChecks,type ExecutionPlan} from './executionPlan'
import {positiveTestCount,testRunner} from './executionTestEvidence'
import {projectAudit} from './projectAudit'
import {distinctWorkflow,sameEntry} from './projectMilestones'
import type {CallUsage,CheckResult,Files,Locale,Version} from './kinds'

export type WorkflowEvidence={
  outputs?:ExecutionResult['outputs']
  status:'passed'|'failed'|'denied'|'cancelled'|'unavailable'
  ok:boolean
  checkedAt:number
  kind:ExecutionPlan['kind']
  usesModel:boolean
  modelCalls:number
  issue:string
  receipts:Omit<Receipt,'image'>[]
  calls:CallUsage[]
  recheck?:{model?:string;wallMs:number;suiteUsage?:UsageTotals}
}
type UsageTotals={calls:number;inputTokens:number;outputTokens:number;unmeteredCalls:number}
export type RecheckUsage=UsageTotals&{runs:number;wallMs:number}
function usageTotals(calls:CallUsage[]):UsageTotals{
  const totals={calls:calls.length,inputTokens:0,outputTokens:0,unmeteredCalls:0}
  for(const row of calls){
    if(row.inputTokens==null||row.outputTokens==null)totals.unmeteredCalls++
    totals.inputTokens+=row.inputTokens??0
    totals.outputTokens+=row.outputTokens??0
  }
  return totals
}
export function addRecheckUsage(previous:RecheckUsage|undefined,workflow:WorkflowEvidence){
  if(!workflow.recheck)return previous
  const totals={...previous??{runs:0,wallMs:0,...usageTotals([])}}
  const usage=workflow.recheck.suiteUsage??usageTotals(workflow.calls)
  totals.runs++
  totals.wallMs+=workflow.recheck.wallMs
  totals.calls+=usage.calls
  totals.inputTokens+=usage.inputTokens
  totals.outputTokens+=usage.outputTokens
  totals.unmeteredCalls+=usage.unmeteredCalls
  return totals
}

function observed(plan:ExecutionPlan,receipts:Receipt[],calls:CallUsage[],modelCalls:number,needsInstall=false){
  if(!receipts.length||receipts.some(r=>r.ok!==true||!['browser','restart'].includes(r.action)&&r.exitCode!==0))return false
  const delivered=calls.filter(deliveredCall).length
  if(delivered!==modelCalls||(plan.usesModel?delivered<1:calls.length>0))return false
  let index=0
  for(const [part,segment] of splitChecks(plan).entries()){
    if(part){
      const saved=receipts[index++]
      if(saved?.action!=='restart'||!Number.isSafeInteger(saved.stored)||(saved.stored??0)<1)return false
    }
    if(plan.kind!=='static'){
      if(receipts[index]?.action==='install')index++
      else if(needsInstall)return false
      const run=receipts[index++]
      if(!run||run.action!==(plan.kind==='server'?'launch':'run')||
        !plan.command.length||JSON.stringify(run.command)!==JSON.stringify(plan.command)||
        run.action==='run'&&testRunner(plan.command)&&!positiveTestCount(run.testPasses))return false
    }
    if(plan.kind==='server'||plan.kind==='static'){
      const view=receipts[index++]
      if(view?.action!=='browser'||!Number.isSafeInteger(view.assertions)||(view.assertions??0)<1)return false
      if(segment.steps.length&&(view.steps?.length!==segment.steps.length||segment.steps.some(({action,target,value},i)=>{
        const step=view.steps?.[i]
        const scoped=(action==='see'||action==='gone')&&/^#[a-zA-Z_][\w-]*$/.test(target)&&value.trim()&&value!=='slow'
        return !step||step.ok!==true||step.action!==action||step.target!==target||step.expectedText!==(scoped?value:undefined)
      })))return false
    }
  }
  if(index!==receipts.length)return false
  return !plan.usesModel||plan.kind!=='server'||!interactionIssue(receipts.filter(r=>r.action==='browser'),calls)
}

// Keep only this execution's receipts. Raw screenshots and successful
// output already belong to the source turn and can be large or sensitive.
export function workflowEvidence(result:ExecutionResult,plan:ExecutionPlan,receipts:Receipt[],usage:CallUsage[]):WorkflowEvidence{
  const ok=result.ok===true&&!result.issue&&observed(plan,receipts,usage,result.modelCalls)
  return {
    ...(result.outputs&&plan.kind==='server'?{outputs:result.outputs}:{}),
    ok,status:ok?'passed':'failed',checkedAt:Date.now(),kind:plan.kind,usesModel:plan.usesModel,
    issue:result.issue.slice(0,1000),modelCalls:result.modelCalls,
    receipts:receipts.map(({image,output,...row})=>({...row,command:row.command.slice(),
      steps:row.steps?.map(s=>({...s})),...(!row.ok&&output?{output:output.slice(-1000)}:{})})),
    calls:usage.map(call=>({...call})),
  }
}

// A suite is the ordered history of checks against one entry point. Validate
// the entire list before any executable action, even when replaying a save.
function validateSuite(plans:ExecutionPlan[]){
  if(!Array.isArray(plans)||!plans.length)throw Error('project_plan_invalid')
  const checked=Array.from(plans,parseExecution)
  if(checked.some(p=>!sameEntry(p,checked[0])))throw Error('project_plan_invalid')
  return checked
}
export function savedPlans(version:Version){
  const primary=parseExecution(version.executionPlan)
  if(version.executionSuite===undefined)return [primary]
  // The roadmap currently supports at most twelve increments. A corrupted
  // save cannot multiply the number of installations and model leases.
  if(!Array.isArray(version.executionSuite)||version.executionSuite.length>12)throw Error('project_plan_invalid')
  const plans=validateSuite(version.executionSuite)
  if(JSON.stringify(primary)!==JSON.stringify(plans.at(-1)))throw Error('project_plan_invalid')
  return plans
}
type WorkflowRun={
  workflow:WorkflowEvidence,workflows:WorkflowEvidence[],progress:number,issue:string,modelCalls:number
}
const incomplete='Incomplete execution evidence'
function interrupted(plan:ExecutionPlan,receipts:Receipt[],calls:CallUsage[],error:unknown,signal:AbortSignal){
  const reason=error instanceof Error?error.message:String(error)
  const workflow=workflowEvidence({ok:false,issue:'',progress:0,modelCalls:calls.filter(deliveredCall).length},
    plan,receipts,calls)
  workflow.status=signal.aborted?'cancelled':reason==='permission_denied'?'denied':'unavailable'
  return workflow
}

// The caller owns the journal so a declined or interrupted replay can still
// account for every attempt. Ordinary execution errors propagate to the task.
async function executeSuite(files:Files,plans:ExecutionPlan[],run:RunContext,workflows:WorkflowEvidence[]):Promise<WorkflowRun>{
  run.signal.throwIfAborted()
  if(!run.model&&plans.some(p=>p.usesModel))throw Error('runtime_inference')
  let progress=0,modelCalls=0
  for(const plan of plans){
    const receipts:Receipt[]=[],calls:CallUsage[]=[]
    let result:ExecutionResult
    try{
      result=await runProgram(files,plan,{...run,
        record:r=>{receipts.push(r);run.record(r)},
        onInference:row=>{calls.push(row);run.onInference(row)}
      })
      run.signal.throwIfAborted()
    }catch(error){
      workflows.push(interrupted(plan,receipts,calls,error,run.signal))
      throw error
    }
    // A contradictory status must never be used as a repairable failure.
    const invalid=receipts.some(r=>r.action==='install'?(!Number.isInteger(r.exitCode)||r.ok!==(r.exitCode===0)):
      (r.action==='launch'||r.action==='run')&&r.ok&&r.exitCode!==0)
    const workflow=workflowEvidence(invalid?{...result,ok:false,issue:incomplete}:result,plan,receipts,calls)
    if(!workflow.ok&&!workflow.issue)workflow.issue=incomplete
    // Crossing a proven plan boundary counts once. A failed run cannot
    // catch up with a later plan simply by reaching its own final step.
    progress+=Number(workflows.length>0)+result.progress
    modelCalls+=result.modelCalls
    workflows.push(workflow)
    if(!workflow.ok)return {workflows,workflow,progress,issue:invalid?incomplete:result.issue||incomplete,modelCalls}
  }
  return {workflows,workflow:workflows[workflows.length-1],progress,issue:'',modelCalls}
}

export async function runWorkflows(files:Files,plans:ExecutionPlan[],run:RunContext):Promise<WorkflowRun>{
  return executeSuite(files,validateSuite(plans),run,[])
}

function matches(plan:ExecutionPlan,w:WorkflowEvidence){
  return w?.kind===plan.kind&&w.usesModel===plan.usesModel&&Array.isArray(w.receipts)&&Array.isArray(w.calls)
}
function verified(plan:ExecutionPlan,w:WorkflowEvidence,needsInstall:boolean){
  return matches(plan,w)&&w.status==='passed'&&w.ok===true&&w.issue===''&&
    observed(plan,w.receipts,w.calls,w.modelCalls,needsInstall)
}
const unfinished='Planned milestones remain unfinished.'
function pending(version:Version){
  return version.pendingMilestones!==undefined&&version.pendingMilestones!==0
}

// A successful final check cannot replace missing earlier receipts. Failures
// can stop the suite early, including before the first launch was approved.
export function workflowFor(version:Version){
  const w=version.report?.workflow,history=version.report?.workflows
  if(!w)return
  try{
    const plans=savedPlans(version)
    if(w.status!=='passed'){
      if(w.ok===false&&plans.some(p=>matches(p,w)))return w
      return
    }
    const needsInstall=!!version.files?.['requirements.txt']?.replace(/#.*$/gm,'').trim()
    if(pending(version)||!verified(plans[plans.length-1],w,needsInstall))return
    if(version.executionSuite!==undefined||history!==undefined){
      if(!Array.isArray(history)||history.length!==plans.length||
         !plans.every((plan,i)=>verified(plan,history[i],needsInstall)))return
    }
    return w
  }catch{return}
}

// For display only. A partial version can have real earlier checks even
// though the whole project is unfinished. Stop at the first missing or
// contradictory record and never transfer a run between different plans.
export function verifiedPrefix(version:Version,passed:ExecutionPlan[]){
  const prefix:WorkflowEvidence[]=[]
  try{
    const report=version.report
    if(!passed.length||!report?.workflow)return prefix
    const plans=savedPlans(version)
    const checks=report.workflows??(plans.length===1?[report.workflow]:[])
    if(!Array.isArray(checks)||plans.length!==passed.length||checks.length>plans.length)return prefix
    const install=!!version.files['requirements.txt']?.replace(/#.*$/gm,'').trim()
    // Rechecking a partial version records the successful run but marks
    // the overall check unavailable because later steps are still pending.
    const recorded=(plan:ExecutionPlan,w:WorkflowEvidence)=>verified(plan,w,install)||
      (pending(version)&&matches(plan,w)&&w.status==='unavailable'&&!w.ok&&!!w.recheck&&
        w.issue===unfinished&&observed(plan,w.receipts,w.calls,w.modelCalls,install))
    for(const [i,plan] of plans.entries()){
      if(JSON.stringify(plan)!==JSON.stringify(parseExecution(passed[i]))||
        plans.slice(0,i).some(p=>!distinctWorkflow(p,plan))||!recorded(plan,checks[i]))break
      if(i===plans.length-1){
        if(pending(version)){
          if(!recorded(plan,report.workflow))break
        }else if(!report.ok||!workflowFor(version)?.ok)break
      }
      prefix.push(checks[i])
    }
  }catch{ /* Keep only the validated prefix. */ }
  return prefix
}

export function workflowMessage(w:WorkflowEvidence|undefined,locale:Locale){
  const he=locale==='he'
  if(!w)return he?'ההרצה עדיין לא אומתה.':'This version has no verified run yet.'
  if(w.status==='denied')return he?'ההרצה לא אושרה.':'You declined this check.'
  if(w.status==='cancelled')return he?'הבדיקה הופסקה.':'The check was stopped.'
  if(w.status==='unavailable')return he?'לא ניתן היה להשלים את ההרצה.':'The run couldn’t finish.'
  if(w.status!=='passed'||!w.ok)return he?'בדיקת ההרצה נכשלה.':'The run failed verification.'
  if(w.kind==='command'||w.kind==='library')return he?'פקודת הפרויקט הושלמה בהצלחה.':'The project command succeeded.'
  return he?'רצף הפעולות שנבדק בממשק עבר בהצלחה.':'The tested interactions passed.'
}

// This is a replay in a fresh disposable copy. It cannot propose edits,
// change the task or learn from a previous chat. Usage belongs to this
// recheck, separate from the original turn that produced the version.
export async function checkWorkflow(version:Version,report:CheckResult,context:RunContext):Promise<CheckResult>{
  if(!version.executionPlan){
    if(version.executionSuite===undefined&&!pending(version))return report
    return {...report,staticOK:report.ok,ok:false,workflow:undefined,workflows:undefined}
  }
  const started=performance.now()
  const workflows:WorkflowEvidence[]=[]
  const {model,signal}=context
  let workflow:WorkflowEvidence
  try{
    signal.throwIfAborted()
    const plans=savedPlans(version)
    if(!report.ok&&(report.kind!=='none'||report.errors.some(e=>e!=='no_supported_files')))
      throw Error('static_check_failed')
    workflow=(await executeSuite(version.files,plans,context,workflows)).workflow
    signal.throwIfAborted()
    const gaps=workflow.ok?projectAudit(version.files):[]
    if(gaps.length)workflow={...workflow,ok:false,status:'failed',issue:gaps.join('\n').slice(0,1000)}
    else if(workflow.ok&&pending(version))
      workflow={...workflow,ok:false,status:'unavailable',issue:unfinished}
  }catch(error){
    const last=workflows.at(-1)
    workflow=last&&!last.ok?last:interrupted(version.executionPlan,[],[],error,signal)
  }
  const usedModel=workflow.usesModel||workflows.some(item=>item.usesModel)
  // Each proof keeps only its own model calls. The replay meter counts
  // all calls once, including those before a later failure or cancellation.
  workflow={...workflow,recheck:{wallMs:Math.round(performance.now()-started),...(usedModel&&model?{model}:{}),
    ...(workflows.length>1?{suiteUsage:usageTotals(workflows.flatMap(w=>w.calls))}:{})}}
  const result={...report,staticOK:report.ok,ok:workflow.ok&&(report.ok||report.kind==='none'),workflow}
  if(version.executionSuite!==undefined)result.workflows=workflows
  else delete result.workflows
  return result
}
