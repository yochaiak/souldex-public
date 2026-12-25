import {verifiedPrefix,workflowFor} from './workflowCheck'
import {editBoundary} from './editMemory'
import {savedSources} from './webEvidence'
import {planResearch,type ResearchPlan} from './researchIntent'
import {commonForms} from './hebrewForms.ts'
import type {Attachment,Conversation,Locale,Message} from './kinds'
import {authoredProjectDelivery,deliveryResearch,deliverySteps,hasDeliveryAppendix,pinnedProject,sameDeliveryPlan,validDeliveryDocument,verifiedProjectDelivery,type ProjectPin} from './projectDelivery'

// A status query is read-only. Do not skip arbitrary questions, quoted
// instructions or an acknowledgement which also asks for an edit.
const status=/^(?:(?:please )?(?:status(?: update)?|progress(?: update)?|update me|any (?:news|updates?|progress)|where (?:are we|did we (?:leave off|stop))|what(?:'s| is) (?:the |our |your )?(?:current )?(?:status|progress)|how(?:'s| is) it going|how (?:far (?:along )?are (?:we|you)|much (?:is (?:done|left)|have you (?:done|completed)))|are you (?:done|still working)|is it (?:done|still running))(?: (?:on|with|of) (?:the |this )?(?:build|task|project))?(?: please)?|(?:נו[ ,]+)?(?:סטטוס|עדכון(?: מצב| סטטוס)?|מה (?:ה?סטטוס|המצב|עם (?:הפרויקט|המשימה)|ההתקדמות|קורה עם (?:הפרויקט|המשימה))|כמה (?:נשאר|הושלם|התקדמת|סיימת)|איך (?:זה )?מתקדם|איפה (?:אנחנו|עצרנו|זה עומד)|סיימת|אתה עדיין עובד|זה עדיין רץ|תן לי (?:עדכון|סטטוס))(?: (?:עכשיו|כרגע|רגע|בבקשה|של (?:הפרויקט|המשימה)|על (?:הפרויקט|המשימה)))?)$/iu
const continuation=/^(?:(?:please )?(?:continue|resume|go ahead|proceed|try again)(?: (?:the (?:project|build|task)|where (?:you|we) (?:stopped|left off)|from (?:where (?:you|we) (?:left off|stopped)|the last checkpoint)))?|(?:בבקשה )?(?:המשך|תמשיך|תמשיכי|קדימה|להמשיך|נסה שוב)(?: (?:את (?:הפרויקט|המשימה)|מאיפה ש(?:עצרת|עצרנו|הפסקת|הפסקנו)|מהנקודה שבה (?:עצרנו|הפסקנו)|בבקשה))?)$/iu
const normalize=(value:string)=>commonForms(value.trim().replace(/[’‘]/g,"'").replace(/\s+/gu,' '))
export const isStatusQuestion=(text:string)=>text.length<=160&&status.test(normalize(text).replace(/[.!?… ]+$/u,''))
export const isContinuation=(text:string)=>text.length<=160&&continuation.test(normalize(text).replace(/[.!… ]+$/u,''))
export const isResearchContinuation=(text:string)=>isContinuation(text)||
  /^(?:(?:please )?(?:continue|resume) the research|(?:תמשיך|המשך) את המחקר)[.!? ]*$/iu.test(normalize(text))
export type ResearchAcquisition=Extract<ResearchPlan,{kind:'search'|'read'}>

export function authoredResearch(messages:Message[]):ResearchAcquisition|undefined{
  const plan=planResearch(messages)
  if(plan?.kind==='search'||plan?.kind==='read')return plan
}

function sameAcquisition(saved:ResearchAcquisition|undefined,authored:ResearchAcquisition){
  if(saved?.kind==='search'&&authored.kind==='search')return saved.query===authored.query&&saved.retry===authored.retry
  if(saved?.kind==='read'&&authored.kind==='read')return saved.investigate===authored.investigate&&
    Array.isArray(saved.urls)&&saved.urls.length===authored.urls.length&&saved.urls.every((url,i)=>url===authored.urls[i])
  return false
}

const researchSteps=new Set(['research','writing','math','recall'])
export function researchFileScope(steps:string[]){
  return steps.includes('research')&&steps.includes('writing')&&steps.every(step=>researchSteps.has(step))
}

// A continuation inherits its position in the plan. Until a new
// milestone reruns the whole suite, bind its displayed
// count to the exact saved input, even if the user now views another version.
export function resumedChecks(c:Conversation|undefined,m:Message){
  const b=m.buildProgress
  if(!c||m.role!=='assistant'||m.state==='done'||m.version||!Array.isArray(b?.passed)||
    !b.passed.length||!Array.isArray(b.roadmap?.milestones))return
  const q=c.messages[c.messages.lastIndexOf(m)-1]
  if(q?.role!=='user'||!q.inputVersion||!isContinuation(q.content))return
  const saved=c.versions.filter(v=>v.id===q.inputVersion)
  const v=saved[0]
  if(saved.length!==1||v.owner!==c.id)return 0
  if(!v.report||!v.pendingMilestones||b.passed.length+v.pendingMilestones>b.roadmap.milestones.length)return
  return verifiedPrefix(v,b.passed).length
}

export function taskStatus(m:Message,locale:Locale,verified?:number){
  const he=locale==='he'
  const live=m.state==='streaming'
  const phase=live?(he?'העבודה נמשכת.':'Work is in progress.'):
    m.state==='stopped'?(he?'העבודה נעצרה.':'Work is paused.'):
    m.state==='error'?(he?'העבודה נקטעה.':'Work was interrupted.'):
    m.objective?.phase==='partial'&&(m.objective.delivery||!m.version&&!m.writing)?
      (he?'המשימה טרם הושלמה.':'The task is incomplete.'):
      (he?'נשמרה גרסה חלקית.':'A partial version was saved.')
  if(m.objective?.delivery){
    const complete=m.objective.completed.length,total=m.objective.steps.length
    return phase+' '+(he?'אומתו '+complete+' מתוך '+total+' פעולות.':complete+' of '+total+' actions verified.')
  }
  const build=m.buildProgress
  const steps=build?.roadmap?.milestones
  if(build&&Array.isArray(steps)&&steps.length&&Array.isArray(build.passed)&&build.passed.length<=steps.length){
    const count=verified??build.passed.length
    const progress=he?'אומתו '+count+' מתוך '+steps.length+' שלבים.':count+' of '+steps.length+' steps verified.'
    return phase+' '+progress
  }
  const planned=m.filePlan?.files
  if(Array.isArray(planned)&&planned.length){
    const n=planned.filter(f=>f?.path&&Object.hasOwn(m.draftFiles??{},f.path)).length
    return phase+' '+(he?'בטיוטה יש '+n+' מתוך '+planned.length+' קבצים מתוכננים.':
      'The draft contains '+n+' of '+planned.length+' planned files.')
  }
  const objective=m.objective
  if(objective?.steps?.length){
    const complete=objective.completed.length,total=objective.steps.length
    return phase+' '+(he?'אומתו '+complete+' מתוך '+total+' פעולות.':complete+' of '+total+' actions verified.')
  }
  return phase
}

// Only a whole-turn language preference is transparent to the task. A
// translation or a change to the artifact is separate work.
const preference=/^(?:(?:please )?(?:from now on[, ]+|always )(?:answer|respond|reply|speak) (?:to me )?(?:only )?in (?:english|hebrew)|(?:please )?(?:answer|respond|reply|speak) (?:to me )?(?:only )?in (?:english|hebrew) from now on|(?:מעכשיו|מעתה|תמיד)[ ,]+(?:תענה|תעני|ענה|תדבר|השב) (?:לי )?(?:רק )?ב(?:עברית|אנגלית))[.! ]*$/iu
function switchLanguage(text:string){
  return text.length<=120&&preference.test(normalize(text))
}
function receiptText(source:Message,q:Message,locale:Locale,verified?:number){
  return switchLanguage(q.content)?(locale==='he'?'אענה בעברית בהמשך השיחה.':'I’ll reply in English from now on.'):taskStatus(source,locale,verified)
}

function statusOnly(q:Message){
  return q?.role==='user'&&!q.attachments?.length&&!q.datasets?.length&&!q.undo&&q.mode!=='build'&&(isStatusQuestion(q.content)||switchLanguage(q.content))
}

function savedStatus(verified:boolean,locale:Locale){
  return locale==='he'?
    (verified?'הגרסה שמורה. בדיקות ההפעלה שנרשמו עברו בהצלחה.':'הגרסה שמורה. אין אישור שכל בדיקות ההפעלה עברו.'):
    (verified?'The version is saved. The recorded workflow checks passed.':'The version is saved. I cannot confirm that all workflow checks passed.')
}

// A recheck may change the current outcome. This recognizes only the
// format of a previous receipt. Its past result is never used as evidence.
function savedReceipt(q:Message,m:Message){
  return isStatusQuestion(q.content)&&
    [true,false].some(ok=>m.content===savedStatus(ok,'en')||m.content===savedStatus(ok,'he'))
}

const samePin=(a:ProjectPin|undefined,b:ProjectPin|undefined)=>a===undefined?b===undefined:
  !!b&&a.id===b.id&&a.hash===b.hash

// A local compound objective can advance the selected version mid-turn
// when a project snapshot is durably saved. That exact transition owns
// the document stage, including any later interruption before publication.
function projectCheckpoint(c:Conversation,i:number){
  const m=c.messages[i],q=c.messages[i-1],o=m?.objective,d=o?.delivery
  if(!o||!d||!m?.id||m.role!=='assistant'||m.model!==c.model||m.writing||m.undo||m.taskStatusOf||
    !q?.id||q.role!=='user'||q.undo||q.attachments?.length||q.datasets?.length||q.inputWriting||
    q.mode==='chat'||q.mode==='build'||c.origin||c.datasets?.length||c.writingId||
    o.owner!==c.id||o.request!==q.id||o.version!==q.inputVersion||o.draft||
    !['stopped','error','done'].includes(m.state??'')||
    (m.state==='done'?o.phase!=='partial':!['partial','executing'].includes(o.phase)))return
  const source=o.resumeOf?c.messages.findIndex(row=>row.id===o.resumeOf):i-1
  if(source<editBoundary(c)||source>i-1||o.resumeOf&&!isContinuation(q.content))return
  const original=c.messages[source],plan=original&&authoredProjectDelivery(original)
  if(!plan||!sameDeliveryPlan(d.plan,plan)||o.format!==plan.format||o.mathRequest!==plan.math)return
  const input=original.inputVersion?pinnedProject(c,d.input):undefined
  if(original.inputVersion?input?.id!==original.inputVersion:d.input!==undefined)return
  const expected=deliverySteps(plan)
  if(!Array.isArray(o.steps)||o.steps.length!==expected.length||o.steps.some((id,j)=>id!==expected[j])||
    ![o.completed,o.failed].every(ids=>Array.isArray(ids)&&new Set(ids).size===ids.length&&ids.every(id=>o.steps.includes(id)))||
    o.completed.includes('writing')||o.completed.some((id,j)=>id!==expected[j]||o.failed.includes(id)))return
  const acquisition=plan.research?deliveryResearch(c.messages.slice(0,source+1),plan):undefined
  const web=savedSources(m)
  const researched=o.completed.includes('research')
  if(acquisition?!sameAcquisition(d.researchRequest,acquisition):d.researchRequest!==undefined)return
  if((!!m.web?.length&&!web.length)||researched!==!!web.length||
    (researched?(!acquisition||typeof d.sourceHash!=='string'||!/^[a-f0-9]{64}$/u.test(d.sourceHash)):d.sourceHash!==undefined))return
  if(o.completed.includes('math')&&(!plan.math||typeof o.calculation!=='string'||!o.calculation.trim()||o.calculation.length>16000))return
  if(!o.completed.includes('math')&&o.calculation!==undefined)return
  const artifact=d.project?pinnedProject(c,d.project):undefined
  if(d.project!==undefined){
    if(!artifact||artifact.model!==c.model||m.version!==artifact.id||c.selected!==artifact.id||
      (artifact.id===q.inputVersion?!o.resumeOf:artifact.parent!==q.inputVersion)||
      plan.math&&!o.completed.includes('math')||plan.research&&!researched)return
  }else if(m.version||q.inputVersion!==c.selected||q.inputVersion!==original.inputVersion)return
  const projectDone=o.completed.includes('project')
  if(projectDone&&(!verifiedProjectDelivery(artifact)||plan.math&&!o.completed.includes('math')))return
  if(d.document!==undefined&&(!projectDone||!validDeliveryDocument(d.document,c.id,plan.format)||!hasDeliveryAppendix(d.document,web)))return
  return {i,source,q,m,task:o,original,plan,input:d.input,project:d.project,artifact,projectDone,web,
    researchRequest:acquisition,sourceHash:d.sourceHash}
}

export function resumedProjectFile(c:Conversation,i:number){
  const saved=projectCheckpoint(c,i)
  if(!saved)return
  let current=saved
  while(current.i>saved.source+1){
    const previousIndex=checkpointIndex({...c,selected:current.q.inputVersion},current.i-1)
    if(previousIndex<saved.source+1||previousIndex>=current.i-1)return
    const prior=projectCheckpoint({...c,selected:current.q.inputVersion},previousIndex)
    if(!prior||prior.source!==saved.source||!sameDeliveryPlan(prior.plan,saved.plan)||!samePin(prior.input,saved.input)||
      prior.task.completed.includes('math')&&prior.task.calculation!==current.task.calculation||
      prior.web.length&&(prior.sourceHash!==current.sourceHash||JSON.stringify(prior.web)!==JSON.stringify(current.web))||
      prior.projectDone&&(!current.projectDone||!samePin(prior.project,current.project)))return
    current=prior
  }
  if(current.task.resumeOf)return
  return saved
}

// A compound task can report its checked evidence while the requested
// file is still pending, within the same input scope.
function pendingCompound(c:Conversation,i:number){
  const m=c.messages[i],q=c.messages[i-1],o=m?.objective
  if(i-1<editBoundary(c)||c.origin||!m?.id||m.role!=='assistant'||m.model!==c.model||
    m.version||m.writing||m.filePlan||m.buildProgress||m.plannedFrom||m.draftFiles||m.undo||m.taskStatusOf||!q?.id||q.role!=='user'||q.undo||
    q.attachments?.length||q.datasets?.length||q.mode==='build'||q.mode==='chat'||q.inputVersion!==c.selected||q.inputWriting!==c.writingId||
    !o||o.request!==q.id||o.owner!==c.id||o.version!==c.selected||o.draft!==c.writingId||
    !['docx','pdf','xlsx','pptx'].includes(o.format)||
    !['stopped','error','done'].includes(m.state??'')||
    (m.state==='done'?o.phase!=='partial':!['executing','partial'].includes(o.phase)))return
  if(c.selected){
    const saved=c.versions.filter(v=>v.id===c.selected)
    if(saved.length!==1||saved[0].owner!==c.id)return
  }
  if(c.writingId){
    const saved=c.messages.slice(0,i-1).filter(row=>row.writing?.id===c.writingId)
    if(saved.length!==1||saved[0].writing?.owner!==c.id)return
  }
  const lists=[o.steps,o.completed,o.failed]
  if(!lists.every(ids=>Array.isArray(ids)&&ids.length<=13&&ids.every(id=>typeof id==='string')&&new Set(ids).size===ids.length)||
    !o.steps.includes('writing')||o.completed.includes('writing')||!o.completed.every(id=>o.steps.includes(id))||
    !o.failed.every(id=>o.steps.includes(id)))return
  return {m,q,o}
}

// Only a local, standalone math-and-file objective has an unambiguous
// writing input on resume. Other kinds keep their existing checkpoint paths.
export function localMathFileScope(c:Conversation,q:Message,steps:string[],format:string,expression:string|undefined){
  const clean=(text:string)=>text.normalize('NFKC').replace(/[‘’]/g,"'").replace(/\s+/gu,' ').trim()
  return !c.origin&&!c.selected&&!c.writingId&&q.role==='user'&&!q.undo&&!q.attachments?.length&&!q.datasets?.length&&
    !q.inputVersion&&!q.inputWriting&&q.mode!=='build'&&q.mode!=='chat'&&steps.length===2&&
    steps.includes('math')&&steps.includes('writing')&&['docx','pdf','xlsx','pptx'].includes(format)&&
    typeof expression==='string'&&!!expression&&expression.length<=600&&
    clean(expression)===expression&&clean(q.content).includes(expression)
}

function localMathCheckpoint(c:Conversation,i:number){
  const bound=pendingCompound(c,i)
  if(!bound)return
  const {q,o}=bound
  const source=o.resumeOf?c.messages.findIndex(row=>row.id===o.resumeOf):i-1
  if(source<editBoundary(c)||source>i-1)return
  const first=pendingCompound(c,source+1)
  if(!first||first.o.resumeOf||first.o.format!==o.format||first.o.mathRequest!==o.mathRequest||
    !localMathFileScope(c,first.q,first.o.steps,first.o.format,first.o.mathRequest)||
    !localMathFileScope(c,first.q,o.steps,o.format,o.mathRequest)||
    o.resumeOf&&!isContinuation(q.content))return
  const expression=o.mathRequest!
  const calculation=o.completed.includes('math')&&!o.failed.includes('math')&&typeof o.calculation==='string'&&o.calculation.trim()?
    o.calculation:undefined
  if(o.completed.includes('math')&&!calculation)return
  return {task:o,original:first.q,mathRequest:expression,calculation,source,i}
}

// A fresh acquisition may only be reconstructed from the original authored
// public request. A stored query is an integrity check, never permission.
// The executor seeks a current, explicit review before going back online.
function researchCheckpoint(c:Conversation,i:number){
  const bound=pendingCompound(c,i)
  if(!bound)return
  const {m,q,o}=bound
  if(!o.researchRequest||!researchFileScope(o.steps))return
  const source=o.resumeOf?c.messages.findIndex(row=>row.id===o.resumeOf):i-1
  if(source<editBoundary(c)||source>i-1)return
  const first=pendingCompound(c,source+1)
  if(!first||first.o.resumeOf||first.o.format!==o.format||first.o.mathRequest!==o.mathRequest||
    !researchFileScope(first.o.steps)||o.resumeOf&&!isResearchContinuation(q.content))return
  const stable=(steps:string[])=>steps.filter(step=>step!=='recall').join(',')
  if(stable(first.o.steps)!==stable(o.steps))return
  const research=authoredResearch(c.messages.slice(0,source+1))
  if(!research||!sameAcquisition(first.o.researchRequest,research)||!sameAcquisition(o.researchRequest,research))return
  const web=savedSources(m)
  if((m.web?.length&&!web.length)||o.completed.includes('research')!==!!web.length||
    (!!web.length&&o.failed.includes('research')))return
  const mathRequest=o.mathRequest
  const clean=(text:string)=>text.normalize('NFKC').replace(/[‘’]/g,"'").replace(/\s+/gu,' ').trim()
  if(o.steps.includes('math')&&!(typeof mathRequest==='string'&&mathRequest.length>0&&mathRequest.length<=600&&
      clean(mathRequest)===mathRequest&&clean(first.q.content).includes(mathRequest)))return
  const calculation=o.completed.includes('math')&&!o.failed.includes('math')&&typeof o.calculation==='string'&&o.calculation.trim()?
    o.calculation:undefined
  if(o.completed.includes('math')&&!calculation)return
  if(m.photo)return
  return {task:o,original:first.q,web,researchRequest:research,mathRequest,calculation,source,i}
}

function compoundCheckpoint(c:Conversation,i:number){
  if(c.messages[i]?.objective?.delivery)return !!projectCheckpoint(c,i)
  const bound=pendingCompound(c,i)
  if(!bound)return false
  if(bound.o.researchRequest)return !!researchCheckpoint(c,i)
  if(bound.o.steps.includes('research'))return bound.o.completed.includes('research')&&!!savedSources(bound.m).length
  return !!localMathCheckpoint(c,i)
}

// Every retry must be adjacent to the same paused calculation, allowing
// only checked status receipts between attempts. A different brief or a
// conflicting saved result terminates the continuation chain.
export function resumedMathFile(c:Conversation,i:number){
  const saved=localMathCheckpoint(c,i)
  if(!saved)return
  let current=saved
  while(current.i>saved.source+1){
    const before=checkpointIndex(c,current.i-1)
    if(before<saved.source+1||before>=current.i-1)return
    const previous=localMathCheckpoint(c,before)
    if(!previous||previous.source!==saved.source||previous.mathRequest!==saved.mathRequest||
      previous.calculation&&previous.calculation!==current.calculation)return
    current=previous
  }
  return saved
}

export function resumedResearchFile(c:Conversation,i:number){
  const saved=researchCheckpoint(c,i)
  if(!saved)return
  let current=saved
  while(current.i>saved.source+1){
    const before=checkpointIndex(c,current.i-1)
    if(before<saved.source+1||before>=current.i-1)return
    const previous=researchCheckpoint(c,before)
    if(!previous||previous.source!==saved.source||
      previous.calculation&&previous.calculation!==current.calculation||
      previous.web.length&&JSON.stringify(previous.web)!==JSON.stringify(current.web))return
    current=previous
  }
  return saved
}

export function compoundResumeTarget(c:Conversation){
  const i=checkpointIndex(c)
  if(i<0)return
  const project=resumedProjectFile(c,i)
  if(project&&(!project.plan.research||project.web.length||project.researchRequest))
    return {i,needsResearch:!!project.plan.research&&!project.web.length}
  const research=resumedResearchFile(c,i)
  if(research)return {i,needsResearch:!research.web.length}
  if(resumedMathFile(c,i))return {i,needsResearch:false}
}

// Skip only adjacent, deterministic read-only receipts bound to this
// particular checkpoint. Never chase an arbitrary ID over other work.
export function checkpointIndex(c:Conversation,end=c.messages.length){
  let i=end-1
  const messages=c.messages
  while(i>1&&messages[i]?.taskStatusOf){
    const m=messages[i],q=messages[i-1]
    if(m.role!=='assistant'||m.state!=='done'||m.model!==c.model||m.version||m.writing||m.undo||
        m.filePlan||m.buildProgress||m.plannedFrom||m.draftFiles||m.illustration||m.calls?.length||m.execution?.length||
        m.objective||m.data||m.photo||m.imageEdit||m.web?.length||m.sources?.length||m.soulOutcomes?.length||
        m.inputTokens!==0||m.outputTokens!==0||
        !statusOnly(q)||q.inputVersion!==c.selected||q.inputWriting!==c.writingId)return -1
    i-=2
  }
  if(i===end-1)return i
  const prior=messages[i]
  if(!prior?.id||prior.role!=='assistant'||prior.model!==c.model||
    (!prior.filePlan&&!prior.plannedFrom&&!compoundCheckpoint(c,i)))return -1
  const saved=prior.state==='done'&&prior.version&&prior.version===c.selected&&
    c.versions?.find(v=>v.id===prior.version&&v.owner===c.id)
  for(let j=i+2;j<end;j+=2){
    const row=messages[j],q=messages[j-1]
    if(row.taskStatusOf!==prior.id)return -1
    if(prior.objective?.delivery){
      if(row.content!==receiptText(prior,q,'en')&&row.content!==receiptText(prior,q,'he'))return -1
    }else if(saved&&!saved.pendingMilestones){
      if(!savedReceipt(q,row)&&!(switchLanguage(q.content)&&
        (row.content===receiptText(prior,q,'en')||row.content===receiptText(prior,q,'he'))))return -1
    }else if(row.content!==receiptText(prior,q,'en')&&row.content!==receiptText(prior,q,'he')){
      // A later recheck may increase or decrease the verified prefix. Match
      // only exact, zero-cost text for an earlier possible prefix.
      const passed=prior.buildProgress?.passed
      if((!saved&&resumedChecks(c,prior)===undefined)||!isStatusQuestion(q.content)||
          !Array.isArray(passed)||passed.length>12||!passed.some((_,n)=>
            row.content===taskStatus(prior,'en',n)||row.content===taskStatus(prior,'he',n)))return -1
    }
  }
  return i
}

export function statusReply(c:Conversation,locale:Locale){
  const last=c.messages.at(-1)
  if(!last||!statusOnly(last)||c.origin||last.inputVersion!==c.selected||last.inputWriting!==c.writingId)return
  const i=checkpointIndex(c,c.messages.length-1)
  const m=c.messages[i]
  if(compoundCheckpoint(c,i)){
    if(m.objective?.delivery)return resumedProjectFile(c,i)?
      {taskStatusOf:m.id,content:receiptText(m,last,locale),inputTokens:0,outputTokens:0}:undefined
    if(m.objective?.researchRequest&&!resumedResearchFile(c,i))return
    if(!m.objective?.steps.includes('research')&&!resumedMathFile(c,i))return
    return {taskStatusOf:m.id,content:receiptText(m,last,locale),inputTokens:0,outputTokens:0}
  }
  if(c.writingId||!m?.id||m.role!=='assistant'||m.model!==c.model||(!m.filePlan&&!m.plannedFrom))return
  const version=c.versions?.find(v=>v.id===c.selected)
  let checked:number|undefined
  if(m.state==='done'){
    if(!version||m.version!==version.id||version.owner!==c.id)return
    if(!version.pendingMilestones){
      if(switchLanguage(last.content)){
        if(version.report?.ok!==false||m.buildProgress||!m.filePlan?.execution)return
        return {taskStatusOf:m.id,content:receiptText(m,last,locale),inputTokens:0,outputTokens:0}
      }
      const verified=!!(version.report?.ok&&workflowFor(version)?.ok)
      return {taskStatusOf:m.id,content:savedStatus(verified,locale),inputTokens:0,outputTokens:0}
    }
    if(!Array.isArray(m.buildProgress?.passed)||!Array.isArray(m.buildProgress.roadmap?.milestones)||
      m.buildProgress.passed.length+version.pendingMilestones!==m.buildProgress.roadmap.milestones.length)return
    // Old, unpinned journals may store a count without a report. Once a
    // recheck exists, only its matched evidence can confirm previous work.
    if(version.report||m.buildProgress.requirementPin)checked=verifiedPrefix(version,m.buildProgress.passed).length
  }else if((m.state!=='stopped'&&m.state!=='error')||(!m.draftFiles&&!m.plannedFrom)||
    c.selected&&(!version||version.owner!==c.id||c.messages[i-1]?.inputVersion!==c.selected))return
  return {taskStatusOf:m.id,content:receiptText(m,last,locale,checked??resumedChecks(c,m)),inputTokens:0,outputTokens:0}
}

export function canReportStatus(c:Conversation|undefined,text:string,files:Attachment[]){
  if(!c||files.length||!(isStatusQuestion(text)||switchLanguage(text)))return false
  const q:Message={role:'user',id:'',content:text,inputVersion:c.selected,inputWriting:c.writingId}
  return !!statusReply({...c,messages:[...c.messages,q]},'en')
}
