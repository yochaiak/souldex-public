import type {Conversation,Locale,Message,Version,WebSource,Writing,WritingFormat} from './kinds'
import {mathIntent} from './math'
import {workflowFor} from './workflowCheck'
import {planResearch,researchOffline,type ResearchPlan} from './researchIntent'
import {commonForms} from './hebrewForms.ts'

export type DeliveryResearch=Extract<ResearchPlan,{kind:'search'|'read'}>
export type ProjectDeliveryPlan={project:string,document:string,format:WritingFormat,math?:string,research?:string}
export type ProjectPin={id:string,hash:string}
export type ProjectDelivery={plan:ProjectDeliveryPlan,input?:ProjectPin,project?:ProjectPin,document?:Writing,
  researchRequest?:DeliveryResearch,sourceHash?:string}

const softwareAction=/^(?:(?:please|can you|could you) )?(?:build|create|implement|develop|make|write|generate|fix|update|change|extend|add)\b|^(?:בבקשה )?(?:ת?בנה|בני|ת?צור|תיצור|ת?פתח|ת?ממש|ת?כתוב|ת?כין|ת?תקן|ת?עדכן|ת?שנה|תוסיף)(?![א-ת])/iu
export const softwareNoun=/\b(?:app(?:lication)?|project|program|repository|website|game|package|library|module|service|server|cli|script|codebase|component|tool|software)\b|אפליקצי|פרויקט|תוכנ[הת]|יישו[םמ]|אתר|משחק|מאגר|מודול|שרת|ספריי|סקריפט|כלי/iu
const documentAction=/^(?:(?:please|also) )?(?:write|create|draft|prepare|produce|generate|save|export|make|give me)\b|^(?:בבקשה )?ו?(?:ת?כתוב|ת?כין|הכן|ת?צור|תיצור|תייצר|ת?נסח|ת?שמור|ת?ייצא)(?![א-ת])/iu
const researchAction=/^(?:(?:please|can you|could you) )?(?:research|investigate|search|find (?:reliable |official |public )?(?:sources|articles)|look up|read|open|review)\b|^(?:בבקשה )?(?:ת?חקור|ת?חפש|ת?בדוק|ת?קרא|ת?פתח|מצא|בצע מחקר|ערוך מחקר)(?![א-ת])/iu
const fileMention=/\b(?:pdf|docx|word|pptx|power[ -]?point|presentation|slide deck|xlsx|excel|spreadsheet|workbook)\b|וורד|פי[־ -]?די[־ -]?אף|מצגת|אקסל|גיליון אלקטרוני/iu
function formatOf(text:string):WritingFormat|undefined{
  const formats:WritingFormat[]=[]
  if(/\bpdf\b|פי[־ -]?די[־ -]?אף/iu.test(text))formats.push('pdf')
  if(/\b(?:docx|word (?:file|document)|microsoft word)\b|וורד/iu.test(text))formats.push('docx')
  if(/\b(?:pptx|power[ -]?point|presentation|slide deck)\b|מצגת/iu.test(text))formats.push('pptx')
  if(/\b(?:xlsx|excel|spreadsheet|workbook)\b|אקסל|גיליון אלקטרוני/iu.test(text))formats.push('xlsx')
  return formats.length===1?formats[0]:undefined
}
const separators=/[.;!?]\s+(?:(?:then|also|and then)\s+|(?:ואז|אחר כך)\s+)?|\r?\n\s*(?:(?:then|ואז|אחר כך)\s+)?|(?:,\s*)?\s+(?:and then|and also|then|and|ואז|ואחר כך|בנוסף)\s+|\s+(?=ו(?:ת?כתוב|ת?כתב[יו]|ת?כין|תכינ[יו]|הכן|הכינ[יו]|ת?צור|תיצור|תיצר[יו]|צר[יו]|תייצר[יו]?|ת?שמור|ת?שמר[יו]|ת?ייצא[יו]?)(?![א-ת]))/giu

function* divisions(text:string,reverse=false){
  const matches=[...text.matchAll(separators)]
  if(reverse)matches.reverse()
  for(const m of matches)yield {before:text.slice(0,m.index).trim(),after:text.slice(m.index+m[0].length).trim()}
}

function includesFileStage(text:string){
  for(const part of divisions(text))if(documentAction.test(commonForms(part.after))&&formatOf(part.after))return true
  return false
}

function inputStages(q:Message,before:string){
  const isMath=(value:string)=>mathIntent({...q,content:value})
  const isResearch=(value:string)=>researchAction.test(commonForms(value))
  const isProject=(value:string)=>softwareAction.test(commonForms(value))&&(!!q.inputVersion||softwareNoun.test(value))
  if(isProject(before)){
    for(const part of divisions(before,true)){
      if(part.after.length>700)break
      if(isMath(part.after))return {project:part.before,math:part.after}
    }
    return {project:before}
  }
  for(const part of divisions(before)){
    if(isResearch(part.before)){
      for(const remaining of divisions(part.after)){
        if(isProject(remaining.before)&&isMath(remaining.after))return {project:remaining.before,research:part.before,math:remaining.after}
      }
    }
    if(isProject(part.after)){
      for(const input of divisions(part.before)){
        if(isResearch(input.before)&&isMath(input.after))return {project:part.after,research:input.before,math:input.after}
        if(isMath(input.before)&&isResearch(input.after))return {project:part.after,research:input.after,math:input.before}
      }
      if(isResearch(part.before))return {project:part.after,research:part.before}
      if(isMath(part.before))return {project:part.after,math:part.before}
    }
  }
}

// Separate literal authored deliverables. A file format mentioned inside
// an application requirement cannot turn into a second publication.
export function authoredProjectDelivery(q:Message):ProjectDeliveryPlan|undefined{
  if(q.role!=='user'||q.mode==='chat'||q.mode==='build'||q.undo||q.attachments?.length||q.datasets?.length||
    q.inputWriting||q.content.length>24000||!fileMention.test(q.content))return
  for(const {before,after:document} of divisions(q.content,true)){
    const format=documentAction.test(commonForms(document))?formatOf(document):undefined
    if(!format)continue
    const inputs=inputStages(q,before)
    if(!inputs)continue
    // A second explicit file-production clause requires a separate plan.
    if(includesFileStage(before)||includesFileStage(document))continue
    return {...inputs,document,format}
  }
}

export function sameDeliveryPlan(a:ProjectDeliveryPlan|undefined,b:ProjectDeliveryPlan){
  return !!a&&a.project===b.project&&a.document===b.document&&a.format===b.format&&a.math===b.math&&a.research===b.research
}

export function deliverySteps(plan:ProjectDeliveryPlan):('research'|'math'|'project'|'writing')[]{
  return [...(plan.research?['research' as const]:[]),...(plan.math?['math' as const]:[]),'project','writing']
}

export function deliveryResearch(messages:Message[],plan:ProjectDeliveryPlan):DeliveryResearch|undefined{
  const last=messages.at(-1)
  if(!plan.research||!last||last.role!=='user'||!sameDeliveryPlan(authoredProjectDelivery(last),plan)||researchOffline(messages))return
  const scoped=[...messages.slice(0,-1),{...last,content:plan.research}]
  const acquisition=planResearch(scoped)
  if(acquisition?.kind==='search'||acquisition?.kind==='read')return acquisition
}

export function deliveryDestinations(scope:DeliveryResearch|undefined){
  if(scope?.kind==='search')return [scope.query,...(scope.retry?[scope.retry]:[])]
  if(scope?.kind==='read')return scope.urls.slice()
  return []
}

// Use the same bounded passages for the project input and the report's
// deterministic appendix. The saved full evidence is retained separately.
export function deliveryPassages(web:WebSource[]){
  const normalized=(text:string)=>text.replace(/[\p{C}\s]+/gu,' ').trim()
  return web.map((source,i)=>{
    const full=normalized(source.text),chars=Array.from(full),first=chars.slice(0,420).join('')
    const stop=first.lastIndexOf(' ')
    const excerpt=chars.length>420?(stop>=330?first.slice(0,stop):first)+' …':first
    return {id:'S'+(i+1),title:source.title,url:source.url,retrieved:new Date(source.retrievedAt).toISOString().slice(0,10),excerpt}
  })
}

export function deliverySourceAppendix(web:WebSource[],format:WritingFormat,locale:Locale){
  if(!web.length)return ''
  const he=locale==='he',t=(en:string,heb:string)=>he?heb:en
  const heading=t('Retrieved public sources','מקורות ציבוריים שנקראו')
  // Encode punctuation as literal text so external markup cannot alter
  // the document structure or produce active links, images or formulas.
  const literal=(s:string)=>s.replace(/[^\p{L}\p{N}\p{M} ]/gu,c=>'&#'+c.codePointAt(0)+';')
  const rows=deliveryPassages(web)
  if(format==='xlsx'){
    const headers=[t('Source','מקור'),t('Title','כותרת'),t('URL','כתובת'),t('Retrieved','תאריך אחזור'),t('Excerpt','קטע מצוטט')]
    const row=(cells:string[])=>'| '+cells.map(literal).join(' | ')+' |'
    return ['## '+heading,row(headers),'|---|---|---|---|---|',
      ...rows.map(s=>row([s.id,s.title,s.url,s.retrieved,s.excerpt]))].join('\n')
  }
  return rows.map(s=>[
    '## '+heading+' '+s.id,
    ...(format==='pptx'?['- '+literal(s.title),'- '+literal(s.url),'- '+t('Retrieved','אוחזר')+' '+literal(s.retrieved),
      '- '+literal(s.excerpt)]:[literal(s.title),literal(s.url),t('Retrieved','אוחזר')+' '+literal(s.retrieved),
      '> '+literal(s.excerpt)])
  ].join('\n\n')).join('\n\n')
}

export function hasDeliveryAppendix(doc:Writing,web:WebSource[]){
  return !web.length||(['en','he'] as const).some(locale=>
    doc.body.endsWith('\n\n'+deliverySourceAppendix(web,doc.format,locale)))
}

export const projectPin=(v:Version|undefined)=>v?.hash&&/^[a-f0-9]{64}$/u.test(v.hash)&&/^[a-f0-9]{32}$/iu.test(v.id)?
  {id:v.id,hash:v.hash}:undefined

export function pinnedProject(c:Conversation,pin:ProjectPin|undefined){
  if(!pin||typeof pin.id!=='string'||typeof pin.hash!=='string')return
  const matches=c.versions.filter(v=>v.id===pin.id)
  const v=matches[0]
  if(matches.length===1&&v.owner===c.id&&v.hash===pin.hash&&projectPin(v))return v
}

export function verifiedProjectDelivery(v:Version|undefined){
  const report=v?.report
  return !!v?.project&&!!report?.ok&&!v.pendingMilestones&&
    (!report.behavior||report.behavior.after?.status==='pass')&&
    !report.retained?.some(b=>b.after.status!=='pass')&&
    (report.tests>0||!!workflowFor(v)?.ok)
}

export function validDeliveryDocument(doc:Writing|undefined,owner:string,format:WritingFormat){
  return !!doc&&doc.owner===owner&&doc.format===format&&/^[a-f0-9]{32}$/iu.test(doc.id)&&
    /^[a-f0-9]{64}$/u.test(doc.hash)&&Number.isSafeInteger(doc.bytes)&&doc.bytes>0&&doc.bytes<=12*1024*1024&&
    typeof doc.name==='string'&&doc.name.endsWith('.'+format)&&typeof doc.title==='string'&&!!doc.title.trim()&&
    doc.title.length<=240&&typeof doc.body==='string'&&!!doc.body.trim()&&doc.body.length<=120000&&
    doc.parent===undefined&&doc.alternate===undefined&&doc.media===undefined
}
