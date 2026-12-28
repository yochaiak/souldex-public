import {prepareCollection} from './dataCollection'
import {dataJob,dataError,dataPhase} from './dataBridge'
import {datasetCitationIntent} from './dataCitationFollowup'
import {prepareQuoteExport} from './dataQuoteExport'
import {detachedLawEvaluation} from './dataLaw'
import {stagedReportRejected,stagedReportFailure} from './dataReport'
import type {DatasetRef} from './dataTypes'
import {changePin,maxPreferences,pinned,preferenceAction,preferenceCount} from './preferences'
import {imageEditIntent} from './imageEdit'
import {previousProject} from './continuity'
import {mathIntent} from './math'
import {identityIntent} from './identityLearning'
import {canReportStatus,checkpointIndex,isContinuation,resumedProjectFile} from './taskContinuity'
import {packageCommand} from './packageScripts'
import {sourceLookupRequest} from './projectSearchIndex'
import {resumable} from './projectWork'
import {useEffect, useRef, useState} from 'react'
import {requestKind} from './runtime'
import {modelIssue,modelIssueText,type ModelInventory,type ModelNotice} from './modelNotice'
import {libraryIntentForScope,privateLibraryTurn,libraryChanged,libraryStorageKey,notifyLibraryChanged} from './libraryAnswer'
import {photoQuery,explicitImageGeneration} from './visualIntent'
import {documentFieldIntent,execute} from './agent'
import {stopLivePreview} from './livePreview'
import {canUndo} from './undo'
import {editBoundary,forgetEdits,scopeEdits} from './editMemory'
import {alternateCopy,canExport,revealWriting,simpleExport} from './writingRun'
import {readOfficeSource,usesSourceOfficePreview} from './officeSourcePreview'
import {history,remove as erase,save,settledSaves} from './store'
import {current} from './experience'
import {snapshot,recheck,messagesFor} from './projectRun'
import {patchPair,pendingPatch,readPatchExport,readPatchReview} from './projectPatch'
import {addRecheckUsage,checkWorkflow} from './workflowCheck'
import {prepareTransfer,sharedRepairExperience} from './soulTransfer'
import type {Experience} from './strategy'
import {digest,models as installed,uid,studio,verifyFiles} from './tools'
import type {Attachment,CallUsage,Controller,Conversation,Locale,Message,Mode,Policy,Scope,Version,CheckResult,NativeDataProgress} from './kinds'

function empty(model:string,policy:Policy='auto'):Conversation{
  return {id:uid(),updated:Date.now(),title:'',model,policy,messages:[],versions:[]}
}
const titleFor=(s:string)=>Array.from(s.trim().replace(/\s+/g,' ')).slice(0,64).join('')
function fork(c:Conversation,index:number,request?:Message){
  const messages=c.messages.slice(0,index).filter((m,i)=>!m.datasets?.length&&!m.data&&!m.datasetQuote&&!m.pendingQuoteReport&&!m.quoteReport&&
    !(m.role==='user'&&c.messages[i+1]?.datasetQuote)&&!c.messages[i-1]?.datasets?.length&&
    !privateLibraryTurn(m)&&!(m.role==='assistant'&&privateLibraryTurn(c.messages[i-1]))).map(({repairs,repairDecisions,soulOutcomes,pin,...m})=>m)
  const visible=new Set(messages.flatMap(m=>m.version?[m.version]:[]))
  const previous=messages.at(-1)
  const priorRequest=previous?.role==='assistant'?messages.at(-2):undefined
  const parent=request?request.inputVersion:previous?.version??previous?.inputVersion??priorRequest?.inputVersion
  const writingId=request?request.inputWriting:previous?.writing?.id??previous?.inputWriting??
    (previous?.version||previous?.undo?undefined:[...messages].reverse().find(m=>m.writing)?.writing?.id)
  const versions=c.versions.filter(v=>visible.has(v.id)).map(({patchExport,pendingPatch,...v})=>({...v,owner:v.owner??c.id}))
  const selected=versions.find(v=>v.id===parent)??versions.at(-1)
  const boundary=Math.min(editBoundary(c),messages.length)
  return scopeEdits({...empty(c.model!,c.policy==='off'?'off':'auto'),title:c.title,origin:c.id,writingId,messages,versions,
    cutoff:c.cutoff,editBoundary:boundary,project:selected?.project,selected:selected?.id})
}

// A conversation keeps its model. A new one gets the model that was chosen on
// the models page, or else the one that was used last. A suggestion for this
// Mac and language only counts for someone who has neither, so an update or a
// download never changes the model by itself.
function availableModel(names:string[],suggested:string,chats:Conversation[],current?:string){
  return [current,localStorage.getItem('local_model'),...chats.map(c=>c.model),suggested].find(name=>name&&names.includes(name))??''
}

export function useAssistant(locale:Locale):Controller {
  const [localOnly,lock]=useState(false)
  const [chats,setChats]=useState<Conversation[]>([])
  const [id,setId]=useState<string>()
  const [restored,setRestored]=useState<string>()
  // The empty screen already has the id of the conversation it will start.
  const [next,setNext]=useState(uid)
  const [launch]=useState(next)
  const [models,setModels]=useState<string[]>([])
  const [modelInventory,setInventory]=useState<ModelInventory>('checking')
  const suggested=useRef('')
  const [model,pick]=useState(()=>localStorage.getItem('local_model')||'')
  const [busy,setBusy]=useState(false)
  const [runningId,setRunningId]=useState<string>()
  const viewing=useRef<string|undefined>(undefined)
  const [{phase,dataProgress},setActivity]=useState<{phase:string,dataProgress?:NativeDataProgress}>({phase:''})
  function setPhase(phase:string,dataProgress?:NativeDataProgress){
    setActivity({phase,dataProgress})
  }
  const [notice,setNotice]=useState<{error:string,modelNotice?:ModelNotice}>({error:''})
  const {error,modelNotice}=notice
  const setError=(error:string)=>setNotice({error})
  function fail(reason:unknown,owner?:string,turn?:string){
    const kind=modelIssue(reason)
    setNotice({error:kind?modelIssueText(kind,locale):failure(reason),modelNotice:kind?{kind,owner,turn}:undefined})
  }
  const [preview,setPreview]=useState(false)
  const job=useRef<AbortController|null>(null)
  const ready=useRef(false)
  const active=chats.find(c=>c.id===id)
  useEffect(()=>busy?undefined:prepareTransfer(chats),[busy,chats])
  const t=(a:string,b:string)=>locale==='he'?b:a
  const failure=(reason:unknown)=>{
    const message=reason instanceof Error?reason.message:String(reason)
    if(message.startsWith('data_'))return dataError(message,locale)
    if(message==='permission_denied')return t('You declined the action. I kept the work so far.','הפעולה לא אושרה. העבודה עד כאן נשמרה.')
    if(message.startsWith('permission_'))return t('The approval is no longer valid. The draft is saved.','האישור כבר לא תקף. הטיוטה נשמרה.')
    if(message.startsWith('runtime_'))return t('Local execution was interrupted. The draft is saved.','ההרצה המקומית נקטעה. הטיוטה נשמרה.')
    if(message==='undo_unavailable')return t('I couldn’t restore a previous version in this conversation. Nothing changed.','לא ניתן לשחזר גרסה קודמת בשיחה הזו. לא נעשה שינוי.')
    if(message==='writing_table_numbers')return t('I did not write the file: its numbers did not fit the attached table. Ask for the sums here in the chat first, then for a file with them.',
      'לא כתבתי את הקובץ: המספרים בו לא התאימו לטבלה המצורפת. אפשר לבקש קודם את הסכומים כאן בשיחה, ואז קובץ שמכיל אותם.')
    if(message==='writing_table')return t('Use one rectangular table of up to 100 rows and 12 columns, with no multiline cells.','אפשר להשתמש בטבלה מלבנית של עד 100 שורות ו־12 עמודות, ללא מעברי שורה בתוך תא.')
    if(message==='writing_too_long')return t('This draft is too long to revise in one pass. The original is safe.','הטיוטה ארוכה מדי לעדכון אחד. המקור נשמר.')
    if(message==='writing_model_limit')return t('The local model could not finish this text and repeated itself. Nothing was changed. Ask for a shorter text, or for one part at a time.','המודל המקומי לא הצליח לסיים את הטקסט וחזר על עצמו. לא נעשה שינוי. אפשר לבקש טקסט קצר יותר, או חלק אחד בכל פעם.')
    if(message==='writing_same')return t('The local model returned the same text, so nothing was changed. Say more exactly what should be different.','המודל המקומי החזיר את אותו טקסט, ולכן לא נעשה שינוי. כדאי לכתוב בצורה מדויקת יותר מה צריך להשתנות.')
    if(message==='writing_refused')return t('The local model refused to write this, so nothing was saved or changed. Try saying it differently.','המודל המקומי סירב לכתוב את זה, ולכן לא נשמר ולא שונה דבר. אפשר לנסות לנסח את הבקשה אחרת.')
    if(message==='writing_part')return t('The local model returned only a part of the document, so nothing was changed. You can say the new words yourself, for example: Replace “next week” with “on Monday”.','המודל המקומי החזיר רק חלק מהמסמך, ולכן לא נעשה שינוי. אפשר לכתוב את המילים החדשות, למשל: תחליף את "בשבוע הבא" ב"ביום שני".')
    if(message==='writing_other')return t('The local model wrote about your request and did not change the document, so nothing was changed. Say where it belongs, for example “Add a sentence about the rent at the end.”','המודל המקומי כתב על הבקשה ולא שינה את המסמך, ולכן לא נעשה שינוי. כדאי לכתוב איפה זה שייך, למשל "הוסף בסוף משפט על שכר הדירה".')
    if(message==='writing_office_original')return t('Reattach the original Excel workbook to apply all requested cells together.','יש לצרף מחדש את חוברת ה־Excel המקורית כדי לעדכן את כל התאים יחד.')
    if(message==='writing_office_batch')return t('This workbook does not support the exact multi-cell edit while preserving its layout and formulas.','חוברת זו אינה תומכת בעדכון המדויק של כמה תאים תוך שמירה על העיצוב והנוסחאות.')
    if(message==='writing_office_text_original')return t('Reattach the original Word or PowerPoint file to apply all text changes together.','יש לצרף מחדש את קובץ ה־Word או ה־PowerPoint המקורי כדי להחיל את כל שינויי הטקסט יחד.')
    if(message==='writing_office_text_batch')return t('The layout-preserving text changes could not be applied to this file.','לא ניתן להחיל את שינויי הטקסט תוך שמירה על העיצוב בקובץ זה.')
    if(message==='writing_office_saved')return t('The selected Office file could not be verified. Open or reattach the exact version you want to edit.','לא ניתן לאמת את קובץ ה־Office הנבחר. יש לפתוח או לצרף מחדש את הגרסה המדויקת לעריכה.')
    if(message==='writing_office_saved_unsupported')return t('The selected file could not be edited while preserving its layout. The saved version is available.','לא ניתן לערוך את הקובץ הנבחר תוך שמירה על העיצוב. הגרסה השמורה זמינה.')
    if(message.startsWith('writing_')||message.startsWith('studio_document'))return t('I couldn’t finish the document. Your previous drafts are safe.','לא הצלחתי לסיים את המסמך. הטיוטות הקודמות נשמרו.')
    if(message.startsWith('verification_failed'))return t('I couldn’t verify the change. Your previous version is safe.','לא הצלחתי לאמת את השינוי. הגרסה הקודמת נשמרה.')
    if(message==='studio_conflict')return t('A newer conversation exists in another window. Reopen the app before editing.','השיחה השתנתה בחלון אחר. פתחו מחדש לפני עריכה.')
    if(message==='project_stale')return t('The saved folder has changed. Open a fresh private copy before editing.','התיקייה השתנתה. יש לפתוח עותק פרטי חדש לפני עריכה.')
    if(message==='delivery_source_stale')return t('The saved public evidence could not be verified. Your project versions are safe.','לא ניתן לאמת את המקורות הציבוריים השמורים. גרסאות הפרויקט נשמרו.')
    if(message.startsWith('project_')||message==='studio_files')return t('Check the project paths, file types and size limits.','בדקו את הנתיבים, סוגי הקבצים ומגבלות הגודל.')
    if(message==='studio_check')return t('Project verification is unavailable.','בדיקות הפרויקט אינן זמינות.')
    if(message.startsWith('studio_'))return t('Unable to save locally. Check available storage.','השמירה המקומית נכשלה. בדקו את המקום הפנוי.')
    if(message==='broken_model_output')return t('The local model wrote a broken character, also on a second try, and the whole answer was lost. Nothing was changed. Send the request again, or choose another model.','המודל המקומי כתב תו פגום, גם בניסיון השני, וכל התשובה אבדה. שום דבר לא השתנה. אפשר לשלוח את הבקשה שוב או לבחור מודל אחר.')
    if(message.includes('context_limit'))return t('The project exceeded the local context. The previous version is safe.','הפרויקט חרג ממגבלת ההקשר המקומי. הגרסה הקודמת נשמרה.')
    if(message.includes('illustration_'))return t('I couldn’t finish this illustration.','לא הצלחתי להשלים את האיור.')
    if(message.includes('preview'))return t('The local browser check failed. No changes were published.','בדיקת הדפדפן נכשלה. הגרסה הקודמת נשמרה.')
    return t('The response was interrupted. Your conversation is saved.','התשובה נקטעה. השיחה נשמרה.')
  }
  useEffect(()=>{
    let live=true
    let known=false
    const discovery=installed(locked=>{if(live)lock(locked)},(checked,first)=>{known=checked;suggested.current=first},locale).catch(()=>[] as string[])
    void Promise.all([history(),discovery]).then(([list,available])=>{
      if(!live)return
      setChats(list.map(scopeEdits))
      setModels(available)
      setInventory(known?'checked':'unverified')
      const previous=list.find(c=>c.id===localStorage.getItem('conversation'))
      if(previous){viewing.current=previous.id;setId(previous.id);setRestored(previous.id)}
      pick(availableModel(available,suggested.current,list,previous?.model))
      ready.current=true
      if((window as Window&{__souldexProbe?:boolean}).__souldexProbe)void studio({op:'release_ready'}).catch(()=>{})
    }).catch(e=>{if(live)fail(e)})
    return ()=>{live=false;job.current?.abort()}
  },[])
  const publish=(c:Conversation)=>setChats(list=>[c,...list.filter(x=>x.id!==c.id)].sort((a,b)=>b.updated-a.updated))
  function commit(c:Conversation){
    publish(c)
    void save(c).catch(e=>fail(e))
  }
  function show(c?:Conversation) {
    if(!c&&viewing.current)setNext(uid())
    viewing.current=c?.id
    setId(c?.id); setPreview(false); setError('')
    pick(availableModel(models,suggested.current,chats,c?.model))
    if(c)localStorage.setItem('conversation',c.id)
    else localStorage.removeItem('conversation')
  }
  function submit(source:Conversation,content:string,attachments:Attachment[],mode:Mode='auto',turnOffline=false){
    if(!ready.current||job.current||!content.trim()||content.length>24000)return false
    const libraryRequest=!attachments.length&&mode!=='build'&&!!libraryIntentForScope(content,!!source.datasets?.length,source.messages)
    // Preserve the actual grants used for this turn. Refreshing the
    // composer must never retroactively change a SOUL observation.
    const datasets=!libraryRequest&&source.datasets?.length?source.datasets.map(r=>({...r})):undefined
    if(datasets&&attachments.length)return false
    const undo=!libraryRequest&&!datasets&&mode==='auto'&&canUndo(source,content,attachments)
    const status=!libraryRequest&&!datasets&&mode==='auto'&&canReportStatus(source,content,attachments)
    const question:Message={role:'user',content:content.trim(),attachments,datasets,id:uid(),mode,libraryRequest:libraryRequest||undefined,localOnly:libraryRequest||!!datasets||turnOffline||localOnly||undefined,undo:undo||undefined,
      inputVersion:source.selected,inputWriting:source.writingId}
    const quoteExport=prepareQuoteExport([...source.messages,question])
    const citation=datasetCitationIntent([...source.messages,question])
    if(citation){
      question.localOnly=true
      question.datasetCitationRequest={version:1,prior:citation.prior.id,numbers:citation.numbers}
    }
    const detachedLaw=!libraryRequest&&detachedLawEvaluation([...source.messages,question])
    if(detachedLaw)question.localOnly=true
    const packageRun=!libraryRequest&&!datasets&&packageCommand(source,question)
    const projectLookup=!libraryRequest&&!datasets&&sourceLookupRequest(source,question)
    if(projectLookup)question.localOnly=true
    const preferences=pinned(chats,source.id)
    const memory=preferenceAction(question)
    if(memory==='save'&&!source.origin&&preferenceCount(preferences,question)<maxPreferences)
      question.pin={owner:source.id,turn:question.id,at:Date.now()}
    if(!quoteExport&&!citation&&!detachedLaw&&!libraryRequest&&!datasets&&!undo&&!status&&!memory&&!packageRun&&!projectLookup&&!mathIntent(question)&&!identityIntent(question,source)&&!documentFieldIntent(question,source)&&!imageEditIntent([...source.messages,question])&&!explicitImageGeneration([...source.messages,question])&&!models.includes(model)&&(mode!=='auto'||(!canExport(source,content,attachments)&&
      (!['inspect','research'].includes(requestKind([...source.messages,question]))&&!photoQuery([...source.messages,question])))))return false
    // A short resume should have the same boundary as Continue building.
    // Return before changing the journal, draft, selected version or model.
    if(!packageRun&&!datasets&&mode==='auto'&&!source.writingId&&!attachments.length&&isContinuation(question.content)){
      const last=source.messages.at(-1)
      if(last?.role==='assistant'&&(last.taskStatusOf||last.buildProgress||last.undo&&last.version)){
        const target=last.version??source.messages.at(-2)?.inputVersion
        const index=source.versions.findIndex(v=>v.id===target&&!!v.pendingMilestones)
        const inherited=source.origin&&source.versions[index]?.owner!==source.id
        if(index>=0&&(inherited||target!==source.selected||last.undo)){
          setError(inherited?t('Continue the saved work in the original conversation. This copy is unchanged.',
            'אפשר להמשיך את העבודה בשיחה המקורית. העותק הזה לא השתנה.'):
            last.undo?t('This version was restored. Describe the next change to work from here.',
              'הגרסה שוחזרה. כדי לעבוד ממנה, אפשר לתאר את השינוי הבא.'):
            t('Open version '+(index+1)+' to continue the saved work.',
              'כדי להמשיך את העבודה השמורה יש לפתוח את גרסה '+(index+1)+'.'))
          return false
        }
      }
      if(source.model&&source.model!==model){
        try{
          if(resumedProjectFile(source,checkpointIndex(source))||resumable({...source,messages:[...source.messages,question]})){
            setError(t('The original model is unavailable. I kept your progress and draft.',
              'המודל הקודם אינו זמין. ההתקדמות והטיוטה נשמרו.'))
            return false
          }
        }catch(e){fail(e);return false}
      }
    }
    const abort=new AbortController()
    job.current=abort
    const changed=()=>abort.abort()
    const storageChanged=(event:StorageEvent)=>{if(event.key===libraryStorageKey)changed()}
    if(libraryRequest){
      window.addEventListener(libraryChanged,changed)
      window.addEventListener('storage',storageChanged)
    }
    // Respect earlier explicit opt-outs and cutoffs. Old experiment modes
    // cannot enable experimental routing through a saved conversation.
    const policy:Policy=source.policy==='off'||!source.policy?'off':'auto'
    const c={...source,...(undo||status||packageRun||projectLookup?{}:{policy,model}),updated:Date.now(),title:source.title||titleFor(content),messages:[...source.messages,question]}
    const answer:Message={role:'assistant',content:'',state:'streaming',model:undo?undefined:status||packageRun||projectLookup?source.model:model,id:uid(),undo:undo||undefined}
    const calls:CallUsage[]=[]
    let projectCheckpoint:Version|undefined
    const withAnswer=(m:Message):Conversation=>{
      const staged=projectCheckpoint
      const versions=staged&&!c.versions.some(v=>v.id===staged.id)?[...c.versions,staged]:c.versions
      return {...c,...(staged?{versions,selected:staged.id,project:true,writingId:undefined}:{}),
        messages:[...c.messages,{...m,calls:calls.slice()}]}
    }
    const start=withAnswer(answer)
    setRunningId(c.id)
    if(c.id!==active?.id)show(c)
    setBusy(true);setError('');setPhase(t('Reading context','קריאת ההקשר'))
    publish(start)
    async function run(){
      const began=performance.now()
      let rejected:Scope|undefined
      let event:Experience|undefined
      const activity:string[]=[]
      const issues:string[]=[]
      let used={inputTokens:0,outputTokens:0}
      let partial='',last=0,checkpoint=Date.now()
      let persisted=false,committed=false
      let reportCheckpoint:Message['data']=undefined
      let quoteCheckpoint:Message['pendingQuoteReport']=undefined
      try {
        const previewClosed=status?undefined:stopLivePreview()
        await save(start)
        persisted=true
        await previewClosed
        abort.signal.throwIfAborted()
        const result=await execute(c,locale,{
          signal:abort.signal,installed:models,preferences,phase:setPhase,reject:scope=>{rejected=scope},
          rejected:record=>{event=record},
          activity:text=>{
            activity.push(text)
            publish(withAnswer({...answer,issues:issues.slice(),activity:activity.slice(),...used}))
          },
          usage:(inputTokens,outputTokens)=>{used={inputTokens,outputTokens}},
          onCall:call=>{calls.push(call)},
          repairCursor:()=>{
            const last=calls.at(-1)
            return last&&{index:calls.length-1,purpose:last.purpose,truncated:last.truncated}
          },
          priorRepairExperience:()=>sharedRepairExperience(chats,c,model),
          evidence:data=>{
            Object.assign(answer,data)
            if(data.data?.pendingReport?.stage)reportCheckpoint=structuredClone(data.data)
            if(data.pendingQuoteReport)quoteCheckpoint=structuredClone(data.pendingQuoteReport)
            if(data.objective)publish(withAnswer({...answer,content:partial,issues:issues.slice(),activity:activity.slice(),...used}))
          },
          savePlan:async()=>{
            const pending=withAnswer({...answer,...used,issues:issues.slice(),activity:activity.slice()})
            await save(pending)
            publish(pending)
          },
          checkpoint:async files=>{
            // Unverified output belongs to this answer only. It never becomes
            // the selected version or a source of confirmed experience.
            answer.draftFiles=files
            await save(withAnswer({...answer,...used,issues:issues.slice(),activity:activity.slice()}))
          },
          checkpointProject:async(version,data)=>{
            const existing=c.versions.find(v=>v.id===version.id)
            if(version.owner!==c.id||existing&&existing.hash!==version.hash||
              projectCheckpoint&&projectCheckpoint.id!==version.id&&!c.versions.some(v=>v.id===projectCheckpoint!.id))
              throw Error('project_stale')
            projectCheckpoint=version
            Object.assign(answer,data,{version:version.id})
            if(data.objective?.completed.includes('project')){
              answer.draftFiles=undefined
              answer.filePlan=undefined
              answer.buildProgress=undefined
              answer.plannedFrom=undefined
              rejected=undefined
              event=undefined
            }
            const saved=withAnswer({...answer,...used,issues:issues.slice(),activity:activity.slice()})
            await save(saved)
            publish(saved)
          },
          diagnostic:issue=>{
            issues.push(issue)
            const retrying=withAnswer({...answer,activity:activity.slice(),issues:issues.slice(),...used})
            publish(retrying)
            void save(retrying).catch(e=>fail(e))
          },
          delta:part=>{
            partial+=part
            const now=Date.now()
            if(now-last<38)return
            last=now
            const writing=withAnswer({...answer,...used,activity:activity.slice(),content:partial})
            publish(writing)
            if(now-checkpoint>3000) {
              checkpoint=now
              void save(writing).catch(e=>fail(e))
            }
          },
        })
        // Completed messages can refer to the selected version on continuation.
        // Keep the second source tree only in interrupted checkpoints.
        const done=withAnswer({...answer,plannedFrom:undefined,draftFiles:undefined,
          buildProgress:answer.buildProgress?{...answer.buildProgress,base:undefined}:undefined,issues,activity,content:result.content,check:result.check,factualAudit:result.factualAudit,identityAudit:result.identityAudit,data:result.data,pendingQuoteReport:undefined,quoteReport:result.quoteReport,datasetQuote:result.datasetQuote,datasetCitationUnavailable:result.datasetCitationUnavailable,reportAbandoned:result.reportAbandoned,libraryAnswer:result.libraryAnswer,taskStatusOf:result.taskStatusOf,state:'done',version:result.restored??result.version?.id,writing:result.writing,inputWriting:result.restoredWriting,illustration:result.illustration,imageEdit:result.imageEdit,photo:result.photo,sources:result.sources,web:result.web,
          inputTokens:result.inputTokens,outputTokens:result.outputTokens,elapsedMs:Math.round(performance.now()-began)})
        if(result.illustration||result.photo||result.imageEdit)done.writingId=undefined
        if(result.writing){
          done.writingId=result.writing.id
          if(!source.title&&simpleExport(content))done.title=titleFor(result.writing.title)
        }
        if(undo)abort.signal.throwIfAborted()
        if(result.restoredWriting)done.writingId=result.restoredWriting
        if(result.restored){
          done.selected=result.restored
          done.project=c.versions.find(v=>v.id===result.restored)?.project
        }else if(result.version){
          if(!result.writing||!answer.objective?.delivery)done.writingId=undefined
          if(!done.versions.some(v=>v.id===result.version!.id))done.versions=[...done.versions,result.version]
          done.selected=result.version.id
          if(result.version.project)done.project=true
        }else if(result.report){
          done.versions=withReport(c,result.report)
        }
        done.updated=Date.now()
        if(datasets)setPhase(t('Saving response','שמירת התשובה'))
        await save(done)
        committed=true
        publish(done)
        if(viewing.current===c.id&&(result.version||result.writing||result.restored||result.restoredWriting))setPreview(true)
      }catch(e){
        const stopped=abort.signal.aborted
        if(!stopped){
          if(viewing.current!==c.id)show(c)
          fail(e,c.id,answer.id)
        }
        if(!committed){
          const code=e instanceof Error?e.message:String(e)
          const quoteAbandoned=!!quoteCheckpoint&&(stagedReportRejected(e)||['studio_document_stage','data_expired','data_changed'].includes(code))
          const abandoned=!!reportCheckpoint&&stagedReportRejected(e)
          const lostCitation=!!citation&&['data_expired','data_changed'].includes(e instanceof Error?e.message:String(e))
          const failed=withAnswer({...answer,...used,issues,activity,elapsedMs:Math.round(performance.now()-began),
            state:stopped?'stopped':'error',content:abandoned||quoteAbandoned?stagedReportFailure(locale):lostCitation?dataError(e,locale):partial,
            ...(quoteAbandoned?{pendingQuoteReport:undefined,quoteReport:undefined,writing:undefined,reportAbandoned:true as const}:quoteCheckpoint?{pendingQuoteReport:quoteCheckpoint}:{}),
            ...(lostCitation?{datasetQuote:undefined,datasetCitationUnavailable:true as const}:{}),
            ...(abandoned?{data:undefined,writing:undefined,reportAbandoned:true as const}:reportCheckpoint?{data:reportCheckpoint}: {})})
          if(rejected&&!stopped) {
            const scope=rejected
            failed.versions=failed.versions.map(v=>v.id===c.selected?{...v,blocked:{...v.blocked,[scope]:'failed'}}:v)
          }
          if(event&&!stopped){
            const outcome=event
            failed.versions=failed.versions.map(v=>v.id===c.selected?{...v,rejected:[...(v.rejected??[]),outcome].slice(-8)}:v)
          }
          publish(failed)
          if(persisted) await save(failed).catch(e=>fail(e))
        }
      }finally{
        if(libraryRequest){
          window.removeEventListener(libraryChanged,changed)
          window.removeEventListener('storage',storageChanged)
        }
        setPhase('')
        setRunningId(undefined)
        setBusy(false)
        job.current=null
      }
    }
    void run()
    return true
  }
  function withReport(c:Conversation,report:CheckResult){
    return c.versions.map(v=>{
      if(v.id!==c.selected)return v
      const previous=v.report
      // An older "workflow passed" line must not survive a failed replay.
      const extras=v.executionPlan?[]:previous?v.checks.slice(messagesFor(previous,locale).length):v.checks
      const refreshed={...report,baseline:report.baseline??previous?.baseline}
      return {...v,report:refreshed,checks:[...messagesFor(refreshed,locale),...extras],
        ...(report.workflow?.recheck?{recheckUsage:addRecheckUsage(v.recheckUsage,report.workflow)}:{}),
        ignored:v.ignored||!report.ok||!!(report.behavior&&report.behavior.after.status!=='pass')||
          !!report.retained?.some(b=>b.after.status!=='pass')}
    })
  }

  async function exclusive<T>(label:string,work:(signal:AbortSignal)=>Promise<T>){
    if(job.current||!ready.current)return
    const abort=new AbortController()
    job.current=abort
    setBusy(true);setPhase(label);setError('')
    try{
      await stopLivePreview()
      abort.signal.throwIfAborted()
      return await work(abort.signal)
    }
    catch(e){if(!abort.signal.aborted)fail(e)}
    finally{job.current=null;setBusy(false);setPhase('')}
  }

  return {
    chats,active,composer:!active?next:active.id===restored?launch:active.id,models,model,busy,runningId,phase,dataProgress,error:modelNotice?modelIssueText(modelNotice.kind,locale):error,
    modelInventory,modelNotice,preview,localOnly,
    configureModel:async(name,automatic,signal)=>{
      signal?.throwIfAborted()
      const current=await installed(locked=>{if(!signal?.aborted)lock(locked)})
      signal?.throwIfAborted()
      if(job.current||!current.includes(name))throw Error('model_unavailable')
      localStorage.setItem('local_model',name)
      localStorage.setItem('local_model_mode',automatic?'auto':'manual')
      setModels(current)
      // Send stays off while this says checking, so the restore ends it.
      if(ready.current)setInventory('checked')
      pick(name)
    },
    manageData:async(action,transfer)=>{
      const result=await exclusive(t('Opening local data','פתיחת נתונים מקומיים'),async signal=>{
        const c=active??empty(model)
        const prior=c.datasets??[]
        const request=action.op==='list'?{...action,sources:prior.map(r=>r.id)}:action
        const reply=await dataJob<DatasetRef[]|{ok:boolean}>(c.id,request,signal,p=>setPhase(dataPhase(p,locale),{frame:p,locale}),prior)
        if(action.op==='scratch'||action.op==='index_workspace'||action.op==='default_workspace')return !Array.isArray(reply)&&reply.ok
        let datasets:DatasetRef[]
        if(action.op==='revoke'){
          if(Array.isArray(reply)||!reply.ok)return false
          datasets=prior.filter(d=>!action.sources.includes(d.id))
        }else{
          if(!Array.isArray(reply)||!reply.length)return false
          datasets=action.op==='list'?reply:[...prior,...reply]
        }
        const next={...c,datasets,updated:Date.now(),title:c.title||titleFor(datasets[0]?.name??'')}
        try{
          if(datasets.length>128)throw Error('data_limit')
          if(action.op==='pick'||action.op==='list'){
            await prepareCollection(c.id,datasets,prior,signal,p=>setPhase(dataPhase(p,locale),{frame:p,locale}))
              .catch(()=>signal.throwIfAborted())
            signal.throwIfAborted()
          }
          setPhase(t('Saving sources','שמירת המקורות'))
          await save(next)
        }catch(e){
          if((action.op==='pick'||action.op==='connect')&&Array.isArray(reply))
            await dataJob(c.id,{op:'revoke',sources:reply.map(r=>r.id)},new AbortController().signal,()=>{}).catch(()=>{})
          throw e
        }
        if(!active)transfer?.(next.id)
        publish(next)
        if(!active)show(next)
        return true
      })
      return result===true
    },
    openProject:async (title,files)=>{
      const result=await exclusive(t('Creating a private copy','יצירת עותק פרטי'),async signal=>{
        const c=active&&!active.datasets?.length&&!active.versions.length?{...active,model}:empty(model)
        const version=await snapshot(title,c.id,model,files)
        signal.throwIfAborted()
        const count=Object.keys(files).length
        const message:Message={id:uid(),role:'assistant',state:'done',version:version.id,
          content:t('Private project copy ready','העותק הפרטי מוכן')+' · '+(count===1?t('1 file','קובץ אחד'):count+t(' files',' קבצים'))}
        const next:Conversation={...c,writingId:undefined,project:true,selected:version.id,versions:[version],title:c.title||titleFor(title),
          messages:[...c.messages,message],updated:Date.now()}
        await save(next)
        publish(next);show(next)
        return true
      })
      return !!result
    },
    runChecks:async()=>{
      if(!active)return
      const v=current(active)
      if(!v)return
      await exclusive(t('Running isolated checks','הרצת בדיקות מבודדות'),async signal=>{
        if(v.executionPlan&&(!v.project||!v.hash||v.hash!==await digest(v.files)))throw Error('project_stale')
        if(!await verifyFiles(v,active.id))throw Error('project_stale')
        signal.throwIfAborted()
        const checks=await recheck(v,signal)
        const report=await checkWorkflow(v,checks,{
          signal,model:models.includes(model)?model:'',
          phase:(en,he)=>setPhase(t(en,he)),
          // The latest replay owns its receipts and counters. No generation
          // event or learned outcome is added to the conversation.
          record:()=>{},onInference:()=>{}
        })
        if(report.workflow?.status!=='cancelled')signal.throwIfAborted()
        const updated={...active,versions:withReport(active,report)}
        await save(updated)
        publish(updated)
      })
    },
    reviewPatch:async parent=>{
      if(!active)return
      return exclusive(t('Preparing the selected comparison','הכנת ההשוואה שנבחרה'),async signal=>{
        const pair=await patchPair(active,parent)
        await settledSaves()
        signal.throwIfAborted()
        const result=readPatchReview(await studio({op:'preview_patch',...pair}),pair)
        signal.throwIfAborted()
        if(!result)throw Error('studio_patch')
        return result
      })
    },
    savePatch:async review=>{
      if(!active)return
      const version=current(active)
      if(!version)return
      const prior=pendingPatch(active,version)
      const target=review??prior
      if(!target||review&&prior)return
      return exclusive(t('Saving the reviewed patch','שמירת קובץ השינויים שנבדק'),async signal=>{
        const pair=await patchPair(active,target.parent)
        let approved=prior
        let checkpoint=active
        if(review){
          if(!readPatchReview(review,pair))throw Error('project_stale')
          approved={...pair,sha256:review.sha256,bytes:review.bytes,request:uid()}
          checkpoint={...active,versions:active.versions.map(v=>v.id===pair.version?{...v,pendingPatch:approved}:v)}
          signal.throwIfAborted()
          await save(checkpoint)
          publish(checkpoint)
        }else await settledSaves()
        if(!approved||approved.parentHash!==pair.parentHash||approved.versionHash!==pair.versionHash)throw Error('project_stale')
        signal.throwIfAborted()
        const exported=readPatchExport(await studio({op:'patch',...approved}),approved)
        signal.throwIfAborted()
        if(!exported)throw Error('studio_patch')
        const updated={...checkpoint,versions:checkpoint.versions.map(v=>v.id===exported.version?
          {...v,pendingPatch:undefined,patchExport:exported}:v)}
        await save(updated)
        publish(updated)
        return exported
      })
    },
    dismissPatch:async ()=>{
      if(!active)return
      const version=current(active)
      if(!version||!pendingPatch(active,version))return
      return exclusive(t('Dismissing the interrupted export','סגירת אפשרות החזרה לייצוא'),async signal=>{
        signal.throwIfAborted()
        const updated={...active,versions:active.versions.map(v=>v.id===version.id?{...v,pendingPatch:undefined}:v)}
        await save(updated)
        publish(updated)
        return true
      })
    },
    showWriting:key=>{
      if(!active||job.current||!active.messages.some(m=>m.writing?.id===key))return
      if(active.writingId!==key)commit({...active,writingId:key})
      setPreview(true)
    },
    revealWriting:async(doc,format)=>{
      if(!active?.messages.some(m=>m.writing===doc)||job.current)return false
      if(!format||format===doc.format){
        try{return await revealWriting(doc)}catch{return false}
      }
      return !!await exclusive(t('Preparing the file','הכנת הקובץ'),async signal=>{
        const source=usesSourceOfficePreview(doc)?await readOfficeSource(doc):undefined
        signal.throwIfAborted()
        if(doc.alternate?.format===format&&(!source||doc.alternate.sourceHash===doc.hash)&&await revealWriting(doc.alternate))return true
        const alternate=await alternateCopy(active.id,doc,format,signal,locale,source)
        const updated={...active,messages:active.messages.map(m=>m.writing===doc?
          {...m,writing:{...doc,alternate}}:m)}
        await save(updated)
        publish(updated)
        signal.throwIfAborted()
        return revealWriting(alternate)
      })
    },
    togglePreview:()=>setPreview(open=>!open),
    select:key=>{if(!job.current||runningId)show(chats.find(c=>c.id===key))},
    create:()=>{if(!job.current||runningId)show()},
    setPin:(owner,id,keep)=>{
      if(job.current)return
      const chat=chats.find(c=>c.id===owner)
      if(!chat)return
      const message=chat.messages.find(m=>m.id===id)
      if(!message||keep&&preferenceCount(pinned(chats,owner),message)>=maxPreferences)return
      const updated=changePin(chat,id,keep)
      if(!updated)return
      void exclusive(t('Saving preferences','שמירת העדפות'),async()=>{
        await save(updated)
        publish(updated)
      })
    },
    rename:(key,name)=>{
      const c=chats.find(x=>x.id===key)
      if(c&&!job.current&&name.trim())commit({...c,title:titleFor(name)})
    },
    remove:key=>{
      if(job.current)return
      void erase(key).then(()=>{
        setChats(list=>list.filter(c=>c.id!==key))
        if(active?.id===key)show()
        notifyLibraryChanged()
      }).catch(e=>fail(e))
    },
    send:(s,a,m,local)=>{
      const previous=!active&&!a.length&&(!m||m==='auto')?previousProject(chats,s):undefined
      return submit(active??previous??{...empty(model),id:next},s,a,m,local)
    },
    stop:()=>job.current?.abort(),
    regenerate:()=>{
      if(!active||job.current)return
      const i=active.messages.map(m=>m.role).lastIndexOf('user')
      if(i<0)return
      const q=active.messages[i]
      if(q.undo||q.datasets?.length)return
      if(privateLibraryTurn(q)){submit(active,q.content,[],q.mode,true);return}
      const last=active.messages.at(-1)
      // A local status receipt has no answer to regenerate. Forking it
      // would detach it from its checkpoint and start project planning.
      if(last?.taskStatusOf)return
      // A stopped generation is retried on the same private parent. Keep
      // completed answers untouched and regenerate those on a separate branch.
      const parent=q.inputVersion
      if(last?.role==='assistant'&&i===active.messages.length-2&&
        (last.state==='stopped'||last.state==='error')&&active.selected===parent&&q.inputWriting===active.writingId){
        submit({...active,messages:active.messages.slice(0,i),editBoundary:Math.min(editBoundary(active),i)},
          q.content,q.attachments??[],q.mode,q.localOnly)
      }else submit(fork(active,i,q),q.content,q.attachments??[],q.mode,q.localOnly)
    },
    edit:(key,text)=>{
      const i=active?.messages.findIndex(m=>m.id===key&&m.role==='user')??-1
      if(active&&i>=0&&!active.messages[i].datasets?.length&&!privateLibraryTurn(active.messages[i]))submit(fork(active,i,active.messages[i]),text,active.messages[i].attachments??[],active.messages[i].mode,active.messages[i].localOnly)
    },
    branch:key=>{
      const i=active?.messages.findIndex(m=>m.id===key)??-1
      if(active&&!job.current&&i>=0){
        const c=fork(active,i+1)
        c.title=t('Branch · ','ענף · ')+c.title.slice(0,55)
        commit(c)
        show(c)
      }
    },
    dismissError:()=>setError(''),
    chooseVersion:key=>{
      if(active&&!job.current&&active.versions.some(v=>v.id===key)){
        commit({...active,selected:key,project:active.versions.find(v=>v.id===key)?.project,writingId:undefined})
        setPreview(true)
      }
    },
    forgetLearning:()=>{
      if(!active||job.current)return
      void exclusive(t('Forgetting past edits','נשכחות עריכות קודמות'),async()=>{
        const updated=forgetEdits(active)
        await save(updated)
        publish(updated)
      })
    }
  }
}
