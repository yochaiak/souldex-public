import type {Conversation,Message} from './kinds'
import {current} from './experience'
import {editBoundary} from './editMemory'
import {checkpointIndex} from './taskContinuity'
import {commonForms} from './hebrewForms.ts'

// A previous project can be reopened only from an empty composer on a
// direct request. No model output or generated artifact can change scope.
export function previousProject(chats:Conversation[],request:string){
  const q=commonForms(request.trim().normalize().toLowerCase())
  if(q.length>420||/[\n\r`@]|:\/\//u.test(q))return
  const previous=/\b(?:previous|last|earlier) (?:project|application|app|workspace|repository)\b|(?:הפרויקט|האפליקציה|היישום|המיזם) (?:הקודם|הקודמת|האחרון|האחרונה)(?!\p{L})/iu
  const resume=/^(?:please |בבקשה )?(?:continue|resume|reopen|return to|pick up|go back to|תמשיך|המשך|חזור|תחזור|תמשיכי|המשיכי)(?=\s)/iu
  if(!resume.test(q)||!previous.test(q))return
  return [...chats].sort((a,b)=>b.updated-a.updated).find(chat=>{
    const version=current(chat)
    return !chat.origin&&version&&version.owner===chat.id&&!!version.hash&&
      version.created>(chat.cutoff??0)&&Object.keys(version.files).length>0
  })
}

// Carry the author's unsatisfied request forward without the incomplete
// assistant text. Discarded edits and earlier branches cannot become active.
export function unfinished(c:Conversation):Message|undefined{
  if(c.origin)return
  const end=c.messages.length-1,boundary=editBoundary(c)
  for(let i=end-1,looked=0;i>boundary&&looked<5;i-=2,looked++){
    if(c.messages[i]?.taskStatusOf){
      // Valid status receipts preserve the same checkpoint regardless of
      // how many times the user asked for progress during an interruption.
      const prior=checkpointIndex(c,i+1)
      if(prior<=boundary||prior>=i)return
      i=prior
    }
    const a=c.messages[i],q=c.messages[i-1]
    if(a?.role!=='assistant'||q?.role!=='user'||a.undo||q.undo||
       q.inputVersion!==c.selected||q.inputWriting!==c.writingId||a.version||a.writing)return
    if(a.state==='error'||a.state==='stopped'||(a.state==='done'&&a.objective?.phase==='partial'&&
      a.objective.request===q.id&&a.objective.owner===c.id))return q
    if(!a.objective?.steps.every(s=>s==='inspect'||s==='recall'))return
  }
}
