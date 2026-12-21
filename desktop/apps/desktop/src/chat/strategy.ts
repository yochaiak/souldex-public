import { invoke } from '@tauri-apps/api/core'
import type { Policy } from './kinds'
import { terms, overlap } from './pantheon-source.js'
import { dependencyGraph } from './soulGraph.js'
import type {ProjectSearchIndex} from './projectSearchIndex'

export type FileRef = {path:string, hash:string, beforeHash?:string, text?:string}
export type Experience = {id:string, project:string, goal:string, ok:boolean, files:FileRef[],baseId?:string,model?:string,rejectedAt?:number}
type Input = {project:string, goal:string, intent?:string, search?:string, mode:Policy, files:FileRef[], history:Experience[], limit?:number,index?:ProjectSearchIndex,semantic?:ReadonlyMap<string,number>,signal?:AbortSignal}
type Channel = {ids:string[], pulses:number[], importedBy?:string,soleImport?:true}
type State = {first:string, second:string, heat:string, vote:number}
type Rank = {path:string, base:number, boost:number, score:number, explicit:boolean, declaration?:boolean,declarationOffset?:number,semanticOffset?:number,
  evidence?:Channel, state?:State}
export type Selection = {layer:string, method:Policy, reason:string, selected:string[],
  observations:number, contacts:number, representedContacts?:number, nonlinear:number, elapsedMs:number,
  ranked:Rank[], backend?:string}
export const layer = 'weak.local.contact/1/context/1'
const hash = (s:string) => typeof s==='string' && /^[0-9a-f]{64}$/.test(s)
const keywords = (s:string) => terms(s.replace(/([a-z])([A-Z])/g,'$1 $2'))
const supportedImport=(r:Rank)=>!!r.evidence?.soleImport&&r.boost>0
const order = (a:Rank,b:Rank) => Number(b.explicit)-Number(a.explicit) ||
  Number(b.semanticOffset!==undefined)-Number(a.semanticOffset!==undefined) ||
  Number(b.declarationOffset!==undefined)-Number(a.declarationOffset!==undefined) ||
  Number(!!b.declaration)-Number(!!a.declaration) ||
  Number(supportedImport(b))-Number(supportedImport(a)) ||
  b.score-a.score || b.base-a.base || (a.path<b.path?-1:a.path>b.path?1:0)

// Match a literal relative path, including ./path and path:line:column.
// A similarly named file in another directory is a different reference.
export function mentions(goal:string,path:string) {
  if(!path)return false
  let at = goal.indexOf(path)
  while (at>=0) {
    const start = at>=2 && goal.slice(at-2,at)==='./' ? at-2 : at
    const prefix = goal.slice(Math.max(0,start-2),start)
    const suffix = goal.slice(at+path.length, at+path.length+3)
    if (!/[\p{L}\p{N}\p{M}._\/\\-]$/u.test(prefix) &&
        !/^\.?[\p{L}\p{N}\p{M}_\/\\-]/u.test(suffix)) return true
    at = goal.indexOf(path, at+1)
  }
  return false
}

// A shared instruction verb or file extension alone is not a topic. Keep
// ordinary lexical search intact, including any proposed search terms.
const generic = new Set(('add remove update change fix edit repair implement please file files code test tests '+
  'תקן לתקן הוסף להוסיף הסר להסיר שנה לשנות עדכן לעדכן קובץ קבצים קוד בדיקה בדיקות בבקשה').split(' '))
function topic(text:string) {
  const words = keywords(text.replace(/\.(?:[cm]?[jt]sx?|py|rs|html?|css|json|md)\b/giu,' '))
  for(const word of words) if(generic.has(word)) words.delete(word)
  return words
}

// Bound work on large authorized trees. Look at the beginning, middle and
// end of long files. PANTHEON caps terms per call, so use short windows.
function content(text:string, query:Set<string>, budget:number) {
  const found = new Set<string>()
  const width = Math.floor(budget/3)
  const pieces = text.length<=budget ? [text] :
    [0, Math.floor((text.length-width)/2), text.length-width].map(i=>text.slice(i,i+width))
  for (const piece of pieces) {
    for(let i=0;i<piece.length && found.size<query.size;i+=384) {
      for (const key of keywords(piece.slice(i,i+416))) if(query.has(key)) found.add(key)
    }
  }
  return found
}

// The planner can identify the defining module even if a caller contains
// more query terms. Require both its exact path and a named declaration in
// that file. This never promotes a planner suggestion to a user instruction.
function declared(file:FileRef,search:string){
  if(!search||!file.text||!mentions(search,file.path)||!/[.][cm]?[jt]sx?$/i.test(file.path))return false
  const names=new Set(search.replaceAll(file.path,' ').match(/[a-zA-Z_$][\w$]*/g))
  if(!names.size)return false
  const declarations=/^[ \t]*(?:export[ \t]+(?:default[ \t]+)?)?(?:async[ \t]+)?(?:function|class|interface|type|enum|const|let|var)[ \t]+([a-zA-Z_$][\w$]*)/gm
  for(const match of file.text.matchAll(declarations))if(names.has(match[1]))return true
  return false
}

async function lexical(goal:string, files:FileRef[], query:Set<string>,search:string,index?:ProjectSearchIndex,semantic?:ReadonlyMap<string,number>,signal?:AbortSignal):Promise<Rank[]> {
  const freq = new Map<string, number>()
  const names = new Map<string, number>()
  const budget = Math.min(32768, Math.floor(2**21/files.length))
  const full=await index?.lookup(files,query,keywords,signal)
  const declarations=index?.declarations(goal,files)??new Map<string,number>()
  const rows = files.map(file=>{
    const name=file.path.split('/').at(-1)!
    names.set(name,(names.get(name)??0)+1)
    const path=keywords(file.path), title=keywords(name)
    const body=full?.get(file.path)??content(file.text??'',query,budget)
    const weights=new Map<string,number>()
    for(const word of query){
      const weight=Number(body.has(word))+Number(path.has(word))+2*Number(title.has(word))
      if(weight){
        weights.set(word,weight)
        freq.set(word,(freq.get(word)??0)+1)
      }
    }
    return {path:file.path,name,weights,declaration:declared(file,search)}
  })
  const idf=new Map([...freq].map(([k,n])=>[k,1+Math.log((1+files.length)/(1+n))]))
  const mass=[...idf.values()].reduce((a,b)=>a+b,0)||1
  return rows.map(({path,name,weights,declaration})=>{
    const base=[...weights].reduce((s,[key,w])=>s+w*idf.get(key)!,0)/mass
    const explicit=mentions(goal,path) || names.get(name)===1 && mentions(goal,name)
    const declarationOffset=declarations.get(path)
    const semanticOffset=semantic?.get(path)
    return {path,base,score:base,boost:0,explicit,...(declaration&&!explicit?{declaration:true}:{}),
      ...(declarationOffset!==undefined?{declarationOffset,declaration:true}:{}),
      ...(semanticOffset!==undefined?{semanticOffset}:{})}
  }).sort(order)
}

// A user-named caller provides a second way to retrieve a previous repair
// even across a change in language. Split one half-strength signal across
// its direct dependencies. A shared provider keeps the strongest path.
// Only a verified outcome on the provider itself can drive its channel.
function contextLinks(input:Input,rows:Rank[]){
  const edges=new Map<string,{caller:string,weight:number}>()
  const named=rows.filter(r=>r.explicit)
  if(!input.history.length||!named.length||named.length>=(input.limit??8))return edges
  const graph=dependencyGraph(new Map(input.files.map(f=>[f.path,f.text])))
  for(const row of named){
    const paths=graph.imports(row.path)
    if(!paths.size)continue
    const weight=1/(2*paths.size)
    for(const path of paths){
      if(!named.some(r=>r.path===path)&&weight>(edges.get(path)?.weight??0))
        edges.set(path,{caller:row.path,weight})
    }
  }
  return edges
}

// The caller supplies model-matched, verified ancestors in chronological
// order. Walk the post-edit hashes backwards. A break retires that path's
// older evidence, even if an earlier hash later happens to match again.
function evidence(input:Input, query:Set<string>,rows:Rank[]) {
  const channels=new Map<string,Channel>()
  const edges=contextLinks(input,rows)
  if(!query.size&&!edges.size)return channels
  const expected=new Map(input.files.map(f=>[f.path,f.hash]))
  const seen=new Set<string>()
  const recent=input.history.filter(e=>e.project===input.project).slice(-16).reverse()
  for(const [age,event] of recent.entries()) {
    if(!event.id || seen.has(event.id) || typeof event.ok!=='boolean' || typeof event.goal!=='string' ||
       !Array.isArray(event.files) || event.files.length>8 ||
       event.files.some(f=>!f || typeof f.path!=='string') ||
       new Set(event.files.map(f=>f.path)).size!==event.files.length) break
    seen.add(event.id)
    const prior=topic(event.goal)
    const cosine=overlap(query,prior)/Math.sqrt(Math.max(1,query.size*prior.size))
    const decay=Math.sqrt(1+age/8)
    const topical=Math.round(16*cosine/decay)
    for(const file of event.files){
      if(!hash(file.hash) || expected.get(file.path)!==file.hash ||
          (file.beforeHash!==undefined && !hash(file.beforeHash))){
        expected.delete(file.path)
        continue
      }
      // No predecessor means a new file. Even byte-identical earlier files
      // at this path belong to a different lifetime.
      if(file.beforeHash===undefined) expected.delete(file.path)
      else expected.set(file.path,file.beforeHash)
      // One observation, one signed pulse. Round the structural contribution
      // down so the sum from a caller never exceeds 8, even after quantizing.
      const edge=edges.get(file.path)
      const linked=Math.floor(16*(edge?.weight??0)/decay)
      const pulse=Math.max(topical,linked)*(event.ok?1:-1)
      if(!pulse)continue
      const channel:Channel=channels.get(file.path)??{ids:[],pulses:[]}
      // If the caller has just one local provider, its verified behavior
      // is stronger context than incidental word matches. The declaration
      // and user tiers stay ahead.
      if(edge&&linked){
        channel.importedBy=edge.caller
        if(edge.weight===.5)channel.soleImport=true
      }
      channel.ids.unshift(event.id)
      channel.pulses.unshift(pulse)
      channels.set(file.path,channel)
    }
  }
  return channels
}

// Explicit and implicit paths never compete across tiers. Identical pulse
// sequences within a tier add the same offset and cannot affect its order.
function contenders(rows:Rank[], channels:Map<string,Channel>, limit:number) {
  if(!channels.size)return []
  const fixed=rows.filter(r=>r.explicit)
  const tiers=[fixed]
  const semantic=rows.filter(r=>!r.explicit&&r.semanticOffset!==undefined)
  if(fixed.length<limit&&semantic.length)tiers.push(semantic)
  if(fixed.length+semantic.length<limit)tiers.push(rows.filter(r=>!r.explicit&&r.semanticOffset===undefined))
  return tiers.flatMap(tier=>{
    if(tier.length<2)return []
    const first=channels.get(tier[0].path)?.pulses.join(',')
    if(tier.every(r=>channels.get(r.path)?.pulses.join(',')===first))return []
    return tier.filter(r=>channels.has(r.path))
  })
}

// Each independent channel starts at zero. Equal chronological pulses
// therefore generate identical trajectories, including heat and threshold
// crossings. Keep path and outcome IDs separate, share only the evaluation.
// The grouping lasts one call. No project state can cross this boundary.
export async function replayChannels(pulses:number[][]) {
  const channels:number[][]=[]
  const indexes=new Map<string,number>()
  const representedContacts=2*pulses.reduce((total,row)=>total+row.length,0)
  if(!pulses.length||representedContacts>256)throw Error('soul_unavailable')
  const positions=pulses.map(row=>{
    if(!row.length||row.length>16||row.some(v=>!Number.isInteger(v)||!v||Math.abs(v)>16))throw Error('soul_unavailable')
    const key=row.join(',')
    const prior=indexes.get(key)
    if(prior!==undefined)return prior
    const index=channels.push(row)-1
    indexes.set(key,index)
    return index
  })
  const result=await invoke<{ok:boolean,version:string,backend:string,contacts:number,
    nonlinear:number,states:State[]}>('context_state',{observation:{channels}})
  const count=2*channels.reduce((s,c)=>s+c.length,0)
  if(!result?.ok || result.version!==layer || result.contacts!==count ||
     !Number.isInteger(result.nonlinear) || result.nonlinear<0 || result.nonlinear>count ||
     result.states.length!==channels.length ||
     !result.states.every(s=>Number.isFinite(s.vote)&&Math.abs(s.vote)<=1)) throw Error('soul_unavailable')
  return {...result,representedContacts,states:positions.map(i=>result.states[i])}
}

// Keep the lexical order intact. Both proposals start from that same order
// and use the same cap, explicit references, evidence and anchor protection.
function ranked(rows:Rank[],limit:number,signal:'ordinary'|'native'){
  const proposal=rows.map(row=>{
    if(!row.evidence)return row
    const p=row.evidence.pulses
    const vote=signal==='ordinary'
      ?p.reduce((s,x)=>s+x,0)/(16*(1+p.length))
      :row.state?.vote??0
    const boost=p.at(-1)!<0?Math.min(0,vote):vote
    return {...row,boost,score:row.base+boost}
  })
  const anchor=limit>1?proposal.find(r=>!r.explicit && r.semanticOffset===undefined && r.base>0 && r.boost>=0):undefined
  proposal.sort(order)
  if(anchor && !proposal.slice(0,limit).includes(anchor) && !proposal[limit-1].explicit && proposal[limit-1].semanticOffset===undefined) {
    proposal.splice(proposal.indexOf(anchor),1)
    proposal.splice(limit-1,0,anchor)
  }
  return proposal
}

const samePrefix=(a:Rank[],b:Rank[],limit:number)=>
  a.slice(0,limit).every((r,i)=>r.path===b[i].path)

// Each upward move must itself have positive support. Demoting an old
// failure alone cannot recommend another file or rearrange user mentions.
function supported(rows:Rank[],proposal:Rank[],limit:number){
  const current=rows.slice(0,limit).map(r=>r.path)
  return proposal.slice(0,limit).every((r,i)=>{
    const prior=current.indexOf(r.path)
    return (prior>=0 && prior<=i) || (!r.explicit && r.boost>0)
  })
}

// Only a provider's own verified, hash-linked history can advance it.
// Require repeated positive evidence for an independent SOUL decision.
// A later rejection, rollback or changed hash withdraws that support.
function repeated(r:Rank){
  const p=r.evidence?.pulses
  return !r.explicit&&p&&p.length>=2&&p.at(-1)!>0&&p.at(-2)!>0
}

function independentlySupported(rows:Rank[],proposal:Rank[],limit:number){
  const current=rows.slice(0,limit).map(r=>r.path)
  return !samePrefix(rows,proposal,limit)&&proposal.slice(0,limit).every((r,i)=>{
    const prior=current.indexOf(r.path)
    return prior>=0&&prior<=i||!!repeated(r)&&r.boost>.25
  })
}

export async function selectFiles(input:Input):Promise<Selection> {
  const start=performance.now()
  const {mode,goal,intent=goal,files,limit=8}=input
  if(!input.project || files.length>2048 || files.some(f=>!f.path) ||
     new Set(files.map(f=>f.path)).size!==files.length ||
     !Number.isInteger(limit) || limit<1 || limit>8 || !['off','recent','soul','auto'].includes(mode))
    throw Error('project_count')
  if(!files.length) return {layer,method:mode,reason:'empty',selected:[],ranked:[],
    observations:0,contacts:0,nonlinear:0,elapsedMs:performance.now()-start}
  const rows=await lexical(intent,files,keywords(goal),input.search?.slice(0,1200)??'',input.index,input.semantic,input.signal)
  const channels=mode==='off'?new Map<string,Channel>():evidence(input,topic(intent),rows)
  const linked=contenders(rows,channels,limit)
  for(const row of linked)row.evidence=channels.get(row.path)!
  let state:Awaited<ReturnType<typeof replayChannels>>|undefined
  let reason=mode==='off'?'off':linked.length?'evidence':channels.size?'fixed':'no_match'
  let result=rows
  const ordinary=linked.length && (mode==='recent'||mode==='auto')?ranked(rows,limit,'ordinary'):rows
  if(mode==='recent')result=ordinary
  if(mode==='auto' && linked.length&&!linked.some(repeated)){
    if(samePrefix(rows,ordinary,limit))reason='fixed'
    else if(!supported(rows,ordinary,limit))reason='withheld'
  }
  if((mode==='soul'||mode==='auto') && reason==='evidence'){
    try {state=await replayChannels(linked.map(r=>r.evidence!.pulses))}
    catch {reason='unavailable'}
    if(state){
      for(const [i,row] of linked.entries())row.state=state.states[i]
      const native=ranked(rows,limit,'native')
      if(mode==='soul')result=native
      else if(samePrefix(rows,native,limit))reason=samePrefix(rows,ordinary,limit)?'fixed':'withheld'
      else if(samePrefix(ordinary,native,limit) && supported(rows,native,limit)){
        result=native
        reason='corroborated'
      }else if(independentlySupported(rows,native,limit)){
        result=native
        reason='adaptive'
      }else reason='withheld'
    }
  }
  return {layer,method:mode,reason,selected:result.slice(0,limit).map(r=>r.path),
    observations:new Set(linked.flatMap(r=>channels.get(r.path)!.ids)).size,
    contacts:state?.contacts??0,representedContacts:state?.representedContacts??0,nonlinear:state?.nonlinear??0,backend:state?.backend,
    ranked:result.slice(0,16),elapsedMs:performance.now()-start}
}
