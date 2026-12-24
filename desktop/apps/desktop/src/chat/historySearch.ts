import type {Conversation} from './kinds'
import {savedSources} from './webEvidence'
import {studio} from './tools'

const fold=(text:string)=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
export type HistoryHit={snippet:string,turn?:string}
type HistoryField={text:string,turn?:string,label?:string,title?:true,minimum?:number,semantic?:true}

function matching(text:string,normalized:string,terms:string[],query:string){
  if(!terms.every(term=>normalized.includes(term)))return
  const direct=normalized.indexOf(query)
  const index=direct>=0?direct:normalized.indexOf(terms[0])
  return normalized.length===text.length?index:offset(text,index)
}

// Translate a folded-string position back into the original text, retaining
// its spelling and combining marks in the displayed excerpt.
function offset(text:string,index:number){
  let source=0,length=0
  for(const character of text){
    const next=length+fold(character).length
    if(next>index)return source
    source+=character.length
    length=next
  }
  return source
}
function excerpt(text:string,start:number){
  let left=Math.max(0,start-18),right=Math.min(text.length,start+90)
  if(left&&/[\udc00-\udfff]/u.test(text[left]))left--
  if(right<text.length&&/[\udc00-\udfff]/u.test(text[right]))right++
  return (left?'…':'')+text.slice(left,right)+(right<text.length?'…':'')
}

function* historyFields(chat:Conversation):Generator<HistoryField>{
  yield {text:chat.title,title:true,semantic:true}
  for(let i=chat.messages.length-1;i>=0;i--){
    const message=chat.messages[i]
    const restricted=message.role==='assistant'&&!!(message.libraryAnswer||message.data)
    // Revocable library answers and derived data receipts retain their own
    // current-scope access checks. Search the authored requests and local
    // durable artifacts rather than copying those results into navigation.
    if(!restricted){
      yield {text:message.content,turn:message.id,semantic:message.role==='user'||!message.state||message.state==='done'?true:undefined}
    }
    const saved=message.writing
    if(saved&&(!restricted||saved.owner===chat.id&&/^[0-9a-f]{64}$/.test(saved.hash)&&Number.isSafeInteger(saved.bytes)&&saved.bytes>0)){
      const {title,body}=saved
      yield {text:title,turn:message.id,semantic:true}
      yield {text:body,turn:message.id,label:title,semantic:true}
    }
    if(restricted)continue
    for(const file of message.attachments??[]){
      yield {text:file.name,turn:message.id}
      yield {text:file.text,turn:message.id,label:file.name,minimum:2,semantic:true}
    }
    for(const page of savedSources(message)){
      yield {text:page.title,turn:message.id,semantic:true}
      yield {text:page.url,turn:message.id}
      yield {text:page.text,turn:message.id,label:page.title,minimum:2,semantic:true}
    }
  }
  const selected=chat.versions.find(version=>version.id===chat.selected&&version.owner===chat.id)
  if(selected){
    const turn=chat.messages.find(message=>message.version===selected.id)?.id
    for(const [name,source] of Object.entries(selected.files)){
      yield {text:name,turn}
      yield {text:source,turn,label:name,minimum:2,semantic:true}
    }
  }
}

const historyQuery=(raw:string)=>fold(raw.trim()).replace(/\s+/gu,' ')

function exactHit(chat:Conversation,query:string,terms:string[],normalize:(text:string)=>string):HistoryHit|undefined{
  if(!query)return {snippet:''}
  for(const field of historyFields(chat)){
    if(typeof field.text!=='string'||query.length<(field.minimum??0))continue
    const at=matching(field.text,normalize(field.text),terms,query)
    if(at===undefined)continue
    if(field.title)return {snippet:''}
    return {snippet:(field.label?field.label+' · ':'')+excerpt(field.text,at),turn:field.turn}
  }
}

export function historyHit(chat:Conversation,raw:string):HistoryHit|undefined{
  const query=historyQuery(raw)
  return exactHit(chat,query,[...new Set(query.split(' '))],fold)
}

// A search session retains folded text only. Enumerate eligible fields anew on
// every query so cached work never supplies a source, snippet, or permission.
export function createHistorySearch(chats:Conversation[]){
  const folded=new Map<string,string>()
  const byteLimit=4*1024*1024,entryLimit=2048
  let bytes=0
  function normalize(text:string){
    if(text.length<192||text.length>byteLimit/2)return fold(text)
    const cached=folded.get(text)
    if(cached!==undefined)return cached
    const value=fold(text)
    const cost=2*(text.length+value.length)
    if(folded.size<entryLimit&&bytes+cost<=byteLimit){
      folded.set(text,value)
      bytes+=cost
    }
    return value
  }
  return (raw:string)=>{
    const query=historyQuery(raw)
    const terms=[...new Set(query.split(' '))]
    return chats.flatMap(chat=>{
      const hit=exactHit(chat,query,terms,normalize)
      return hit?[{chat,...hit}]:[]
    })
  }
}

export type RelatedHit=HistoryHit&{chatId:string,score:number}
type Candidate={chatId:string,turn?:string,snippet:string,text:string,overlap:number,updated:number}
type Ranker=(query:string,candidates:string[])=>Promise<{scores:number[],language:string}|null>
const generic=new Set('what which where when why how can could would should the a an is are was were and of for in to do does did with from about tell show please לי מה איך למה איפה האם של על את עם מתי איזה תראה תסביר'.split(' '))
const encoder=new TextEncoder()
function limited(text:string,maxBytes:number){
  if(encoder.encode(text).length<=maxBytes)return text
  let bytes=0,chars=0
  for(const char of text){
    bytes+=encoder.encode(char).length
    if(bytes>maxBytes)break
    chars+=char.length
  }
  return text.slice(0,chars)
}

function candidate(field:HistoryField,chat:Conversation,words:string[],budget:number):Candidate|undefined{
  if(!field.semantic||typeof field.text!=='string')return
  const source=field.text.slice(0,budget).replace(/[\ud800-\udbff]$/u,'')
  if(source.trim().length<10)return
  const normalized=fold(source)
  const matches=words.map(word=>normalized.indexOf(word)).filter(index=>index>=0)
  const first=matches.length?Math.min(...matches):0
  const at=normalized.length===source.length?first:offset(source,first)
  let start=Math.max(0,at-100),end=Math.min(source.length,start+400)
  if(start&&/[\udc00-\udfff]/u.test(source[start]))start--
  if(end<source.length&&/[\udc00-\udfff]/u.test(source[end]))end++
  const window=limited(source.slice(start,end).trim(),1100)
  if(!window)return
  const text=limited((field.label?field.label+'\n':'')+window,1536)
  const snippet=field.title?'':(field.label?field.label+' · ':'')+excerpt(source,at)
  return {chatId:chat.id,turn:field.turn,snippet,text,overlap:matches.length,updated:chat.updated??0}
}

// Exact history search still covers the whole visible journal. This additional
// ranking uses bounded local excerpts, one candidate per chat before filling
// spare capacity with a second or third. It never includes a live grant's
// answer text or an unselected project snapshot.
export async function relatedHistory(chats:Conversation[],raw:string,signal:AbortSignal,
  rank:Ranker=(query,candidates)=>studio({op:'history_similarity',query,candidates})):Promise<RelatedHit[]>{
  const query=raw.trim().slice(0,240)
  if(query.length<4||!/[\p{L}\p{N}]/u.test(query))return []
  const words=[...new Set(fold(query).match(/[\p{L}\p{N}]{2,}/gu)??[])].filter(word=>!generic.has(word)).slice(0,12)
  const groups:Candidate[][]=[]
  let total=4*1024*1024
  const ordered=[...chats].sort((a,b)=>(b.updated??0)-(a.updated??0)).slice(0,128)
  const priority=(a:Candidate,b:Candidate)=>b.overlap-a.overlap||b.updated-a.updated
  for(const [index,chat] of ordered.entries()){
    signal.throwIfAborted()
    let remaining=Math.min(total,128*1024),examined=0
    const local:Candidate[]=[]
    for(const field of historyFields(chat)){
      if(!field.semantic)continue
      if(typeof field.text!=='string')continue
      if(remaining<=0||examined++>=128)break
      const found=candidate(field,chat,words,remaining)
      remaining-=Math.min(field.text.length,remaining)
      if(!found||local.some(prior=>prior.text===found.text))continue
      local.push(found);local.sort(priority)
      if(local.length>3)local.pop()
    }
    total-=Math.min(total,128*1024)-remaining
    if(local.length)groups.push(local)
    if(total<=0)break
    if(index%8===7)await new Promise<void>(resolve=>setTimeout(resolve,0))
  }
  const chosen:Candidate[]=[]
  for(let round=0;round<3&&chosen.length<128;round++){
    const rows=groups.flatMap(group=>group[round]?[group[round]]:[]).sort(priority)
    chosen.push(...rows.slice(0,128-chosen.length))
  }
  if(!chosen.length)return []
  signal.throwIfAborted()
  let response:Awaited<ReturnType<Ranker>>
  let timer:ReturnType<typeof setTimeout>|undefined,stop=()=>{}
  try{
    const fallback=new Promise<null>(resolve=>{stop=()=>resolve(null);timer=setTimeout(stop,2500);signal.addEventListener('abort',stop,{once:true})})
    response=await Promise.race([rank(query,chosen.map(item=>item.text)),fallback])
  }catch{return []}
  finally{clearTimeout(timer);signal.removeEventListener('abort',stop)}
  signal.throwIfAborted()
  if(!response||typeof response.language!=='string'||!response.language||!Array.isArray(response.scores)||
    response.scores.length!==chosen.length||!response.scores.every(score=>Number.isFinite(score)&&Math.abs(score)<=1))return []
  const scores=response.scores,threshold=.34
  const seen=new Set<string>()
  const hits:RelatedHit[]=[]
  for(const index of chosen.map((_,i)=>i).sort((a,b)=>scores[b]-scores[a]||priority(chosen[a],chosen[b]))){
    const item=chosen[index],score=scores[index]
    if(score<threshold)break
    if(seen.has(item.chatId))continue
    seen.add(item.chatId)
    hits.push({chatId:item.chatId,turn:item.turn,snippet:item.snippet,score})
    if(hits.length===10)break
  }
  return hits
}
