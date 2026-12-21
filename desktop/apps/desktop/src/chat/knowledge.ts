import type {Conversation,Message,WebSource} from './kinds'
import {savedSources} from './webEvidence'
import {terms} from './pantheon-source.js'
import {editBoundary} from './editMemory'
import {privateLibraryTurn} from './libraryAnswer'
import {studio} from './tools'
import {recallRecommendation,semanticMinimum,semanticMargin,type RecallDecision,type RecallEvaluation} from './recallFeedback'

const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\p{M}/gu,'')
const tokens=(s:string)=>new Set([...terms(normalize(s))].filter(word=>word.length>=3))
const external=(s:string)=>s.replace(/\[S\d+\]/giu,'').replace(/https?:\/\/\S+/giu,'').trim()
const bytes=(s:string)=>new TextEncoder().encode(s).length

export {evidenceReview,conflictNotes} from './claimEvidence'

type Pair={user:Message,answer:Message,index:number}
type Item={weight:number,text:string}
const semanticLimit=32
function available(c:Conversation){
  const boundary=editBoundary(c),active=c.messages.at(-1)
  return !!c.id&&!c.origin&&['auto','recent','soul'].includes(c.policy??'off')&&
    Number.isSafeInteger(boundary)&&boundary>=0&&boundary<=c.messages.length&&
    Number.isSafeInteger(c.cutoff??0)&&(c.cutoff??0)>=0&&
    active?.role==='user'&&!active.undo&&!active.datasets?.length&&!active.attachments?.length&&!privateLibraryTurn(active)
}

// The local transcript can retain revoked tool results for inspection.
// Authority to read them again belongs to the dedicated tool, and those
// bytes must never enter recall scoring or an unrelated model prompt.
function pairs(c:Conversation):Pair[]{
  if(!available(c))return []
  const boundary=editBoundary(c),start=Math.max(0,boundary,c.messages.length-160)
  const duplicates=new Map<string,number>()
  for(const m of c.messages.slice(start))duplicates.set(m.id,(duplicates.get(m.id)??0)+1)
  const result:Pair[]=[]
  for(let i=c.messages.length-3;i>=start;i--){
    const user=c.messages[i],answer=c.messages[i+1]
    if(user.role!=='user'||answer?.role!=='assistant'||answer.state!=='done'||user.undo||answer.undo||
      !user.id||!answer.id||duplicates.get(user.id)!==1||duplicates.get(answer.id)!==1||
      user.inputVersion!==c.selected||user.inputWriting!==c.writingId||
      user.datasets?.length||answer.datasets?.length||user.data||answer.data||
      privateLibraryTurn(user)||privateLibraryTurn(answer)||user.attachments?.length||
      answer.attachments?.length||user.sources?.length||answer.sources?.length||answer.taskStatusOf||
      (answer.objective&&(answer.objective.owner!==c.id||answer.objective.request!==user.id||
        answer.objective.phase!=='complete'||answer.objective.steps?.some(tool=>tool==='data'||tool==='read'))))continue
    result.push({user,answer,index:i})
  }
  return result
}

function ordinary(c:Conversation,p:Pair){
  const {user,answer,index}=p
  return index<c.messages.length-7&&!!user.content.trim()&&!!answer.content.trim()&&
    !answer.version&&!answer.writing&&!answer.web?.length&&!answer.photo&&!answer.illustration&&!answer.imageEdit&&
    !answer.execution?.length&&!answer.filePlan&&!answer.packageRun&&!answer.buildProgress&&
    !recallTopic(user.content)&&!answer.objective?.recallDecision&&!answer.objective?.steps?.some(tool=>tool!=='chat')
}

function priorText(p:Pair){
  return p.user.content.slice(0,540)
}
function entry(p:Pair){
  // Authored statements can establish what the user said or decided. The
  // paired assistant reply is a dialogue receipt, never a factual witness.
  return JSON.stringify({priorUserMessage:priorText(p)})
}

// Semantic fallback is limited to an authored explicit recall question.
// Strip the recall instruction when measuring topic relevance.
function quotedTopic(topic:string|undefined){
  if(!topic)return
  const quoted=/^(?:"([^"\r\n]{1,120})"|“([^”\r\n]{1,120})”)$/u.exec(topic)
  return (quoted?.[1]??quoted?.[2])?.trim()||undefined
}
export function recallTopic(text:string){
  const q=text.trim()
  if(q.length>450||/[\r\n]/u.test(q))return
  const match=/^(?:(?:what did (?:i|we) (?:say|decide|agree|choose|record|write|discuss)(?: earlier| previously)? (?:about|regarding|on|for)|remind me (?:what (?:i|we) (?:said|decided|agreed|chose|discussed) (?:about|regarding|on|for)|about)|what (?:was|were) (?:my|our) (?:earlier|previous) (?:decision|notes?|discussion|choice) (?:about|on|for)) |(?:מה (?:אמרתי|אמרנו|החלטתי|החלטנו|בחרתי|בחרנו|כתבתי|כתבנו)(?: קודם| בעבר)? (?:על|לגבי|בנוגע ל)|תזכיר לי (?:מה (?:אמרתי|אמרנו|החלטתי|החלטנו) (?:על|לגבי)|את)) )(.+?)[?!.]?$/iu.exec(q)
  const topic=match?.[1].trim()
  if(topic&&(quotedTopic(topic)||tokens(topic).size>=2))return topic
}

function rank(c:Conversation,question:string,eligible:Pair[]){
  const topic=recallTopic(question),exact=quotedTopic(topic)
  if(exact)return eligible.filter(p=>ordinary(c,p)&&priorText(p).includes(exact))
    .map(p=>({weight:p.index,text:entry(p)}))
  const focus=tokens(topic??question)
  const ranked:Item[]=[]
  if(!focus.size)return ranked
  for(const {page,weight} of rankedPages(focus,eligible))ranked.push({weight,text:JSON.stringify({
    source:page.url,retrieved:new Date(page.retrievedAt).toISOString().slice(0,10),excerpt:external(page.text).slice(0,650)})})
  for(const p of eligible){
    const {user:m,index:i}=p
    const shared=(text:string)=>[...tokens(text)].filter(x=>focus.has(x)).length
    if(!ordinary(c,p))continue
    const score=shared(m.content.slice(0,750))
    if(score>=Math.min(2,focus.size))ranked.push({weight:score/(1+(c.messages.length-i)/30),
      text:entry(p)})
  }
  return ranked.sort((a,b)=>b.weight-a.weight)
}

function rankedPages(focus:Set<string>,eligible:Pair[]){
  if(!focus.size)return []
  const now=Date.now(),seen=new Set<string>(),ranked:{page:WebSource,weight:number}[]=[]
  for(const {answer} of eligible){
    for(const page of savedSources(answer)){
      const age=now-page.retrievedAt
      if(age<0||age>7*86400000||seen.has(page.url))continue
      const similarity=[...tokens(page.title+' '+page.text)].filter(x=>focus.has(x)).length
      if(similarity<Math.min(2,focus.size))continue
      seen.add(page.url)
      ranked.push({page,weight:similarity*2/(1+age/86400000)})
    }
  }
  return ranked.sort((a,b)=>b.weight-a.weight)
}

// Independent, bounded local evidence for claim review. Reuse only the
// actual retrieved passages from an authorized current conversation, never
// generated synthesis or a URL in assistant prose. No network operation.
export function factualSources(c:Conversation,question:string):WebSource[]{
  if(recallTopic(question))return []
  const sources:WebSource[]=[]
  let remaining=6500
  for(const {page} of rankedPages(tokens(question),pairs(c))){
    if(page.text.length>remaining)continue
    sources.push(page)
    remaining-=page.text.length
    if(sources.length===4)break
  }
  return sources
}
function pack(ranked:Item[],budget:number){
  const result:string[]=[]
  for(const item of ranked){
    const size=bytes(item.text)+Number(result.length>0)
    if(size>budget)continue
    result.push(item.text)
    budget-=size
    if(result.length===3)break
  }
  return result.join('\n')
}

// Kept for callers needing only the deterministic lexical path.
export function recall(c:Conversation,question:string,budget:number){
  if(!Number.isSafeInteger(budget)||budget<250)return ''
  return pack(rank(c,question,pairs(c)),budget)
}

export async function recallForModel(c:Conversation,question:string,budget:number,signal:AbortSignal,
  evaluation:RecallEvaluation='shadow'):Promise<{text:string,decision?:RecallDecision}>{
  if(!Number.isSafeInteger(budget)||budget<250)return {text:''}
  signal.throwIfAborted()
  const eligible=pairs(c),lexical=pack(rank(c,question,eligible),budget)
  const topic=recallTopic(question)
  if(lexical||!topic||quotedTopic(topic)||!c.model||question!==c.messages.at(-1)?.content||
    evaluation==='lexical'||c.policy==='recent')return {text:lexical}
  const candidates=eligible.filter(p=>ordinary(c,p)).slice(0,semanticLimit)
    .map(pair=>({pair,topic:pair.user.content.trim().slice(0,380),text:entry(pair)}))
    .filter(item=>item.topic&&bytes(item.text)<=budget)
  if(candidates.length<2)return {text:lexical}
  let scored:{language:string,scores:number[]}|null
  try{
    scored=await studio<{language:string,scores:number[]}|null>({op:'history_similarity',query:topic.slice(0,450),
      candidates:candidates.map(x=>x.topic)})
  }catch{signal.throwIfAborted();return {text:lexical}}
  signal.throwIfAborted()
  if(!scored||typeof scored.language!=='string'||!scored.language||scored.scores?.length!==candidates.length||
    !scored.scores.every(s=>Number.isFinite(s)&&Math.abs(s)<=1))return {text:lexical}
  const order=scored.scores.map((score,i)=>({score,i})).filter(x=>x.score!==-1)
    .sort((a,b)=>b.score-a.score||a.i-b.i)
  const first=order[0],runner=order[1]
  if(!first||first.score<semanticMinimum||!runner)return {text:lexical}
  const chosen=candidates[first.i]
  const focus=tokens(topic)
  const anchored=(item:typeof chosen)=>[...tokens(item.topic)].some(word=>focus.has(word))
  if(!anchored(chosen))return {text:lexical}
  const close=first.score-runner.score<semanticMargin
  const alternative=close?candidates[runner.i]:undefined
  if(alternative&&(runner.score<semanticMinimum||!anchored(alternative)||
      bytes(chosen.text)+bytes(alternative.text)+1>budget))return {text:lexical}
  const decision=await recallRecommendation(c,scored.language,chosen.pair.user.id,chosen.pair.answer.id,
    first.score,first.score-runner.score,candidates.length,
    (turn,answer)=>{
      const pair=eligible.find(p=>ordinary(c,p)&&p.user.id===turn&&p.answer.id===answer)
      if(pair)return priorText(pair)
    },evaluation)
  signal.throwIfAborted()
  if(decision&&alternative)decision.alternative={turn:alternative.pair.user.id,answer:alternative.pair.answer.id,score:runner.score}
  return decision?.mode==='semantic'?{text:alternative?chosen.text+'\n'+alternative.text:chosen.text,decision}:{text:lexical,decision}
}
