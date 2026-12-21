import type {RepairDecision,RepairTactic,RepairProfile} from './executionSoul'
import type {CallUsage} from './kinds'
import type {Turn} from './pantheon'
import type {ExecutionPlan} from './executionPlan'
import type {WorkflowEvidence} from './workflowCheck'
import type {Receipt} from './execution'

// All indices are local to one assistant message. No path, identity, raw
// text or hash. This evidence is never a RepairEvent and cannot train routing.
export type ObservedCheck = {
  outputs?:WorkflowEvidence['outputs']
  deliveryOnMiss?:true
  effects?:Effects
  stage:'files'|'syntax'|'program'|'review'|'verified'
  receipts:[number,number] // half-open. A static check can have zero runtime receipts.
}
type Purpose='project_patch'|'project_file'|'project_replan'
type Prompt={purpose:Purpose,bytes:number,call?:number,truncated?:true}
export type RepairContext={
  prompts:Prompt[]
  execution?:RepairProfile['execution']
  context?:{usesModel:boolean,hasFurtherSteps?:boolean}
  change?:{operation:'edit'|'rewrite',created:boolean,previousLines:number,nextLines:number,removedSpan:number,addedSpan:number}
  target?:{source:'missing'|'complete'|'excerpt',language?:RepairProfile['language'],retargeted:boolean,trace:boolean,feedback:boolean}
}
export type RepairResult=
  | {state:'unapplied',reason:'truncated'|'limit'|'rejected'|'interrupted'|'unavailable'}
  | {state:'unverified',receipts:[number,number]}
  | {state:'checked',after:ObservedCheck,lesson?:number,additionalObservation?:true,lostControls?:true}
export type RecordedDecision=RepairDecision & {
  // Executor order is part of the decision. Without the original actions
  // a replay cannot distinguish an unavailable operation from a veto.
  candidates?:RepairTactic[]
  episode?:RepairContext & {v:1,before:ObservedCheck,result:RepairResult}
}

type Cursor=Pick<CallUsage,'purpose'|'truncated'> & {index:number}
export type RepairCursor=()=>Cursor|undefined

export function repairLanguage(path:string):RepairProfile['language']{
  if(path==='requirements.txt')return 'manifest'
  if(/\.py$/i.test(path))return 'python'
  if(/\.[cm]?[jt]sx?$/i.test(path))return 'javascript'
  if(/\.(?:html?|css)$/i.test(path))return 'markup'
  return 'other'
}

// Validate the join with the actual message ledger. A missing cursor does
// not imply zero cost, and a generic context limit does not prove truncation.
export async function observePrompt(context:RepairContext|undefined,cursor:RepairCursor|undefined,
  purpose:Purpose,turns:Turn[],send:()=>Promise<string>){
  if(!context)return send()
  const encoder=new TextEncoder()
  const row:Prompt={purpose,bytes:turns.reduce((n,t)=>n+encoder.encode(t.content).length,0)}
  context.prompts.push(row)
  const expected=(cursor?.()?.index??-1)+1
  try{return await send()}
  finally{
    const entry=cursor?.()
    if(entry?.index===expected&&entry.purpose===purpose){
      row.call=expected
      if(entry.truncated===true)row.truncated=true
    }
  }
}

// Record pre-action conditions separately from outcomes. A plan can be
// different in the next milestone. An unknown prefix is not a final step.
export function repairContext(plan:ExecutionPlan,workflow?:WorkflowEvidence):RepairContext{
  const context:NonNullable<RepairContext['context']>={usesModel:plan.usesModel}
  const last=workflow?.receipts.at(-1)
  const steps=last?.steps
  if(workflow?.status==='failed'&&workflow.kind===plan.kind&&workflow.usesModel===plan.usesModel&&
      last?.action==='browser'&&!last.ok&&steps?.length&&steps.at(-1)?.ok===false&&
      !plan.steps.some(s=>s.action==='restart')&&steps.every((s,i)=>
        s.ok===(i<steps.length-1)&&s.action===plan.steps[i]?.action&&s.target===plan.steps[i].target))
    context.hasFurtherSteps=steps.length<plan.steps.length
  return {prompts:[],context,execution:plan.kind}
}

// Exact outer line span, not an edit count. Two distant changes include
// the untouched lines in between. Keep no code, path or reusable content.
export function changeSpan(previous:string|undefined,next:string,operation:'edit'|'rewrite'){
  const lines=(body?:string)=>body?body.split('\n'):[]
  const a=lines(previous),b=lines(next)
  const n=Math.min(a.length,b.length)
  let prefix=0,suffix=0
  while(prefix<n&&a[prefix]===b[prefix])prefix++
  while(suffix<n-prefix&&a[a.length-1-suffix]===b[b.length-1-suffix])suffix++
  const kept=prefix+suffix
  return {operation,created:previous===undefined,previousLines:a.length,nextLines:b.length,
    removedSpan:a.length-kept,addedSpan:b.length-kept}
}

// A clicked control is reachable. Timed new observations distinguish
// page changes from controls, never prove success. Positions are local
// to this plan. Do not compare across plans, restarts or saved transcripts.
type Effects={actions:number,observations:number}
function timedEffects(trace:NonNullable<Receipt['steps']>,assertions:number):Effects|undefined{
  let action=-1,actions=0,observations=0,count=0
  for(const [i,step] of trace.entries()){
    if(!step.ok)break
    if(['click','press','select'].includes(step.action))action=i
    else if(step.action!=='see')action=-1
    else if(step.startedAt!==undefined||step.observedAt!==undefined){
      const {startedAt:start,observedAt:end}=step
      if(action===-1||!start||!end||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start)return
      actions|=1<<action
      observations|=1<<i
      count++
    }
  }
  if(count<=assertions)return {actions,observations}
}
export function visibleEffects(plan:ExecutionPlan,w?:WorkflowEvidence):Effects|undefined{
  const page=w?.receipts.at(-1),trace=page?.steps
  if(!w||w.kind!==plan.kind||w.usesModel!==plan.usesModel||page?.action!=='browser'||
     !trace||trace.length>plan.steps.length||plan.steps.length>24||
     plan.steps.some(s=>s.action==='restart')||!Number.isSafeInteger(page.assertions))return
  for(const [i,step] of trace.entries()){
    const spec=plan.steps[i]
    const scoped=(spec.action==='see'||spec.action==='gone')&&/^#[a-zA-Z_][\w-]*$/.test(spec.target)&&
      spec.value.trim()&&spec.value!=='slow'
    if(step.action!==spec.action||step.target!==spec.target||step.expectedText!==(scoped?spec.value:undefined)||
      !step.ok&&(i!==trace.length-1||page.ok))return
  }
  return timedEffects(trace,page.assertions??0)
}

// Qualify the current failed observation and reconstruct it from an old
// checked episode. All positively credited assertions must be timed results
// of an actual preceding interaction. An untimed success, restart, reload,
// incompatible trace or missing before-state is an unknown context.
export function checkedBrowserEffect(page:Receipt|undefined,witness:Effects|undefined):boolean|undefined{
  const trace=page?.steps,assertions=page?.assertions
  if(!page||page.action!=='browser'||page.ok!==false||!witness||!Array.isArray(trace)||!trace.length||trace.length>24||
    typeof assertions!=='number'||!Number.isSafeInteger(assertions)||assertions<0)return
  const last=trace.at(-1)
  const diagnostic=typeof page.output==='string'?page.output.split(/\r?\nVisible controls /u,1)[0].split(/\r?\n/u):[]
  const issue=/^Step (\d+) failed: see(?: .*?)?$/u.exec(diagnostic[0]??'')
  if(last?.ok!==false||last.action!=='see'||
    !issue||Number(issue[1])!==trace.length||diagnostic.slice(1).some(line=>line&&line!=='The requested interaction did not reach its expected visible result.')||
    Array.from(trace).some((s,i)=>!s||s.ok!==(i<trace.length-1)||!['fill','click','press','select','see','gone'].includes(s.action)||
      typeof s.target!=='string'||!s.target.trim())||
    !trace.some(s=>s.ok&&['click','press','select'].includes(s.action)))return
  const observed=timedEffects(trace,assertions)
  if(!observed||observed.actions!==witness.actions||observed.observations!==witness.observations||
    trace.reduce((n,_,i)=>n+((observed.observations>>>i)&1),0)!==assertions)return
  return observed.observations!==0
}

export function gainedEffect(before?:Effects,after?:Effects){
  return !!before&&!!after&&(before.actions&after.actions)===before.actions&&
    (before.observations&after.observations)===before.observations&&
    after.observations!==before.observations
}

// A different error can mean the page disappeared. Limit this local
// backtrack to an empty interface before the first demanded interaction.
// A page that removed its controls after a successful action is unrelated.
export function lostInterface(plan:ExecutionPlan,prior?:WorkflowEvidence,next?:WorkflowEvidence){
  const first=plan.steps[0]
  if(!first||!['fill','click','press','select'].includes(first.action)||
     plan.steps.some(s=>s.action==='restart')||prior?.kind!==plan.kind||next?.kind!==plan.kind||
     prior.status!=='failed'||next.status!=='failed')return false
  const a=prior.receipts.at(-1),b=next.receipts.at(-1)
  if(a?.action!=='browser'||a.ok||b?.action!=='browser'||b.ok||
     !a.controls||a.controls.opened<1||a.controls.remaining<1||
     b.controls?.opened!==0||b.controls.remaining!==0||b.assertions!==0)return false
  const steps=b.steps
  return !steps?.length||steps.length===1&&steps[0].ok===false&&
    steps[0].action===first.action&&steps[0].target===first.target
}
