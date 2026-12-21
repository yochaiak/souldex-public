import {dataJob} from './dataBridge'
import {checkGrants} from './dataRecovery'
import {traceReply} from './analysisTrace'
import type {DataBundle,DataCatalog,DataProgress,DataReceipt,DatasetRef} from './dataTypes'
import {capacity} from './dataCapacity'
import {groupRatio} from './dataGroupRatio'
import type {Conversation,Locale} from './kinds'
import type {Turn} from './pantheon'

// Keep a bounded index attached to the active grant list only. Never serialize
// the collection into a conversation. A new grant can add independent source
// partitions without rescanning the unchanged contents of the original set.
type Index={owner:string,scope:string,bundle:DataBundle,peak:number,elapsed:number,added:number}
const active=new WeakMap<DatasetRef[],Index>()
const stamp=(refs:DatasetRef[])=>refs.map(r=>r.version).join(':')
const scope=(refs:DatasetRef[])=>JSON.stringify(refs.map(r=>[r.id,r.version,r.files,!!r.live,r.skipped??0]))
const count=(refs:DatasetRef[])=>refs.reduce((n,r)=>n+r.files,0)
export function indexFor(owner:string,refs:DatasetRef[]){
  const cached=active.get(refs)
  return cached?.owner===owner&&cached.scope===scope(refs)?cached:undefined
}
function safeBundle(bundle:DataBundle|undefined,files:number):bundle is DataBundle{
  if(!bundle?.complete||!bundle.sources.length||JSON.stringify(bundle).length>200000)return false
  const ids=new Set(bundle.sources.map(s=>s.id.split('_')[0]))
  for(let i=0;i<files;i++)if(!ids.has('t'+i))return false
  return ids.size===files
}
export async function prepareCollection(owner:string,refs:DatasetRef[],previous:DatasetRef[],signal:AbortSignal,
  progress:(p:DataProgress)=>void){
  if(refs.some(s=>s.live||s.skipped)||count(refs)>512||count(refs)<2||
    refs.reduce((n,s)=>n+s.bytes,0)>8*1024*1024)return
  const old=refs.length>previous.length&&previous.every((r,i)=>r===refs[i])?indexFor(owner,previous):undefined
  const next=old?refs.slice(previous.length):refs
  const start=performance.now()
  const reply=await dataJob<DataCatalog>(owner,{op:'inspect',hint:'',sources:next.map(g=>g.id),versions:next.map(g=>g.version)},signal,progress)
  if(!reply||reply.version!==stamp(next)||reply.skipped||!safeBundle(reply.bundle,count(next)))return
  let bundle=reply.bundle
  if(old){
    await checkGrants(owner,refs,signal,progress)
    const offset=count(previous)
    const rename=(id:string)=>id.replace(/^t(\d+)/,(_,n)=>'t'+(Number(n)+offset))
    const sources=[...old.bundle.sources,...bundle.sources.map(s=>({...s,id:rename(s.id)}))]
    const records=old.bundle.records.map(g=>({...g,rows:g.rows.slice()}))
    for(const g of bundle.records){
      const rows=g.rows.map(r=>({...r,id:rename(r.id)}))
      const similar=records.find(t=>JSON.stringify(t.columns)===JSON.stringify(g.columns))
      if(similar)similar.rows.push(...rows)
      else records.push({...g,rows})
    }
    bundle={complete:true,sources,records}
  }
  if(safeBundle(bundle,count(refs)))active.set(refs,{owner,scope:scope(refs),bundle,added:count(next),
    elapsed:Math.round(performance.now()-start),peak:reply.peakBytes??0})
}

// After reopening a chat there is no WeakMap entry. Only restore a complete
// index from a broker inspection with matching versions and a checked answer.
export function restoreCollection(owner:string,refs:DatasetRef[],catalog:DataCatalog,elapsed:number){
  if(refs.some(r=>r.live||r.skipped)||catalog.skipped||catalog.version!==stamp(refs)||
    !safeBundle(catalog.bundle,count(refs)))return
  active.set(refs,{owner,scope:scope(refs),bundle:catalog.bundle,peak:catalog.peakBytes??0,
    elapsed:Math.round(elapsed),added:count(refs)})
}

type Call=(purpose:'data_terms',prompt:Turn[])=>Promise<string>
export async function decide(c:Conversation,refs:DatasetRef[],bundle:DataBundle,locale:Locale,read:Call,
  phase:(s:string)=>void,peak:number,hasModel:boolean){
  if(!safeBundle(bundle,count(refs))||refs.some(r=>r.live||r.skipped))return
  const start=performance.now(),question=c.messages.at(-1)!.content
  let prior,ratio,latest=true
  for(let i=c.messages.length-2;i>0;i-=2){
    const m=c.messages[i],user=c.messages[i-1],grants=user.datasets
    if(!grants?.length||!grants.every((r,j)=>refs[j]?.id===r.id&&refs[j]?.version===r.version))break
    if(grants.length===refs.length&&traceReply(c.id,user,m))continue
    if(m.state!=='done'||!m.data?.complete||m.data.version!==stamp(grants)||
       m.data.approximate||m.data.limited||!m.data.verification||m.data.verification.review?.rejected)break
    if(latest&&grants.length===refs.length)ratio=m.data.decision?.ratioQuestion
    latest=false
    if(m.data.decision?.terms){
      prior=m.data.decision
      break
    }
  }
  const found=groupRatio(bundle,question,locale,ratio)??
    await capacity(bundle,question,locale,read,prior,phase,hasModel)
  if(!found)return
  const {content,citations,operations,...details}=found
  if(!citations.length||citations.length>48||!citations.every(x=>bundle.sources.some(s=>s.id===x.id&&s.name===x.name)))throw Error('data_verification')
  const data:DataReceipt={
    decision:{...details,files:count(refs)},version:stamp(refs),columns:[],rows:[],sql:'',parameters:[],
    plan:{kind:'search',terms:'',table:'*',join:'',left:'',right:'',filters:[],group:[],metrics:[],sort:'',descending:false,limit:0,format:'none'},
    matched:String(citations.length),total:String(bundle.sources.length),citations,sources:Array.from(new Set(citations.map(x=>x.name))),
    peakBytes:peak,elapsedMs:Math.round(performance.now()-start),limited:false,warnings:[],cached:false,approximate:false,complete:true,
    verification:{operations,identities:0,sourceTables:bundle.sources.length}
  }
  return {content,data}
}
