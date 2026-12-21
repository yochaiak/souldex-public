import { useEffect, type Dispatch, type SetStateAction } from 'react'
import type { Comparison, Effect, Recall, Snapshot, Task, useEngine } from './engine'
import { conflictStillCurrent, readComparison, readConflicts, sameSuggestion, type ChangePair, type ConflictPage } from './compare'

type Review = {kind:'recall';task:Task} | {kind:'action';task:Task;op:Effect}
export type ReviewDialog = Review & {
  recall?:Recall; prior?:string; comparison?:Comparison; choices?:ConflictPage
  checking?:boolean; comparing?:boolean; invalid?:boolean; conflictExpired?:boolean; revisionHold?:boolean
}
type Engine = ReturnType<typeof useEngine>
const forApproval=(r:Review)=>r.kind==='action' && !!r.task.reuse && ['run','resume'].includes(r.op)

function verified(dialog:ReviewDialog, result?:Snapshot){
  const r=result?.recall
  const link=dialog.task.reuse
  if(!r || (link && (r.ticket!==link.ticket || r.artifact!==link.artifact ||
      r.fact!==link.fact || r.origin!==link.origin)))return invalidate(dialog)
  return {...dialog,recall:r,prior:result?.tasks.find(row=>row.id===r.origin)?.title}
}

// An off-page task is unknown. A visible cancellation or a complete
// unfiltered memory page without the proof is evidence of withdrawal.
function lostChoice(page:ConflictPage | undefined, current:Snapshot | undefined) {
  if(!page)return false
  if(!current)return true
  return page.choices.some(choice=>{
    const source=current.tasks.find(t=>t.id===choice.origin)
    if(source && (!['review','complete'].includes(source.state)||source.artifact!==choice.artifact||
        source.title!==choice.title))return true
    return !current.more_memory && !current.memory.some(f=>f.source==='verified-tool'&&
      f.task_id===choice.origin&&f.artifact===choice.artifact)
  })
}

function invalidate(dialog:ReviewDialog):ReviewDialog {
  return {...dialog,checking:false,comparing:false,invalid:true,
    conflictExpired:dialog.conflictExpired||dialog.recall?.state==='conflict',
    choices:undefined,recall:undefined,prior:undefined,comparison:undefined}
}

// Only the very same dialog instance may receive a private response. Reopening
// an identical task starts with no file data and no prior approval.
export function useSuggestion<Other>(workspace:string, task:Task|undefined, engine:Engine,
    dialog:ReviewDialog|undefined, set:Dispatch<SetStateAction<Other|ReviewDialog|undefined>>){
  const {run,connected,pending}=engine
  const needsReview=!!dialog && forApproval(dialog)
  const stale=!!dialog && (!task || dialog.task.id!==task.id || dialog.task.base!==task.base ||
    dialog.task.state!==task.state || dialog.task.attempt!==task.attempt || dialog.task.artifact!==task.artifact ||
    dialog.task.manual!==task.manual || dialog.task.no_model!==task.no_model ||
    dialog.task.reuse?.ticket!==task.reuse?.ticket || (needsReview && !!task.reuse_withdrawn) ||
    lostChoice(dialog.choices,engine.snapshot))
  const failed=!!dialog?.invalid || stale || !connected
  const ready=dialog?.recall?.state==='ready' && !failed && !dialog.checking ? dialog.recall : undefined
  const blocked=!ready || !!dialog?.comparing || !!pending
  const open=async(request:ReviewDialog)=>{
    const approval=forApproval(request)
    const parent=approval ? engine.snapshot?.tasks.find(t=>t.id===request.task.parent_id) : request.task
    if(request.kind==='action' && !approval){set(request);return}
    if(!parent || request.task.reuse_withdrawn){set(invalidate(request));return}
    set(request)
    const result=await run({op:'recall',id:parent.id,digest:parent.base})
    set(m=>m===request?verified(request,result):m)
  }
  const compare=async()=>{
    if(!dialog||!task||blocked||!ready||dialog.comparison)return
    const request={...dialog,comparing:true}
    set(request)
    try{
      const comparison=await readComparison(workspace,task,ready,dialog.prior)
      set(m=>m===request?{...dialog,comparison}:m)
    }catch{
      set(m=>m===request?invalidate(dialog):m)
    }
  }

  const conflicts=async(pair?:ChangePair)=>{
    if(dialog?.kind!=='recall'||!task||failed||dialog.recall?.state!=='conflict'||
       !!dialog.choices!==!!pair||dialog.checking||dialog.comparing||pending)return
    const request={...dialog,comparing:true}
    set(request)
    try{
      const choices=await readConflicts(workspace,task,dialog.recall,pair,dialog.choices)
      set(m=>m===request?{...dialog,choices}:m)
    }catch{
      set(m=>m===request?invalidate(dialog):m)
    }
  }

  // The summary may cover only the first page. Watch just the currently
  // displayed pair, with one request at a time and no stale reopen.
  useEffect(()=>{
    const page=dialog?.choices, recall=dialog?.recall
    if(!page||!recall||failed||dialog.comparing||dialog.checking||pending)return
    let closed=false
    let timeout:number|undefined
    const revoke=()=>{
      if(!closed)set(m=>m===dialog?invalidate(dialog):m)
    }
    const poll=async()=>{
      if(closed||timeout!==undefined||document.visibilityState==='hidden')return
      timeout=window.setTimeout(revoke,5000)
      try{
        if(!await conflictStillCurrent(workspace,dialog.task,recall,page))revoke()
      }catch{revoke()}
      finally{
        window.clearTimeout(timeout)
        timeout=undefined
      }
    }
    const timer=window.setInterval(poll,10000)
    return ()=>{
      closed=true
      window.clearInterval(timer)
      window.clearTimeout(timeout)
    }
  },[dialog,workspace,failed,pending,set])

  // A different local window can forget the proof or introduce a conflicting
  // edit. Never keep an old preview visible while rechecking its provenance.
  useEffect(()=>{
    const prior=dialog?.recall
    if(!dialog || !prior || (prior.state!=='ready' && prior.state!=='conflict'))return
    if(failed){
      set(m=>m===dialog?invalidate(dialog):m)
      return
    }
    if(dialog.checking || pending)return
    let started=false
    const recheck=async()=>{
      if(started || document.visibilityState==='hidden')return
      started=true
      // A count alone cannot prove that the same two origins survived.
      // A second look at their patches always needs another explicit read.
      const request={...dialog,checking:true,comparing:false,choices:undefined}
      set(m=>m===dialog?request:m)
      const result=await run({op:'recall',id:prior.id,digest:prior.digest})
      const current=prior.state==='conflict'
        ? result?.recall?.state==='conflict' && result.recall.count===prior.count
        : sameSuggestion(prior,result?.recall)
      set(m=>m===request?(current?{...request,checking:false}:invalidate(dialog)):m)
    }
    document.addEventListener('visibilitychange',recheck)
    window.addEventListener('focus',recheck)
    return ()=>{
      document.removeEventListener('visibilitychange',recheck)
      window.removeEventListener('focus',recheck)
    }
  },[dialog,failed,pending,run,set])
  return {open,compare,conflicts,needsReview,ready,stale,failed,blocked}
}
