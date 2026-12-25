import type {Controller,Locale} from './kinds'

export type ModelIssue='memory'|'busy'|'unavailable'
export type ModelNotice={kind:ModelIssue,owner?:string,turn?:string}
export type ModelInventory='checking'|'checked'|'unverified'

export function modelIssue(reason:unknown):ModelIssue|undefined{
  const code=reason instanceof Error?reason.message:String(reason)
  if(code==='model_pressure')return 'memory'
  if(code==='runtime_busy'||code==='Local model busy')return 'busy'
  if(['model_unavailable','Local model unavailable','Local model cannot generate text','Local runtime start timed out','Local runtime changed'].includes(code))return 'unavailable'
}

export function modelIssueText(kind:ModelIssue,locale:Locale){
  const he=locale==='he'
  if(kind==='memory')return he?'המודל המקומי הושהה עקב עומס זיכרון. אפשר לנסות שוב כשהזיכרון יתפנה.':
    'Memory pressure paused the local model. Retry when memory is available.'
  if(kind==='busy')return he?'מנוע העיבוד המקומי עמוס או מסיים פעולה קודמת. אפשר לנסות שוב כשהוא יתפנה.':
    'Local compute is busy or finishing an earlier operation. Retry when it is available.'
  return he?'לא ניתן היה להשתמש במודל השיחה המקומי שנבחר לתשובה הזו.':
    'The selected local chat model could not be used for this reply.'
}

export function modelAvailability(c:Controller,locale:Locale){
  const he=locale==='he'
  if(c.modelInventory==='checking')return he?'מתבצעת בדיקה של המודלים המקומיים המותקנים…':'Checking installed local models…'
  if(c.modelInventory==='unverified')return he?'לא ניתן היה לבדוק אילו מודלי שיחה מקומיים זמינים.':'Could not check which local chat models are available.'
  if(!c.models.length)return he?'לא זוהה מודל שיחה מקומי זמין.':'No available local chat model detected.'
  if(!c.model)return he?'עדיין לא נבחר מודל שיחה. המודל המותקן צריך יותר זיכרון ממה שיש במחשב הזה, ולכן הוא לא נבחר לבד. אפשר לבחור מודל בעמוד המודלים המקומיים.':
    'No chat model is selected yet. The installed model needs more memory than this Mac has, so it is not selected by itself. Choose a model under Local models.'
  return he?'מודל השיחה המקומי שנבחר אינו זמין.':'The selected local chat model is unavailable.'
}

// Retry only the failed local chat call in its exact, still-current turn.
// The existing regenerate path retains its request, local-only policy and
// parent; the model manager never submits a conversation turn.
export function canRetryLocalReply(c:Controller){
  const chat=c.active,notice=c.modelNotice,m=chat?.messages.at(-1),q=chat?.messages.at(-2)
  if(!chat||!notice?.turn||notice.owner!==chat.id||m?.id!==notice.turn||m.role!=='assistant'||m.state!=='error'||
    q?.role!=='user'||q.undo||q.libraryRequest||q.datasets?.length||q.attachments?.length||q.mode==='build'||
    chat.datasets?.length||chat.project||chat.selected||chat.writingId||q.inputVersion||q.inputWriting||
    m.data||m.version||m.writing||m.filePlan||m.buildProgress||m.draftFiles||m.web?.length||
    m.calls?.at(-1)?.purpose!=='chat'||m.calls.at(-1)?.status!=='failed'||!c.models.includes(c.model))return false
  const o=m.objective
  return !o||o.owner===chat.id&&o.request===q.id&&o.format==='none'&&o.steps.length===1&&
    o.steps[0]==='chat'&&!o.completed.length
}
