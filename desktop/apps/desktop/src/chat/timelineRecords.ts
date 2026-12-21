import type {Conversation,Locale,Message} from './kinds'
import {savedSources} from './webEvidence'
import {resolveSource} from './documentContext'

type Status='pending'|'working'|'answered'|'complete'|'partial'|'stopped'|'failed'
type Evidence={kind:'attachment'|'project'|'file'|'sources'|'analysis'|'library'|'execution',label:string}
export type TimelineEvent={turn:string,objective:string,status:Status,evidence:Evidence[],time?:number}

const compact=(text:string)=>text.replace(/\s+/gu,' ').trim()
const fold=(text:string)=>compact(text).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
const digest=(value:unknown)=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

function state(answer:Message|undefined):Status{
  if(!answer)return 'pending'
  if(answer.state==='error')return 'failed'
  if(answer.state==='stopped')return 'stopped'
  if(answer.state==='streaming')return 'working'
  if(answer.objective?.phase==='planning'||answer.objective?.phase==='executing')return 'partial'
  if(answer.objective?.phase==='partial')return 'partial'
  return answer.objective?.phase==='complete'?'complete':'answered'
}

// Derive the timeline from live journal records. Restricted answers expose
// only their operation category; opening the original message uses its own
// current-authority verification. Older turns retain their recorded order.
export function timelineEvents(chat:Conversation):TimelineEvent[]{
  const sourcesById=new Map<string,{message:Message,index:number}>()
  for(const [index,message] of chat.messages.entries())if(!sourcesById.has(message.id))sourcesById.set(message.id,{message,index})
  const versions=new Map(chat.versions.filter(version=>version.owner===chat.id).map(version=>[version.id,version]))
  return chat.messages.flatMap((question,index)=>{
    if(question.role!=='user')return []
    const next=chat.messages[index+1],answer=next?.role==='assistant'?next:undefined
    const evidence:Evidence[]=[]
    for(const attachment of question.attachments??[])evidence.push({kind:'attachment',label:attachment.name})
    const version=answer?.version?versions.get(answer.version):undefined
    if(version)evidence.push({kind:'project',label:version.title})
    const writing=answer?.writing
    if(writing?.owner===chat.id&&digest(writing.hash)&&Number.isSafeInteger(writing.bytes)&&writing.bytes>0)
      evidence.push({kind:'file',label:writing.name})
    if(answer?.data)evidence.push({kind:'analysis',label:''})
    else if(answer?.libraryAnswer)evidence.push({kind:'library',label:''})
    else if(answer){
      const sources=savedSources(answer)
      if(sources.length)evidence.push({kind:'sources',label:String(sources.length)})
      else if(answer.sources?.length){
        const count=answer.sources.filter((ref,i)=>{
          const saved=sourcesById.get(ref.message)
          return saved&&saved.index<index+1&&resolveSource([saved.message,answer],answer,i+1)
        }).length
        if(count)evidence.push({kind:'sources',label:String(count)})
      }
    }
    if(answer?.execution?.length)evidence.push({kind:'execution',label:String(answer.execution.length)})
    const times=[version?version.created:undefined,...(answer?.calls??[]).map(call=>call.deliveredAt)]
      .filter((time):time is number=>typeof time==='number'&&Number.isFinite(time)&&time>0&&time<=Date.now()+60000)
    const objective=compact(question.content)||question.attachments?.map(a=>a.name).join(', ')||''
    return [{turn:question.id,objective,status:state(answer),evidence,time:times.length?Math.max(...times):undefined}]
  })
}

export function timelineStatus(status:Status,locale:Locale){
  return (locale==='he'?{pending:'ממתין',working:'בעבודה',answered:'נענתה',complete:'הושלמה',partial:'חלקית',stopped:'נעצרה',failed:'נכשלה'}:
    {pending:'Pending',working:'In progress',answered:'Answered',complete:'Completed',partial:'Partial',stopped:'Stopped',failed:'Failed'})[status]
}

export function timelineEvidence(item:Evidence,locale:Locale){
  const name=(locale==='he'?{attachment:'קובץ מצורף',project:'גרסת פרויקט',file:'קובץ שנשמר',sources:'מקורות',analysis:'ניתוח נתונים',library:'חיפוש בספרייה',execution:'הרצות'}:
    {attachment:'Attachment',project:'Project version',file:'Saved file',sources:'Sources',analysis:'Data analysis',library:'Library lookup',execution:'Execution runs'})[item.kind]
  return item.label?name+' · '+item.label:name
}

export function findTimeline(events:TimelineEvent[],query:string,locale:Locale){
  const terms=fold(query).split(' ').filter(Boolean)
  return events.filter(event=>{
    const haystack=fold([event.objective,timelineStatus(event.status,locale),...event.evidence.map(item=>timelineEvidence(item,locale))].join(' '))
    return terms.every(term=>haystack.includes(term))
  })
}
