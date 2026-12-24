import type {Conversation,Message} from './kinds'
import type {DataCatalog,DataPlan,DataReceipt,DatasetRef} from './dataTypes'
import {rssWatchdog,validExecutionBudget} from './dataTypes'
import {completedComparison,mixedSchemaVerified,toolHistory,toolHistoryLimit,type ToolOutcome} from './soulPolicy'
import {replayChannels} from './strategy'

const MiB=1024*1024
export type Budget={threads:number,batch:number,passages:number}

// A measured worker peak approaching its admitted native watchdog calls for
// earlier protection on smaller machines. Retain the legacy absolute limits
// for older receipts; those receipts cannot establish spare capacity.
export function dataMemoryPulse(d:Pick<DataReceipt,'peakBytes'|'executionBudget'>){
  const peak=d.peakBytes,watchdog=rssWatchdog(d.executionBudget)
  if(!Number.isSafeInteger(peak)||peak<=0)return
  const high=Math.min(1024*MiB,watchdog===undefined?Infinity:Math.floor(2*watchdog/3))
  if(peak>=high)return -8
  if(d.executionBudget?.rssWatchdogBytes!==undefined&&watchdog===undefined)return
  const low=Math.min(256*MiB,watchdog===undefined?Infinity:Math.floor(watchdog/4))
  if(peak<=low)return 8
}

// Keep at most one complete, hint-independent schema per active selection.
// Never put rows, passages or model input into this cache. A change in the
// surviving branch or grant order invalidates the recorded schema.
type Schema={key:string,catalog:DataCatalog}
const schemas=new WeakMap<DatasetRef[],Schema>()
function schemaKey(c:Conversation){
  if(!c.datasets?.length||c.datasets.some(r=>r.live||r.skipped)||typeof c.model!=='string'||
    c.policy!=='auto'&&c.policy!=='soul')return
  return JSON.stringify([c.id,c.model,c.policy,c.origin,c.selected,c.writingId,c.cutoff,c.editBoundary,
    c.datasets.map(d=>[d.id,d.version,d.files])])
}
export function rememberSchema(c:Conversation,catalog:DataCatalog){
  const key=schemaKey(c)
  if(!key||!c.datasets)return
  schemas.delete(c.datasets)
  if(catalog.bundle||catalog.partial!==false||catalog.skipped||!catalog.tables.length||
    catalog.tables.length!==catalog.total||catalog.tables.some(t=>t.columns.length!==t.columnCount))return
  const {version,tables,total,skipped,partition}=catalog
  schemas.set(c.datasets,{key,catalog:{version,tables,total,skipped,partial:false,...(partition?{partition}:{})}})
}
export function compositionSchema(c:Conversation,version:string){
  const saved=c.datasets&&schemas.get(c.datasets)
  if(saved?.catalog.version===version&&saved.key===schemaKey(c))return saved.catalog
}
export function previousSchema(c:Conversation,version:string){
  if(c.model)return compositionSchema(c,version)
}

// The native cache stores schema metadata only, bound to the current grant
// and exact source version. It cannot contribute a result or a worker cost.
export function nativeCatalogEligible(c:Conversation,refs:DatasetRef[]){
  const grant=refs[0],formats=grant?.formats,selected=c.datasets?.[0]
  return !!c.id&&!c.origin&&!c.selected&&!c.writingId&&
    (c.policy==='auto'||c.policy==='soul')&&refs.length===1&&c.datasets?.length===1&&
    !!selected&&selected.id===grant.id&&selected.version===grant.version&&selected.files===grant.files&&
    !!grant.version&&!grant.live&&!grant.skipped&&grant.files===1&&!!formats&&
    Object.entries(formats).length===1&&Object.entries(formats).every(([name,count])=>
      ['csv','tsv','parquet','arrow','feather'].includes(name)&&count===1)
}

// Hold the original receipt and its cached representation once per renderer.
// Follow-ups share these bounds. A reopened selection or restored journal
// alone cannot supply evidence. Native grant checks surround every use.
type Link={id:string,content:string,index:number,prior:string,reversed:boolean}
type Publication={scope:string,terms:string,reverse:string,snapshot:string,cached?:string,links:WeakMap<Message,Link>}
let publications=new WeakMap<DatasetRef[],Publication>()
function publicationScope(c:Conversation,q:Message){
  if(c.origin||!c.datasets?.length||c.datasets.some(r=>r.live||r.skipped)||q.role!=='user'||
    c.policy!=='auto'&&c.policy!=='soul')return
  return JSON.stringify([c.id,c.model,c.policy,c.cutoff,c.editBoundary,c.selected,c.writingId,
    q.id,q.content,c.datasets.map(r=>[r.id,r.version,r.files])])
}

export function rememberPublication(c:Conversation,d:DataReceipt){
  const mark=d.verification?.publication
  if(mark?.version!==1||mark.status!=='verified'||d.plan.comparison!=='publication'||
    !d.complete||d.cached||d.indexedFiles===undefined||d.verification?.review?.rejected||
    d.fallback||d.approximate||d.recovery||d.phraseDocuments?.length!==2||!d.citations.length)return
  const scope=publicationScope(c,c.messages.at(-1)!)
  const terms=d.plan.terms
  const pair=/^("[^"\r\n]{1,512}") OR ("[^"\r\n]{1,512}")$/u.exec(terms)
  if(!scope||!c.datasets||!pair||pair[1]===pair[2])return
  const snapshot=JSON.stringify(d)
  if(snapshot.length>384*1024)return
  publications=new WeakMap()
  publications.set(c.datasets,{scope,terms,reverse:pair[2]+' OR '+pair[1],snapshot,links:new WeakMap()})
}

// Swapping two exact titles preserves the set union, but the per-title
// counts must follow the question. Keep the actual worker SQL, parameters
// and source numbering intact. The answer path checks every heading and
// recomputes the comparison, including before/after polarity.
function swapTitles(d:DataReceipt,terms:string){
  return {...d,plan:{...d.plan,terms},phraseDocuments:[d.phraseDocuments![1],d.phraseDocuments![0]]}
}

export function previousPublication(c:Conversation,plan:DataPlan){
  if(plan.comparison!=='publication'||!c.datasets)return
  const saved=publications.get(c.datasets)
  const index=c.messages.length-1,active=c.messages[index]
  if(!saved||!active?.id||c.policy!=='auto'&&c.policy!=='soul')return
  const reversed=plan.terms===saved.reverse
  if(!reversed&&plan.terms!==saved.terms)return
  const nextLink={id:active.id,content:active.content,index,prior:c.messages[index-2]?.id,reversed}
  const seen=new Set([active.id])
  // Traverse only links issued in this renderer after both grant checks.
  // The ordinary worker budget never skips turns, even on a cache miss.
  for(let i=index-2;i>=0&&i>=index-toolHistoryLimit;i-=2){
    const q=c.messages[i],m=c.messages[i+1],d=m.data
    if(!q.id||!m.id||q.id===m.id||seen.has(q.id)||seen.has(m.id)||!d)return
    seen.add(q.id)
    seen.add(m.id)
    if(d.verification?.publication?.status==='reused'){
      const link=saved.links.get(q)
      if(!link||link.index!==i||link.id!==q.id||link.content!==q.content||link.prior!==c.messages[i-2]?.id||
        d.plan?.terms!==(link.reversed?saved.reverse:saved.terms)||
        !Array.isArray(d.phraseDocuments)||d.phraseDocuments.length!==2||!completedComparison(c,q,m)||
        JSON.stringify(link.reversed?swapTitles(d,saved.terms):d)!==saved.cached)return
      continue
    }
    if(saved.scope!==publicationScope(c,q)||JSON.stringify(d)!==saved.snapshot)return
    if(i<(c.editBoundary??0)||!completedComparison(c,q,m,true))return
    const source=JSON.parse(saved.snapshot) as DataReceipt
    const evidence=reversed?swapTitles(source,saved.reverse):source
    const checked=()=>{
      saved.cached??=JSON.stringify(reversed?swapTitles(evidence,saved.terms):evidence)
      saved.links.set(active,nextLink)
    }
    return {evidence,checked}
  }
}

// A large, single-file Parquet projection followed by simple reductions can
// exploit four workers even on the first question. This is a cost hint only.
// Preserve every prior pressure/replay decision and the broker's CPU limits.
export function scanBudget(c:Conversation,plan:DataPlan,budget:Budget,step:number):Budget{
  const grants=c.messages.at(-1)?.datasets
  const file=grants?.[0]
  if(step!==1||budget.threads!==2||c.policy!=='auto'&&c.policy!=='soul'||
    c.messages.slice(0,-1).some(m=>m.datasets?.length||m.data)||
    grants?.length!==1||!file||file.live||file.files!==1||file.bytes<64*MiB||!file.name.toLowerCase().endsWith('.parquet')||
    plan.kind!=='investigate'||plan.tables?.length!==1||plan.terms||!plan.sql||!plan.program||
    !/^\s*select\b/i.test(plan.sql)||/\b(?:join|order|group|distinct|over|union|intersect|except|limit|offset|sample)\b/i.test(plan.sql)||
    !/^\s*def\s+analyze\s*\(\s*rows\s*\)/.test(plan.program)||
    !/\b(?:sum|mean|min|max)\s*\(/.test(plan.program)||/\b(?:sorted|range|while)\b|\bin\s+rows\s*:/.test(plan.program))return budget
  return {...budget,threads:4}
}

// A structured query and a compiled investigation can corroborate one
// table's schema, but their memory costs are not interchangeable. The
// caller already verified the executor event and original grant lineage.
function schemaEvidence(m:Message,table:string){
  const d=m.data
  return m.soulOutcomes?.length===1&&d?.limited===false&&d.citations?.length===0&&
    d.plan.table===table&&!d.plan.join&&!d.plan.terms&&
    (d.plan.kind==='query'||d.plan.kind==='investigate'&&d.investigation?.compiled===true&&
      d.investigation.steps.every(s=>!s.preview&&!s.limited&&!s.program&&!s.terms&&
        s.counts.length===1&&s.counts[0].id===table))
}

// Compare a learned gating decision before inspecting the next catalog.
// The actual production metadata proof does not need a prediction. These
// controls consume only fresh, verified, schema-compatible calculations.
// The route that acquired their schema is immaterial to this witness;
// the native broker still needs its own current proven descriptor.
export async function catalogStrategy(c:Conversation,version:string,replay=replayChannels,now=Date.now()){
  const result={observations:0,recent:false,linear:0,contacts:0,nonlinear:0,native:false,vote:0}
  const active=c.messages.at(-1),refs=active?.datasets
  if(active?.role!=='user'||!refs||!nativeCatalogEligible(c,refs)||refs[0].version!==version)return result
  const positions:number[]=[]
  for(let i=c.messages.length-2;i>Math.max(0,c.editBoundary??0)&&positions.length<6;i-=2)positions.push(i)
  const turns=new Set(positions.map(i=>c.messages[i-1]?.id))
  const events=new Map(toolHistory(c,[],now,turns).filter(e=>e.tool==='data').map(e=>[e.turn,e]))
  const pulses:number[]=[],seen=new Set([active.id])
  for(const i of positions){
    const m=c.messages[i],q=c.messages[i-1],data=m.data,event=q&&events.get(q.id)
    if(!q?.id||!m.id||q.id===m.id||seen.has(q.id)||seen.has(m.id)||!event||!m.soulOutcomes?.includes(event)||
      !data||data.version!==version||!schemaEvidence(m,'t0')||data.verification?.sourceTables!==1)break
    pulses.unshift(8);seen.add(q.id);seen.add(m.id)
  }
  result.observations=pulses.length
  result.recent=pulses.length>=2
  let a=0,b=0
  for(const p of pulses){const x=p/8;b=b/4+(3*x+9*a)/16;a=(a+3*x)/4}
  result.linear=a*b>0?b/2:0
  if(!result.recent)return result
  try{
    const state=await replay([pulses]),vote=state.states[0].vote
    if(Number.isFinite(vote)&&Math.abs(vote)<=.5){
      result.vote=vote;result.contacts=state.contacts;result.nonlinear=state.nonlinear
      result.native=vote>.25
    }
  }catch{/* Shadow comparison; the broker proof remains independent. */}
  return result
}

// A repeated check can accompany a new calculation. Compare it against the
// immediately preceding, wholly measured investigation. Only the fresh work
// can corroborate the existing schema. Its cost says nothing about executing
// every step, so it never widens a worker budget or enters tool history.
function mixedSchema(c:Conversation,version:string,last:number){
  const m=c.messages[last],prior=c.messages[last-2]
  if(last<3||last-3<(c.editBoundary??0)||c.origin||c.selected||c.writingId||c.datasets?.length!==1||
    m?.data?.plan?.kind!=='investigate'||prior?.data?.plan?.kind!=='investigate')return
  const saved=previousSchema(c,version)
  const table=saved?.total===1&&saved.tables[0]?.kind==='table'?saved.tables[0].id:undefined
  if(!table||!mixedSchemaVerified(c,c.messages[last-1],m))return
  for(const turn of [prior,m]){
    const d=turn.data!,steps=d.investigation?.steps
    if(!Array.isArray(steps)||!steps.length||steps.length>64||d.verification?.sourceTables!==1||
      d.verification.operations!==steps.length||d.verification.identities<steps.length-1||!schemaEvidence(turn,table)||
      steps.some(s=>s.total!=='1'||!Array.isArray(s.rows)||s.rows.length!==1||!Array.isArray(s.rows[0])||
        !Array.isArray(s.columns)||!s.columns.length||s.columns.length>64||s.rows[0].length!==s.columns.length))return
  }
  const earlier=prior.data.investigation!.steps
  const bySQL=new Map(earlier.map(s=>[s.sql,s]))
  const population=earlier[0].counts[0].rows
  if(earlier.some(s=>s.cached!==false||s.counts[0].rows!==population))return
  for(const step of m.data.investigation!.steps){
    if(step.counts[0].rows!==population)return
    const original=bySQL.get(step.sql)
    if(step.cached){
      if(!original||step.total!==original.total||JSON.stringify(step.columns)!==JSON.stringify(original.columns)||
        JSON.stringify(step.rows)!==JSON.stringify(original.rows))return
    }else if(original)return
  }
  return table
}

// A complete saved catalog and two contiguous, verified turns can confirm
// the schema independently of their memory costs. Native source version
// and permission checks still surround every use.
function confirmedSchema(c:Conversation,version:string,kind:DataPlan['kind']|undefined,last:number,events:Map<string,ToolOutcome>){
  const saved=previousSchema(c,version)
  if(!saved||last<3)return false
  const newer=c.messages[last],older=c.messages[last-2]
  const latest=c.messages[last-1],earlier=c.messages[last-3]
  const ids=[newer.id,older.id,latest.id,earlier.id,c.messages.at(-1)?.id]
  if(ids.some(id=>!id)||new Set(ids).size!==ids.length||
    !newer.data||!older.data||newer.data.version!==version||older.data.version!==version||
    kind!==undefined&&newer.data.plan.kind!==kind)return false
  const prior=events.get(earlier.id)
  if(!prior||older.soulOutcomes?.length!==1||older.soulOutcomes[0]!==prior)return false
  const recent=events.get(latest.id)
  if(!recent){
    return newer.data.plan.kind==='investigate'&&!!mixedSchema(c,version,last)&&newer.soulOutcomes![0].at>=prior.at
  }
  if(newer.soulOutcomes?.length!==1||newer.soulOutcomes[0]!==recent||recent.at<prior.at)return false
  if(newer.data.plan.kind===older.data.plan.kind)return true
  const table=saved.total===1&&saved.tables[0]?.kind==='table'?saved.tables[0].id:undefined
  return !!table&&!c.origin&&c.datasets?.length===1&&schemaEvidence(newer,table)&&schemaEvidence(older,table)
}

// Hints for the next local worker. The worker enforces its own pressure,
// memory and CPU ceilings. A batch is a processing unit, never a row limit.
export async function dataPolicy(c:Conversation,version:string,kind?:DataPlan['kind']):Promise<Budget>{
  return (await dataRecommendation(c,version,kind)).budget
}

export function dataRecommendation(c:Conversation,version:string,kind?:DataPlan['kind']){
  return recommendation(c,version,kind,c.messages.length-2)
}

async function recommendation(c:Conversation,version:string,kind:DataPlan['kind']|undefined,last:number){
  const normal={budget:{threads:2,batch:32768,passages:8},reuseSchema:false}
  if(!version||!c.id||c.policy!=='auto'&&c.policy!=='soul'||
     kind==='clarify'||kind==='overview'||c.messages[last]?.data?.cached)return normal
  const active=c.messages.at(-1)
  if(active?.role!=='user'||!active.datasets?.length||active.datasets.some(r=>r.live||r.skipped))return normal
  // Only these six request IDs can supply a pulse. The second also
  // supplies the witness for a mixed cached/fresh investigation.
  const positions:number[]=[]
  for(let i=last;i>0&&positions.length<6;i-=2)positions.push(i)
  const turns=new Set(positions.map(i=>c.messages[i-1].id))
  const history=toolHistory(c,[],Date.now(),turns).filter(e=>e.tool==='data')
  if(!history.length)return normal
  const events=new Map(history.map(e=>[e.turn,e]))
  const reuseSchema=confirmedSchema(c,version,kind,last,events)
  const seen=new Set([active.id])
  const pulses:number[]=[]
  let constrained=false
  // Keep a contiguous run of checked work. In particular, a failed or
  // stopped request cannot inherit a fast path from older successes.
  for(const i of positions){
    const m=c.messages[i],q=c.messages[i-1],d=m.data
    const event=events.get(q.id)
    if(!event||!m.soulOutcomes?.includes(event)||!d||d.version!==version||
       seen.has(q.id)||seen.has(m.id)||q.id===m.id)break
    seen.add(q.id)
    seen.add(m.id)
    kind??=d.plan.kind
    // Different execution kinds and mixed cached/fresh investigations can
    // corroborate a catalog, but cannot supply comparable resource costs.
    if(d.plan.kind!==kind)break
    const applied=d.executionBudget
    // Older journals may lack pressure telemetry. A low RSS under an
    // unknown limit cannot establish spare capacity for additional readers.
    if(pulses.length<2&&(!validExecutionBudget(applied)||applied.constrained||
      applied.threads<2||applied.batch<32768||rssWatchdog(applied)===undefined))constrained=true
    const pulse=dataMemoryPulse(d)
    if(pulse===undefined)break
    pulses.unshift(pulse)
  }
  // Reduce immediately on a large peak, regardless of older momentum.
  // Skip the native call unless a vote can actually change the decision.
  if(pulses.at(-1)===-8)return {budget:{threads:1,batch:8192,passages:8},reuseSchema}
  if(constrained||pulses.at(-2)!==8||pulses.at(-1)!==8)return {...normal,reuseSchema}
  try{
    const {states}=await replayChannels([pulses])
    const vote=states[0].vote
    if(vote>.25&&vote<=.5)return {budget:{threads:4,batch:65536,passages:10},reuseSchema}
  }catch{ /* The ordinary budget also works without the replay service. */ }
  return {...normal,reuseSchema}
}
