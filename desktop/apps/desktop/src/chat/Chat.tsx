import {Background} from './Background'
import {ProjectJobs} from './ProjectJobs'
import {backgroundProjectRequest,type BackgroundReport} from './projectBackground'
import {watchQuestion} from './WatchHistory'
import {ReadAloud} from './ReadAloud'
import {Library,libraryQuery} from './Library'
import {LibraryAnswer} from './LibraryAnswerView'
import {privateLibraryTurn} from './libraryAnswer'
import {LocalStatus,RunningTime} from './CollectionView'
import {dataCount,duration} from './dataDisplay'
import type {DatasetRef} from './dataTypes'
import {crossSourceText,hasSourceLaw,sourceLawText,verifiedCrossSourceLaw,verifiedSourceLaw} from './dataSourceLawProof'
import {DataAnswer,DataView} from './DataView'
import {projectiveText,verifiedProjective} from './dataProjectiveProof'
import {fractionalLawText,hasFractionalLaw,verifiedFractionalLaw} from './dataFractionalLawProof'
import {hasRules,rulesText,verifiedRules} from './dataRuleProof'
import {compositionText,verifiedLawComposition} from './dataLawComposition'
import {DatasetQuoteView} from './DatasetQuoteView'
import {datasetQuoteCopy,validDatasetQuote,sameCitationScope} from './dataCitationFollowup'
import {dataResumeLabels,dataResumeTarget,savedDataProgress} from './dataResume'
import {sameGrants} from './dataReport'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {isTauri} from '@tauri-apps/api/core'
import {
  ArrowDown, ArrowUpRight, BookOpen, Bookmark, BookmarkMinus, ChevronDown, CircleAlert, GitBranch, PanelLeftOpen, Play,
  PanelRight, PanelsTopLeft, Pencil, RotateCcw, SquarePen,
} from 'lucide-react'
import { useAssistant } from './client'
import {ModelManager} from './ModelManager'
import { Preview } from './Preview'
import { BuildSteps } from './BuildSteps'
import { IllustrationView } from './IllustrationView'
import { ImageEditView } from './ImageEditView'
import { canPin,localPreference,maxPreferences,pinned,preferenceCount } from './preferences'
import { PhotoView } from './PhotoView'
import { resumable } from './projectWork'
import { checkpointIndex,compoundResumeTarget } from './taskContinuity'
import { packageCommand } from './packageScripts'
import { WritingCard, WritingPane } from './Writing'
import { selectedWriting } from './writingRun'
import { Composer, useStopControl, type Draft, type Intake } from './Composer'
import {usePermissions} from './PermissionControls'
import {syncPermissions} from './permissions'
import { Files, Modal, SymbolMark } from './ChatControls'
import { History } from './History'
import { useProjectPicker } from './ProjectImport'
import { workspaceLabels } from './workspaceLabels'
import { CopyButton, Markdown } from './Markdown'
import {DocumentAnswer,SourceReader} from './SourceReader'
import {WebAnswer} from './WebAnswer'
import type {WebReading} from './webEvidence'
import {planResearch} from './researchIntent'
import {isDocument,readableAnswer,type Reading} from './documentContext'
import { voice } from './voice'
import { fileSize } from './files'
import type { Attachment, Controller, Conversation, Locale, Message } from './kinds'
import './Chat.css'

const noSources:DatasetRef[]=[]

type Dialog = {name:'watch'} | {name:'project-jobs',report?:BackgroundReport} | {name:'memory',query:string} | {name:'preferences'} | {name:'forget'} | {name:'file';file:Attachment} |
  {name:'edit';message:Message} | {name:'rename'|'delete';chat:Conversation}

function initialLocale():Locale {
  try {
    const lang = localStorage.getItem('ui_language')
    if (lang==='he' || lang==='en') return lang
  } catch { /* Locale storage is optional. */ }
  return navigator.language.toLowerCase().startsWith('he')?'he':'en'
}

function useSmallScreen() {
  const [media] = useState(()=>matchMedia('(max-width: 809px)'))
  const [small,set] = useState(media.matches)
  useEffect(()=>{
    const sync = ()=>set(media.matches)
    media.addEventListener('change',sync)
    return ()=>media.removeEventListener('change',sync)
  },[media])
  return small
}

function ProjectRequest({text,locale,onExpand}:{text:string,locale:Locale,onExpand:()=>void}){
  const [full,setFull]=useState(false)
  const he=locale==='he'
  return <div className="sdBubble sdProjectRequest">
    <div dir="auto" data-folded={!full}>{text}</div>
    <button type="button" aria-expanded={full} onClick={()=>{
      if(!full)onExpand()
      setFull(!full)
    }}>
      {full?(he?'הצגה מקוצרת':'Show less'):(he?'הצגת הבקשה המלאה':'Show full request')}
      <ChevronDown size={14} aria-hidden/>
    </button>
  </div>
}

export function Chat({tools}:{tools?:(c:Controller,locale:Locale)=>ReactNode}={}) {
  const [locale,language] = useState<Locale>(initialLocale)
  const t = voice[locale]
  const c = useAssistant(locale)
  const stopControl=useStopControl(c)
  const chat = c.active
  const projectVersion=chat?.versions.find(version=>version.id===chat.selected)??chat?.versions.at(-1)
  const writing=chat&&selectedWriting(chat)
  const [reader,read]=useState<Reading|WebReading>()
  const returnFocus=useRef<HTMLElement|null>(null)
  const project=!writing&&!!(chat?.project||projectVersion?.project)
  const p=workspaceLabels[locale]
  const panelTitle=reader?(locale==='he'?'מקור':'Source'):writing?(locale==='he'?'מסמך':'Document'):project?p.overview:t.preview
  const messages = chat?.messages || []
  const he=locale==='he'
  const preferences=useMemo(()=>pinned(c.chats,chat?.id),[c.chats,chat?.id])
  const memoryTitle=he?'זיכרון וספריית ידע':'Memory and library'
  const preferenceTitle=he?'העדפות שמורות':'Saved preferences'
  const savePreference=he?'שמירת העדפה לתשובות בשיחות אחרות במחשב הזה':'Save as a preference for replies in other chats on this Mac'
  const saveLocalPreference=he?'שמירת העדפה לתשובות בשיחה הזו':'Save as a preference for replies in this conversation'
  const forgetPreference=he?'הסרת ההעדפה השמורה':'Remove saved preference'
  const small = useSmallScreen()
  const {review}=usePermissions()
  const preview = !!reader||!!c.preview&&!!chat
  const hideForApproval=small&&!!review
  const projectPane=useRef<HTMLDivElement>(null)
  const projectOrigin=useRef<HTMLElement|null>(null)
  const showingProject=preview&&project&&!reader&&!writing
  useLayoutEffect(()=>{
    if(!showingProject)return
    const origin=projectOrigin.current
    // Narrow layouts hide the trigger along with the conversation.
    // Restore only if closing the panel left focus unowned.
    return ()=>{requestAnimationFrame(()=>{
      if(document.activeElement===document.body&&origin?.isConnected&&!document.querySelector('dialog[open]'))
        origin.focus({preventScroll:true})
    })}
  },[showingProject])
  useLayoutEffect(()=>{
    if(showingProject&&small&&!hideForApproval&&!projectPane.current?.contains(document.activeElement)&&
      !document.querySelector('dialog[open]'))
      projectPane.current?.querySelector<HTMLButtonElement>('.sdPvTop button:last-child')?.focus({preventScroll:true})
  },[showingProject,small,hideForApproval])
  const empty = !messages.length
  const [dialog,show] = useState<Dialog>()
  const [modelsOpen,showModels]=useState(false)
  const [recordingMode,setRecordingMode]=useState(false)
  const [value,write] = useState('')
  const [reading,setReading] = useState(false)
  const [collapsed,collapse] = useState(false)
  const [drawer,setDrawer] = useState(false)
  const [behind,setBehind] = useState(false)
  const [drafts] = useState(()=>new Map<string,Draft>())
  const editor = useRef<HTMLTextAreaElement>(null)
  const intake = useRef<Intake>(null)
  const search = useRef<HTMLInputElement>(null)
  const [searchJump,setSearchJump]=useState<{chat:string,turn:string}>()
  const scroll = useRef<HTMLDivElement>(null)
  const thread = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const panel = small || preview
  const sidebar = !panel && !collapsed
  const locked = c.busy || reading
  const navigationLocked=reading||!!review||c.busy&&!c.runningId
  // Approval always returns to the task that requested the operation.
  useLayoutEffect(()=>{
    if(review&&c.runningId&&c.runningId!==chat?.id)c.select(c.runningId)
  },[review,c.runningId,chat?.id])
  const continuation=locale==='he'?'המשך':'Continue'
  const dataResume=useMemo(()=>chat&&!locked&&!review?dataResumeTarget(chat):undefined,[chat,locked,review])
  const compoundResume=useMemo(()=>chat&&!chat.datasets?.length&&chat.model===c.model&&c.models.includes(c.model)?
    compoundResumeTarget(chat):undefined,[chat,c.model,c.models])
  const packageResume=useMemo(()=>chat&&!chat.datasets?.length&&!!packageCommand(chat,{role:'user',id:'',
    content:continuation,mode:'auto',inputVersion:chat.selected,inputWriting:chat.writingId}),[chat,continuation])
  const resumeResearch=useMemo(()=>{
    const last=chat?.messages.at(-1)
    if(compoundResume||!chat||!last?.web?.length||last.objective?.researchRequest!==undefined||!c.models.includes(c.model)||
      (last.state!=='stopped'&&last.state!=='error'&&!(last.objective?.phase==='partial'&&!last.writing&&!last.version)))return
    const content=locale==='he'?'המשך את המחקר':'Continue the research'
    const request:Message={id:'',role:'user',content,inputVersion:chat.selected,inputWriting:chat.writingId}
    if(planResearch([...chat.messages,request])?.kind==='local')return content
  },[chat,locale,c.model,c.models,compoundResume])
  // Check the same continuation that send() would actually submit. A
  // different version, model, branch or stale checkpoint can invalidate it.
  const resumableAt=chat?checkpointIndex(chat):-1
  const canContinue=useMemo(()=>{
    const checkpoint=chat?.messages[resumableAt]
    if(!chat||compoundResume||(!checkpoint?.buildProgress&&!checkpoint?.filePlan&&!checkpoint?.plannedFrom)||!c.models.includes(c.model)||writing)return false
    const request:Message={id:'',role:'user',content:continuation,mode:'auto',inputVersion:chat.selected}
    try{return resumable({...chat,model:c.model,messages:[...chat.messages,request]})}
    catch{return false}
  },[chat,c.model,c.models,continuation,writing,resumableAt,compoundResume])
  const [handoff,move]=useState<Draft>()
  useEffect(()=>{if(isTauri())void syncPermissions()},[])
  useLayoutEffect(()=>{if(review)setDrawer(false)},[review])
  const picker=useProjectPicker({locale,dismissMenu:()=>setDrawer(false),controller:{
    ...c,openProject:async(title,files)=>{
      const unsent=!chat?drafts.get(''):undefined
      const ok=await c.openProject(title,files)
      if(ok && unsent)move(unsent)
      return ok
    },
  }})
  useLayoutEffect(()=>{
    if(!handoff || !chat || !project)return
    if(drafts.get('')===handoff && intake.current?.restore(handoff))drafts.delete('')
    move(undefined)
  },[chat,project,handoff,drafts])
  function pin() {
    following.current=true
    const node = scroll.current
    if (node) node.scrollTop = node.scrollHeight
    setBehind(false)
  }
  useLayoutEffect(()=>{
    const tail=messages.at(-1)
    if(tail?.role==='assistant'&&messages.at(-2)?.datasets?.length&&
        (tail.state==='streaming'||following.current))pin()
  },[messages.length,messages.at(-1)?.state])
  // Opening a long request or plan is an explicit reading action. Keep
  // its heading in place when the thread's resize observer next fires.
  const holdPosition=useCallback(()=>{
    following.current=false
    requestAnimationFrame(()=>{
      const el=scroll.current
      if(!el)return
      following.current=el.scrollHeight-el.scrollTop-el.clientHeight<64
      setBehind(!following.current)
    })
  },[])
  function focus() { requestAnimationFrame(()=>editor.current?.focus({preventScroll:true})) }
  function navigate(id?:string,turn?:string) {
    if (navigationLocked) return
    setDrawer(false)
    if(id&&turn){
      following.current=false
      setSearchJump({chat:id,turn})
    }else setSearchJump(undefined)
    if (id) c.select(id)
    else c.create()
    if(!turn){pin();focus()}
  }
  const readPassage=useCallback((location:Reading|WebReading)=>{
    returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null
    read(location)
  },[])
  function closeReader(){
    read(undefined)
    requestAnimationFrame(()=>{
      if(returnFocus.current?.isConnected)returnFocus.current.focus({preventScroll:true})
      else focus()
    })
  }
  useLayoutEffect(()=>{read(undefined)},[chat?.id,chat?.selected,chat?.writingId])
  function openFile(file:Attachment) {
    if(isDocument(file))readPassage({file})
    else show({name:'file',file})
  }
  function close() {show(undefined); write('')}
  function toggleSidebar() { if (panel) setDrawer(!drawer); else collapse(!collapsed) }
  useLayoutEffect(()=>{
    document.documentElement.dir = locale==='he'?'rtl':'ltr'
    document.documentElement.lang = locale
    try { localStorage.setItem('ui_language',locale) } catch { /* Session-only preference. */ }
  },[locale])
  useLayoutEffect(()=>{
    if (!panel) setDrawer(false)
  },[panel])
  useLayoutEffect(()=>{
    if (!thread.current || !scroll.current) return
    pin()
    const observer = new ResizeObserver(()=>{
      if (following.current) pin()
    })
    observer.observe(thread.current)
    observer.observe(scroll.current)
    return ()=>observer.disconnect()
  },[chat?.id,empty])
  useLayoutEffect(()=>{
    if(!searchJump||chat?.id!==searchJump.chat)return
    const target=document.getElementById('sd-turn-'+searchJump.turn)
    const container=scroll.current
    if(target&&container&&thread.current?.contains(target)){
      following.current=false
      container.scrollTop+=target.getBoundingClientRect().top-container.getBoundingClientRect().top-12
      target.focus({preventScroll:true})
      setBehind(container.scrollHeight-container.scrollTop-container.clientHeight>=64)
    }else{pin();focus()}
    setSearchJump(undefined)
  },[searchJump,chat?.id,messages])
  useEffect(()=>{
    function shortcuts(event:KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing || dialog ||
          document.querySelector('dialog[open]:not(.sdDrawer)')) return
      const key = event.key.toLowerCase()
      if (key==='k') {
        event.preventDefault()
        if (panel) setDrawer(true)
        else collapse(false)
        const focusSearch=()=>{ search.current?.focus(); search.current?.select() }
        if (search.current) focusSearch()
        else requestAnimationFrame(focusSearch)
      } else if (key==='o' && event.shiftKey) {
        event.preventDefault()
        navigate()
      }
    }
    window.addEventListener('keydown',shortcuts)
    return ()=>window.removeEventListener('keydown',shortcuts)
  })
  const history = <History c={c} t={t} tools={tools?.(c,locale)} hide={toggleSidebar} navigate={navigate}
    locale={locale} openProject={picker.open} createProject={picker.create} switchInterface={()=>language(locale==='he'?'en':'he')}
    manage={(name,chat)=>{write(chat.title); show({name,chat})}}
    forget={()=>{setDrawer(false); show({name:'forget'})}} search={search} locked={locked} navigationLocked={navigationLocked}/>
  return <div className="sdChat" lang={locale} dir={locale==='he'?'rtl':'ltr'} data-split={preview&&!hideForApproval}>
    {sidebar && history}
    {panel && drawer && <Modal kind="sdDrawer" title={t.chats} t={t} close={()=>setDrawer(false)}>{history}</Modal>}
    <main className="sdConversation"
      onFocusCapture={event=>{if(!preview)projectOrigin.current=event.target}} aria-label={t.chats} data-project={project||!!messages.at(-1)?.buildProgress}>
      <div className="sdBar">
        {!sidebar && <>
          <button className="sdPanelButton" aria-label={t.show} title={t.show} onClick={toggleSidebar}>
            <PanelLeftOpen size={19}/>
          </button>
          <button aria-label={t.newChat} title={t.newChat} disabled={navigationLocked} onClick={()=>navigate()}><SquarePen size={18}/></button>
        </>}
        {!empty || project ? <h1 dir="auto" title={chat?.title}>{chat?.title || t.newChat}</h1> :
          !sidebar && <span className="sdLogo" dir="ltr">souldex.ai</span>}
        <div className="sdBarEnd">
          <LocalStatus locked={!!c.localOnly} refs={chat?.datasets} locale={locale}/>
          <button aria-label={memoryTitle} title={memoryTitle} disabled={locked||!!review}
            onClick={()=>show({name:'memory',query:''})}><BookOpen size={17}/></button>
          {preferences.length>0&&<button type="button" aria-label={preferenceTitle} title={preferenceTitle}
            onClick={()=>show({name:'preferences'})} disabled={locked||!!review}>
            <Bookmark size={16} aria-hidden/><span>{he?'העדפות':'Preferences'} · {preferences.length}</span>
          </button>}
          {!(small&&review)&&(preview || writing || !!chat?.versions.length) &&
            <button aria-label={panelTitle} title={preview?t.back:panelTitle} aria-pressed={preview}
              onClick={reader?closeReader:c.togglePreview}><PanelRight size={17}/><span>{panelTitle}</span></button>}
        </div>
        <ModelManager c={c} locale={locale} disabled={locked||!!review} open={modelsOpen} recordingMode={recordingMode}
          setOpen={open=>{setRecordingMode(false);showModels(open)}} onTranscript={async (value,mode,owner)=>{
            const accepted=await intake.current?.recording(value,mode,owner)
            if(accepted)focus()
            return accepted===true
          }}/>
      </div>
      <div className={'sdStage'+(empty?' sdWelcome':'')}>
        {empty ? <div className="sdGreeting"><SymbolMark/><h1>{chat?.datasets?.length?(he?'מה נבדוק בקבצים?':'What would you like to know?'):project?p.welcome:t.home}</h1></div> :
          <div className="sdScroller" ref={scroll} onScroll={e=>{
            const el=e.currentTarget
            following.current=el.scrollHeight-el.scrollTop-el.clientHeight<64
            setBehind(!following.current)
          }}>
            <div className="sdThread" ref={thread}>
              {messages.map((m,i)=>{
                const user = m.role==='user'
                const last = i===messages.length-1
                const streaming = m.state==='streaming'
                const typedLawData=m.data?.verification?.projective!==undefined||hasFractionalLaw(m.data)||m.data?.verification?.lawComposition!==undefined||hasSourceLaw(m.data)||hasRules(m.data)?m.data:undefined
                const projective=typedLawData&&verifiedProjective(typedLawData,chat?.id??'')
                const fractional=typedLawData&&verifiedFractionalLaw(typedLawData,chat?.id??'')
                const composed=typedLawData&&verifiedLawComposition(typedLawData,chat?.id??'')
                const sourceLaw=typedLawData&&verifiedSourceLaw(typedLawData,chat?.id??'')
                const crossSource=typedLawData&&verifiedCrossSourceLaw(typedLawData,chat?.id??'')
                const rules=typedLawData&&verifiedRules(typedLawData,chat?.id??'')
                const speech=typedLawData?(rules?rulesText(typedLawData,rules,locale):projective?projectiveText(projective,locale):fractional?fractionalLawText(fractional,locale):composed?compositionText(composed,locale):
                  sourceLaw?sourceLawText(sourceLaw,locale):crossSource?crossSourceText(crossSource,locale):''):m.content
                const savedData=m.data&&chat&&!streaming?savedDataProgress(chat,i):undefined
                const dataLabels=savedData?dataResumeLabels(savedData,locale):undefined
                const version = m.version ? chat?.versions.find(v=>v.id===m.version) : undefined
                const planned=!!m.buildProgress?.roadmap?.milestones?.length&&Array.isArray(m.buildProgress.passed)
                const viewing=!!version&&version.id===chat?.selected&&preview&&!reader&&!writing
                return <article id={'sd-turn-'+m.id} tabIndex={-1} onClickCapture={m.data?holdPosition:undefined} className={user?'sdQuestion':'sdResponse'} key={m.id}
                  aria-label={user?t.me:'SOULDEX'} aria-busy={streaming}>
                  {user ? <>
                    <Files items={m.attachments} t={t} open={openFile}/>
                    {m.content && (messages[i+1]?.buildProgress&&(m.content.length>700||m.content.split('\n').length>9)?
                      <ProjectRequest text={m.content} locale={locale} onExpand={holdPosition}/>:
                      <div className="sdBubble" dir="auto">{m.content}</div>)}
                  </> : <>
                    <div className="sdByline"><SymbolMark/>SOULDEX
                      {streaming&&messages[i-1]?.datasets?.length?<RunningTime started={chat?.updated} locale={locale}/>:null}
                      {m.data&&m.elapsedMs!==undefined&&<bdi className="sdRunTime" title={(he?'זמן התשובה':'Response time')+' · '+dataCount(m.elapsedMs,locale)+(he?' אלפיות השנייה':' ms')}>
                        {duration(m.elapsedMs,locale)}
                      </bdi>}
                      {m.data?.decision?.binding&&<bdi className="sdModelName">
                        {m.data.decision.binding==='model'?m.model:m.data.decision.binding==='reused'?
                          (he?'תנאים שנבדקו מחדש':'Rechecked terms'):(he?'חישוב ישיר':'Direct calculation')}
                      </bdi>}
                      {planned&&streaming&&last&&c.busy&&<span className="sdWorking" data-waiting={!!review}>
                        {review?(locale==='he'?'ממתין לאישור':'Awaiting approval'):(locale==='he'?'עובד מקומית':'Working locally')}
                      </span>}
                    </div>
                    {planned && <BuildSteps message={m} conversation={chat} version={version} locale={locale} disabled={locked||!!review} onExpand={holdPosition}
                      review={version&&{number:chat!.versions.indexOf(version)+1,open:viewing,show:()=>{
                        read(undefined)
                        if(viewing)c.togglePreview()
                        else c.chooseVersion(version.id)
                      }}}
                      resume={i===resumableAt&&canContinue?()=>{
                        if(c.send(continuation,[])){pin();focus()}
                      }:undefined}/>}
                    {typedLawData?<DataAnswer text={m.content} d={typedLawData} locale={locale} owner={chat?.id??''}/>:
                      m.libraryAnswer&&chat?<LibraryAnswer owner={chat.id} answer={m.libraryAnswer} chats={c.chats} locale={locale}/>:
                      m.web?.length?<WebAnswer message={m} locale={locale} open={readPassage} onExpand={holdPosition}/>:
                      m.content && (!m.datasetQuote||validDatasetQuote(m.datasetQuote,chat?.id??'')) && (m.sources?.length?
                      <DocumentAnswer message={m} messages={messages} locale={locale} open={readPassage}/>:
                      m.data?<DataAnswer text={m.content} d={m.data} locale={locale} owner={chat?.id??''}/>:<Markdown text={m.content} locale={locale}/>)}
                    {m.state==='done'&&m.identityAudit?.version===1&&(m.identityAudit.kind==='identity'||m.identityAudit.kind==='counterexample')&&m.identityAudit.work&&<details className="sdFactualAudit" onToggle={holdPosition}>
                      <summary>{he?'אימות מתמטי':'Mathematical verification'}</summary>
                      <small>{m.identityAudit.kind==='identity'?(he?'הפרש פולינומים שווה לאפס':'Exact zero polynomial'):(he?'דוגמה נגדית שנבדקה':'Exact counterexample')}</small>
                      {Number.isSafeInteger(m.identityAudit.work.historyCases)&&m.identityAudit.work.historyCases>0&&<small>{he?'דוגמאות קודמות שנבדקו מחדש':'Earlier examples rechecked'} {m.identityAudit.work.historyCases}</small>}
                      {Number.isSafeInteger(m.identityAudit.work.contacts)&&m.identityAudit.work.contacts>0&&<small>{he?'מגעי בחירת אסטרטגיה של SOUL':'SOUL strategy selection contacts'} {m.identityAudit.work.contacts}</small>}
                    </details>}
                    {m.state==='done'&&m.factualAudit?.version===1&&m.factualAudit.risk!=='ordinary'&&<details className="sdFactualAudit" onToggle={holdPosition}>
                      <summary>{he?'בדיקת טענות':'Claim review'}</summary>
                      <small>{he?'נתמך בקטע מקור':'Passage-supported'} {m.factualAudit.counts.source} · {he?'חישוב מדויק':'Exact calculation'} {m.factualAudit.counts.computed} · {he?'טרם אומת':'Provisional'} {m.factualAudit.counts.provisional} · {he?'הושמט':'Omitted'} {m.factualAudit.counts.omitted}</small>
                      {m.factualAudit.revised&&<small>{he?'התשובה עברה עריכה נוספת של המודל.':'The model made an additional editorial revision.'}</small>}
                    </details>}
                    {dataLabels&&<small className="sdDataPending">{dataLabels.status}</small>}
                    {dataResume?.i===i&&dataLabels&&<button type="button" className="sdPrimary sdDataResume"
                      disabled={locked||!!review} onClick={()=>{if(c.send(continuation,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{dataLabels.action}
                    </button>}
                    {(m.state==='done'||savedData)&&m.data&&<DataView d={m.data} locale={locale} owner={chat?.id??''}
                      sources={locked||!chat?.datasets?.length||!sameGrants(messages[i-1],chat.datasets)?noSources:chat.datasets}/>}
                    {m.state==='done'&&m.datasetQuote&&chat&&<DatasetQuoteView receipt={m.datasetQuote} owner={chat.id} locale={locale}
                      sources={locked||!chat.datasets?.length||!sameGrants(messages[i-1],chat.datasets)?noSources:chat.datasets}/>}
                    {m.state==='done'&&m.illustration&&chat&&
                      <IllustrationView illustration={m.illustration} locale={locale} owner={chat.id}/>}
                    {m.state==='done'&&m.imageEdit&&<ImageEditView edit={m.imageEdit} locale={locale}/>}
                    {m.state==='done'&&m.photo&&<PhotoView photo={m.photo} locale={locale}/>}
                    {!planned&&m.state==='stopped' && <small>{t.stopped}</small>}
                    {!planned&&m.state==='error' && <small className="sdInterrupted"><CircleAlert size={15}/>{t.incomplete}</small>}
                    {i===compoundResume?.i&&<button type="button" className="sdWebResume" disabled={locked||!!review}
                      onClick={()=>{if(c.send(continuation,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{he?'המשך המשימה':'Continue task'}
                    </button>}
                    {last&&m.pendingQuoteReport&&!m.reportAbandoned&&chat&&m.pendingQuoteReport.owner===chat.id&&
                      sameCitationScope(chat.datasets,messages[i-1]?.datasets)&&<button type="button" className="sdWebResume" disabled={locked||!!review}
                      onClick={()=>{if(c.send(continuation,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{he?'המשך שמירת הציטוטים':'Continue saving quotations'}
                    </button>}
                    {last&&packageResume&&<button type="button" className="sdWebResume" disabled={locked||!!review}
                      onClick={()=>{if(c.send(continuation,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{he?'המשך הפקודה':'Continue command'}
                    </button>}
                    {last&&resumeResearch&&<button type="button" className="sdWebResume" disabled={locked||!!review}
                      onClick={()=>{if(c.send(resumeResearch,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{locale==='he'?'המשך מהמקורות שנשמרו':'Continue from saved sources'}
                    </button>}
                    {m.writing && <WritingCard doc={m.writing} controller={reader?{...c,showWriting:id=>{read(undefined);c.showWriting(id)}}:c} locale={locale}/>}
                    {m.state==='done'&&m.check&&<p className="sdTextCheck" role="note" dir="auto">{m.check}</p>}
                    {version&&!planned && <button className="sdProject" disabled={locked} onClick={()=>{read(undefined);c.chooseVersion(version.id)}}>
                      <PanelsTopLeft size={19}/>
                      <span><bdi>{version.title}</bdi><small>{t.openBuild} · {locale==='he'?'גרסה':'Version'} {chat!.versions.indexOf(version)+1}</small></span>
                      <ArrowUpRight size={17}/>
                    </button>}
                    {!planned&&i===resumableAt&&canContinue&&<button type="button" className="sdPrimary sdProjectContinue"
                      disabled={locked||!!review} onClick={()=>{if(c.send(continuation,[])){pin();focus()}}}>
                      <Play size={14} aria-hidden/>{he?'המשך העבודה':'Continue building'}
                    </button>}
                  </>}
                  {!streaming && <div className="sdMessageActions" role="group"
                    aria-label={(locale==='he'?'פעולות להודעה ':'Actions for message ')+(i+1)}>
                    {(m.content||typedLawData) && <CopyButton text={()=>m.datasetQuote&&!typedLawData?datasetQuoteCopy(m.datasetQuote,m.content,locale,chat?.id??''):readableAnswer(messages,m,locale,chat?.id)} label={t.copy} locale={locale}/>}
                    {speech && isTauri() && (user || m.state==='done') &&
                      <ReadAloud key={chat?.id} text={speech} locale={locale}/>}
                    {user && chat && !chat.origin && c.setPin && canPin(m) &&
                      <button aria-pressed={!!m.pin} aria-label={m.pin?forgetPreference:localPreference(m)?saveLocalPreference:savePreference}
                        title={m.pin?forgetPreference:localPreference(m)?saveLocalPreference:savePreference}
                        disabled={locked||!!review||!m.pin&&preferenceCount(preferences,m)>=maxPreferences}
                        onClick={()=>c.setPin?.(chat.id,m.id,!m.pin)}>
                        <Bookmark size={15} aria-hidden fill={m.pin?'currentColor':'none'}/>
                      </button>}
                    {user && !m.datasets?.length && !privateLibraryTurn(m) && <button aria-label={t.edit} title={t.edit} disabled={locked}
                      onClick={()=>{write(m.content); show({name:'edit',message:m})}}><Pencil size={15}/></button>}
                    {!m.datasets?.length&&!m.data&&!messages[i-1]?.datasets?.length&&!privateLibraryTurn(m)&&!(m.role==='assistant'&&privateLibraryTurn(messages[i-1]))&&<button aria-label={t.branch} title={t.branch} disabled={locked}
                      onClick={()=>{c.branch(m.id); focus()}}><GitBranch size={16}/></button>}
                    {!user && !messages[i-1]?.datasets?.length && !m.undo && !m.taskStatusOf && last && messages[i-1]?.role==='user' && <button aria-label={t.retry} title={t.retry} disabled={locked || !privateLibraryTurn(messages[i-1])&&!c.models.includes(c.model)}
                      onClick={()=>{c.regenerate(); pin()}}><RotateCcw size={16}/></button>}
                  </div>}
                </article>
              })}
            </div>
          </div>}
        <div className="sdFoot">
          {!empty && behind && <button className="sdLatest" aria-label={t.latest} title={t.latest}
            onClick={pin}><ArrowDown size={17}/></button>}
          {/* The composer stays in place when the saved conversation opens at launch and when
              the first message starts a conversation, so the caret and new text stay too. */}
          <Composer key={c.composer} openModels={c.configureModel?()=>{setRecordingMode(false);showModels(true)}:undefined}
            openRecording={c.configureModel?()=>{setRecordingMode(true);showModels(true)}:undefined} stopControl={stopControl} locale={locale} project={project} intake={intake} drafts={drafts} t={t} editor={editor}
            c={{...c,send:(text,files,...args)=>{
              const background=!files?.length&&!locked?backgroundProjectRequest(c.active,text):undefined
              if(background){
                show({name:'project-jobs',...background})
                return true
              }
              if(!files?.length&&!locked&&watchQuestion(text)){
                show({name:'watch'})
                return true
              }
              const query=!files?.length&&!locked?libraryQuery(text):undefined
              if(query===undefined)return c.send(text,files,...args)
              show({name:'memory',query})
              return true
            }}}
            open={openFile} openProject={sidebar?undefined:picker.open} reading={reading} setReading={setReading} pin={pin}/>

        </div>
      </div>
    </main>
    {picker.picker}
    {preview && <div ref={projectPane} className="sdPreview" hidden={hideForApproval}>{reader?<SourceReader reading={reader} locale={locale} close={closeReader}
      attachTable={locked?undefined:async(name,csv)=>{
        const accepted=await intake.current?.reviewedTable(name,csv,chat?.id??'')
        if(accepted)closeReader()
        return !!accepted
      }}/>:writing?<WritingPane doc={writing} controller={c} locale={locale}/>:<Preview controller={c} locale={locale} addText={locked?undefined:text=>{
      intake.current?.preview(text)
      if(small)c.togglePreview()
    }}/>}</div>}
    {dialog?.name==='watch'&&<Modal title={he?'שינויים במקורות שבמעקב':'Monitored source changes'} t={t} close={close} kind="sdLibraryDialog">
      <div className="sdLibrary"><Background c={c} locale={locale} report/></div>
    </Modal>}
    {dialog?.name==='project-jobs'&&<Modal title={he?'בדיקת פרויקט ברקע':'Background project check'} t={t} close={close} kind="sdLibraryDialog">
      <ProjectJobs c={c} locale={locale} autoReview report={dialog.report}/>
    </Modal>}
    {dialog?.name==='memory'&&<Modal title={memoryTitle} t={t} close={close} kind="sdLibraryDialog">
      <Library key={chat?.id} c={c} locale={locale} initial={dialog.query}/>
    </Modal>}
    {dialog?.name==='preferences' && <Modal t={t} title={preferenceTitle} close={close}>
      <p>{he?'ההעדפות משמשות לתשובות במחשב הזה. ההעדפות שמסומנות לשיחה הזו משמשות בה בלבד. הסרת העדפה משאירה את ההודעה המקורית בשיחה.':
        'These notes guide replies on this Mac. Preferences marked for this conversation apply here. Removing one keeps the original message in its chat.'}</p>
      {preferences.length?<ul className="sdPreferences">{preferences.map(p=>
        <li key={p.owner+p.turn}>
          {p.local&&<small className="sdPreferenceScope">{he?'השיחה הזו':'This conversation'}</small>}
          <button className="sdPreferenceText" dir="auto" disabled={locked} title={he?'פתיחת שיחת המקור':'Open source chat'}
            onClick={()=>{close();navigate(p.owner)}}>{p.text}</button>
          <button aria-label={forgetPreference} title={forgetPreference} disabled={locked}
            onClick={()=>c.setPin?.(p.owner,p.turn,false)}><BookmarkMinus size={17} aria-hidden/></button>
        </li>)}</ul>:<p role="status">{he?'אין העדפות שמורות.':'No saved preferences.'}</p>}
      {c.error&&<p role="alert">{c.error}</p>}
    </Modal>}
    {dialog?.name==='forget' && <Modal t={t} title={t.forget} close={close}>
      <p>{t.forgetHelp}</p>
      <div className="sdButtons">
        <button onClick={close} data-focus>{t.cancel}</button>
        <button className="sdDelete" disabled={locked} onClick={()=>{c.forgetLearning();close()}}>{t.forget}</button>
      </div>
    </Modal>}
    {dialog?.name==='file' && <Modal t={t} title={dialog.file.name} close={close} kind="sdFileDialog">
      <div className="sdFileInfo"><small dir="ltr">{fileSize(dialog.file)}</small>
        <CopyButton locale={locale} text={dialog.file.text} label={t.copyFile} showLabel/></div>
      <pre dir="auto" tabIndex={0}>{dialog.file.text}</pre>
    </Modal>}
    {dialog?.name==='delete' && <Modal t={t} title={t.deleteTitle} close={close}>
      <bdi>{dialog.chat.title}</bdi><p>{t.deletion}</p>
      <div className="sdButtons">
        <button onClick={close} data-focus>{t.cancel}</button>
        <button className="sdDelete" disabled={locked} onClick={()=>{
          drafts.delete(dialog.chat.id)
          c.remove(dialog.chat.id)
          close()
        }}>{t.remove}</button>
      </div>
    </Modal>}
    {(dialog?.name==='rename' || dialog?.name==='edit') &&
      <Modal t={t} close={close} title={dialog.name==='edit'?t.edit:t.renameTitle} kind={dialog.name==='edit'?'sdFileDialog':''}>
        <form onSubmit={event=>{
          event.preventDefault()
          if (locked || !value.trim()) return
          if (dialog.name==='edit') {
            if (value.length>24000) return
            c.edit(dialog.message.id,value)
            setDrawer(false)
            pin()
          } else c.rename(dialog.chat.id,value.trim())
          close()
        }}>
          {dialog.name==='edit' ? <>
            <textarea aria-label={t.edit} rows={6} dir="auto" value={value} data-focus
              onChange={event=>write(event.target.value)}/>
            <p>{value.length>24000?t.promptLimit:locale==='he'?'השינוי יישלח בשיחה חדשה. השיחה הנוכחית תישמר.':'The edit starts a new conversation and keeps this one intact.'}</p>
          </> :
            <input aria-label={t.title} value={value} maxLength={64} dir="auto" data-focus
              onFocus={event=>event.target.select()} onChange={event=>write(event.target.value)}/>}
          <div className="sdButtons">
            <button type="button" onClick={close}>{t.cancel}</button>
            <button className="sdPrimary" type="submit"
              disabled={locked || !value.trim() || value.length>24000 || (dialog.name==='edit'&&!c.models.includes(c.model))}>
              {dialog.name==='edit'?t.editSubmit:t.save}
            </button>
          </div>
        </form>
      </Modal>}
  </div>
}
