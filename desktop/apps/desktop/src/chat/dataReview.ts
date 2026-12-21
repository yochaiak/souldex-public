import type {Conversation,Message,Locale} from './kinds'
import type {DataReceipt,DatasetRef,PendingDataReview,ReviewInterruption} from './dataTypes'
import {stepOffset} from './dataTypes'
import {canonical,sameGrants} from './dataReport'
import {traceReply} from './analysisTrace'
import {digest} from './tools'
import {dataBytes} from './dataHistory'

export type ReviewDraft=Pick<PendingDataReview,'locale'|'parts'|'noticeCount'|'checked'|'extra'|'tally'>
const notice=(locale:Locale)=>locale==='he'?
  'החישובים אומתו. כתבו ״המשך״ כדי להשלים את בדיקת הממצאים.':
  'Calculations verified. Type “continue” to finish reviewing the findings.'

export function reviewInterruption(code:unknown):code is ReviewInterruption{
  return code==='data_model_pressure'||code==='data_model_stalled'||code==='data_model_interrupted'
}

export function deferredReview(d:DataReceipt){
  return d.plan.format==='none'&&reviewInterruption(d.pendingReview?.deferred)
}

function bounded(draft:ReviewDraft){
  return ['en','he'].includes(draft.locale)&&Array.isArray(draft.parts)&&draft.parts.length<=512&&
    draft.parts.every(p=>typeof p==='string')&&dataBytes(JSON.stringify(draft.parts))<=96*1024&&
    Number.isSafeInteger(draft.noticeCount)&&draft.noticeCount>=0&&draft.noticeCount<draft.parts.length&&
    typeof draft.checked==='boolean'&&typeof draft.extra==='boolean'&&
    (draft.tally===undefined||typeof draft.tally==='string'&&!!draft.tally&&dataBytes(draft.tally)<=1024)
}

function reviewFormat(d:DataReceipt,draft:ReviewDraft){
  return d.plan.format==='none'||['docx','pdf','xlsx','pptx'].includes(d.plan.format)&&!!draft.tally
}

async function seal(d:DataReceipt,marker:PendingDataReview,source:Message){
  const {pendingReview,...receipt}=d
  const {seal,...state}=marker
  return digest({receipt:canonical(receipt),state:canonical(state),
    scope:canonical([source.id,source.content,source.datasets?.map(r=>[r.id,r.version])])})
}

// Earlier segments stay in their original conversation messages. Bind their
// exact receipts and paired turns with one fixed-size digest instead of
// duplicating already saved tables or changing Q/S reference numbers.
export function reviewChainBound(d:DataReceipt){
  const chain=d.pendingReview?.chain
  return stepOffset(d)?typeof chain==='string'&&/^[a-f0-9]{64}$/.test(chain):chain===undefined
}
function reviewState(m:Message,d:DataReceipt){
  return ['stopped','error'].includes(m.state??'')||m.state==='done'&&deferredReview(d)
}

async function reviewChain(c:Conversation,refs:DatasetRef[],source:Message,terminal:DataReceipt,
  before:number,continuation:RegExp){
  const earlier:DataReceipt[]=[],segments:string[]=[],attempts:string[]=[]
  const offset=stepOffset(terminal)
  if(!offset)return {earlier,chain:undefined}
  let next=offset
  for(let i=before;i>0;i-=2){
    const m=c.messages[i],q=c.messages[i-1],d=m?.data
    if(!sameGrants(q,refs)||!q.id||!m?.id||m.role!=='assistant'||q.undo||m.undo||m.writing||m.version||
      q.inputVersion!==source.inputVersion||q.inputWriting!==source.inputWriting)return
    if(!d&&(traceReply(c.id,q,m)||continuation.test(q.content.trim())))continue
    if(!d||d.version!==terminal.version||d.plan.kind!=='investigate'||d.plan.format!==terminal.plan.format||
      d.complete||d.pendingReport||d.investigation?.compiled||!d.investigation?.steps.length||
      !Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<d.investigation.steps.length)return
    const marker=d.pendingReview
    if(marker){
      // Repeated interruptions in the final review may precede the newest
      // marker. They belong to this terminal segment and original request.
      if(earlier.length||stepOffset(d)!==offset||!reviewChainBound(d)||!reviewState(m,d)||
        marker.owner!==c.id||marker.turn!==q.id||marker.source!==source.id||
        !continuation.test(q.content.trim())||marker.seal!==await seal(d,marker,source))return
      attempts.push(marker.chain!)
      continue
    }
    const part=d.investigation,checkpoint=part.checkpoint,start=stepOffset(d)
    if(!part.stop||start+part.steps.length!==next||
      (checkpoint?checkpoint.owner!==c.id||checkpoint.turn!==q.id:m.state!=='done')||
      !['done','stopped','error'].includes(m.state??'')||
      (start?!continuation.test(q.content.trim()):q.id!==source.id))return
    segments.push(await digest({receipt:canonical(d),
      turn:canonical([q.id,q.content,q.datasets?.map(r=>[r.id,r.version]),q.inputVersion,q.inputWriting,m.id,m.state])}))
    earlier.push(d)
    next=start
    if(!next)break
  }
  if(next)return
  const chain=await digest({segments:canonical(segments)})
  if(attempts.some(sealed=>sealed!==chain))return
  return {earlier,chain}
}

// The saved receipt signals unfinished publication even though the query
// coverage was already verified. Only a verified final review clears it.
export async function rememberDataReview(c:Conversation,d:DataReceipt,source:Message,draft:ReviewDraft,
  checkpoint:(receipt:DataReceipt)=>Promise<void>,continuation:RegExp,earlier:DataReceipt[]){
  const turn=c.messages.at(-1),refs=turn?.datasets
  if(c.origin||!turn?.id||!refs?.length||!source.id||!sameGrants(source,refs)||!sameGrants(turn,refs)||
    d.version!==refs.map(r=>r.version).join(':')||!bounded(draft)||!d.complete||
    d.plan.kind!=='investigate'||!reviewFormat(d,draft)||d.investigation?.stop||d.investigation?.remaining||
    d.investigation?.compiled||!d.investigation?.steps.length||
    !Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<d.investigation.steps.length||
    d.verification?.review||d.pendingReport)return
  if(stepOffset(d)&&(!continuation.test(turn.content.trim())||turn.inputVersion!==source.inputVersion||
    turn.inputWriting!==source.inputWriting))return
  const chain=await reviewChain(c,refs,source,d,c.messages.length-2,continuation)
  if(!chain||chain.earlier.length!==earlier.length||chain.earlier.some((part,i)=>part!==earlier[i]))return
  const saved=structuredClone(d)
  saved.complete=false
  saved.warnings.unshift(notice(draft.locale))
  const marker:PendingDataReview={owner:c.id,turn:turn.id,source:source.id,
    ...structuredClone(draft),...(chain.chain?{chain:chain.chain}:{}),seal:''}
  saved.pendingReview=marker
  marker.seal=await seal(saved,marker,source)
  await checkpoint(saved)
  return saved
}

// Keep the pre-review evidence and original prompt intact even when a model
// failure returns a useful completed chat turn. Only an explicit Continue can
// retry the review; the native recovery budget has already run.
export async function deferDataReview(saved:DataReceipt,source:Message,reason:ReviewInterruption,
  recovery:DataReceipt['recovery'],checkpoint:(receipt:DataReceipt)=>Promise<void>){
  const receipt=structuredClone(saved),marker=receipt.pendingReview
  if(!marker||receipt.plan.format!=='none'||!reviewInterruption(reason))throw Error('data_verification')
  marker.deferred=reason
  if(recovery)receipt.recovery=structuredClone(recovery)
  marker.seal=await seal(receipt,marker,source)
  await checkpoint(receipt)
  return receipt
}

export async function pendingDataReview(c:Conversation,refs:DatasetRef[],continuation:RegExp){
  if(c.origin||refs.some(r=>r.live))return
  for(let i=c.messages.length-2;i>0;i-=2){
    const m=c.messages[i],q=c.messages[i-1]
    if(!sameGrants(q,refs)||m?.role!=='assistant'||q.undo||m.undo||m.writing||m.version)return
    const d=m.data,marker=d?.pendingReview
    if(d&&marker){
      if(!reviewState(m,d)||marker.owner!==c.id||marker.turn!==q.id||
        d.version!==refs.map(r=>r.version).join(':')||q.id!==marker.source&&!continuation.test(q.content.trim()))
        throw Error('data_changed')
      const sources=c.messages.slice(0,i).filter(row=>row.id===marker.source&&sameGrants(row,refs))
      if(sources.length!==1)throw Error('data_changed')
      if(!bounded(marker)||marker.deferred!==undefined&&!deferredReview(d)||d.complete||d.plan.kind!=='investigate'||!reviewFormat(d,marker)||d.pendingReport||d.investigation?.stop||
        d.investigation?.remaining||d.investigation?.compiled||!reviewChainBound(d)||!d.investigation?.steps.length||
        !Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<d.investigation.steps.length||
        d.verification?.review||d.warnings[0]!==notice(marker.locale)||
        marker.seal!==await seal(d,marker,sources[0]))throw Error('data_verification')
      const source=sources[0]
      if(stepOffset(d)&&(q.inputVersion!==source.inputVersion||q.inputWriting!==source.inputWriting))throw Error('data_changed')
      const prior=await reviewChain(c,refs,source,d,i-2,continuation)
      if(!prior||prior.chain!==marker.chain)throw Error('data_verification')
      const receipt=structuredClone(d)
      delete receipt.pendingReview
      receipt.complete=true
      receipt.warnings.shift()
      receipt.cached=true
      receipt.peakBytes=receipt.elapsedMs=0
      if(receipt.indexedFiles!==undefined){receipt.indexedFiles=0;receipt.ingestMs=0}
      delete receipt.executionBudget
      delete receipt.recovery
      delete receipt.manifestRead
      // Clone only the review state, not the mutable persisted marker.
      const {locale,parts,noticeCount,checked,extra,tally}=marker
      return {receipt,source,earlier:prior.earlier,draft:{locale,parts:[...parts],noticeCount,checked,extra,tally}}
    }
    if(!d&&(traceReply(c.id,q,m)||continuation.test(q.content.trim())))continue
    return
  }
}
