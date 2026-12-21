// Only the local journal holds ownership and provenance. The optimizer
// receives a bounded sequence of fixed-vocabulary, checked repair events.
import {editBoundary} from './editMemory'
import {repairHistory,sameRepairProfile,validRepairProfile,validRepairEvent,type RepairEvent,type RepairProfile,type ProfiledRepair,type RepairExperience,type RepairTransition} from './executionSoul'
import type {Conversation,Message} from './kinds'
import {checkedBrowserEffect,type ObservedCheck,type RecordedDecision} from './repairEpisode'
import {projectVerifier} from './soulPolicy'

const setting='souldex.transfer.v1'
export type Sharing={enabled:boolean,since:number}
export function transferSettings():Sharing{
  try{
    const saved=localStorage.getItem(setting)
    if(saved===null)return {enabled:true,since:0}
    const {enabled,since}=JSON.parse(saved)
    if(typeof enabled==='boolean'&&Number.isSafeInteger(since)&&since>=0)return {enabled,since}
  }catch{ /* no storage, no transfer */ }
  return {enabled:false,since:0}
}
export function setTransfer(s:Sharing){
  localStorage.setItem(setting,JSON.stringify(s))
  index=new WeakMap()
}

// Cache by immutable answer, not project. Eligibility and both cutoffs are
// reapplied on every access. An old entry cannot revive a deleted source.
type Lesson={event:RepairEvent,profile?:RepairProfile,decision:RecordedDecision}
let index=new WeakMap<Message,Lesson[]>()
function checked(m:Message,check:ObservedCheck){
  const rows=m.execution,span=check?.receipts
  if(!Array.isArray(rows)||!Array.isArray(span)||span.length!==2)return false
  const [start,end]=span
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||end>rows.length)return false
  // A syntax error can stop execution before the first command.
  if(check.stage==='syntax')return start===end
  if((check.stage!=='program'&&check.stage!=='verified')||start===end)return false
  for(let i=start;i<end;i++){
    const r=rows[i]
    if(!r||r.action==='discover'||typeof r.ok!=='boolean'||check.stage==='verified'&&!r.ok)return false
  }
  return true
}
function lessons(m:Message){
  const prior=index.get(m)
  if(prior)return prior
  const kept:Lesson[]=[]
  if(!Array.isArray(m.repairDecisions)||!Array.isArray(m.repairs))return kept
  for(const [i,e] of m.repairs.entries()){
    if(!validRepairEvent(e))continue
    const matches=m.repairDecisions.filter(d=>{
      const r=d?.episode?.result
      return d?.episode?.v===1&&r?.state==='checked'&&r.lesson===i
    })
    const d=matches[0],episode=d?.episode,r=episode?.result
    if(matches.length!==1||d.mode!=='auto'||d.kind!==e.kind||d.tactic!==e.tactic||
      !Array.isArray(d.candidates)||!d.candidates.includes(e.tactic)||!episode?.change||
      r?.state!=='checked'||r.additionalObservation||r.lostControls||!r.after||
      !checked(m,episode.before)||!checked(m,r.after)||episode.before.stage==='verified'||
      episode.before.receipts[1]>r.after.receipts[0]||
      (e.status==='passed')!==(r.after.stage==='verified'))continue
    const profile=d.profile
    const observed=episode.target
    // Only a profile matching the measured source and execution context
    // may qualify a strategy for a new task. Older checked events retain
    // their original, unqualified role. Never infer a profile from a path
    // or from a model-generated explanation in the saved conversation.
    const qualified=validRepairProfile(profile)&&profile.stage===episode.before.stage&&
      profile.execution===episode.execution&&profile.usesModel===episode.context?.usesModel&&
      !!observed&&observed.retargeted===false&&profile.language===observed.language&&profile.target===observed.source&&
      (profile.v===1||e.kind==='expectation'&&
        checkedBrowserEffect(m.execution?.[episode.before.receipts[1]-1],episode.before.effects)===profile.browserEffect)
    kept.push({event:e,decision:d,...(qualified?{profile}:{})})
  }
  index.set(m,kept)
  return kept
}

// A retained syntax-to-command advance can supply a reusable context
// only after the exact observed state is followed by a complete check.
// Rejected attempts can be interposed, but a different before receipt
// identifies a different state. Progress is never a flat repair event.
type CheckedTransition={route:RepairTransition,event:RepairEvent,completion:RepairEvent}
function checkedTransitions(m:Message,cutoff:number,end:number):CheckedTransition[]{
  const rows=lessons(m).filter(({event})=>event.at>cutoff&&event.at<=end)
  const transitions:CheckedTransition[]=[]
  for(const [index,first] of rows.entries()){
    const episode=first.decision.episode!
    const advance=episode.result
    if(first.event.kind!=='syntax'||first.event.status!=='progress'||!first.profile||
      first.profile.stage!=='syntax'||first.profile.execution!=='command'||first.profile.usesModel||
      episode.before.stage!=='syntax'||advance.state!=='checked'||advance.after.stage!=='program'||
      !m.execution?.slice(...advance.after.receipts).some(r=>r.ok===false))continue
    const at=JSON.stringify(advance.after)
    const tail=rows.slice(index+1).filter(row=>row.profile?.stage==='program'&&row.profile.execution==='command'&&
      !row.profile.usesModel&&row.event.at>=first.event.at&&JSON.stringify(row.decision.episode?.before)===at)
    const completions=tail.filter(row=>row.event.status==='passed'&&row.decision.episode?.result.state==='checked'&&
      row.decision.episode.result.after.stage==='verified')
    if(completions.length!==1)continue
    const complete=completions[0]
    // Both learning and downstream failure credit belong to the same
    // actual completed path and the same checked diagnostic family.
    for(const row of tail.slice(0,tail.indexOf(complete)+1)){
      if(row.event.kind!==complete.event.kind||row.event.status==='progress'||row.event.at>complete.event.at)continue
      transitions.push({event:row.event,completion:complete.event,route:{v:1,event:row.event.id,
        completion:complete.event.id,origin:{kind:'syntax',tactic:first.event.tactic,profile:first.profile}}})
    }
  }
  return transitions
}

function sameEvent(a:RepairEvent,b:RepairEvent|undefined){
  return !!b&&a.id===b.id&&a.v===b.v&&a.at===b.at&&a.kind===b.kind&&a.tactic===b.tactic&&a.status===b.status
}

function qualifiedTransitions(rows:CheckedTransition[],accepted:RepairEvent[]){
  const ids=new Map(accepted.map(e=>[e.id,e]))
  const transitions=new Map<string,RepairTransition>(),ambiguous=new Set<string>()
  for(const {route:row,event,completion} of rows){
    if(!sameEvent(event,ids.get(row.event))||!sameEvent(completion,ids.get(row.completion))||
      completion.status!=='passed'||event.at>completion.at)continue
    const earlier=transitions.get(row.event)
    if(earlier&&(earlier.completion!==row.completion||earlier.origin.tactic!==row.origin.tactic||
      !sameRepairProfile(earlier.origin.profile,row.origin.profile)))ambiguous.add(row.event)
    else transitions.set(row.event,row)
  }
  return accepted.flatMap(({id})=>transitions.has(id)&&!ambiguous.has(id)?[transitions.get(id)!]:[])
}

function qualifiedProfiles(rows:Lesson[],accepted:RepairEvent[]):ProfiledRepair[]{
  const ids=new Map(accepted.map(e=>[e.id,e]))
  const profiles=new Map<string,RepairProfile>(),conflicting=new Set<string>()
  for(const {event,profile} of rows){
    if(!profile||!sameEvent(event,ids.get(event.id)))continue
    const earlier=profiles.get(event.id)
    if(earlier&&!sameRepairProfile(earlier,profile))conflicting.add(event.id)
    else profiles.set(event.id,profile)
  }
  return accepted.flatMap(({id})=>profiles.has(id)&&!conflicting.has(id)?[{id,profile:profiles.get(id)!}]:[])
}

export function localRepairProfiles(messages:readonly Message[],history:RepairEvent[],model:string){
  const accepted=new Set(history.map(e=>e.id))
  const rows=messages.flatMap(m=>m.role==='assistant'&&m.state==='done'&&m.model===model&&
    Array.isArray(m.repairs)&&m.repairs.some(e=>e&&accepted.has(e.id))?lessons(m):[])
  return qualifiedProfiles(rows,history)
}

export function localRepairTransitions(c:Conversation,history:RepairEvent[],model:string,now=Date.now()){
  if(c.origin||!c.id||!c.selected||c.model!==model)return []
  const start=editBoundary(c),verify=projectVerifier(c,now)
  if(!Number.isSafeInteger(start)||start<0)return []
  const rows:CheckedTransition[]=[]
  for(let i=start+1;i<c.messages.length;i++){
    const m=c.messages[i],q=c.messages[i-1]
    if(m.role!=='assistant'||m.state!=='done'||m.model!==model||m.objective?.phase!=='complete'||
      !Array.isArray(m.repairs)||!m.repairs.length)continue
    const version=verify(q,m)
    if(version)rows.push(...checkedTransitions(m,c.cutoff??0,version.created))
  }
  return qualifiedTransitions(rows,history)
}

export function prepareTransfer(chats:Conversation[]){
  if(!transferSettings().enabled||!window.requestIdleCallback)return
  let i=0,j=0,handle=0
  const run=(deadline:IdleDeadline)=>{
    if(!transferSettings().enabled)return
    while(i<chats.length&&deadline.timeRemaining()>2){
      const c=chats[i]
      if(c.origin||c.policy!=='auto'||j>=c.messages.length){i++;j=0;continue}
      j=Math.max(j,editBoundary(c))
      const m=c.messages[j++]
      if(m?.role==='assistant'&&m.state==='done'&&m.repairs?.length)lessons(m)
    }
    if(i<chats.length)handle=window.requestIdleCallback(run)
  }
  handle=window.requestIdleCallback(run)
  return ()=>window.cancelIdleCallback(handle)
}

export function sharedRepairExperience(chats:Conversation[],target:Conversation,model:string,
  settings=transferSettings(),now=Date.now()):RepairExperience{
  if(settings.enabled!==true||target.origin||target.policy!=='auto'||!target.id||!model||target.model!==model||
     !Number.isSafeInteger(settings.since)||settings.since<0)return {repairs:[],profiles:[]}
  const sources:Pick<Message,'role'|'model'|'repairs'>[]=[]
  const checked:Lesson[]=[]
  const routes:CheckedTransition[]=[]
  for(const c of chats){
    if(c.policy!=='auto'||c.id===target.id||c.origin||!c.id||!c.selected)continue
    const start=editBoundary(c)
    if(!Number.isSafeInteger(start)||start<0)continue
    let verify:ReturnType<typeof projectVerifier>|undefined
    for(let i=start+1;i<c.messages.length;i++){
      const m=c.messages[i],q=c.messages[i-1],objective=m.objective
      if(m.role!=='assistant'||m.state!=='done'||m.model!==model||!m.repairs?.length||
         m.undo||q.role!=='user'||q.undo||!q.id||!m.id||q.id===m.id||
         !objective||objective.phase!=='complete'||!Array.isArray(objective.steps)||
         !objective.steps.includes('project'))continue
      // The source edit boundary already restricted the pairs above.
      verify??=projectVerifier({...c,model,editBoundary:0},now)
      const version=verify(q,m)
      if(!version)continue
      const rows=lessons(m).filter(({event:e})=>e.status!=='progress'&&e.at>(c.cutoff??0)&&e.at<=version.created)
      if(rows.length){
        sources.push({role:'assistant',model,repairs:rows.map(r=>r.event)})
        checked.push(...rows)
        routes.push(...checkedTransitions(m,Math.max(c.cutoff??0,target.cutoff??0,settings.since),version.created))
      }
    }
  }
  const repairs=repairHistory(sources,model,Math.max(target.cutoff??0,settings.since),now)
    .map(({v,id,at,kind,tactic,status})=>({v,id,at,kind,tactic,status}))
  const transitions=qualifiedTransitions(routes,repairs)
  return {repairs,profiles:qualifiedProfiles(checked,repairs),...(transitions.length?{transitions}:{})}
}

export function sharedRepairs(chats:Conversation[],target:Conversation,model:string,
  settings=transferSettings(),now=Date.now()){
  return sharedRepairExperience(chats,target,model,settings,now).repairs
}
