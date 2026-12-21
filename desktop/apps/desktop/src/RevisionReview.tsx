import { useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowUpRight, GitCompare, Link2, X } from 'lucide-react'
import { fileKey } from './attachmentScope'
import { keys, validComparisonFiles } from './compare'
import { reference, sameReference, validReference, type Comparison, type Locale, type RevisionRef, type Task } from './engine'
import { InputRows } from './RecallComparison'
import { RevisionOutcomes, validOutcomes, type Outcomes } from './RevisionOutcomes'
import { words } from './copy'
import './revisionReview.css'

const labels={
  en:{
    link:'Saved files from task',detach:'Remove source link',
    compare:'Compare with source task',open:'Open source task',title:'Input comparison',
    expired:'The comparison was interrupted. Compare again before approving.',
    note:'This comparison covers the saved inputs. The new task needs its own checks.',
    same:'The request, files and model setting are unchanged.',
    loading:'Comparing saved files…',hide:'Hide comparison',
    unavailable:'Unable to confirm the source. Reopen the task to try again.',
    previous:'Source mode',current:'Current mode',
  },
  he:{
    link:'קבצים שמורים ממשימה',detach:'הסרת הקישור למקור',
    compare:'השוואה למשימת המקור',open:'פתיחת משימת המקור',title:'השוואת הקבצים והבקשה',
    expired:'ההשוואה נקטעה. יש להשוות שוב לפני האישור.',
    note:'ההשוואה מציגה את הקלט השמור. המשימה החדשה דורשת בדיקות משלה.',
    same:'הבקשה, הקבצים ובחירת המודל נשארו ללא שינוי.',
    loading:'מתבצעת השוואה בין הקבצים השמורים…',hide:'הסתרת ההשוואה',
    unavailable:'לא ניתן לאמת את המקור. יש לפתוח את המשימה מחדש ולנסות שוב.',
    previous:'מצב המקור',current:'המצב הנוכחי',
  },
}

export function RevisionLink({locale,revision,sourceTitle,disabled,remove}:{
  locale:Locale;revision:RevisionRef;sourceTitle?:string;disabled:boolean;remove:()=>void
}){
  const l=labels[locale]
  return <div className="draftSource">
    <Link2 size={15} aria-hidden/>
    <span title={revision.id}>{l.link} · <bdi>{sourceTitle||revision.id}</bdi></span>
    <button type="button" className="icon" title={l.detach} aria-label={l.detach} disabled={disabled} onClick={remove}>
      <X size={14} aria-hidden/>
    </button>
  </div>
}

type Review = RevisionRef & {
  source:RevisionRef;previous_goal:string;current_goal:string
  previous_no_model:boolean;current_no_model:boolean
  files:Comparison['files']
  outcomes?:Outcomes
}

function canCompare(task:Task,previous?:Task){
  const source=task.revision
  return !!source && !!previous && !!task.target && !task.manual && !previous.manual &&
    validReference(reference(task)) && validReference(reference(previous)) &&
    source.id===previous.id && source.digest===previous.base && source.attempt<=previous.attempt &&
    fileKey(previous)===fileKey(task)
}

async function readRevision(workspace:string,task:Task,previous:Task){
  const message={op:'revision',...reference(task),source:task.revision}
  const reply=await invoke<{ok:true;workspace:string;revision_review:Review}>('request',{
    message,workspace,view:{focus:task.id},
  })
  const review=reply?.revision_review
  const optional=review?.outcomes===undefined?[]:['outcomes']
  if(!keys(reply,['ok','workspace','revision_review']) || reply.ok!==true || reply.workspace!==workspace ||
    !keys(review,['id','digest','state','attempt','source','previous_goal','current_goal','previous_no_model','current_no_model','files',...optional]) ||
    !sameReference(review,message) || !validReference(review.source) || !sameReference(review.source,task.revision) ||
    review.previous_goal!==previous.title || review.current_goal!==task.title ||
    review.previous_no_model!==!!previous.no_model || review.current_no_model!==!!task.no_model ||
    !validComparisonFiles(review.files,task) ||
    review.outcomes!==undefined&&!validOutcomes(review.outcomes,task,previous))throw Error('revision unavailable')
  return review
}

type Props={
  workspace:string;locale:Locale;task:Task;previous?:Task;disabled:boolean
  onOrigin?:(id:string)=>void;holdApproval?:(hold:boolean)=>void
}

// Contents are transient and local to this one view. An explicit comparison
// must finish before the same approval dialog can start any checks.
export function RevisionReview({workspace,task,previous,locale,disabled,onOrigin,holdApproval}:Props){
  const l=labels[locale],t=words(locale)
  const [result,setResult]=useState<Review|'loading'|'error'|'expired'>()
  const serial=useRef(0)
  const available=!disabled&&canCompare(task,previous)
  const scope=JSON.stringify([workspace,reference(task),task.revision,previous&&reference(previous),
    task.title,previous?.title,task.no_model,previous?.no_model,fileKey(task)])
  const activeScope=useRef(scope)
  const requested=!!result
  useLayoutEffect(()=>{
    const clear=()=>{
      serial.current++
      setResult(current=>{
        if(!holdApproval||!current||typeof current==='object')return undefined
        return current==='loading'?'expired':current
      })
    }
    window.addEventListener('focus',clear)
    document.addEventListener('visibilitychange',clear)
    if(!available||activeScope.current!==scope)clear()
    activeScope.current=scope
    return ()=>{
      serial.current++
      window.removeEventListener('focus',clear)
      document.removeEventListener('visibilitychange',clear)
    }
  },[available,!!holdApproval,scope])
  const open=async()=>{
    if(!available||!previous||result==='loading')return
    const version=++serial.current
    setResult('loading')
    holdApproval?.(true)
    try{
      const reply=await readRevision(workspace,task,previous)
      if(serial.current!==version)return
      setResult(reply)
      holdApproval?.(false)
    }catch{
      if(serial.current===version)setResult('error')
    }
  }
  const review=available && activeScope.current===scope && typeof result==='object' ? result : undefined
  const unchanged=review && review.previous_goal===review.current_goal &&
    review.previous_no_model===review.current_no_model && review.files.every(f=>!f.changed)

  return <section className="revisionReview recallComparison" aria-label={l.title} aria-busy={result==='loading'}>
    {review ? <>
      <header><h4>{l.title}</h4>
        <button type="button" className="textLink" onClick={()=>setResult(undefined)}>{l.hide}</button>
      </header>
      <div className="revisionSource"><bdi>{review.previous_goal}</bdi>
        <code dir="ltr" title={review.source.id}>{review.source.id}</code>
      </div>
      {(unchanged||!review.outcomes)&&<p>{unchanged?l.same:l.note}</p>}
      {review.previous_no_model!==review.current_no_model&&<p className="revisionModes">
        <span>{l.previous} · {review.previous_no_model?t.noInference:t.model}</span>
        <span>{l.current} · {review.current_no_model?t.noInference:t.model}</span>
      </p>}
      {review.outcomes&&<RevisionOutcomes locale={locale} outcomes={review.outcomes} files={review.files}/>}
      <InputRows comparison={review} locale={locale}/>
      {onOrigin&&<button type="button" className="textLink" onClick={()=>onOrigin(review.source.id)}>
        <ArrowUpRight size={16} aria-hidden/>{l.open}
      </button>}
    </> : <>
      <button type="button" className="outline" disabled={!available||result==='loading'} onClick={()=>void open()}>
        <GitCompare size={16} aria-hidden/>{l.compare}
      </button>
      {result==='loading'&&<p role="status">{l.loading}</p>}
      {result==='expired'&&available&&<p role="status">{l.expired}</p>}
      {(result==='error'||!available&&(!disabled||requested))&&<p role="alert">{l.unavailable}</p>}
    </>}
  </section>
}

