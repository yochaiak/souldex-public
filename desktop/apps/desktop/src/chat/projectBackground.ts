import type {Conversation,Version} from './kinds'

export function backgroundVersion(chat?:Conversation):Version|undefined {
  const version=chat?.versions.find(v=>v.id===chat.selected)
  return version&&(version.owner===chat?.id||!version.owner&&!chat?.origin)?version:undefined
}

export type BackgroundReport={format:'pdf',language:'en'|'he'}
export function backgroundProjectRequest(chat:Conversation|undefined,text:string):{report?:BackgroundReport}|undefined {
  if(!backgroundVersion(chat))return
  const phrase=text.trim()
  const en=/^(?:please\s+)?(?:run|repeat|queue|start)\s+(?:the\s+)?(?:project\s+)?(?:checks|tests)\s+in\s+(?:the\s+)?background(\s+and\s+(?:save|write|create|prepare)\s+(?:a\s+)?PDF\s+report)?[.!]?$/iu.exec(phrase)
  if(en)return en[1]?{report:{format:'pdf',language:'en'}}:{}
  const he=/^(?:בבקשה\s+)?(?:הרץ|תריץ|הפעל|תפעיל|בצע|תבצע)\s+(?:את\s+)?(?:בדיקות(?:\s+הפרויקט)?|הבדיקות)\s+ברקע(\s+ו(?:שמור|הכן|צור|כתוב|תשמור|תכין)\s+(?:דוח|דו[״"]ח)\s+PDF)?[.!]?$/iu.exec(phrase)
  if(he)return he[1]?{report:{format:'pdf',language:'he'}}:{}
}

export function backgroundProjectIntent(chat:Conversation|undefined,text:string){return !!backgroundProjectRequest(chat,text)}

export function activeBackground(state:string){return ['queued','checking','deferred'].includes(state)}
export function activeBackgroundReport(state:string|undefined){return !!state&&['awaiting_check','queued','rendering','deferred'].includes(state)}
