import type {Policy} from './kinds'
import type {replayChannels} from './strategy'

// The executor determines what is possible and authorized. Memory can
// only choose between the operations it supplied, never grant a permission.
const tactics=['edit','rewrite','replan'] as const
export type RepairTactic=typeof tactics[number]
const drive={passed:8,progress:4,stalled:-4,regressed:-8} as const
export type RepairStatus=keyof typeof drive

// Classify the diagnostic locally. Store no substring, hash of a path, model
// output, dependency name or project identifier in the transferable record.
const signatures={
  manifest:/^requirements\.txt — requirements\.txt line [1-9]\d* requires a supported public package and numeric versions\s*$/,
  visibility:/read before editing|use exact replace on partial|one visible anchor/i,
  collision:/already exists\. use replace|project_collision/i,
  anchor:/short unique exact match|unique line as the insertion anchor|match must appear exactly once|no files changed|no changes remain/i,
  truncation:/context_limit|response truncated|output token limit|expected complete json with summary/i,
  export:/cannot import name|does not (?:define|provide an export)|has no exported member|is not exported/i,
  module:/module(?:notfounderror| not found)|cannot find (?:module|package)|no module named|can['’]t resolve|missing local module|no local source found/i,
  syntax:/syntaxerror|invalid syntax|indentationerror|unexpected (?:token|identifier|end of input)|unterminated string|was never closed|expected .{1,48}, got ['"`]/i,
  assets:/content security policy|refused to load the (?:script|stylesheet)|blocked (?:external|remote) resource|missing project file:|page could not load a local resource/i,
  element:/cannot read propert(?:y|ies) of null|(?:missing|unknown) (?:element|dom) id|is null \(evaluating/i,
  binding:/referenceerror|nameerror|is not defined|cannot access .{1,80} before initialization/i,
  interface:/is not a function|has no attribute|unexpected keyword argument|missing .{1,60} required positional argument/i,
  type:/^TypeError:\s/i,
  incomplete:/unfinished implementation|unimplemented (?:error|function body)|empty click handler|missing planned file/i,
  route:/^HTTP (?:404|405)\b/m,
  request:/^HTTP (?:400|409|413|415|422)\b/m,
  server:/^HTTP (?:500|501|502)\b/m,
  redirect:/^HTTP 30[12378]\b/m,
  entry:/missing browser entry|no executable check was planned|expected a project entry file|root did not serve an html document|error loading ASGI app|could not import module|can['’]t open file/i,
  launch:/exited before opening the local port|failed to start server|application startup failed/i,
  fill:/^Step \d+ failed: fill$/im,
  click:/^Step \d+ failed: click$/im,
  press:/^Step \d+ failed: press$/im,
  select:/^Step \d+ failed: select$/im,
  reload:/^Step \d+ failed: reload$/im,
  expectation:/^Step \d+ failed: (?:see|gone)$/im,
  preview:/empty browser view|blank preview|no visible change|requested interaction did not reach its expected visible result/i,
  inference:/workflow never completed a request to the selected local model|no local model request completed between a user action and its new visible result/i,
  assertion:/^not ok |assertionerror|assertion failed/im
} as const
type Failure=keyof typeof signatures

// Keep raw receipts intact. An access record is evidence of a request,
// not an exception in the requested file. Match complete loopback records
// only, retaining failed methods, routes and statuses without ephemeral
// client addresses and timestamps.
const access=/^\s*(?:INFO:\s*)?(?:127\.0\.0\.1|localhost|\[::1\]|::1)(?::\d{1,5})?(?:\s+-){0,2}(?:\s+\[[^\]]{1,90}\])?\s+"(GET|HEAD|POST|PATCH|DELETE|PUT|OPTIONS) (\/[^\s"]*) HTTP\/\d(?:\.\d)?"\s+(\d{3})(?:\s+(-|[0-9]+|[A-Z][A-Za-z ]{1,40}))?\s*$/
const successDetail=/^(?:-|[0-9]+|OK|Created|Accepted|No Content|Partial Content|Not Modified)?$/
export function routingDiagnostic(issue:string){
  const lines:string[]=[]
  for(const line of issue.split(/\r?\n/)){
    const match=access.exec(line)
    if(!match||blocked(match[4]??'')){lines.push(line);continue}
    if(match[3][0]==='2'||match[3]==='304'){
      if(!successDetail.test(match[4]?.trim()??''))lines.push(line)
      continue
    }
    const failure=match[1]+' '+match[2].split('?',1)[0]+' returned '+match[3]
    if(!lines.includes(failure))lines.push(failure)
  }
  return lines.join('\n').replace(/\nServer output\n?(?=Visible controls |$)/,'\n').trimEnd()
}

// Ignore page text, selector labels, URL paths and command arguments. A
// diagnostic token in any of those is not an observation of an exception.
function diagnostic(issue:string){
  return routingDiagnostic(issue.split(/\r?\nVisible controls /,1)[0]).slice(-4096)
    .replaceAll('[blocked URL]','<url>')
    .replace(/^.* exited -?\d+\r?\n/,'')
    .replace(/^(Step \d+ failed: (?:fill|click|press|select|reload|see|gone|restart))\b.*$/gim,'$1')
    .replace(/^(?:GET|HEAD|POST|PATCH|DELETE|PUT|OPTIONS) \/.* returned (\d{3})\r?$/gm,'HTTP $1')
}
function blocked(text:string){
  return /permission[ _](?:denied|invalid|busy|revoked|required|is not set)|approval[ _](?:required|denied)|operation not permitted|\b(?:EPERM|EACCES|PermissionError|ERR_ACCESS_DENIED)\b/i.test(text)||
    /unsupported command in this execution profile|(?:blocked|denied).{0,180}\bsandbox(?:ed)?\b|cancell?ed|server lease ended/i.test(text)||
    /(?:runtime|tool|monitor|installer)[ _]unavailable|(?:memory|output) limit exceeded/i.test(text)
}

// A redacted URL, a forbidden external asset or a missing local resource can
// still reflect a repairable project defect. None alone is a host refusal.
export function repairBlocked(issue:string){
  return blocked(diagnostic(issue))
}

export function manifestDiagnostic(issue:string){
  return signatures.manifest.test(issue)
}

function unmeasured(text:string){
  // A transient or authorization error is not a repeatable outcome. The
  // caller may still retry if the runner has not explicitly blocked it.
  return blocked(text)||/^Local model generated a reply but delivery to the application was unconfirmed\./m.test(text)||
    /\b(?:ReadTimeout(?:Error)?|Read timed out\. \(read timeout=[0-9.]+\)|TimeoutError: timed out)(?!\w)/i.test(text)||
    /^HTTP (?:401|403|408|429|503|504)\b|command timed out|\bEADDRINUSE\b|address already in use|preview_timeout|output withheld/im.test(text)
}

// The server may send just the tail of a traceback. Require a real frame
// preceding the final exception and ignore the source snippets between
// frames. These fields are ephemeral. Only the family enters RepairEvent.
export function pythonFailure(issue:string){
  const text=routingDiagnostic(issue.split(/\r?\nVisible controls /,1)[0]).slice(-4096)
  const terminal=Array.from(text.matchAll(/^([\w.]+Error|(?:[\w.]+\.)?Exception):[ \t]*(.{1,480})$/gm)).at(-1)
  if(!terminal)return
  const before=text.slice(0,terminal.index)
  const stack=before.slice(Math.max(0,before.lastIndexOf('Traceback (most recent call last):')))
  const frames=Array.from(stack.matchAll(/^[ \t]*File ["'](?:\.\/)?([^"'\r\n]+)["'], line (\d+), in (\S+)[ \t]*$/gm),
    m=>({path:m[1],line:Number(m[2]),method:m[3]}))
  if(!frames.length)return
  const missing=terminal[1]==='ImportError'?
    /^cannot import name ['"]([\w.]+)['"] from ['"]([\w.]+)['"]/.exec(terminal[2]):undefined
  return {frames,exception:terminal[1],message:terminal[0],provider:missing?.[2],symbol:missing?.[1]}
}

function classify(issue:string):Failure|undefined{
  const text=diagnostic(issue)
  if(unmeasured(text))return
  // Resolver output can contain module names, exceptions and other
  // diagnostics unrelated to the program. Only the worker's own line
  // validator supplies a stable transferable manifest failure family.
  if(issue.startsWith('requirements.txt — '))return manifestDiagnostic(issue)?'manifest':undefined
  const trace=pythonFailure(text)
  if(trace){
    for(const [name,pattern] of Object.entries(signatures)){
      if(pattern.test(trace.message))return name as Failure
    }
    // A generic HTTP wrapper cannot identify what failed in the service.
    return
  }
  for(const [name,pattern] of Object.entries(signatures)){
    if(name!=='manifest'&&pattern.test(text))return name as Failure
  }
}

export type RepairEvent={
  v:2,id:string,at:number,kind:Failure,tactic:RepairTactic,status:RepairStatus
}
// Describe the conditions of a repair without transferring its source,
// path, diagnostic text, command, interface labels or model response.
export type RepairProfile={
  v:1|2,stage:'syntax'|'program',execution:'server'|'static'|'command'|'library',usesModel:boolean,
  language:'python'|'javascript'|'markup'|'manifest'|'other',target:'missing'|'complete'|'excerpt',
  browserEffect?:boolean
}
export type ProfiledRepair={id:string,profile:RepairProfile}
// One locally checked syntax-to-program advance followed by a complete,
// independently verified repair sequence. The predecessor is a vocabulary
// of operation classes. The IDs refer only to checked numerical lessons.
export type RepairOrigin={kind:'syntax',tactic:RepairTactic,profile:RepairProfile}
export type RepairTransition={v:1,event:string,completion:string,origin:RepairOrigin}
export type RepairExperience={repairs:RepairEvent[],profiles:ProfiledRepair[],transitions?:RepairTransition[]}
export function validRepairProfile(p:unknown):p is RepairProfile{
  if(!p||typeof p!=='object'||
    !['v','stage','execution','usesModel','language','target'].every(key=>Object.hasOwn(p,key)))return false
  const row=p as RepairProfile
  const version=row.v===1&&Object.keys(p).length===6||row.v===2&&Object.keys(p).length===7&&
    row.stage==='program'&&row.execution==='static'&&row.usesModel===false&&row.target==='complete'&&
    ['markup','javascript'].includes(row.language)&&typeof row.browserEffect==='boolean'
  return version&&['syntax','program'].includes(row.stage)&&
    ['server','static','command','library'].includes(row.execution)&&typeof row.usesModel==='boolean'&&
    ['python','javascript','markup','manifest','other'].includes(row.language)&&
    ['missing','complete','excerpt'].includes(row.target)
}
export function sameRepairProfile(a:RepairProfile,b:RepairProfile){
  return a.v===b.v&&a.stage===b.stage&&a.execution===b.execution&&a.usesModel===b.usesModel&&
    a.language===b.language&&a.target===b.target&&a.browserEffect===b.browserEffect
}
type RepairMessage={role:string,model?:string,repairs?:readonly RepairEvent[]}
type Input={
  mode:Policy,issue:string,candidates:readonly RepairTactic[],
  history?:readonly RepairEvent[],transferred?:readonly RepairEvent[],run?:readonly RepairEvent[],
  profile?:RepairProfile,profiles?:readonly ProfiledRepair[],runScope?:ReadonlySet<string>,
  origin?:RepairOrigin,transitions?:readonly RepairTransition[]
}
type TransitionShadow={predecessorVote:number,linearPredecessorVote:number,pulse:number,linearPulse:number,
  uncoupled?:RepairTactic,seeded?:RepairTactic,linear?:RepairTactic,contacts:number}
export type RepairDecision={
  mode:Policy,kind?:Failure,tactic:RepairTactic,initial:RepairTactic,baseline:RepairTactic,
  avoided:RepairTactic[],observations:number,contacts:number,nonlinear:number,
  recent?:RepairTactic,ordinary?:RepairTactic,linear?:RepairTactic,soul?:RepairTactic,
  profile?:RepairProfile,profileExcluded?:number,
  transition?:{observations:number,completions:number,contacts?:number,nonlinear?:number,shadow?:TransitionShadow},
  reason:'off'|'unknown'|'fixed'|'cold'|'rotate'|'recent'|'unavailable'|'withheld'|'corroborated'|'adaptive',
  elapsedMs:number
}

const validTactic=(v:RepairTactic)=>tactics.includes(v)
const maxEvents=96
export function validRepairEvent(e:RepairEvent){
  // Version 1 could credit a longer trace that ended in a sandbox refusal.
  return e?.v===2&&Object.keys(e).length===6&&typeof e.id==='string'&&/^[a-f0-9]{32}$/.test(e.id)&&
    Number.isSafeInteger(e.at)&&e.at>0&&typeof e.kind==='string'&&Object.hasOwn(signatures,e.kind)&&
    validTactic(e.tactic)&&typeof e.status==='string'&&Object.hasOwn(drive,e.status)
}
const valid=validRepairEvent

function validOrigin(origin:unknown):origin is RepairOrigin{
  if(!origin||typeof origin!=='object'||Object.keys(origin).length!==3)return false
  const value=origin as RepairOrigin
  return value.kind==='syntax'&&validTactic(value.tactic)&&validRepairProfile(value.profile)&&
    value.profile.stage==='syntax'&&value.profile.execution==='command'&&!value.profile.usesModel
}
function sameOrigin(a:RepairOrigin,b:RepairOrigin){
  return a.kind===b.kind&&a.tactic===b.tactic&&sameRepairProfile(a.profile,b.profile)
}

// The chat list is ordered by conversation recency, messages by turn. Bound
// the events by their own clock, never by the order of the conversations.
// Duplicated transcripts cannot turn one result into independent successes.
export function repairHistory(messages:readonly RepairMessage[],model:string,cutoff=0,now=Date.now()){
  if(!model||!Number.isSafeInteger(cutoff)||cutoff<0||!Number.isSafeInteger(now))return []
  const events:RepairEvent[]=[]
  for(const m of messages){
    if(m?.role!=='assistant'||m.model!==model||!Array.isArray(m.repairs))continue
    for(const e of m.repairs){
      // v2 cannot distinguish a newly reachable control, an optimistic
      // success label and an independently checked boundary. Preserve the
      // receipt for review. Partial progress stays local to the current run.
      if(!valid(e)||e.status==='progress'||e.at<=cutoff||e.at>now||events.length===maxEvents&&e.at<events[0].at)continue
      if(events.some(item=>item.id===e.id))continue
      const next=events.findIndex(item=>item.at>e.at)
      if(next<0)events.push(e)
      else events.splice(next,0,e)
      if(events.length>maxEvents)events.shift()
    }
  }
  return events
}

// The caller supplies a measured transition of the same executable check.
// A draft, an unavailable tool, cancellation or a model's own claim is not
// evidence. Progress denotes a retained improvement short of a passing run.
export function repairOutcome(d:RepairDecision,status:RepairStatus,observedIssue=''):RepairEvent|undefined{
  if(!d.kind||d.mode==='off'||d.reason==='off'||!Object.hasOwn(drive,status))return
  if((d.kind==='manifest'&&status!=='passed')||observedIssue.startsWith('requirements.txt — '))return
  if(status==='passed'&&observedIssue.trim()||unmeasured(diagnostic(observedIssue)))return
  // Like the journal, support local WebViews without secure-context UUIDs.
  const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
  return {v:2,id,at:Date.now(),kind:d.kind,tactic:d.tactic,status}
}

// Linear control using identical signed eighths, order, two residents and
// sign gate. A single positive drive is insufficient evidence of an advantage.
function linear(pulses:number[]){
  let a=0,b=0
  for(const n of pulses){
    const d=n/8
    b=b/4+(3*d+9*a)/16
    a=(a+3*d)/4
  }
  return a*b>0?b/2:0
}

// A foreign failure can remove the last supported option and send the
// executor back to a tactic that just failed here. In that conflict only,
// reconsider the locally recovered tactic using its entire local channel.
// Never remove a local failure or displace another supported choice.
function localRecovery(entries:RepairEvent[],localIds:Set<string>,failed:RepairEvent){
  const local=entries.filter(e=>localIds.has(e.id))
  const last=local.at(-1)
  if(last?.status!=='passed'||last.tactic===failed.tactic||last.at<=failed.at)return
  const checks=local.filter(e=>e.tactic===last.tactic)
  const previous=checks.at(-2)
  if(previous?.status!=='passed'||previous.at>=last.at||checks.at(-3)?.at===previous.at)return
  const latest=new Map(entries.map(e=>[e.tactic,e]))
  const blocked=latest.get(last.tactic)!
  if(localIds.has(blocked.id)||blocked.at<=last.at||
    blocked.status!=='stalled'&&blocked.status!=='regressed'||
    [...latest.values()].some(e=>e.status==='passed'))return
  return last.tactic
}

export async function chooseRepair(input:Input,replay:typeof replayChannels):Promise<RepairDecision>{
  const start=performance.now()
  const {mode,candidates}=input
  if(!candidates.length||!candidates.every(validTactic))throw Error('invalid_repair_tactics')
  const initial=candidates[0]
  const result:RepairDecision={mode,initial,tactic:initial,baseline:initial,avoided:[],
    observations:0,contacts:0,nonlinear:0,reason:'off',elapsedMs:0}
  function finish(reason:RepairDecision['reason'],tactic=result.baseline){
    return {...result,reason,tactic,elapsedMs:performance.now()-start}
  }
  if(mode!=='auto'&&mode!=='recent'&&mode!=='soul')return finish('off')
  const kind=classify(input.issue)
  if(!kind)return finish('unknown')
  result.kind=kind
  const profile=validRepairProfile(input.profile)?input.profile:undefined
  if(profile)result.profile=profile
  const matches=(e:RepairEvent)=>valid(e)&&e.kind===kind
  const current=(input.run??[]).slice(-maxEvents).filter(valid)
  const run=current.filter(matches)
  const runScope=input.runScope
  const sameTransition=runScope?run.filter(e=>runScope.has(e.id)):run
  // A successful change alters the state of the task. Before that happens,
  // avoid retrying failed tactics while a viable alternative remains.
  const stalled=new Set<RepairTactic>()
  for(const e of sameTransition){
    if(drive[e.status]>0)stalled.clear()
    else{
      stalled.delete(e.tactic)
      stalled.add(e.tactic)
    }
  }
  const options=Array.from(new Set(candidates))
  const remaining=options.filter(t=>!stalled.has(t))
  if(remaining.length){
    result.avoided=options.filter(t=>stalled.has(t))
    result.baseline=remaining[0]
  }else{
    // All failed. Prefer the least recently tried viable tactic.
    result.baseline=Array.from(stalled).find(t=>options.includes(t))??initial
    return finish('rotate')
  }
  if(remaining.length===1)return finish(result.avoided.length?'rotate':'fixed')

  const evidence=new Map<string,RepairEvent>()
  // Preserve the target's latest checked result before combining histories.
  // A newer external win cannot override a local failure or evict it from
  // the replay window. Only a strictly later local pass clears the veto.
  const local=(input.history??[]).slice(-2*maxEvents).filter(valid)
  const profiles=new Map<string,RepairProfile>()
  const conflicting=new Set<string>()
  if(profile){
    for(const row of (input.profiles??[]).slice(-4*maxEvents)){
      if(!row||typeof row.id!=='string'||!validRepairProfile(row.profile))continue
      const before=profiles.get(row.id)
      if(before&&!sameRepairProfile(before,row.profile))conflicting.add(row.id)
      else profiles.set(row.id,row.profile)
    }
  }
  const candidateIds=new Set([...local,...current,...(input.transferred??[]).slice(-maxEvents)].filter(matches).map(e=>e.id))
  const knownMatch=profile&&[...candidateIds].some(id=>!conflicting.has(id)&&profiles.has(id)&&sameRepairProfile(profile,profiles.get(id)!))
  const comparable=(id:string)=>{
    if(!profile)return true
    const learned=profiles.get(id)
    return !conflicting.has(id)&&(learned?sameRepairProfile(profile,learned):profile.v===1&&!knownMatch)
  }
  if(profile)result.profileExcluded=[...candidateIds].filter(id=>!comparable(id)).length
  const latest=new Map<RepairTactic,RepairEvent>()
  for(const e of [...local,...run]){
    if(!matches(e)||e.status==='progress')continue
    const previous=latest.get(e.tactic)
    if(!previous||e.at>previous.at||e.at===previous.at&&e.status!=='passed')latest.set(e.tactic,e)
  }
  const localIds=new Set([...local,...current].map(e=>e.id))
  const transferred=(input.transferred??[]).slice(-maxEvents).filter(e=>{
    if(!matches(e)||localIds.has(e.id))return false
    const checked=latest.get(e.tactic)
    return !checked||checked.status==='passed'
  })
  const prior=[...transferred,...local].slice(-2*maxEvents).filter(matches).sort((a,b)=>a.at-b.at)
  for(const e of [...prior,...run]){
    if(matches(e)&&comparable(e.id)&&remaining.includes(e.tactic))evidence.set(e.id,e)
  }
  let entries=Array.from(evidence.values())
  const failed=latest.get(result.baseline)
  if(!current.length&&transferred.length&&failed&&failed.status!=='passed'){
    const recovered=localRecovery(entries,localIds,failed)
    if(recovered&&latest.get(recovered)?.status==='passed')
      entries=entries.filter(e=>e.tactic!==recovered||localIds.has(e.id))
  }

  // A retained, checked syntax advance can address a second acquired
  // operation. Each qualified edge is backed by a completed verification
  // chain; a progress event in isolation supplies no positive lesson.
  const origin=input.origin
  if(profile?.stage==='program'&&profile.execution==='command'&&!profile.usesModel&&validOrigin(origin)){
    const all=new Map([...(input.transferred??[]).slice(-maxEvents),...local,...current].filter(valid).map(e=>[e.id,e]))
    const edges=new Map<string,RepairTransition>()
    const uncertain=new Set<string>()
    for(const edge of (input.transitions??[]).slice(-maxEvents*2)){
      if(edge?.v!==1||Object.keys(edge).length!==4||!validOrigin(edge.origin)||!sameOrigin(origin,edge.origin))continue
      const event=all.get(edge.event),complete=all.get(edge.completion)
      if(!event||!complete||event.kind!==kind||complete.kind!==kind||complete.status!=='passed'||
        event.status==='progress'||event.at>complete.at||!profiles.has(event.id)||!profiles.has(complete.id)||
        conflicting.has(event.id)||conflicting.has(complete.id)||
        !sameRepairProfile(profile,profiles.get(event.id)!)||!sameRepairProfile(profile,profiles.get(complete.id)!))continue
      const old=edges.get(event.id)
      if(old&&old.completion!==edge.completion)uncertain.add(event.id)
      else edges.set(event.id,edge)
    }
    const routed=remaining.flatMap(tactic=>{
      const localFailure=latest.get(tactic)
      if(localFailure&&localFailure.status!=='passed')return []
      const observed=entries.filter(e=>e.tactic===tactic&&edges.has(e.id)&&!uncertain.has(e.id)).slice(-16)
      const [before,last]=observed.slice(-2)
      if(before?.status!=='passed'||last?.status!=='passed'||before.at>=last.at||
        edges.get(before.id)!.completion===edges.get(last.id)!.completion)return []
      return [{tactic,events:observed,pulses:observed.map(e=>drive[e.status])}]
    })
    if(routed.length){
      result.transition={observations:routed.reduce((n,row)=>n+row.events.length,0),
        completions:new Set(routed.flatMap(row=>row.events.map(e=>edges.get(e.id)!.completion))).size}
      const recent=routed.reduce((a,b)=>a.events.at(-1)!.at>=b.events.at(-1)!.at?a:b).tactic
      if(mode==='recent'){
        result.observations=result.transition.observations
        result.recent=recent
        return finish('recent',recent)
      }
      try{
        const receipt=await replay(routed.map(row=>row.pulses))
        result.transition.contacts=receipt.contacts
        result.transition.nonlinear=receipt.nonlinear
        const choose=(votes:number[],threshold=0)=>{
          let best=threshold,choice:RepairTactic|undefined
          for(const [i,vote] of votes.entries())if(vote>best){best=vote;choice=routed[i].tactic}
          return choice
        }
        const votes=receipt.states.map(s=>s.vote)
        const ordinary=choose(routed.map(row=>row.pulses.reduce<number>((n,x)=>n+x,0)/(row.pulses.length+1)))
        const linearChoice=choose(routed.map(row=>linear(row.pulses)))
        const soul=choose(votes,.25)
        // Quantize an independently acquired primitive's WEAK readout
        // into a bounded eighth-drive for the subsequent channel. This
        // exploratory coupling remains a shadow decision: it cannot
        // authorize or choose a tactic in the current execution.
        const primitives=[...all.values()].filter(e=>e.kind===origin.kind&&e.tactic===origin.tactic&&e.status!=='progress'&&
          !conflicting.has(e.id)&&profiles.has(e.id)&&sameRepairProfile(origin.profile,profiles.get(e.id)!))
          .sort((a,b)=>a.at-b.at).slice(-16)
        const [earlier,newer]=primitives.slice(-2)
        const localPrimitive=[...local,...current].filter(e=>e.kind===origin.kind&&e.tactic===origin.tactic&&e.status!=='progress')
          .sort((a,b)=>a.at-b.at||Number(a.status!=='passed')-Number(b.status!=='passed')).at(-1)
        if((!localPrimitive||localPrimitive.status==='passed')&&earlier?.status==='passed'&&newer?.status==='passed'&&earlier.at<newer.at){
          try{
            const prep=primitives.map(e=>drive[e.status])
            const a=await replay([prep]),v=a.states[0].vote,l=linear(prep)
            const pulse=Math.trunc(16*v),linearPulse=Math.trunc(16*l)
            if(v>.25&&pulse>0&&pulse<=8&&Math.abs(linearPulse)<=8){
              const seed=(p:number,row:number[])=>p?[p,...row.slice(-15)]:row
              const b=await replay(routed.map(row=>seed(pulse,row.pulses)))
              result.transition.shadow={predecessorVote:v,linearPredecessorVote:l,pulse,linearPulse,
                uncoupled:soul,seeded:choose(b.states.map(s=>s.vote),.25),
                linear:choose(routed.map(row=>linear(seed(linearPulse,row.pulses))),.25),contacts:a.contacts+b.contacts}
            }
          }catch{ /* a shadow probe cannot invalidate the ordinary plan */ }
        }
        if(soul&&soul===ordinary){
          result.observations=result.transition.observations
          result.contacts=receipt.contacts
          result.nonlinear=receipt.nonlinear
          result.ordinary=ordinary
          result.recent=recent
          result.linear=linearChoice
          result.soul=soul
          return finish(soul===result.baseline?'fixed':'corroborated',soul)
        }
      }catch{ /* unavailable edge replay preserves the existing local policy */ }
    }
  }
  const rows=remaining.map(tactic=>{
    const events=entries.filter(e=>e.tactic===tactic).slice(-16)
    result.observations+=events.length
    return {tactic,events,pulses:events.map(e=>drive[e.status])}
  }).filter(r=>r.events.length)
  if(!rows.length)return finish(result.avoided.length?'rotate':'cold')

  // The same veto and stable caller order apply to all controls. A fresh
  // failure overrides older success. Partial outcomes affect the trajectory
  // but alone cannot promote a tactic over the executor's first choice.
  const supported=rows.map(r=>r.events.at(-1)!.status==='passed')
  function select(score:(index:number)=>number){
    let best=0,choice=result.baseline
    for(let i=0;i<rows.length;i++){
      if(!supported[i])continue
      const value=score(i)
      if(value>best){choice=rows[i].tactic;best=value}
    }
    return choice
  }
  result.recent=select(i=>1+entries.lastIndexOf(rows[i].events.at(-1)!))
  if(mode==='recent')return finish('recent',result.recent)
  result.ordinary=select(i=>{
    const p=rows[i].pulses
    return p.reduce<number>((a,b)=>a+b,0)/(1+p.length)
  })
  result.linear=select(i=>linear(rows[i].pulses))
  if(!supported.some(Boolean))return finish('withheld')
  let votes:number[]
  try{
    const receipt=await replay(rows.map(r=>r.pulses))
    result.contacts=receipt.contacts
    result.nonlinear=receipt.nonlinear
    votes=receipt.states.map(s=>s.vote)
    result.soul=select(i=>votes[i])
  }catch{return finish('unavailable')}
  if(result.soul!==result.ordinary){
    // A historical average can lag a real recovery. A positive second
    // spin above half range plus two separate recent passes can override
    // that average. One pass from rest only produces 3/32. A new measured
    // failure removes eligibility immediately and rotates the next attempt.
    const i=rows.findIndex(r=>r.tactic===result.soul)
    const last=rows[i]?.events.slice(-2)??[]
    if(result.soul!==result.baseline&&votes[i]>.25&&last.length===2&&
       last[0].at<last[1].at&&last.every(e=>e.status==='passed'))
      return finish('adaptive',result.soul)
    return finish('withheld')
  }
  if(result.soul===result.baseline)return finish('fixed')
  return finish('corroborated',result.soul)
}
