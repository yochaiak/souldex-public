import type {Conversation,Locale} from './kinds'
import {continuation,reviewOutput} from './dataTurn'
import {sameGrants} from './dataReport'
import {deferredReview,reviewChainBound} from './dataReview'
import {stepOffset} from './dataTypes'
import {traceReply} from './analysisTrace'
import {editBoundary} from './editMemory'

type Kind='analysis'|'review'|'report'

// Only display a saved partial receipt tied to its original request. Current
// grant validity and the receipt's seal will be checked by the normal turn.
export function savedDataProgress(c:Conversation,i:number):Kind|undefined{
  const m=c.messages[i],q=c.messages[i-1],d=m?.data,refs=q?.datasets
  if(!q?.id||!refs?.length||!sameGrants(q,refs)||!d||d.version!==refs.map(r=>r.version).join(':')||
    m.role!=='assistant'||m.writing||m.version||m.undo||q.undo||m.reportAbandoned||!['done','stopped','error'].includes(m.state??'')||
    !Number.isSafeInteger(d.verification?.operations)||d.verification!.operations<1)return
  const marker=d.pendingReview??d.pendingReport
  if(marker){
    if(marker.owner!==c.id||marker.turn!==q.id||!marker.source||!/^[a-f0-9]{64}$/.test(marker.seal)||
      q.id!==marker.source&&!continuation.test(q.content.trim()))return
    const source=c.messages.slice(0,i).filter(row=>row.id===marker.source)
    if(source.length!==1||!sameGrants(source[0],refs)||source[0].undo||
      source[0].inputVersion!==q.inputVersion||source[0].inputWriting!==q.inputWriting||
      d.investigation?.stop||d.investigation?.remaining)return
    if(d.pendingReview)return !d.pendingReport&&(m.state!=='done'||deferredReview(d))&&
      (d.pendingReview.deferred===undefined||deferredReview(d))&&!d.complete&&d.plan.kind==='investigate'&&
      reviewOutput(d,source[0])&&(d.plan.format==='none'||!!d.pendingReview.tally)&&!d.investigation?.compiled&&!!d.investigation?.steps.length&&reviewChainBound(d)&&
      d.verification!.operations>=d.investigation.steps.length&&!d.verification?.review?'review':undefined
    return d.pendingReport?.format===d.plan.format?'report':undefined
  }
  const progress=d.investigation,checkpoint=progress?.checkpoint
  if(d.plan.kind!=='investigate'||d.complete||!progress?.stop||!progress.steps.length||
    d.verification!.operations<progress.steps.length||
    (checkpoint?checkpoint.owner!==c.id||checkpoint.turn!==q.id:m.state!=='done'))return
  return 'analysis'
}

// Follow the same adjacent, same-grant conversation history as Continue.
// This is an affordance only: analyzeData still validates receipts, offsets,
// native grants and source versions before resuming any work.
export function dataResumeTarget(c:Conversation){
  const refs=c.datasets,boundary=editBoundary(c)
  if(c.origin||!refs?.length||refs.some(r=>r.live))return
  function candidate(start:number){
    for(let i=start;i>boundary;i-=2){
      const m=c.messages[i],q=c.messages[i-1]
      if(!sameGrants(q,refs!)||q.inputVersion!==c.selected||q.inputWriting!==c.writingId||
        q.undo||m?.role!=='assistant'||m.undo||m.writing||m.version||m.reportAbandoned||m.state==='streaming')return
      const kind=savedDataProgress(c,i)
      if(kind)return {i,kind}
      if(m.data||!(traceReply(c.id,q,m)||continuation.test(q.content.trim())))return
    }
  }
  const target=candidate(c.messages.length-1)
  if(!target||target.kind!=='analysis')return target
  // A nonzero offset is usable only along a contiguous saved query chain.
  let current=target
  while(stepOffset(c.messages[current.i].data!)){
    const receipt=c.messages[current.i].data!
    if(!continuation.test(c.messages[current.i-1].content.trim()))return
    const previous=candidate(current.i-2)
    if(previous?.kind!=='analysis')return
    const prior=c.messages[previous.i].data!
    if(stepOffset(prior)+prior.investigation!.steps.length!==stepOffset(receipt)||
      !!prior.investigation?.compiled!==!!receipt.investigation?.compiled)return
    current=previous
  }
  return target
}

export function dataResumeLabels(kind:Kind,locale:Locale){
  const he=locale==='he'
  return kind==='review'?{
    status:he?'החישובים נשמרו · בדיקת הממצאים טרם הושלמה':'Calculations saved · Findings review pending',
    action:he?'המשך בדיקת הממצאים':'Continue reviewing findings'
  }:kind==='report'?{
    status:he?'הניתוח נשמר · הדוח טרם הושלם':'Analysis saved · Report pending',
    action:he?'המשך הכנת הדוח':'Continue report'
  }:{
    status:he?'התקדמות הניתוח נשמרה · נותרו בדיקות':'Analysis progress saved · Checks remain',
    action:he?'המשך הניתוח':'Continue analysis'
  }
}
