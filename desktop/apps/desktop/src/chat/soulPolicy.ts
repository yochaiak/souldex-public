import type {Conversation,Message,Version} from './kinds'
import {replayChannels} from './strategy'
import {workflowFor} from './workflowCheck'
import {documentAnswer,documentRequest,enumerationComplete} from './dataDocumentRequest'
import {DataVerifier} from './dataVerification'
import type {DataReceipt,DatasetRef} from './dataTypes'
import {requestedReferences,resolveSource,sourceNumbers} from './documentContext'
import type {DocumentFocus} from './soulDocument'

// Only the planner can nominate actions and establish their prerequisites.
// These categories generalize an outcome to a resource decision, never to
// permission, a search string, a command, or an unrequested operation.
const families={
  research:'fetch',photo:'fetch',draw:'generate',imageEdit:'imageEdit',math:'calculate',
  project:'execute',build:'execute',writing:'generate',inspect:'read',
  chat:'generate',read:'read',recall:'read',data:'data'
} as const
const toolCount=Object.keys(families).length
export type SoulTool=keyof typeof families
export type SourceKind='web'|'document'|'project'|'memory'
const source:Partial<Record<SoulTool,SourceKind>>={
  research:'web',photo:'web',read:'document',project:'project',recall:'memory'
}
const drive={verified:8,failed:-8,truncated:-4} as const
export type ToolStatus=keyof typeof drive
export type ToolOutcome={v:1,owner:string,turn:string,at:number,tool:SoulTool,status:ToolStatus}
export type ToolPolicy<T extends string=SoulTool>={
  order:T[],sourceOrder:SourceKind[],strategy:'direct'|'standard'|'verify'|'replan',
  documentFocus?:DocumentFocus,
  chatBudget?:'compact'|'recover',
  effort:'compact'|'normal'|'deep',contextBytes:number,sourceLimit:number,parallelism:1|2,
  contacts:number,nonlinear:number,observations:number,
  reason:'off'|'cold'|'unavailable'|'recover'|'conflict'|'stable'|'observing'
}
const toolId=(value:unknown):value is SoulTool=>typeof value==='string'&&Object.hasOwn(families,value)
const enabled=(c:Conversation)=>!!c.id&&(c.policy==='auto'||c.policy==='soul')

// Called only by the executor after a checked result. Unknown and denied
// operations, predictions and cancelled attempts produce no observation.
export function toolOutcome(c:Conversation,tool:string,status:ToolStatus):ToolOutcome|undefined{
  if(!enabled(c)||!toolId(tool)||!Object.hasOwn(drive,status))return
  const q=c.messages.at(-1),at=Date.now()
  if(!q?.id||q.role!=='user'||q.undo||at<=(c.cutoff??0))return
  return {v:1,owner:c.id,turn:q.id,at,tool,status}
}

function valid(e:ToolOutcome,c:Conversation,user:Message,now:number){
  return e?.v===1&&Object.keys(e).length===6&&e.owner===c.id&&e.turn===user.id&&
    toolId(e.tool)&&typeof e.status==='string'&&Object.hasOwn(drive,e.status)&&
    Number.isSafeInteger(e.at)&&e.at>(c.cutoff??0)&&e.at<=now
}

function boundObjective(c:Conversation,q:Message,m:Message){
  const o=m.objective
  if(!o||q?.role!=='user'||!q.id||q.undo||m.undo||m.taskStatusOf||
     o.owner!==c.id||o.request!==q.id||o.version!==q.inputVersion||o.draft!==q.inputWriting||
     ![o.steps,o.completed,o.failed].every(ids=>Array.isArray(ids)&&ids.length<=toolCount&&
       ids.every(toolId)&&new Set(ids).size===ids.length)||
     !o.steps.length||!['direct','standard','verify','replan'].includes(o.strategy)||
     (o.phase!=='complete'&&o.phase!=='partial'&&!(m.state==='error'&&o.phase==='executing'))||
     (o.phase==='complete'&&o.failed.length))return
  return o
}

// Older versions could credit a complete retrieval even if the excerpts
// could not establish the requested date order. Apply today's verifier to
// the original question and its witnesses, never to the assistant's prose.
function verifiedSearch(q:Message,d:DataReceipt){
  try{
    const input=documentRequest(q.content)
    const mark=d.verification?.publication
    if(input?.kind!=='years')return !mark&&d.plan.comparison!=='publication'&&enumerationComplete(input,d)
    if(mark&&(mark.version!==1||mark.status!=='verified'))return false
    new DataVerifier(d.version,false).verify(d,input.plan)
    let answered=true
    documentAnswer(input,d,'en',()=>{answered=false})
    return answered
  }catch{return false}
}

// A digest identifies bytes, not authority. Match every ordered grant too,
// including two grants that happen to contain identical data.
function sameLocalGrant(active:DatasetRef,other:DatasetRef|undefined){
  return !!other&&!other.live&&!other.skipped&&active.id===other.id&&
    active.version===other.version&&active.files===other.files
}

function dataScope(c:Conversation,q:Message){
  const active=c.messages.at(-1),grants=active?.datasets,prior=q.datasets
  if(active?.role!=='user'||!active.id||active.id===q.id||active.undo||
     active.inputVersion!==c.selected||active.inputWriting!==c.writingId||
     q.inputVersion!==c.selected||q.inputWriting!==c.writingId||
     c.cutoff!==undefined&&c.editBoundary===undefined||
     !Array.isArray(grants)||!grants.length||!Array.isArray(prior)||grants.length!==prior.length||
     c.datasets!==undefined&&(!Array.isArray(c.datasets)||c.datasets.length!==grants.length)||
     !grants.every((g,i)=>typeof g?.id==='string'&&g.id&&typeof g.version==='string'&&g.version&&
       !g.version.includes(':')&&!g.live&&!g.skipped&&Number.isSafeInteger(g.files)&&g.files>0&&
       sameLocalGrant(g,prior[i])&&(!c.datasets||sameLocalGrant(g,c.datasets[i])))||
     new Set(grants.map(g=>g.id)).size!==grants.length)return
  return grants.map(g=>g.version).join(':')
}

// A cached comparison can connect a follow-up to its original witnesses,
// but never supplies a measurement or a new observation for SOUL.
export function completedComparison(c:Conversation,q:Message,m:Message,original=false){
  const o=boundObjective(c,q,m)
  // A verified original has one real executor record. Reused links have
  // none. Neither worker RSS nor a scheduling vote attests to a proof.
  const events=m.soulOutcomes
  if(original){
    if(events?.length!==1||!valid(events[0],c,q,Date.now())||
      events[0].tool!=='data'||events[0].status!=='verified')return false
  }else if(events?.length)return false
  return o?.phase==='complete'&&o.steps.includes('data')&&o.completed.includes('data')&&
    m.role==='assistant'&&m.state==='done'&&m.model===c.model&&
    !!m.data?.version&&m.data.version===dataScope(c,q)
}

function verifiedData(c:Conversation,q:Message,m:Message,schemaOnly=false){
  const scope=dataScope(c,q),d=m.data
  if(!scope||d?.pdfFrequency)return false
  const investigation=d?.investigation
  const seen=new Set<string>()
  const measured=d?.plan?.kind==='investigate'&&!!investigation&&!investigation.stop&&
    !investigation.offset&&!investigation.remaining&&Array.isArray(investigation.steps)&&investigation.steps.length>0&&
    investigation.steps.every(step=>{
      if(step?.cached!==false&&!(schemaOnly&&step?.cached===true))return false
      if(step.approximate!==false||typeof step.sql!=='string'||!step.sql||
        !Array.isArray(step.counts)||!step.counts.length||
        !step.counts.every(entry=>typeof entry?.rows==='string'&&/^\d+$/.test(entry.rows)))return false
      const key=JSON.stringify([step.sql,step.program,step.terms])
      if(seen.has(key))return false
      seen.add(key)
      return true
    })
  // A collection decision may carry the indexing peak from a previous
  // turn. It is never a fresh query-worker memory measurement.
  return m.state==='done'&&!!m.id&&m.model===c.model&&!!d&&!d.decision&&d.approximate===false&&
    (d.indexedFiles===0||d.indexedFiles===undefined&&d.plan?.comparison!=='frequency'&&d.plan?.comparison!=='publication')&&
    (d.plan?.kind==='query'||d.plan?.kind==='search'||measured)&&
    d.version===scope&&d.complete===true&&d.cached===false&&
    d.recovery===undefined&&!!d.verification&&!d.verification.searchRetry&&!d.verification.review?.rejected&&
    Number.isSafeInteger(d.verification.operations)&&d.verification.operations>0&&
    Number.isSafeInteger(d.verification.identities)&&d.verification.identities>=0&&
    Number.isSafeInteger(d.verification.sourceTables)&&d.verification.sourceTables>=0&&
    (d.fallback===undefined||d.fallback===false)&&Number.isSafeInteger(d.peakBytes)&&d.peakBytes>0&&
    Number.isFinite(d.elapsedMs)&&d.elapsedMs>=0&&typeof d.total==='string'&&/^\d{1,39}$/.test(d.total)&&
    typeof d.matched==='string'&&/^\d{1,39}$/.test(d.matched)&&BigInt(d.matched)<=BigInt(d.total)&&
    (d.plan.kind!=='search'||verifiedSearch(q,d))
}

// Restricted to schema corroboration. Tool scheduling and throughput
// feedback still require every operation to have run in this request.
export function mixedSchemaVerified(c:Conversation,q:Message,m:Message){
  const d=m.data,steps=d?.investigation?.steps
  return enabled(c)&&!m.version&&!m.writing&&d?.investigation?.compiled===true&&
    Array.isArray(steps)&&steps.length>=2&&steps.length<=64&&
    steps.some(s=>s?.cached===true)&&steps.some(s=>s?.cached===false)&&
    completedComparison(c,q,m,true)&&verifiedData(c,q,m,true)
}

// Only the final scheduling pass of the immediately preceding answer is
// recorded. Its counts describe work performed, never a current confidence,
// total work for the turn, or proof of any proposed action.
export function lastToolDecision(c:Conversation){
  if(!enabled(c)||!c.model||c.cutoff!==undefined&&c.editBoundary===undefined)return
  const end=c.messages.length-Number(c.messages.at(-1)?.role==='user')
  const start=c.editBoundary??0
  if(!Number.isSafeInteger(start)||start<0||end<start+2)return
  const q=c.messages[end-2],m=c.messages[end-1],o=m&&boundObjective(c,q,m)
  if(!o||m.role!=='assistant'||m.state!=='done'||m.model!==c.model||
     (m.version??q.inputVersion)!==c.selected||
     (m.writing?.id??(m.version||m.photo||m.illustration?undefined:q.inputWriting))!==c.writingId)return
  const {strategy,observations,contacts,nonlinear}=o
  // At most 12 × 22, 13 × 18 or 14 × 14 observations. One event can drive a tool,
  // the shared history and its slow preparation. The first contact from
  // rest and every second transfer are linear on the unit input domain
  // (see docs/SOUL-RUNTIME.md).
  if(!Number.isSafeInteger(observations)||observations<1||observations>12*22||
     !Number.isSafeInteger(contacts)||contacts<2||contacts%2||contacts>Math.min(248,6*observations)||
     !Number.isSafeInteger(nonlinear)||nonlinear<0||nonlinear>=contacts/2)return
  return {strategy,observations,contacts,nonlinear}
}

export const toolHistoryLimit=192
const channelLimit=22

function historyVersions(c:Conversation){
  if(!enabled(c)||!Number.isSafeInteger(c.cutoff??0)||(c.cutoff??0)<0||
     !Number.isSafeInteger(c.editBoundary??0)||(c.editBoundary??0)<0)return
  const selected=new Map<string,Version>()
  if(c.selected){
    const tree=new Map(c.versions.map(v=>[v.id,v]))
    if(tree.size!==c.versions.length)return
    let id:string|undefined=c.selected
    while(id){
      const v=tree.get(id)
      if(!v||selected.has(id))return
      // A fresh outcome can still be bound to the current input after a
      // reset. Never follow that input back across the reset or a fork.
      selected.set(id,v)
      if(v.owner!==c.id||v.model!==c.model||v.created<=(c.cutoff??0))break
      id=v.parent
    }
  }
  return selected
}

// Rebuild from the surviving branch. A retry of one tool within one request
// replaces that observation instead of becoming independent corroboration.
export function toolHistory(c:Conversation,run:readonly ToolOutcome[]=[],now=Date.now(),turns?:ReadonlySet<string>){
  const selected=historyVersions(c)
  return selected?history(c,run,now,selected,turns):[]
}

// A synchronous transfer scan can share its ancestry walk. Each answer
// still needs its own request, objective, tool result and workflow proof.
// Never keep this lookup across scans, even for the same conversation.
export function projectVerifier(c:Conversation,now:number){
  const selected=historyVersions(c)
  return (q:Message,m:Message)=>{
    if(!selected||!m.version)return
    const version=selected.get(m.version)
    if(!version||version.ignored||version.parent!==q.inputVersion)return
    const pair={...c,messages:[q,m]}
    const event=history(pair,[],now,selected).find(e=>e.tool==='project'&&e.status==='verified')
    if(event&&event.at>=version.created&&workflowFor(version)?.ok)return version
  }
}

type ScheduleScope={groups:ReadonlySet<string>,current?:string}
function scheduledHistory(c:Conversation,run:readonly ToolOutcome[],scope:ScheduleScope,now=Date.now()){
  const selected=historyVersions(c)
  return selected?history(c,run,now,selected,undefined,scope):[]
}

function history(c:Conversation,run:readonly ToolOutcome[],now:number,selected:ReadonlyMap<string,Version>,
  turns?:ReadonlySet<string>,scope?:ScheduleScope){
  const data=!scope?'all':scope.groups.has(families.data)?'tail':'omit'
  const skipExecution=scope&&!scope.groups.has(families.project)
  const pending:{event:ToolOutcome,check:()=>boolean}[]=[]
  const result:ToolOutcome[]=[]
  const seen=new Set<string>()
  function append(q:Message,rows:readonly ToolOutcome[],saved?:Message){
    if(q?.role!=='user'||!q.id||q.undo||seen.has(q.id)||!Array.isArray(rows))return
    // Turn IDs are independent. Keep the full branch scan so an earlier
    // occurrence of a requested ID still owns that observation.
    if(turns&&!turns.has(q.id))return
    const objective=saved&&boundObjective(c,q,saved)
    if(saved?.objective!==undefined&&!objective)return
    seen.add(q.id)
    const latest=new Map<SoulTool,ToolOutcome>()
    const recent=rows.slice(-32)
    let project:Version|undefined
    for(const e of recent){
      if(!valid(e,c,q,now)||saved?.state==='error'&&e.status==='verified')continue
      if(objective&&!(e.status==='verified'?objective.completed:objective.failed).includes(e.tool))continue
      if(e.tool==='data'&&(!saved||!objective||objective.phase!=='complete'||
         !objective.steps.includes('data')||e.status!=='verified'||data==='omit'||
         data==='all'&&!verifiedData(c,q,saved)))continue
      if(saved&&e.status==='verified'&&(e.tool==='project'||e.tool==='build')){
        // Unrelated schedules discard historical execution outcomes. Keep
        // the current ID intact so a valid retry still replaces a failure.
        // First ownership and the public history are unchanged.
        if(skipExecution&&e.turn!==scope.current)continue
        const v=saved.version&&selected.get(saved.version)
        if(!v||v.model!==c.model||v.owner!==c.id||!Number.isSafeInteger(v.created)||
           v.created<=(c.cutoff??0)||v.created>now||v.pendingMilestones)continue
        if(e.tool==='build'){
          if(v.project||!v.browser)continue
        }else{
          const r=v.report
          if(!v.project||r?.ok!==true||r.behavior&&r.behavior.after?.status!=='pass'||
             r.retained!==undefined&&(!Array.isArray(r.retained)||r.retained.some(b=>b?.after?.status!=='pass')))continue
          if(!(Number.isSafeInteger(r.tests)&&r.tests>0)){
            // A failed or truncated attempt can regain priority if a later
            // success loses its proof. Resolve those turns in original order.
            if(scope&&!recent.some(row=>row?.tool==='project'&&row.status!=='verified'))project=v
            else if(!workflowFor(v)?.ok)continue
          }
        }
      }
      if(e.at>=(latest.get(e.tool)?.at??0))latest.set(e.tool,e)
    }
    if(data==='tail'&&saved){
      const event=latest.get('data')
      if(event)pending.push({event,check:()=>verifiedData(c,q,saved)})
    }
    const event=project&&latest.get('project')
    if(event&&project){
      const v=project
      pending.push({event,check:()=>!!workflowFor(v)?.ok})
    }
    result.push(...latest.values())
  }
  const start=Math.max(1,(c.editBoundary??0)+1,c.messages.length-toolHistoryLimit)
  for(let i=start;i<c.messages.length;i++){
    const m=c.messages[i],q=c.messages[i-1]
    if(m.role!=='assistant'||m.model!==c.model||m.undo||!m.soulOutcomes||
       (m.state!=='done'&&m.state!=='error')||m.version&&!selected.has(m.version)||
       q.inputVersion&&!selected.has(q.inputVersion))continue
    append(q,m.soulOutcomes,m)
  }
  const active=c.messages.at(-1)
  if(active&&run.length)append(active,run)
  if(!pending.length)return result
  // Ownership and retry replacement are settled in transcript order.
  // After 22 verified, distinct requests for a tool, no older one can
  // appear in that channel or the last 22 requests shared by all tools.
  const rejected=new Set<ToolOutcome>(),counts=new Map<SoulTool,number>()
  for(let i=pending.length-1;i>=0;i--){
    const {event,check}=pending[i],n=counts.get(event.tool)??0
    if(n>=channelLimit||!check())rejected.add(event)
    else counts.set(event.tool,n+1)
  }
  return result.filter(e=>!rejected.has(e))
}

// Six recent events retain their exact order. Each older four-event block
// supplies its signed mean as a single preparatory drive. Zero-pad only the
// oldest incomplete block. All pulses are multiples of four, so division
// is exact and each block stays within [-8,8]. Neutral blocks apply no
// contact. The slow preparation and fast events act on the SAME residents.
// One packet covers 13 tool channels, one shared channel and its slow
// preparation alone. Up to twelve histories take 12*(4+6)+4=124 pulses.
// Thirteen use three older blocks for 13*(3+6)+3=120. Fourteen use two
// older blocks for 14*(2+6)+2=114. The native core
// receives no paths, image data, model text or conversation identifiers.
function channel(events:ToolOutcome[]){
  const tail=events.slice(-channelLimit).map(e=>drive[e.status])
  const pulses:number[]=tail.slice(-6)
  for(let end=tail.length-6;end>0;end-=4){
    const mean=tail.slice(Math.max(0,end-4),end).reduce<number>((a,b)=>a+b,0)/4
    if(mean)pulses.unshift(mean)
  }
  return pulses
}

// Resource evidence only. A completed reply can establish token demand,
// never correctness, tool eligibility, or a reusable factual answer. Stop
// at the first incomparable turn. Forks contain inherited model counters.
function chatLoad(c:Conversation){
  const last=c.messages.at(-1),pulses:number[]=[]
  if(!c.model||c.selected||c.writingId||c.project||last?.role!=='user'||!last.id||
     last.undo||last.mode==='build'||last.inputVersion||last.inputWriting||last.attachments?.length||last.datasets?.length||
     last.content.length>768||c.cutoff!==undefined&&
       (!Number.isSafeInteger(c.cutoff)||c.cutoff<0||c.editBoundary===undefined))return pulses
  const boundary=c.editBoundary??0
  if(!Number.isSafeInteger(boundary)||boundary<0)return pulses
  const seen=new Set([last.id])
  for(let i=c.messages.length-2;i>boundary&&pulses.length<6;i-=2){
    const m=c.messages[i],q=c.messages[i-1]
    if(q.role!=='user'||!q.id||seen.has(q.id)||q.mode==='build'||q.inputVersion||q.inputWriting||q.attachments?.length||q.undo||
       m.role!=='assistant'||m.model!==c.model||m.state!=='done'||m.undo||m.taskStatusOf||
       m.writing||m.version||m.photo||m.illustration||m.imageEdit||m.data||q.datasets?.length||
       m.web?.length||m.sources?.length||!Array.isArray(m.calls))break
    seen.add(q.id)
    // A self-inspection or unsuccessful lookup can use the same chat
    // model call. Its input has a different budget. In a fork require
    // explicit evidence that these counters belong to a new local turn.
    if(m.objective!==undefined||c.origin){
      const o=boundObjective(c,q,m)
      if(!o||o.phase!=='complete'||!o.steps.includes('chat')||
         o.steps.some(id=>id!=='chat'&&id!=='recall'))break
    }
    const calls=m.calls.filter(call=>call?.purpose==='chat')
    const call=calls[0]
    if(calls.length!==1||call.status!=='done'||call.delivered===false||
       !Number.isSafeInteger(call.inputTokens)||!Number.isSafeInteger(call.outputTokens)||
       !(call.inputTokens!>0&&call.outputTokens!>0))break
    if(call.truncated===true)pulses.unshift(-8)
    else if(call.truncated===false&&call.inputTokens!+call.outputTokens!<=1024)pulses.unshift(8)
    else break
  }
  return pulses
}

// Two successful reads measure accessibility, not relevance. Require the
// user to have explicitly revisited one citation and verify both answers'
// offsets against the live extraction before carrying that location on.
function revisited(c:Conversation,events:ToolOutcome[]):DocumentFocus|undefined{
  const [first,a,second,b,q]=c.messages.slice(-5)
  if(!q||q.role!=='user'||q.undo||q.attachments?.length||c.origin||
     c.cutoff!==undefined&&c.editBoundary===undefined||
     first.id!==events.at(-2)?.turn||second.id!==events.at(-1)?.turn||
     [first,second,q].some(m=>m.inputVersion!==c.selected||m.inputWriting!==c.writingId)||
     [a,b].some(m=>m.state!=='done'||m.version||m.writing||typeof m.content!=='string'||
       !Array.isArray(m.sources)||!m.sources.length||m.sources.length>10)||
     !b.id||b.sources?.length!==1||typeof second.content!=='string')return
  const ids=requestedReferences([a,second])
  if(ids.length!==1||!sourceNumbers(a.content,a.sources!.length).includes(ids[0])||
     !sourceNumbers(b.content,1).includes(1))return
  const old=resolveSource(c.messages,a,ids[0])?.source
  const ref=resolveSource(c.messages,b,1)?.source
  if(!old||!ref||old.message!==ref.message||old.attachment!==ref.attachment||
     old.section!==ref.section||old.start!==ref.start||old.text!==ref.text||
     c.messages.findIndex(m=>m.id===ref.message)<(c.editBoundary??0))return
  return {request:q.id,answer:b.id,message:ref.message,attachment:ref.attachment,
    section:ref.section,start:ref.start,length:ref.text.length}
}

const sourceKinds:SourceKind[]=['document','project','memory','web']
export async function adaptTools<T extends string>(c:Conversation,candidates:readonly T[],
    run:readonly ToolOutcome[]=[],replay:typeof replayChannels=replayChannels):Promise<ToolPolicy<T>>{
  const base:ToolPolicy<T>={order:[...candidates],sourceOrder:[...sourceKinds],effort:'normal',strategy:'standard',
    contextBytes:14200,sourceLimit:5,parallelism:2,observations:0,contacts:0,nonlinear:0,reason:'off'}
  if(!enabled(c))return base
  base.reason='cold'
  const ids=new Set<SoulTool>()
  for(const id of candidates)if(toolId(id))ids.add(id)
  if(!ids.size||ids.size!==candidates.length)return base
  // Successful acquisition measures that a tool returned usable material.
  // The next question can require independent pages, different passages or
  // an additional table. Preserve its normal evidence allowance even when
  // old acquisition outcomes suggest a faster route. Admission still owns
  // hardware limits, and a measured failure can request more checking.
  const needsEvidence=ids.has('research')||ids.has('photo')||ids.has('read')||ids.has('data')
  const groups=new Set([...ids].map(id=>families[id]))
  // A failure in the current pipeline can leave a later operation short
  // of evidence, even if it uses a different resource. Carry it into the
  // shared effort decision only. Successful upstream checks never grant
  // credit to a different tool, and past unrelated turns stay isolated.
  const current=run.length&&c.messages.at(-1)?.role==='user'?c.messages.at(-1)?.id:undefined
  const history=scheduledHistory(c,run,{groups,current})
  const events=history.filter(e=>groups.has(families[e.tool])||e.turn===current&&e.status!=='verified')
  // The recall pass is already local and eligible on ordinary turns.
  // Its successful retrievals can affect source preference without turning
  // into votes for a generated answer or an unrelated external action.
  const memory=ids.has('recall')?[]:history.filter(e=>e.tool==='recall').slice(-channelLimit)
  // This extra channel exists only on a single chat action, leaving the
  // maximum packet bound unchanged even when memory is also retrieved.
  const load=!run.length&&ids.size===1&&ids.has('chat')?chatLoad(c):[]
  if(!events.length&&!memory.length&&!load.length)return base
  const rows=[...ids].map(id=>({id,events:events.filter(e=>e.tool===id).slice(-channelLimit)}))
    .filter(row=>row.events.length)
  // A broad resource decision gets at most one pulse per request. A
  // partial pipeline cannot hide a failing operation behind many successes.
  const perTurn=new Map<string,ToolOutcome>()
  for(const e of events){
    const old=perTurn.get(e.turn)
    if(!old||drive[e.status]<drive[old.status])perTurn.set(e.turn,e)
  }
  const common=[...perTurn.values()].slice(-channelLimit)
  const eligible=[...rows.map(r=>r.events),common,memory].filter(row=>row.length)
  // Reserve the six exact drives on every active history first, plus
  // any chat load. Each older block costs one drive per history and a
  // second copy for the independent slow readout of the shared channel.
  const blocks=Math.min(4,Math.floor((128-load.length-6*eligible.length)/(eligible.length+1)))
  const histories=eligible.map(row=>row.slice(-(6+4*blocks)))
  base.observations=new Set(histories.flat()).size
  const pulses=histories.map(channel)
  const slow=common.length>6?pulses[rows.length].slice(0,-6):[]
  if(slow.length)pulses.push(slow)
  if(load.length){
    pulses.push(load)
    base.observations+=load.length
  }
  let receipt:Awaited<ReturnType<typeof replayChannels>>
  try{receipt=await replay(pulses)}
  catch{return {...base,reason:'unavailable'}}
  base.contacts=receipt.contacts
  base.nonlinear=receipt.nonlinear
  const direct=receipt.states
  if(direct.length!==pulses.length||direct.some(r=>!Number.isFinite(r.vote)||Math.abs(r.vote)>.5))
    return {...base,reason:'unavailable'}
  // In the unit drive interval both residents remain within [-1,1].
  // A first +1 pulse from rest gives a vote of 3/32. Two give 21/64.
  // Require the second spin to exceed half range before using a shortcut.
  // A fresh failure always retires a shortcut, even if old momentum remains.
  function regime(vote:number,sequence:ToolOutcome[]){
    if(sequence.at(-1)!.status!=='verified')return vote<0?'recover':'conflict'
    if(vote<=0)return 'conflict'
    return vote>.25&&sequence.at(-2)?.status==='verified'?'stable':'observing'
  }
  const states=rows.map((r,i)=>regime(direct[i].vote,r.events))
  const shared=common.length?regime(direct[rows.length].vote,common):'observing'
  const lane=new Map<string,number>()
  const priorities=new Map<SourceKind,number>()
  if(memory.length&&regime(direct[histories.length-1].vote,memory)==='stable')priorities.set('memory',1)
  for(const [i,row] of rows.entries()){
    const priority=states[i]==='stable'?1:states[i]==='recover'?-1:0
    lane.set(row.id,priority)
    const kind=source[row.id]
    if(kind)priorities.set(kind,(priorities.get(kind)??0)+priority)
  }
  // Stable sorting preserves planner order within each group. Abstract
  // experience affects effort only. A tool needs its own measurements
  // before being preferred or deferred. No action can be added or removed.
  base.order.sort((a,b)=>(lane.get(b)??0)-(lane.get(a)??0))
  base.sourceOrder.sort((a,b)=>(priorities.get(b)??0)-(priorities.get(a)??0))
  // The last channel, when present, is measured chat demand. A fresh
  // truncation always cancels contraction. If momentum still conflicts
  // with the clip, restore normal generation before asking for more.
  const loadVote=load.length?direct.at(-1)!.vote:0
  if(load.at(-1)===-8&&loadVote<0)base.chatBudget='recover'
  const clipped=load.at(-1)===-8||common.at(-1)?.status==='truncated'||rows.some(r=>r.events.at(-1)?.status==='truncated')
  if(states.includes('recover')||shared==='recover'||clipped)
    return {...base,reason:'recover',strategy:'replan',effort:'deep',parallelism:1,
      contextBytes:clipped?(needsEvidence?base.contextBytes:10000):17000,
      sourceLimit:clipped?(needsEvidence?base.sourceLimit:4):7}
  // The rapid response may have recovered while the coarser history
  // still strongly opposes it. Spend another turn checking before
  // contracting the evidence budget. No persistent state needs undoing.
  const reversal=slow.length&&direct[histories.length].vote<-.25&&shared==='stable'
  if(states.includes('conflict')||shared==='conflict'||reversal)
    return {...base,reason:'conflict',strategy:'verify',effort:'deep',parallelism:1,contextBytes:17000,sourceLimit:7}
  const reader=rows.findIndex(r=>r.id==='read')
  if(base.sourceOrder[0]==='document'&&states[reader]==='stable'){
    const focus=revisited(c,rows[reader].events)
    if(focus)base.documentFocus=focus
  }
  const light=load.at(-1)===8&&load.at(-2)===8&&loadVote>.25
  if(light)base.chatBudget='compact'
  // Stable acquisition can reorder already-eligible tools. It cannot
  // establish that the next question has a smaller evidence requirement.
  if(light||!needsEvidence&&shared==='stable'&&rows.length===ids.size&&states.every(s=>s==='stable'))
    return {...base,reason:'stable',strategy:'direct',effort:'compact',contextBytes:10000,sourceLimit:4}
  return {...base,reason:'observing'}
}
