import type {Conversation,Locale,Message} from './kinds'
import type {DataReceipt,DatasetRef} from './dataTypes'
import {DataVerifier} from './dataVerification'
import {replayChannels} from './strategy'

export type ReviewMode='direct'|'selectors'
export type ReviewAttempt={mode:ReviewMode,accepted:number,rejected:number}
export type ReviewDecision={mode:ReviewMode,recommended:ReviewMode,observations:number,contacts:number,nonlinear:number,
  latestTwo:boolean,vote?:number,linear?:number}
export type ReviewProcedure={v:1,owner:string,turn:string,at:number,locale:Locale,
  attempts:ReviewAttempt[],decision:ReviewDecision}
// Production supplies the conversation and locale only. The focused
// development comparison can explicitly execute either shadow candidate
// or a fixed selector-first control against captured verified receipts.
export type ReviewContext={conversation:Conversation,locale:Locale,evaluation?:'candidate'|'selector-first'}

// The choice concerns presentation of already retrieved original evidence.
// Exclude comparisons, causal questions and open investigations whose
// successful answer may require an independent synthesis or calculation.
function factual(question:string){
  const text=question.trim()
  return text.length>3&&text.length<=220&&
    /^(?:how many|how much|what (?:is|was|were|are|did)|which|who|when|where|כמה|מה|מי|מתי|איפה|איזה|איזו|אילו)(?=\s)/iu.test(text)&&
    !/\b(?:why|caus\w*|compare|differ\w*|chang\w*|trend\w*|explain|summari\w*|analy\w*|forecast\w*|estimat\w*|and|or|every|each|all|both|percent\w*|ratio)\b|למה|גרמ|גרם|סיב|השוו|הבדל|שינוי|מגמ|הסבר|סכם|נתח|תחזית|אומדן|כל אחד|שניהם|אחוז|יחס/iu.test(text)&&
    !/[\n\r;?].*\S/u.test(text.replace(/\?$/u,''))
}

function grants(a:DatasetRef[]|undefined,b:DatasetRef[]|undefined){
  return !!a?.length&&a.length===b?.length&&new Set(a.map(g=>g.id)).size===a.length&&
    a.every((g,i)=>!!g.id&&!!g.version&&!g.live&&!g.skipped&&!!b[i]&&!b[i].live&&!b[i].skipped&&
      g.id===b[i].id&&g.version===b[i].version&&g.files===b[i].files&&g.bytes===b[i].bytes)
}

function scope(c:Conversation,q:Message,d:DataReceipt,locale:Locale){
  const coverage=d?.coverage,refs=c.messages.at(-1)?.datasets
  return c.id&&c.model&&(c.policy==='auto'||c.policy==='soul')&&!c.origin&&
    Number.isSafeInteger(c.cutoff??0)&&(c.cutoff??0)>=0&&
    (c.editBoundary!==undefined||c.cutoff===undefined)&&Number.isSafeInteger(c.editBoundary??0)&&(c.editBoundary??0)>=0&&
    q?.role==='user'&&!!q.id&&!q.undo&&!q.attachments?.length&&q.inputVersion===c.selected&&q.inputWriting===c.writingId&&
    grants(refs,c.datasets)&&grants(refs,q.datasets)&&factual(q.content)&&
    d?.version===refs!.map(g=>g.version).join(':')&&d.complete===true&&d.limited===false&&
    d.approximate===false&&d.cached===false&&!d.recovery&&!d.decision&&!d.investigation&&!d.pendingReview&&!d.pendingReport&&
    d.plan?.kind==='search'&&d.plan.explain===true&&d.plan.format==='none'&&!d.plan.comparison&&
    !d.plan.articleField&&!d.plan.articleTitle&&!d.verification?.searchRetry&&
    Array.isArray(d.rows)&&!d.rows.length&&Array.isArray(d.citations)&&d.citations.length===1&&
    d.citations.every(p=>!p.ocr&&typeof p.text==='string'&&(locale==='he'?/[א-ת]/u.test(p.text):!/[א-ת]/u.test(p.text)))&&
    !!coverage&&coverage.representedDocuments===coverage.matchedDocuments&&coverage.matchedPassages===d.citations.length&&
    new Set(d.citations.map(p=>JSON.stringify([p.id,p.section,p.passage,p.location]))).size===d.citations.length&&
    Number.isSafeInteger(d.verification?.operations)&&d.verification!.operations>0
}

function verifiedReceipt(d:DataReceipt){
  try{new DataVerifier(d.version,false).verify(d,d.plan);return true}catch{return false}
}

function validAttempt(a:ReviewAttempt){
  return !!a&&Object.keys(a).length===3&&['direct','selectors'].includes(a.mode)&&
    Number.isSafeInteger(a.accepted)&&a.accepted>=0&&a.accepted<=6&&
    Number.isSafeInteger(a.rejected)&&a.rejected>=0&&a.rejected<=6
}

// This is strategy evidence, distinct from an answer's correctness. A
// fully grounded literal selector can work after a rejected proposal even
// when the enclosing answer correctly retains its fallback status.
function reviewPulse(c:Conversation,q:Message,m:Message,locale:Locale,now:number,covered:(d:DataReceipt)=>boolean){
  const d=m.data,audit=d?.verification?.review,record=audit?.procedure,o=m.objective
  if(!d||!audit||!record||m.role!=='assistant'||!m.id||m.state!=='done'||m.model!==c.model||m.undo||
    m.version||m.writing||m.taskStatusOf||!scope(c,q,d,locale)||!o||o.owner!==c.id||o.request!==q.id||
    o.version!==q.inputVersion||o.draft!==q.inputWriting||o.phase!=='complete'||o.steps?.length!==1||
    o.steps[0]!=='data'||o.completed?.length!==1||o.completed[0]!=='data'||o.failed?.length!==0||
    record.v!==1||record.owner!==c.id||record.turn!==q.id||record.locale!==locale||
    !Number.isSafeInteger(record.at)||record.at<=(c.cutoff??0)||record.at>now||
    !Array.isArray(record.attempts)||record.attempts.length!==audit.attempts||
    !record.attempts.length||record.attempts.length>2||!record.attempts.every(validAttempt)||
    record.decision?.mode!==record.attempts[0].mode||!!d.fallback!==(audit.rejected>0)||
    record.attempts.reduce((n,a)=>n+a.accepted,0)!==audit.accepted||
    record.attempts.reduce((n,a)=>n+a.rejected,0)!==audit.rejected||!Array.isArray(audit.bindings)||
    audit.bindings.length!==audit.accepted||!audit.bindings.every((binding,i)=>binding.kind==='passage'&&
      binding.claim===i+1&&Number.isSafeInteger(binding.passage)&&binding.passage!>0&&binding.passage!<=d.citations.length))return
  const calls=m.calls?.filter(call=>call?.purpose==='data_review')
  if(!calls||calls.length!==record.attempts.length||calls.some(call=>call.status!=='done'||call.delivered===false||call.truncated!==false||
    !Number.isSafeInteger(call.inputTokens)||call.inputTokens!<=0||!Number.isSafeInteger(call.outputTokens)||call.outputTokens!<=0)||
    !verifiedReceipt(d)||!covered(d))return
  const first=record.attempts[0],second=record.attempts[1],last=second??first
  if(last.accepted<1||last.rejected!==0)return
  if(last.mode==='selectors'&&last.accepted!==1)return
  if(second&&(first.accepted!==0||first.rejected<1||second.mode===first.mode))return
  return last.mode==='selectors'?8:-8
}

// Identical two-resident affine control on the same signed eighths. All
// arithmetic is dyadic and the six-event histories are exactly representable.
function linear(pulses:number[]){
  let a=0,b=0
  for(const p of pulses){const d=p/8;b=b/4+(3*d+9*a)/16;a=(a+3*d)/4}
  return a*b>0?b/2:0
}

export async function reasoningProcedure(context:ReviewContext,d:DataReceipt,question:string,covered:(d:DataReceipt)=>boolean,
  now=Date.now(),replay=replayChannels):Promise<ReviewProcedure|undefined>{
  const {conversation:c,locale}=context,q=c.messages.at(-1)
  if(!q||q.content!==question||!scope(c,q,d,locale)||!verifiedReceipt(d))return
  const procedure:ReviewProcedure={v:1,owner:c.id,turn:q.id,at:now,locale,attempts:[],
    decision:{mode:context.evaluation==='selector-first'?'selectors':'direct',recommended:'direct',
      observations:0,contacts:0,nonlinear:0,latestTwo:false}}
  const pulses:number[]=[],seen=new Set([q.id])
  // A different grant, failed request or incomparable review ends this
  // sequence. Old counts cannot cross a branch or an unrelated operation.
  for(let i=c.messages.length-2;i>(c.editBoundary??0)&&pulses.length<6;i-=2){
    const prior=c.messages[i-1],m=c.messages[i]
    if(!prior?.id||seen.has(prior.id))break
    const pulse=reviewPulse(c,prior,m,locale,now,covered)
    if(pulse===undefined)break
    seen.add(prior.id)
    pulses.unshift(pulse)
  }
  const latestTwo=pulses.at(-1)===8&&pulses.at(-2)===8
  Object.assign(procedure.decision,{observations:pulses.length,latestTwo})
  if(!latestTwo)return procedure
  procedure.decision.linear=linear(pulses)
  try{
    const receipt=await replay([pulses]),vote=receipt.states[0].vote
    Object.assign(procedure.decision,{contacts:receipt.contacts,nonlinear:receipt.nonlinear,vote})
    if(vote>.25&&vote<=.5){
      procedure.decision.recommended='selectors'
      if(context.evaluation==='candidate')procedure.decision.mode='selectors'
    }
  }catch{ /* a missing numerical service keeps direct review */ }
  return procedure
}
