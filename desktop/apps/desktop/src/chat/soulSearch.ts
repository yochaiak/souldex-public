import type {Conversation,Locale,Message} from './kinds'
import type {DataReceipt,DatasetRef} from './dataTypes'
import {DataVerifier} from './dataVerification'
import {completedComparison} from './soulPolicy'
import {replayChannels} from './strategy'

export type SearchMode='model'|'split'
type Evaluation='fixed'|'model'|'native'|'linear'|'recent'
type SearchCoverage={matched:string,total:string,complete:boolean,cached:boolean,limited:boolean,
  documents:number,matchedDocuments:number,representedDocuments:number,matchedPassages:number,excerpts:number}
export type SearchProcedure={v:1,owner:string,turn:string,at:number,locale:Locale,
  initial:SearchCoverage,reformulated:boolean,probe?:SearchCoverage,
  decision:{mode:SearchMode,recommended:SearchMode,observations:number,latestTwo:boolean,
    contacts:number,nonlinear:number,vote?:number,linear?:number}}
type Witness=(d:DataReceipt,question:string)=>unknown
const count=/^(?:0|[1-9]\d{0,38})$/

// The operator changes only the presentation of a single explicitly named
// lower-camel-case identifier. Acronyms, numbers, quoted exact searches,
// additional requirements and unrecognized question grammar stay ordinary.
export function identifierTerms(question:string){
  const match=/^(?:what (?:is|are)|מהו|מהי|מהם|מה זה) ([a-z]{2,20}(?:[A-Z][a-z]{1,20}){1,3})[?!.]?$/iu
    .exec(question.trim())
  const identifier=match?.[1]
  if(!identifier||!/^[a-z]{2,20}(?:[A-Z][a-z]{1,20}){1,3}$/u.test(identifier))return
  return {identifier,split:identifier.split(/(?=[A-Z])/u).map(word=>word.toLowerCase()).join(' ')}
}

function sameGrants(a:DatasetRef[]|undefined,b:DatasetRef[]|undefined){
  return !!a?.length&&a.length===b?.length&&new Set(a.map(g=>g.id)).size===a.length&&
    a.every((g,i)=>!!g.id&&!!g.version&&!g.live&&!g.skipped&&!!b[i]&&!b[i].live&&!b[i].skipped&&
      g.id===b[i].id&&g.version===b[i].version&&g.files===b[i].files&&g.bytes===b[i].bytes)
}
function scope(c:Conversation,q:Message,d:DataReceipt){
  const active=c.messages.at(-1),refs=active?.datasets,coverage=d?.coverage
  return !!c.id&&!!c.model&&!c.origin&&(c.policy==='auto'||c.policy==='soul')&&
    Number.isSafeInteger(c.cutoff??0)&&(c.cutoff??0)>=0&&
    (c.cutoff===undefined||c.editBoundary!==undefined)&&Number.isSafeInteger(c.editBoundary??0)&&(c.editBoundary??0)>=0&&
    q?.role==='user'&&!!q.id&&!q.undo&&!q.attachments?.length&&q.inputVersion===c.selected&&q.inputWriting===c.writingId&&
    sameGrants(refs,c.datasets)&&sameGrants(refs,q.datasets)&&!!identifierTerms(q.content)&&
    d?.version===refs!.map(g=>g.version).join(':')&&d.complete===true&&d.cached===false&&
    d.approximate===false&&!d.recovery&&!d.decision&&!d.investigation&&!d.pendingReview&&!d.pendingReport&&
    !d.ocrDocuments&&d.plan?.kind==='search'&&d.plan.format==='none'&&d.plan.explain===true&&d.plan.table==='*'&&
    !d.plan.comparison&&!d.plan.articleTitle&&!d.plan.articleField&&Array.isArray(d.plan.filters)&&!d.plan.filters.length&&
    Array.isArray(d.plan.group)&&!d.plan.group.length&&Array.isArray(d.plan.metrics)&&!d.plan.metrics.length&&
    !d.plan.join&&!!coverage&&coverage.documents===refs!.reduce((n,r)=>n+r.files,0)&&
    count.test(d.total)&&d.total===String(coverage.passages)
}

function verified(d:DataReceipt){
  try{new DataVerifier(d.version,false).verify(d,d.plan);return true}catch{return false}
}

export function searchCoverage(d:DataReceipt):SearchCoverage|undefined{
  const c=d.coverage
  if(!c)return
  return {matched:d.matched,total:d.total,complete:d.complete,cached:d.cached,limited:d.limited,
    documents:c.documents,matchedDocuments:c.matchedDocuments,representedDocuments:c.representedDocuments,
    matchedPassages:c.matchedPassages,excerpts:d.citations.length}
}
function fullCount(p:SearchCoverage|undefined,d:DataReceipt){
  return !!p&&p.complete===true&&p.cached===false&&typeof p.limited==='boolean'&&
    p.total===d.total&&count.test(p.matched)&&BigInt(p.matched)<=BigInt(p.total)&&
    p.documents===d.coverage?.documents&&[p.documents,p.matchedDocuments,p.representedDocuments,p.matchedPassages,p.excerpts]
      .every(n=>Number.isSafeInteger(n)&&n>=0)&&p.matchedDocuments<=p.documents&&
    p.matchedDocuments<=p.matchedPassages&&p.representedDocuments<=p.matchedDocuments&&
    p.representedDocuments<=p.excerpts&&p.excerpts<=48&&String(p.matchedPassages)===p.matched&&
    (p.matchedPassages!==0||p.excerpts===0)
}

// A positive observation requires the actual split search and an exact
// one-source answer. A negative is an observed zero or multiple match
// count followed by an independently checked ordinary recovery. An
// unmeasured or semantically ambiguous split is not a signed observation.
function pulse(c:Conversation,q:Message,m:Message,locale:Locale,now:number,witness:Witness){
  const d=m.data,record=d?.verification?.searchRetry,procedure=record?.procedure
  const term=identifierTerms(q.content),review=d?.verification?.review
  if(!d||!record||!procedure||!term||!scope(c,q,d)||!completedComparison(c,q,m,true)||
    m.undo||m.version||m.writing||m.taskStatusOf||d.fallback||d.limited||d.matched!=='1'||
    procedure.v!==1||procedure.owner!==c.id||procedure.turn!==q.id||procedure.locale!==locale||
    !Number.isSafeInteger(procedure.at)||procedure.at<=(c.cutoff??0)||procedure.at>now||
    record.status!=='completed'||record.initial.terms!==term.identifier||record.initial.matched!=='0'||
    !fullCount(procedure.initial,d)||procedure.initial.limited||procedure.initial.matched!=='0'||
    procedure.initial.matchedDocuments!==0||procedure.initial.representedDocuments!==0||procedure.initial.excerpts!==0||
    !record.alternate?.complete||record.alternate.matched!==d.matched||
    record.alternate.terms!==d.plan.terms||!['model','split'].includes(procedure.decision?.mode)||
    typeof procedure.reformulated!=='boolean'||!review||review.accepted!==1||review.rejected!==0||review.attempts!==0||
    !Array.isArray(review.bindings)||review.bindings.length!==1||review.bindings[0].kind!=='passage'||review.bindings[0].passage!==1||
    !verified(d)||!witness(d,q.content))return
  if(!Array.isArray(m.calls))return
  const calls=m.calls.filter(call=>call.purpose==='data_plan')
  if(!calls||calls.length!==(procedure.reformulated?2:1)||calls.some(call=>call.status!=='done'||call.delivered===false||
    call.truncated!==false||!Number.isSafeInteger(call.inputTokens)||call.inputTokens!<=0||
    !Number.isSafeInteger(call.outputTokens)||call.outputTokens!<=0)||m.calls?.some(call=>call.purpose==='data_review'))return
  const probe=procedure.probe
  if(procedure.decision.mode==='model'){
    if(probe||!procedure.reformulated||d.verification?.operations!==2)return
    if(record.alternate.terms===term.split)return 8
    return
  }
  if(!probe||!fullCount(probe,d))return
  if(!procedure.reformulated&&record.alternate.terms===term.split&&probe.matched==='1'&&!probe.limited&&
    probe.matchedDocuments===1&&probe.representedDocuments===1&&probe.excerpts===1&&d.verification?.operations===2)return 8
  if(procedure.reformulated&&record.alternate.terms!==term.split&&probe.matched!=='1'&&
    d.verification?.operations===3)return -8
}

function affine(events:number[]){
  let a=0,b=0
  for(const value of events){const x=value/8;b=b/4+(3*x+9*a)/16;a=(a+3*x)/4}
  return a*b>0?b/2:0
}

export async function searchProcedure(c:Conversation,d:DataReceipt,locale:Locale,witness:Witness,
  evaluation:Evaluation='fixed',now=Date.now(),replay=replayChannels):Promise<SearchProcedure|undefined>{
  const q=c.messages.at(-1),term=q&&identifierTerms(q.content)
  if(!q||!term||!scope(c,q,d)||d.plan.terms!==term.identifier||d.matched!=='0'||d.limited||
    d.citations.length||d.coverage?.matchedPassages!==0||!verified(d))return
  const pulses:number[]=[],seen=new Set([q.id])
  for(let i=c.messages.length-2;i>(c.editBoundary??0)&&pulses.length<6;i-=2){
    const prior=c.messages[i-1],answer=c.messages[i]
    if(!prior?.id||!answer?.id||prior.id===answer.id||seen.has(prior.id)||seen.has(answer.id))break
    let event:number|undefined
    try{event=pulse(c,prior,answer,locale,now,witness)}catch{break}
    if(event===undefined)break
    seen.add(prior.id);seen.add(answer.id)
    pulses.unshift(event)
  }
  const latestTwo=pulses.at(-1)===8&&pulses.at(-2)===8
  const result:SearchProcedure={v:1,owner:c.id,turn:q.id,at:now,locale,initial:searchCoverage(d)!,reformulated:false,
    decision:{mode:evaluation==='fixed'?'split':'model',recommended:'model',observations:pulses.length,latestTwo,
      contacts:0,nonlinear:0}}
  if(!latestTwo)return result
  const linear=affine(pulses)
  result.decision.linear=linear
  if(evaluation==='recent'||evaluation==='linear'&&linear>.25)result.decision.mode='split'
  try{
    const state=await replay([pulses]),vote=state.states[0].vote
    Object.assign(result.decision,{contacts:state.contacts,nonlinear:state.nonlinear,vote})
    if(vote>.25&&vote<=.5){
      result.decision.recommended='split'
      if(evaluation==='native')result.decision.mode='split'
    }
  }catch{/* replay is advisory; the exact proof governs actual acceptance. */}
  return result
}
