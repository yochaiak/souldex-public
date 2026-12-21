import type {CheckResult, Conversation, Message, Version} from './kinds'
import {retainedMessage} from './retained'

const notices=new Set<string>((['en','he'] as const).flatMap(locale=>
  (['fail','unavailable','pass'] as const).map(status=>retainedMessage({after:{status}},locale))))
// Older saved versions used the singular even when the lesson had many cases.
notices.add('The examples from an earlier edit still pass.')
notices.add('הדוגמאות מהעריכה הקודמת עדיין עוברות.')

// Reports and activity are regenerated metadata. Never edit a user's
// transcript, attachments, selected snapshot or the revision's own examples.
function cleanLines(lines:string[]){
  return lines.flatMap(line=>{
    const parts=line.split(' · ')
    if(notices.has(parts[0]))return [] // Includes "notice · functionName" diagnostics.
    return [parts.filter(part=>!notices.has(part)).join(' · ')]
  })
}

function directOnly(report:CheckResult):CheckResult{
  const {retained,baseline,...direct}=report
  return baseline?{...direct,baseline:directOnly(baseline)}:direct
}

function cleanVersion(v:Version):Version{
  const {learned,decision,evidence,blocked,lesson,route,rejected,ignored,report,activity,...rest}=v
  return {...rest,checks:cleanLines(v.checks??[]),...(report?{report:directOnly(report)}:{}),
    ...(activity?{activity:cleanLines(activity)}:{})}
}

function cleanMetadata(m:Message){
  if(m.role!=='assistant')return m
  const {repairs,repairDecisions,soulOutcomes,...rest}=m
  if(!m.issues&&!m.activity)return rest
  return {...rest,issues:m.issues&&cleanLines(m.issues),activity:m.activity&&cleanLines(m.activity)}
}

// Legacy conversations have creation times on snapshots but not messages.
// Use the first post-cutoff edit as the end of the old transcript, or the
// whole saved prefix if no later edit was recorded.
export function editBoundary(c:Conversation){
  if(c.editBoundary!==undefined)return Math.min(c.messages.length,c.editBoundary)
  if(c.cutoff===undefined)return 0
  const later=new Set(c.versions.filter(v=>v.created>c.cutoff!).map(v=>v.id))
  const i=c.messages.findIndex(m=>m.version&&!m.undo&&later.has(m.version))
  return i<0?c.messages.length:i-Number(c.messages[i-1]?.role==='user')
}

export function forgetEdits(c:Conversation):Conversation{
  return {...c,cutoff:Date.now(),editBoundary:c.messages.length,
    messages:c.messages.map(cleanMetadata),versions:c.versions.map(cleanVersion)}
}

// A fork copies visible history, but never inherits a previous owner's
// automatic checks. Migrate previously saved forks before either recheck path.
export function scopeEdits(c:Conversation):Conversation{
  const boundary=editBoundary(c)
  const archived=new Set<string>()
  const versions=c.versions.map(v=>{
    if(v.owner===c.id&&(c.cutoff===undefined||v.created>c.cutoff))return v
    archived.add(v.id)
    const clean=cleanVersion(v)
    // A fresh failure can be bound to an earlier or inherited selection.
    const local=v.rejected?.filter(e=>e.project===c.id&&(e.rejectedAt??0)>(c.cutoff??0))
    if(local?.length)clean.rejected=local
    return clean
  })
  const messages=c.messages.map((m,i)=>i<boundary||m.version&&archived.has(m.version)?cleanMetadata(m):m)
  return {...c,versions,messages,...(c.cutoff!==undefined?{editBoundary:boundary}:{})}
}
