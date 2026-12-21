import type {Conversation,Locale,Message,Version} from './kinds'
import {pinnedRequirements,type BuildProgress} from './projectMilestones'
import {verifiedPrefix,type WorkflowEvidence} from './workflowCheck'

// Only a unique earlier user turn can supply the wording. The version
// belongs to this reply and this conversation, even after a continuation.
export function stepSource(chat:Conversation|undefined,m:Message,v:Version|undefined){
  const source=m.buildProgress?.sourceMessage
  if(!chat?.id||chat.origin||!source||!m.id||m.role!=='assistant'||m.state!=='done'||m.undo||
    !v?.project||!v.id||v.id!==m.version||v.owner!==chat.id)return
  const {messages,versions}=chat
  const at=messages.indexOf(m)
  const i=messages.findIndex(x=>x.id===source)
  if(i<0||i>=at||messages[i].role!=='user'||messages[i].undo||
    messages.some((x,n)=>x.id===source&&n!==i||x.id===m.id&&n!==at)||
    versions.filter(x=>x.id===v.id).length!==1||!versions.includes(v))return
  return messages[i].content
}

export function stepDetails(goal:string|undefined,build:BuildProgress|undefined,v:Version|undefined){
  if(!goal||!build||!v||!Array.isArray(build.passed))return
  const groups=pinnedRequirements(goal,build)
  const pending=v.pendingMilestones??0
  if(!groups||!Number.isSafeInteger(pending)||pending<0||pending+build.passed.length!==groups.length)return
  const checks=verifiedPrefix(v,build.passed)
  return {groups,checks}
}

// Keep values, selectors, model text and command lines out of the UI.
// These are measured actions and results, never per-requirement verdicts.
export function checkDescription(record:WorkflowEvidence|undefined,earlier:boolean,locale:Locale){
  const he=locale==='he'
  if(!record)return earlier?(he?'נדרשת בדיקה חוזרת של השלב הזה.':'This step needs a fresh check.'):
    (he?'השלב הזה עדיין לא אומת.':'This step hasn’t been verified yet.')
  if(record.kind==='command'||record.kind==='library')
    return he?'התוכנית רצה והסתיימה בהצלחה.':'The program ran successfully.'
  const visits=record.receipts.filter(r=>r.action==='browser')
  const actions=visits.reduce((n,r)=>n+(r.steps?.filter(s=>['fill','select','press','click'].includes(s.action)).length??0),0)
  const results=visits.reduce((n,r)=>n+(r.assertions??0),0)
  const used=he?(actions===1?'פעולה אחת':actions+' פעולות'):
    (actions===1?'1 action':actions+' actions')
  const confirmed=he?(results===1?'אומתה תוצאה אחת במסך':'אומתו '+results+' תוצאות במסך'):
    (results===1?'1 on-screen result confirmed':results+' on-screen results confirmed')
  return actions?used+' · '+confirmed:confirmed
}
