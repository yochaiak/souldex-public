import type {DataCitation,DataReceipt,DataStep} from './dataTypes'
import {maxDataCitations,ocrWarning,rssWatchdog,stepOffset,validExecutionBudget} from './dataTypes'

const encoder=new TextEncoder()
export const dataBytes=(text:string)=>encoder.encode(text).byteLength
export const jsonBytes=(value:unknown)=>dataBytes(JSON.stringify(value))

// Never cut a numeric value, pair a value with a partial field name, or
// renumber evidence just because it is no longer among the latest steps.
type Sample={
  step:number,title?:string,columns:string[],rows:DataStep['rows'],outputRows:string,
  sourceRows?:DataStep['counts'],programInputRows?:string,approximate?:boolean,limited:boolean,
  warnings?:string[],sql?:string,program?:string,terms?:string,passages?:string[]
}
function prefix<T>(items:T[],room:number){
  const selected:T[]=[]
  for(const item of items){
    room-=jsonBytes(item)+1
    if(room<0)break
    selected.push(item)
  }
  return selected
}

export function sample(s:DataStep,index:number,budget:number,planning=false,passages?:DataCitation[]){
  const result:Sample={step:index+1,columns:[],rows:[],outputRows:s.total,limited:true}
  if(s.approximate)result.approximate=true
  let room=budget-jsonBytes(result)
  function include(part:Partial<Sample>){
    const change=jsonBytes(part)-1
    if(change>room)return false
    Object.assign(result,part)
    room-=change
    return true
  }
  const columns=include({columns:s.columns})
  if(columns){
    result.rows=prefix(s.rows,Math.min(room,Math.max(240,Math.floor(budget*.6))))
    room-=jsonBytes(result.rows)-2
    result.limited=s.limited||result.rows.length<s.rows.length
  }
  if(s.title)include({title:s.title})
  if(planning&&passages?.length)include({passages:passages.filter(p=>!p.ocr).slice(0,2).map(p=>p.text.slice(0,240))})
  if(planning&&s.program)include({program:s.program})
  if(planning&&s.sql)include({sql:s.sql.slice(0,850)})
  if(planning&&s.terms)include({terms:s.terms})
  if(s.inputRows!==undefined)include({programInputRows:s.inputRows})
  if(s.counts.length)include({sourceRows:s.counts})
  if(s.warnings.length)include({warnings:s.warnings.slice(0,3)})
  if(columns&&result.rows.length<s.rows.length){
    result.rows.push(...prefix(s.rows.slice(result.rows.length),room))
    result.limited=s.limited||result.rows.length<s.rows.length
  }
  return result
}

export function requestedSteps(question:string,count:number,offset=0){
  const ids=new Set<number>()
  for(const m of question.matchAll(/(?:\bQ|\b(?:step|operation|query)\s*#?\s*|שלב\s*)(\d+)\b/giu)){
    const i=Number(m[1])-1-offset
    if(Number.isSafeInteger(i)&&i>=0&&i<count)ids.add(i)
  }
  return [...ids]
}

// Spend bytes on the latest result, the baseline and explicitly named
// operations, then work backwards. Dropping an operation from a prompt does
// not change any subsequent Q numbers, including in resumed investigations.
export function evidenceWindow(steps:DataStep[],question:string,budget:number,
  passages?:Map<number,DataCitation[]>,includeSQL=!!passages,offset=0){
  if(!steps.length||budget<2)return []
  const last=steps.length-1
  const order=new Set([last,0,...requestedSteps(question,steps.length,offset)])
  const slots=Math.max(1,Math.floor((budget-2)/(includeSQL?240:175)))
  for(let i=last-1;i>=0&&order.size<slots;i--)order.add(i)
  const entries=new Map<number,Sample>()
  let free=budget-2
  for(const i of order){
    if(free<64||entries.size>=slots)break
    const room=Math.floor(free/(Math.min(slots,order.size)-entries.size))-1
    const item=sample(steps[i],offset+i,room,includeSQL,passages?.get(i))
    const cost=jsonBytes(item)+1
    if(cost>free)continue
    entries.set(i,item)
    free-=cost
  }
  for(const [i,current] of entries){
    if(free<32)break
    const old=jsonBytes(current)
    const next=sample(steps[i],offset+i,old+free,includeSQL,passages?.get(i))
    const cost=jsonBytes(next)-old
    if(cost<=free&&next.rows.length>=current.rows.length){
      entries.set(i,next)
      free-=cost
    }
  }
  return [...entries.values()].sort((a,b)=>a.step-b.step)
}

// The prior plan is a convenience for follow-ups. Preserve exact IDs for
// explicitly named operations and keep old values out of live database work.
export function priorScope(d:DataReceipt|undefined,question:string,previous:string|undefined,live:boolean,total:number,
  earlier:DataReceipt[]=[]){
  const date=new Date().toLocaleDateString('sv-SE')
  const steps=d?.investigation?.steps??[]
  const offset=d?stepOffset(d):0
  const end=offset+steps.length
  const wanted=requestedSteps(question,end)
  const order=new Set([...wanted,end-1,end-2,offset])
  const selected=new Map<number,DataStep>()
  for(const i of order)if(steps[i-offset])selected.set(i,steps[i-offset])
  // Only resolve explicit names against the contiguous checkpoint chain
  // authorized by the conversation. Never import an unrelated prior turn.
  if(!live&&offset&&wanted.some(i=>i<offset)){
    let boundary=offset
    for(const prior of earlier){
      const base=stepOffset(prior),part=prior.investigation
      if(prior.version!==d?.version||prior.complete||!part?.stop||!part.steps.length||
        base+part.steps.length!==boundary)break
      for(const i of wanted)if(i>=base&&i<boundary)selected.set(i,part.steps[i-base])
      boundary=base
      if(!boundary)break
    }
  }
  let plan=d?.plan
  if(plan&&jsonBytes(plan)>1800)plan=undefined
  const scope={date,total,previous:previous?.slice(0,700),plan,earlier:[] as unknown[]}
  if(jsonBytes(scope)>2600)scope.previous=previous?.slice(0,200)
  let room=4200-jsonBytes(scope)
  for(const i of order){
    const s=selected.get(i)
    if(!s||room<180)continue
    const entry=live?{step:i+1,title:s.title,sql:s.sql.slice(0,800)}:sample(s,i,Math.min(room-2,s.program?3000:1300),true)
    if(live&&s.program&&jsonBytes({...entry,program:s.program})<room)Object.assign(entry,{program:s.program})
    if(jsonBytes(entry)+1>room)continue
    scope.earlier.push(entry)
    room-=jsonBytes(entry)+1
  }
  return JSON.stringify(scope)
}

// Retain one native receipt for the current answer. Older workers contribute
// only their trace, bounded whole rows and a shared pool of candidate text.
// The clock and trace budget bound a segment independently of its step count.
const stepBudget=900*1024
const passageBudget=192*1024
export class InvestigationHistory {
  steps:DataStep[]=[]
  passages=new Map<number,DataCitation[]>()
  last?:DataReceipt
  limited=false
  complete=true
  approximate=false
  cached=true
  peakBytes=0
  indexedFiles=0
  ocrDocuments?:number
  ingestMs=0
  indexBytes?:number
  executionBudget?:DataReceipt['executionBudget']
  elapsedMs=0
  warnings=new Set<string>()
  sources=new Set<string>()
  private metadata=2
  private missingBudget=false
  private missingWatchdog=false
  private values=0
  private text=0

  get full(){return this.metadata>=stepBudget-128*1024}

  append(title:string,r:DataReceipt,operationKey?:string){
    // Document searches in this investigation read the same grant. A
    // second search must neither double-count scans nor erase a disclosure
    // when the final step only reads a structured table.
    if(r.ocrDocuments){
      if(this.ocrDocuments&&this.ocrDocuments!==r.ocrDocuments)throw Error('data_changed')
      this.ocrDocuments=r.ocrDocuments
      this.warnings.add(ocrWarning)
    }
    this.last=r
    this.limited ||= r.limited||r.citations.length>12
    this.complete &&= r.complete
    this.cached &&= r.cached
    this.approximate ||= r.approximate
    if(!r.cached){
      this.indexedFiles+=r.indexedFiles??0
      this.ingestMs+=r.ingestMs??0
      this.indexBytes=r.indexBytes??this.indexBytes
      this.peakBytes=Math.max(this.peakBytes,r.peakBytes)
      const applied=r.executionBudget,prior=this.executionBudget
      if(!validExecutionBudget(applied)||!Number.isSafeInteger(r.peakBytes)||r.peakBytes<=0){
        this.missingBudget=true
        this.executionBudget=undefined
      }else if(!this.missingBudget){
        const watchdog=rssWatchdog(applied)
        if(watchdog===undefined)this.missingWatchdog=true
        this.executionBudget={
          threads:Math.min(applied.threads,prior?.threads??applied.threads),
          batch:Math.min(applied.batch,prior?.batch??applied.batch),
          constrained:applied.constrained||!!prior?.constrained,
          ...(!this.missingWatchdog&&watchdog!==undefined?{
            rssWatchdogBytes:Math.min(watchdog,rssWatchdog(prior)??watchdog)
          }:{})
        }
      }
    }
    this.elapsedMs+=r.elapsedMs
    for(const w of r.warnings)if(this.warnings.size<24)this.warnings.add(w)
    for(const name of r.sources)this.sources.add(name)
    const step:DataStep={title,operationKey,sql:r.sql,program:r.plan.program||undefined,terms:r.plan.terms||undefined,
      columns:r.columns,rows:r.rows,total:r.total,limited:r.limited,approximate:r.approximate,warnings:r.warnings,
      sources:r.sources,counts:r.counts??[],inputRows:r.inputRows,elapsedMs:r.elapsedMs,cached:r.cached,
      programMode:r.programMode,batches:r.batches}
    const i=this.steps.length
    this.steps.push(step)
    // Reserve room for the preview flag and the final S references.
    this.metadata+=jsonBytes({...step,rows:[]})+18+(r.citations.length?56:0)
    this.values+=jsonBytes(step.rows)
    if(this.metadata+this.values>stepBudget)this.compact()
    if(r.citations.length){
      const candidates=prefix(r.citations.slice(0,12),passageBudget-2)
      if(candidates.length<r.citations.length)this.limited=true
      const room=jsonBytes(candidates)
      // The most recent passages are the ones the next operation may depend
      // on. Retain the first as well when space permits.
      while(this.text+room>passageBudget&&this.passages.size){
        const ids=this.passages.keys()
        const first=ids.next().value!
        const victim=ids.next().value??first
        this.text-=jsonBytes(this.passages.get(victim))
        this.passages.delete(victim)
        this.limited=true
      }
      this.passages.set(i,candidates)
      this.text+=room
    }
  }

  private compact(){
    // Reclaim spare capacity in one pass to avoid rescanning history after
    // each scalar operation. Never truncate the current result or a value.
    const last=this.steps.length-1
    this.values=jsonBytes(this.steps[last].rows)
    let room=stepBudget-this.metadata-this.values-48*1024
    for(let i=last-1;i>=0;i--){
      const s=this.steps[i]
      const keep=prefix(s.rows,Math.max(0,Math.floor(room/(i+1))))
      if(keep.length<s.rows.length){
        s.rows=keep
        s.preview=true
        s.limited=true
        this.limited=true
      }
      const bytes=jsonBytes(s.rows)
      room-=bytes
      this.values+=bytes
    }
  }

  citations(){
    // Rebuild references for each durable snapshot. Later compaction may
    // evict earlier passages, so their old S numbers must never survive.
    for(const step of this.steps)delete step.passageIds
    const citations:DataCitation[]=[],known=new Map<string,number>()
    const indexes=[...this.passages.keys()]
    // Keep the baseline and latest operations in their original order.
    if(indexes.length>maxDataCitations)indexes.push(...indexes.splice(1,indexes.length-maxDataCitations))
    // Interleave the first result from each operation before taking more
    // excerpts from the same search. Repeated passages share a stable ID.
    for(let j=0;j<12;j++)for(const i of indexes){
      const p=this.passages.get(i)?.[j]
      if(!p)continue
      const key=JSON.stringify([p.id,p.location,p.text,!!p.ocr])
      let id=known.get(key)
      if(id===undefined){
        if(citations.length===maxDataCitations){this.limited=true;continue}
        id=citations.push(p)
        known.set(key,id)
      }
      const ids=this.steps[i].passageIds??=[]
      if(!ids.includes(id))ids.push(id)
    }
    return citations
  }
}
