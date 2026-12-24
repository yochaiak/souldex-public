import {DataPicker} from './DataView'
import {DataChips} from './DataSources'
import {RunningTime} from './CollectionView'
import {preferenceAction} from './preferences'
import {noteRequest} from './libraryAnswer'
import {imageEditIntent} from './imageEdit'
import {mathIntent} from './math'
import {identityIntent} from './identityLearning'
import {documentFieldIntent} from './agent'
import {datasetCitationIntent} from './dataCitationFollowup'
import {quoteExportIntent} from './dataQuoteExport'
import {detachedLawEvaluation} from './dataLaw'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { CornerDownLeft, Globe, Activity, ArrowUp, FileAudio, FileVideo, FolderOpen, LoaderCircle, Paperclip, Square, X } from 'lucide-react'
import type { Attachment, Controller, Locale, NativeDataProgress } from './kinds'
import type { Voice } from './voice'
import { readFiles } from './files'
import {imageHebrewOcrNote} from './documentContext'
import {canExport} from './writingRun'
import {requestKind,outbound} from './runtime'
import {photoQuery,explicitImageGeneration} from './visualIntent'
import {localImageStatus,preferLocalImage,type ImageDiscovery} from './generatedImage'
import {canUndo} from './undo'
import { Files } from './ChatControls'
import {dataProgressPresentation} from './dataBridge'
import {PermissionCard, PermissionMenu, usePermissions} from './PermissionControls'
import { workspaceLabels } from './workspaceLabels'
import {replyLocale} from './language'
import {canReportStatus,checkpointIndex,isContinuation,isStatusQuestion,resumedChecks,resumedProjectFile,taskStatus} from './taskContinuity'
import {packageCommand} from './packageScripts'
import {sourceLookupRequest} from './projectSearchIndex'
import {deliveryDestinations} from './projectDelivery'
import {backgroundProjectIntent} from './projectBackground'
import {canRetryLocalReply,modelAvailability} from './modelNotice'
import {transcriptAttachment,transcriptDraft,type RecordingText,type TranscriptMode} from './recordingDraft'
import {videoAttachment,videoError,type VideoReceipt} from './videoAttachment'
import {studio,uid} from './tools'
import './Composer.css'

export type Draft = {text:string; files:Attachment[];warning?:string;needsData?:boolean;localOnly?:boolean}
const empty:Draft = {text:'',files:[]}
// The newer text goes last, where the caret is.
const joined=(saved:Draft,typed:Draft):Draft=>({
  text:[saved.text.trimEnd(),typed.text].filter(Boolean).join('\n\n'),files:[...saved.files,...typed.files],
  warning:[saved.warning,typed.warning].filter(Boolean).join('\n')||undefined,
  needsData:saved.needsData||typed.needsData,localOnly:saved.localOnly||typed.localOnly})

export type Intake={preview:(text:string)=>void;restore:(draft:Draft)=>boolean;
  reviewedTable:(name:string,csv:string,owner:string)=>Promise<boolean>;
  recording:(value:RecordingText,mode:TranscriptMode,owner:string)=>Promise<boolean>}

function NativeProgress({progress}:{progress:NativeDataProgress}){
  const {frame,locale}=progress
  const {label,counter,range,unknownTotal,scope}=dataProgressPresentation(frame,locale)
  return <div className="sdNativeProgress" lang={locale} dir={locale==='he'?'rtl':'ltr'}>
    <div className="sdNativeProgressText">
      <span role="status" aria-live="polite" aria-atomic="true">{label}</span>
      {counter!==undefined&&<> · <bdi>{counter}</bdi></>}
    </div>
    {range?<progress aria-label={label} aria-valuetext={counter} value={range.value} max={range.total}/>:unknownTotal&&
      <small>{scope&&<>{scope} · </>}<span>{locale==='he'?'הכמות הכוללת עדיין לא ידועה':'Total not yet known'}</span></small>}
  </div>
}


// A running task belongs to the conversation controller. Keep its stop state
// alive when the composer is remounted for another conversation.
export function useStopControl(c:Controller){
  const [stopping,showStopping]=useState(false)
  const requested=useRef(false)
  useLayoutEffect(()=>{
    if(!c.busy){requested.current=false;showStopping(false)}
  },[c.busy])
  return {stopping,stop(){
    if(!c.busy||requested.current)return false
    requested.current=true
    showStopping(true)
    c.stop()
    return true
  }}
}

export function Composer({c,t,editor,open,openProject,openModels,openRecording,drafts,reading,setReading,pin,intake,locale,project,stopControl}:{
  locale:'he'|'en';project:boolean;stopControl:ReturnType<typeof useStopControl>
  intake:RefObject<Intake|null>
  c:Controller; t:Voice; editor:RefObject<HTMLTextAreaElement|null>; open:(file:Attachment)=>void;
  openProject?:()=>void; openModels?:()=>void; openRecording?:()=>void; drafts:Map<string,Draft>; reading:boolean; setReading:(pending:boolean)=>void; pin:()=>void
}) {
  const key = c.active?.id || ''
  const {review,changing}=usePermissions()
  const [draft,update] = useState<Draft>(()=>drafts.get(key) || empty)
  // At launch this composer is on screen before the saved conversation opens
  // in it. The draft then moves to that conversation. A file read can outlast
  // the move, so it finds the draft through this ref.
  const slot=useRef(key)
  useLayoutEffect(()=>{
    const from=slot.current
    if(from===key)return
    slot.current=key
    const typed=drafts.get(from),saved=drafts.get(key)
    const next=saved&&typed?joined(saved,typed):typed??saved
    drafts.delete(from)
    if(next){drafts.set(key,next);update(next)}
  },[key,drafts])
  const [status,showStatus] = useState<{id:string;locale:Locale;request:number}>()
  const [attachmentProgress,setAttachmentProgress]=useState<{name?:string;position?:number;total:number}>()
  const [attachmentAnnouncement,announceAttachment]=useState('')
  const readingBatch=(attachmentProgress?.total??0)>1
  const readingLabel=attachmentProgress?.name?
    readingBatch?(locale==='he'?'קריאת קובץ '+attachmentProgress.position+' מתוך '+attachmentProgress.total:
      'Reading file '+attachmentProgress.position+' of '+attachmentProgress.total):t.readProgress:
    (locale==='he'?'הכנת הקבצים…':'Preparing attachments…')
  const cancelAttachment=readingBatch?(locale==='he'?'ביטול צירוף הקבצים':'Cancel attachments'):t.cancelRead
  const [selecting,selectionPending]=useState(false)
  const {stopping,stop}=stopControl
  const [drag,hover] = useState(false)
  const transientFocus=useRef<HTMLElement|null>(null)
  useLayoutEffect(()=>{
    // A disappearing approval or stop action must not strand keyboard
    // users on the document body or override another active control.
    const prior=transientFocus.current
    if(prior&&!prior.isConnected){
      transientFocus.current=null
      if(document.activeElement===document.body&&!document.querySelector('dialog[open]'))
        editor.current?.focus({preventScroll:true})
    }
  })
  const picker = useRef<HTMLInputElement>(null)
  const interrupt=useRef<Draft|null>(null)
  const pending = useRef<AbortController|null>(null)
  const {text,files,warning} = draft
  const unverifiedHebrewImages=files.filter(file=>file.format==='image'&&file.hebrewOcr!==true).length
  const p=workspaceLabels[locale]
  const tooLong = text.length > 24000
  const last=c.active?.messages.at(-1)
  const live=c.busy&&last?.role==='assistant'&&last.state==='streaming'?last:undefined
  const background=c.runningId&&c.runningId!==key?c.chats.find(item=>item.id===c.runningId):undefined
  const canAsk=!stopping&&!!live&&!!(project||live.objective||live.buildProgress||live.filePlan)&&!review&&!changing&&!reading&&!warning&&!files.length&&!tooLong&&
    !/[\r\n\u2028\u2029]/.test(text)&&isStatusQuestion(text)
  const checkLabel=locale==='he'?'בדיקת התקדמות':'Check progress'
  const detail=live&&status?.id===live.id?taskStatus(live,status.locale,resumedChecks(c.active,live)):''
  const turns=[...(c.active?.messages??[]),{role:'user' as const,id:'',content:text.trim(),attachments:files,
    inputVersion:c.active?.selected,inputWriting:c.active?.writingId}]
  const analyzing=!!c.active?.datasets?.length
  const dataWork=c.busy&&!background&&(selecting||analyzing&&!!live)
  const stopLabel=background?(locale==='he'?'עצירת המשימה ברקע':'Stop background task'):
    selecting?(locale==='he'?'עצירת פתיחת הנתונים':'Stop opening data'):t.stop
  const stoppingLabel=locale==='he'?'הפעולה נעצרת…':'Stopping…'
  const nativeProgress=!stopping&&!detail?c.dataProgress:undefined
  const returnTask=background&&<button type="button" className="sdReturnJob" onClick={()=>{
    c.select(background.id)
    requestAnimationFrame(()=>editor.current?.focus({preventScroll:true}))
  }}>
    <bdi title={background.title}>{background.title}</bdi>
    {!nativeProgress&&<span dir="auto">{stopping?stoppingLabel:c.phase||t.loading}</span>}
    <strong>{locale==='he'?'חזרה למשימה':'View task'}</strong>
  </button>
  const queued=stopping&&interrupt.current===draft
  const imageRequest=explicitImageGeneration(turns)
  const nativeImage=!!(globalThis as {isTauri?:boolean}).isTauri
  const [imageStatus,setImageStatus]=useState<ImageDiscovery>()
  useEffect(()=>{
    if(!imageRequest||c.busy||!nativeImage){setImageStatus(undefined);return}
    let live=true
    const refresh=()=>{void localImageStatus(locale).then(status=>{if(live)setImageStatus(status)}).catch(()=>{if(live)setImageStatus('unknown')})}
    refresh()
    window.addEventListener('focus',refresh)
    return ()=>{live=false;window.removeEventListener('focus',refresh)}
  },[imageRequest,locale,c.busy,nativeImage])
  const localImage=imageRequest&&preferLocalImage(imageStatus)
  const projectLookup=sourceLookupRequest(c.active,turns.at(-1))
  const projectResume=c.active&&isContinuation(text)?resumedProjectFile(c.active,checkpointIndex(c.active)):undefined
  const savedDestination=projectResume?.plan.research&&!projectResume.web.length?deliveryDestinations(projectResume.researchRequest):undefined
  const destinations=!analyzing&&!tooLong&&!projectLookup&&!c.localOnly?savedDestination??outbound(turns,localImage):[]
  const localOnly=localImage||!!draft.localOnly&&destinations.length>0
  // Saved conversations and models load together at launch. Until then a
  // message has no conversation to go to, so it stays in the composer.
  const available = c.modelInventory!=='checking'&&(analyzing||!!quoteExportIntent(turns)||!!datasetCitationIntent(turns)||detachedLawEvaluation(turns)||!!noteRequest(turns.at(-1))||c.models.includes(c.model)||!!packageCommand(c.active,turns.at(-1))||!!projectLookup||!files.length&&backgroundProjectIntent(c.active,text)||!!preferenceAction(turns.at(-1)!)||imageEditIntent(turns)||imageRequest||canExport(c.active,text,files)||canUndo(c.active,text,files)||
    canReportStatus(c.active,text,files)||mathIntent(turns.at(-1)!)||identityIntent(turns.at(-1),c.active)||documentFieldIntent(turns.at(-1),c.active)||(!tooLong&&(requestKind(turns)==='inspect'||!localOnly&&(requestKind(turns)==='research'||!!photoQuery(turns)))))
  const valid = !(analyzing&&files.length)&&!!text.trim() && !tooLong && !reading && !warning && !changing && !review && available
  const missingModel=!c.busy&&!available&&!canAsk&&(!!text.trim()||!!c.models.length||c.modelInventory==='checked'||c.modelInventory==='unverified')
  const waitingForModels=!warning&&!c.error&&!tooLong&&missingModel&&c.modelInventory==='checking'
  const modelError=!warning&&(!!c.error&&!!c.modelNotice||!c.error&&!tooLong&&missingModel&&!waitingForModels)
  // Files attached at launch can arrive in a data conversation, which reads
  // its sources in place and cannot send attachments.
  const error=warning||c.error||(tooLong?t.promptLimit:'')||(missingModel?modelAvailability(c,locale):'')||(analyzing&&files.length?
    locale==='he'?'כדי להמשיך כאן יש להסיר את הקבצים המצורפים. לניתוח יש לבחור את המקור באמצעות כפתור ניתוח נתונים.':
      'Remove the attached files to continue here. To analyze a file, choose it with Analyze data.':'')
  const modelActions=modelError&&!c.busy&&!review&&!changing&&!reading
  const retryReply=modelActions&&canRetryLocalReply(c)
  const canInterrupt=!stopping&&!!live&&valid&&!canAsk&&!files.length&&!review
  const redirect=locale==='he'?'עצירה ושליחת ההודעה החדשה':'Stop and send this message'
  useLayoutEffect(()=>{
    if(c.busy||!interrupt.current)return
    const next=interrupt.current
    interrupt.current=null
    if(next===draft&&valid&&!c.error)submit()
  },[c.busy,draft,valid,c.error])
  function change(changes:Partial<Draft>) {
    const next = {...(drafts.get(slot.current)||empty), ...changes}
    drafts.set(slot.current,next)
    update(next)
  }
  useLayoutEffect(()=>{
    const field = editor.current!
    function resize() {
      field.style.height = 'auto'
      field.style.height = field.scrollHeight+'px'
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(field)
    return ()=>observer.disconnect()
  },[text,editor])
  useLayoutEffect(()=>()=>{
    if(pending.current){
      pending.current.abort()
      pending.current=null
      setReading(false)
    }
  },[setReading])

  function cancelRead(){
    if(!pending.current)return
    pending.current.abort()
    pending.current=null
    setAttachmentProgress(undefined)
    announceAttachment(locale==='he'?(readingBatch?'צירוף הקבצים בוטל.':'צירוף הקובץ בוטל.'):
      (readingBatch?'Attachment selection cancelled.':'Attachment cancelled.'))
    setReading(false)
  }
  async function attach(list:File[]) {
    if (!list.length||selecting)return
    if(list.some(file=>/\.(?:mp4|mov|m4v)$/i.test(file.name))){
      change({warning:t.videoChoose,needsData:false})
      return
    }
    if(c.manageData&&(analyzing||list.some(f=>f.size>12*1024*1024||/\.(?:xls|ods|xlsm|parquet|feather|arrow|sqlite3?|db|duckdb|ndjson|jsonl)$/i.test(f.name)||
        f.size>256*1024&&/\.(?:csv|tsv|txt|log|json|html?|md|xml)$/i.test(f.name)))){
      change({warning:locale==='he'?'לניתוח יש לבחור את המקור באמצעות כפתור ניתוח נתונים.':'Choose this file with Analyze data to read it in place.',needsData:true})
      return
    }
    if(pending.current){
      change({warning:drafts.get(slot.current)?.warning||t.readBusy})
      return
    }
    const operation=new AbortController()
    pending.current=operation
    setAttachmentProgress({total:list.length})
    announceAttachment('')
    setReading(true)
    const prior=drafts.get(slot.current)?.files??files
    try {
      const {items,warning} = await readFiles(list,prior,t,{signal:operation.signal,progress:(name,position,total)=>{
        if(pending.current===operation&&!operation.signal.aborted)setAttachmentProgress({name,position,total})
      }})
      if(pending.current!==operation)return
      const latest=drafts.get(slot.current)??empty,added=items.length-prior.length
      change({files:[...latest.files,...items.slice(prior.length)],warning:warning||latest.warning,needsData:warning?false:latest.needsData})
      if(added>0)announceAttachment(locale==='he'?(added===1?'קובץ צורף.':added+' קבצים צורפו.'):
        (added===1?'Attachment added.':added+' attachments added.'))
      if(!document.querySelector('dialog[open]'))editor.current?.focus({preventScroll:true})
      return added>0&&!warning
    } catch {
      if(pending.current===operation)change({warning:t.readError,needsData:false})
    } finally {
      if(pending.current===operation){
        pending.current=null
        setAttachmentProgress(undefined)
        setReading(false)
      }
    }
  }
  async function attachVideo(){
    if(reading||pending.current||c.busy||analyzing||review||changing)return
    if((drafts.get(slot.current)?.files??files).length>=5){change({warning:t.tooMany,needsData:false});return}
    const operation=new AbortController(),job=uid()
    const cancel=()=>{void studio({op:'video',action:'cancel',job}).catch(()=>{})}
    operation.signal.addEventListener('abort',cancel,{once:true})
    pending.current=operation
    setAttachmentProgress({name:t.video,total:1,position:1});announceAttachment('');setReading(true)
    try{
      const receipt=await studio<VideoReceipt>({op:'video',action:'analyze',locale,job})
      if(pending.current!==operation||receipt.cancelled)return
      const video=videoAttachment(receipt,t),current=drafts.get(slot.current)?.files??files
      const bytes=(s:string)=>new TextEncoder().encode(s).length
      if(current.some(file=>file.name.normalize().toLowerCase()===video.name.normalize().toLowerCase())){
        change({warning:t.duplicate,needsData:false});return
      }
      if(current.length>=5){change({warning:t.tooMany,needsData:false});return}
      if(current.reduce((total,file)=>total+bytes(file.text),bytes(video.text))>2*1024*1024){
        change({warning:t.totalLimit,needsData:false});return
      }
      change({files:[...current,video],warning:drafts.get(slot.current)?.warning})
      announceAttachment(locale==='he'?'הסרטון צורף כקטעי תמונה שנדגמו.':'Sampled video frames attached.')
      editor.current?.focus({preventScroll:true})
    }catch(error){
      if(pending.current===operation)change({warning:videoError(error,t),needsData:false})
    }finally{
      operation.signal.removeEventListener('abort',cancel)
      if(pending.current===operation){pending.current=null;setAttachmentProgress(undefined);setReading(false)}
    }
  }
  useImperativeHandle(intake,()=>({
    restore(next:Draft) {
      if(pending.current || drafts.has(key))return false
      change(next)
      return true
    },
    preview(value:string) {
      if(!value.trim()||pending.current||c.busy)return
      const names=new Set(files.map(file=>file.name.toLowerCase()))
      let name='preview.txt'
      for(let i=2;names.has(name);i++)name='preview-'+i+'.txt'
      void attach([new File([value],name,{type:'text/plain'})])
    },
    async reviewedTable(name,csv,owner){
      if(owner!==key||pending.current||c.busy||analyzing||selecting||!csv.trim())return false
      return (await attach([new File([csv],name,{type:'text/csv'})]))===true
    },
    async recording(value,mode,owner){
      if(owner!==key||pending.current||c.busy||analyzing||selecting)return false
      const content=transcriptDraft(value,mode)
      if(!content)return false
      const latest=drafts.get(key)??empty
      if(mode==='message'){
        const next=[latest.text.trimEnd(),content].filter(Boolean).join('\n\n')
        if(next.length>24000)return false
        change({text:next})
        return true
      }
      if(latest.files.length>=5)return false
      const names=new Set(latest.files.map(file=>file.name.toLowerCase()))
      let name='recording-transcript.txt'
      for(let i=2;names.has(name);i++)name='recording-transcript-'+i+'.txt'
      const reviewed=transcriptAttachment(value,name)
      if(!reviewed)return false
      if(reviewed.format==='transcript'){
        const bytes=(text:string)=>new TextEncoder().encode(text).length
        if(latest.files.reduce((total,file)=>total+bytes(file.text),bytes(reviewed.text))>2*1024*1024)return false
        change({files:[...latest.files,reviewed],warning:latest.warning})
        announceAttachment(locale==='he'?'התמלול צורף עם זמני הקטעים.':'Transcript attached with passage times.')
        return true
      }
      return (await attach([new File([content],name,{type:'text/plain'})]))===true
    }
  }))
  function submit() {
    // A read can finish between DOM events and the next React render. Never
    // send an older snapshot while a warning or accepted file is pending.
    if (pending.current || drafts.get(key)!==draft) return
    if (c.busy) {
      if(canInterrupt){
        if(stop())interrupt.current=draft
        return
      }
      if(!canAsk||!live)return
      // Only the request to see progress is transient. The running turn
      // supplies a fresh answer whenever its recorded evidence changes.
      const language=replyLocale([...(c.active?.messages??[]),{role:'user',id:'',content:text}],locale)
      showStatus(prev=>({id:live.id,locale:language,request:(prev?.request??0)+1}))
      drafts.delete(key)
      update(empty)
      return
    }
    if(!valid)return
    if (localOnly?c.send(text,files,'auto',true):c.send(text,files)) {
      pin()
      drafts.delete(key)
      update(empty)
      announceAttachment('')
      editor.current?.focus()
    }
  }
  return <div className="sdComposerRoot" onFocusCapture={event=>{
    const target=event.target
    transientFocus.current=target.closest('.sdAccessCard,.sdSend,.sdInterrupt,.sdCheckProgress,.sdAlert,.sdAttachmentProgress,.sdReturnJob')?target:null
  }}>
    {error && <div className="sdAlert" role={waitingForModels?'status':'alert'} data-model={modelError||undefined}>
      <span className="sdAttachmentError">{error}
        {warning&&files.length>0&&<strong>{t.reviewFailure}</strong>}
      </span>
      {warning?<button className="sdAttachmentAccept" type="button" onClick={()=>change({warning:undefined,needsData:false})}>
        {t.acknowledge}
      </button>:modelError?<div className="sdModelActions">
        {modelActions&&openModels&&<button type="button" onClick={openModels}>{locale==='he'?'פתיחת מודלים מקומיים':'Open Local models'}</button>}
        {retryReply&&<button type="button" onClick={()=>{c.regenerate();pin();editor.current?.focus({preventScroll:true})}}>
          {locale==='he'?'ניסיון חוזר לתשובה':'Retry reply'}</button>}
        {c.error&&<button type="button" title={t.dismiss} aria-label={t.dismiss} onClick={c.dismissError}><X size={16}/></button>}
      </div>:c.error&&<button title={t.dismiss} aria-label={t.dismiss}
        onClick={c.dismissError}><X size={16}/></button>}
    </div>}
    <div className="sdAttachmentAnnouncement" role="status" aria-live="polite">{attachmentAnnouncement}</div>
    {reading&&<div className="sdAttachmentProgress">
      <div className="sdAttachmentProgressText" role="status" aria-live="polite" aria-atomic="true">
        <span>{readingLabel}</span>
        {attachmentProgress?.name&&<bdi dir="auto" title={attachmentProgress.name}>{attachmentProgress.name}</bdi>}
      </div>
      <button type="button" onClick={cancelRead}>{cancelAttachment}</button>
    </div>}
    {review?<PermissionCard locale={locale}/>:c.busy && <div className="sdProgress" role={nativeProgress?undefined:'status'}
      aria-live={nativeProgress?undefined:'polite'} aria-atomic={nativeProgress?undefined:'true'} data-detail={!!detail&&!stopping}
      data-stopping={stopping} data-native={!!nativeProgress}>
      <LoaderCircle size={15} className="sdSpin" aria-hidden/>
      {nativeProgress?<div className="sdNativeProgressBody">
        {returnTask}<NativeProgress progress={nativeProgress}/>
      </div>:background?returnTask:stopping?<span>{stoppingLabel}{queued&&' '+(locale==='he'?'ההודעה תישלח לאחר העצירה.':'Your message will be sent when the task stops.')}</span>:
        detail?<span key={status?.request} dir="auto" lang={status?.locale}>{detail}
          {dataWork&&c.phase&&<bdi className="sdAnalysisPhase" lang={locale}>{c.phase}</bdi>}</span>:
        <span dir="auto">{c.phase || t.loading}</span>}
      {selecting&&<RunningTime locale={locale}/>}
    </div>}
    <div className="sdComposer" data-drag={drag}
      onDragOver={event=>{
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          if (event.target instanceof Element && event.target.closest('dialog')) return
          hover(true)
        }
      }}
      onDragLeave={event=>{if (!event.currentTarget.contains(event.relatedTarget as Node|null)) hover(false)}}
      onDrop={event=>{
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        hover(false)
        if (event.target instanceof Element && event.target.closest('dialog')) return
        void attach([...event.dataTransfer.files])
      }}>
      <DataChips c={c} locale={locale} disabled={reading||changing||!!files.length||!!review} pending={selectionPending}/>
      <Files items={files} t={t} open={open} disabled={reading}
        remove={i=>{if(!pending.current)change({files:files.filter((_,j)=>i!==j)})}}/>
      {unverifiedHebrewImages>0&&<p className="sdAttachmentReview" role="status">
        {imageHebrewOcrNote(locale,unverifiedHebrewImages>1)}
      </p>}
      {files.some(f=>f.format&&(!unverifiedHebrewImages||f.format!=='image'))&&<p className="sdAttachmentReview">{files.some(f=>f.format==='xlsx'||f.format==='pptx')?
        (locale==='he'?'העריכה יוצרת עותק. עריכה מדויקת בקובץ חדש עשויה לשמר את העיצוב המקורי.':'Edits create a copy. Supported edits on recent uploads can preserve the original layout.'):
        !unverifiedHebrewImages&&files.some(f=>f.format==='image')?
        (locale==='he'?'כדאי לבדוק את הטקסט ואת הזיהוי בתמונה לפני השליחה.':'Review the image text and possible labels before sending.'):t.reviewText}</p>}
      <textarea ref={editor} rows={1} dir={text?'auto':undefined} value={text} aria-label={t.prompt}
        spellCheck={analyzing?false:undefined} autoCorrect={analyzing?'off':undefined} autoCapitalize={analyzing?'off':undefined}
        placeholder={analyzing?(locale==='he'?'מה תרצו לדעת על הנתונים?':'Ask about your data…'):project?p.question:c.active?.messages.length?t.followup:t.placeholder}
        onChange={event=>change({text:event.target.value})}
        onPaste={e=>{
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void attach([...e.clipboardData.files])
          }
        }}
        onKeyDown={event=>{
          if (event.key==='Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode!==229) {
            event.preventDefault()
            if (!event.repeat&&(!c.busy||canAsk)) submit()
          }
        }}/>
      {destinations.length>0&&<div className="sdResearchNotice" data-off={localOnly}>
        <Globe size={14} aria-hidden/>
        <span>{localOnly?(locale==='he'?'תשובה ללא גלישה':'Reply offline'):(locale==='he'?'חיפוש ברשת':'Web lookup')}
          {!localOnly&&<> · <bdi title={destinations.join(' · ')}>{destinations.join(' · ')}</bdi></>}</span>
        <button type="button" onClick={()=>{
          change({localOnly:!localOnly})
          editor.current?.focus({preventScroll:true})
        }}>{locale==='he'?(localOnly?'חיפוש ברשת':'ללא גלישה'):(localOnly?'Use web':'Stay offline')}</button>
      </div>}
      <div className="sdToolbar">
        <input ref={picker} type="file" multiple hidden tabIndex={-1} onChange={event=>{
          const files=Array.from(event.target.files||[])
          event.target.value=''
          void attach(files)
        }}/>
        {!analyzing&&<button disabled={reading} aria-label={t.attach} title={t.hint} onClick={()=>picker.current?.click()}>
          {reading?<LoaderCircle className="sdSpin" size={18}/>:<Paperclip size={18}/>}
        </button>}
        {!analyzing&&openRecording&&<button type="button" disabled={reading||c.busy||!!review||changing}
          aria-label={locale==='he'?'תמלול הקלטה':'Transcribe recording'} title={locale==='he'?'תמלול הקלטה':'Transcribe recording'} onClick={openRecording}>
          <FileAudio size={18} aria-hidden/>
        </button>}
        {!analyzing&&nativeImage&&<button type="button" disabled={reading||c.busy||!!review||changing}
          aria-label={locale==='he'?'ניתוח סרטון':'Analyze video'} title={locale==='he'?'ניתוח סרטון':'Analyze video'} onClick={()=>void attachVideo()}>
          <FileVideo size={18} aria-hidden/>
        </button>}
        {c.manageData&&<DataPicker c={c} locale={locale} disabled={reading||c.busy||!!files.length||!!review}
          pending={selectionPending}
          attached={()=>{if(drafts.get(key)?.needsData)change({warning:undefined,needsData:false})}}
          transfer={id=>{
            const latest=drafts.get(key)
            if(latest?.text)drafts.set(id,latest.needsData?{...latest,warning:undefined,needsData:false}:latest)
            drafts.delete(key)
          }}/>}
        {!analyzing&&!project&&openProject&&<button disabled={reading||c.busy} aria-label={p.open} title={p.open} onClick={openProject}>
          <FolderOpen size={18}/>
        </button>}
        <PermissionMenu locale={locale}/>
        {canAsk&&<button className="sdCheckProgress" type="button" title={checkLabel} aria-label={checkLabel}
          onMouseDown={event=>event.preventDefault()} onClick={event=>{
            if(document.activeElement===event.currentTarget)editor.current?.focus({preventScroll:true})
            submit()
          }}>
          <Activity size={16} aria-hidden/><span>{checkLabel}</span>
        </button>}
        {canInterrupt&&<button className="sdInterrupt" type="button" title={redirect} aria-label={redirect}
          onClick={submit}><CornerDownLeft size={16} aria-hidden/><span>{locale==='he'?'עצירה ושליחה':'Stop and send'}</span></button>}
        {c.busy ?
          <button type="button" className="sdSend sdPrimary" key="stop" aria-label={stopLabel}
            title={stopping?stoppingLabel:stopLabel} data-analysis={dataWork} aria-disabled={stopping}
            onClick={stop}>
            <Square fill="currentColor" size={14}/>{dataWork&&<span>{locale==='he'?'עצירה':'Stop'}</span>}
          </button> :
          <button className="sdSend sdPrimary" key="send" aria-label={t.send} title={t.send} disabled={!valid}
            onClick={submit}><ArrowUp size={21}/></button>}
      </div>
      {drag && <div className="sdDrop"><Paperclip size={17}/>{t.drop}</div>}
    </div>
  </div>
}
