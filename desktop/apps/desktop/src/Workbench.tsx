import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  ArrowUp, ChevronDown, History, ChartNoAxesColumn, Check, Circle, CircleAlert, CircleHelp, CirclePause, Cpu, Folder, Globe2, Menu, Monitor, PanelRight,
  Paperclip, Pause, PencilLine, Plus, Search, Settings2, ShieldCheck, Square, X,
} from 'lucide-react'
import { Attachments } from './Attachments'
import { catalog, submitRevision, type WorkspaceProps } from './WorkspaceHost'
import { DraftButton, LocalDraft, draftLabels } from './LocalDraft'
import { useLocalDraft } from './useLocalDraft'
import { ProjectPicker, type Project } from './ProjectPicker'
import { RevisionLink, RevisionReview } from './RevisionReview'
import { RecallComparison } from './RecallComparison'
import { useSuggestion, type ReviewDialog } from './useSuggestion'
import { RecallPanel } from './RecallPanel'
import { CopyEditor } from './CopyEditor'
import { Memory } from './Memory'
import { RetryReview, RulesCopy, canCopyRules, interrupted, retryAction } from './RetryReview'
import { MemoryAdvisory, MemorySnapshot } from './MemorySnapshot'
import { TaskSearch } from './TaskSearch'
import { ModePicker } from './ModePicker'
import { sameSites, type Correction } from './ExpectationEdit'
import { SavedFiles, savedLabels, sameConflict, sameInconsistency } from './SavedFiles'
import { sameQuestion, grouped, type Answer } from './ExampleAnswer'
import { words } from './copy'
import { active, effectOf, reference, sameReference, scoped, useEngine, type AttachedFiles, type Editable, type Effect, type Fact, type Locale, type Task } from './engine'
import { checkFeedback, Diff, Evidence, FileScope, Metadata, Readings, Timeline } from './Panes'
import { Report } from './Report'
import { filenamePractice, labelPractice, repairSamples, type RepairSample } from './repairSamples'
import './styles.css'

type Modal = ReviewDialog | { kind:'copy';task:Task;editable?:Editable } | {kind:'forget'; fact:Fact} | {kind:'edit'; fact:Fact}
  | {kind:'saved';task:Task} | {kind:'localDraft';closing:boolean}
  | {kind:'search'|'projects'|'settings'|'input'|'note'|'nav'|'inspector'|'mode'|'demo'}
const tabs=['execution','changes','evidence'] as const
type Tab=typeof tabs[number]

function Dialog({name,drawer,onClose,children,close}:{name:string;drawer?:string;onClose:()=>void;children:ReactNode;close:string}) {
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const node=ref.current!
    const before=document.activeElement as HTMLElement|null
    node.showModal()
    return ()=>{node.close();before?.focus()}
  },[])
  return <dialog className={drawer} aria-label={name} ref={ref} onCancel={e=>{e.preventDefault();onClose()}}
    onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
    <div className="shell">
      <header className="row"><h2>{name}</h2><button type="button" className="icon" onClick={onClose} aria-label={close}><X size={19}/></button></header>
      {children}
    </div>
  </dialog>
}

export function Workbench({project,initial,switchTo,pendingProject}:WorkspaceProps) {
  const [locale,setLocale]=useState<Locale>(()=>localStorage.getItem('ui_language')==='he'?'he':'en')
  const t=words(locale)
  const [projects,setProjects]=useState<Project[]>([])
  const [catalogPending,setCatalogPending]=useState(false)
  const [catalogFault,setCatalogFault]=useState<string>()
  const named=project.id!=='local'
  const projectLabel=named?project.name||project.id:t.local
  const [selected,setSelected]=useState<string|null>(initial?.selected??null)
  const [draft,setDraft]=useState(initial?.draft??'')
  const [files,setFiles]=useState<AttachedFiles|undefined>(initial?.files)
  const [link,setLink]=useState(initial?.link)
  const revision=link?.source
  const [demo,setDemo]=useState(initial?.demo??false)
  const [noModel,setNoModel]=useState(initial?.noModel??false)
  const [requestError,setRequestError]=useState(false)
  const [note,setNote]=useState('')
  const [tab,setTab]=useState<Tab>('execution')
  const [returnTo,setReturnTo]=useState<{request:string;origin:string}>()
  const [reports,setReports]=useState(false)
  const [modal,setModal]=useState<Modal>()
  const [copyDirty,setDirty]=useState(false)
  const [answer,setAnswer]=useState<Answer>('')
  const [correction,setCorrection]=useState<Correction>({side:'primary',value:''})
  const fileChanges=copyDirty||!!correction.value
  const dirty=fileChanges||!!answer
  const [guardFailed,setGuardFailed]=useState(false)
  const [discard,setDiscard]=useState(false)
  const dismissCopy=()=>{
    setDirty(false)
    setAnswer('')
    setCorrection({side:'primary',value:''})
    setDiscard(false)
    setModal(undefined)
  }
  const engine=useEngine(project.id,selected)
  const {snapshot,connected,executing,pending}=engine
  const composer=useRef<HTMLTextAreaElement>(null)
  const content=useRef<HTMLDivElement>(null)
  const runtime=snapshot?.runtime
  const missingModel=connected&&runtime?.available===false
  const host=runtime?.host
  const tasks=snapshot?.tasks||[]
  const recent=useMemo(()=>snapshot?.tasks.slice(0,snapshot.recent_count)??[],[snapshot])
  const task=tasks.find(item=>!item.summary&&item.id===(selected??snapshot?.focus))
  const loadingTask=!!selected&&!task
  const sidebar=task&&!recent.some(row=>row.id===task.id)?[task,...recent]:recent
  const isRunning=task && active(task)
  const canCancel=!!task && !['cancelled','complete','unchanged'].includes(task.state)
  const disabled=!connected || !!pending
  const creating=pending==='create'
  const hasDraft=!!draft||!!files||demo
  const action=task && !task.reuse_withdrawn ? effectOf(task) : undefined
  const issue=task&&checkFeedback(task,t)
  const saved=useLocalDraft({
    workspace:project.id,locale,initialToken:initial?.savedToken,value:{draft,files,link,demo,noModel},
    visible:modal?.kind==='localDraft',otherDirty:!!pendingProject,
    accept:(value,restore)=>{
      setDraft(value.draft)
      setFiles(value.files)
      setLink(value.link)
      setDemo(value.demo)
      setNoModel(value.noModel)
      setRequestError(false)
      setModal(undefined)
      if(restore){setReports(false);setSelected('');setTab('execution')}
      focus()
    },
  })
  const openDraft=(closing=false)=>{
    if(!creating&&!modal)setModal({kind:'localDraft',closing})
  }
  useLayoutEffect(()=>{
    const warn=()=>{
      if(!saved.guarded)void saved.retryGuard()
      if(modal?.kind==='localDraft')setModal({kind:'localDraft',closing:true})
      else if(saved.guarded||saved.guardFailed)openDraft(true)
    }
    window.addEventListener('souldex-close-composer',warn)
    return ()=>window.removeEventListener('souldex-close-composer',warn)
  },[saved.guarded,saved.guardFailed,saved.retryGuard,creating,modal])

  useLayoutEffect(()=>{
    if(!isTauri())return
    let active=true
    void invoke('editor_guard',{dirty}).then(()=>{if(active)setGuardFailed(false)},()=>{if(active)setGuardFailed(true)})
    return ()=>{active=false}
  },[dirty])
  useLayoutEffect(()=>{
    if(!dirty)return
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true}
    const closing=()=>{if(pending!=='branch')setDiscard(true)}
    window.addEventListener('beforeunload',warn)
    window.addEventListener('souldex-close-copy',closing)
    return ()=>{
      window.removeEventListener('beforeunload',warn)
      window.removeEventListener('souldex-close-copy',closing)
    }
  },[dirty,pending])

  useLayoutEffect(()=>{
    document.documentElement.lang=locale
    document.documentElement.dir=locale==='he'?'rtl':'ltr'
    localStorage.setItem('ui_language',locale)
  },[locale])
  useEffect(()=>{content.current?.scrollTo(0,0)},[task?.id,tab])
  const chooseProject=(next:Project)=>{
    if(next.id===project.id){setModal(undefined);return}
    switchTo(next,{draft,files,link,demo,selected,noModel,savedToken:saved.savedToken})
  }
  const openProjects=async(name?:string)=>{
    if(catalogPending||pending||executing)return
    if(name===undefined)setModal({kind:'projects'})
    setCatalogPending(true)
    setCatalogFault(undefined)
    try{
      const result=await catalog(name)
      setProjects(result.projects)
      if(result.created)chooseProject(result.created)
    }catch(err){setCatalogFault(err instanceof Error && err.message!=='protocol'?err.message:t.projectError)}
    finally{setCatalogPending(false)}
  }
  const close=()=>{
    if(modal?.kind==='localDraft'&&saved.busy)return
    if(pending==='rules_copy'||(modal?.kind==='projects'&&catalogPending)||(modal?.kind==='recall'&&pending==='reuse'))return
    if(modal?.kind==='copy'||modal?.kind==='saved'){
      if(pending==='branch')return
      if(discard){setDiscard(false);return}
      if(dirty){setDiscard(true);return}
    }
    dismissCopy()
  }
  const focus=()=>requestAnimationFrame(()=>composer.current?.focus())
  const choose=(id:string)=>{
    setReturnTo(undefined)
    setReports(false); setSelected(id); setTab('execution'); close()
    if (!id) focus()
  }

  const attach=()=>{if(!creating)setModal({kind:'input'})}
  const tryLocalRepair=(sample:RepairSample)=>{
    if(files || draft || demo || pending)return
    setRequestError(false)
    setFiles(repairSamples[sample])
    setLink(undefined)
    setNoModel(true)
    setDraft(({timecode:t.timeGoal,labels:t.labelsGoal,tariff:t.tariffGoal,initials:t.initialsGoal,bounds:t.boundsGoal,filenames:t.filenameGoal})[sample])
    choose('')
  }
  // Only the untouched built-in examples can switch lessons. An upload,
  // restored draft or edited goal never acquires this shortcut.
  const lesson=files===labelPractice||files===repairSamples.labels?
    {partial:labelPractice,complete:repairSamples.labels,goal:t.labelsGoal,exercise:t.labelPracticeGoal,
      full:t.labelPracticeFull,missing:t.labelPracticeMissing}:
    {partial:filenamePractice,complete:repairSamples.filenames,goal:t.filenameGoal,exercise:t.practiceGoal,
      full:t.practiceFull,missing:t.practiceMissing}
  const practice=files===lesson.partial
  const canSwitchSample=!task&&!pending&&!link&&noModel&&(
    (practice&&draft===lesson.exercise)||(files===lesson.complete&&draft===lesson.goal))
  const switchSample=()=>{
    if(!canSwitchSample)return
    setRequestError(false)
    setFiles(practice?lesson.complete:lesson.partial)
    setDraft(practice?lesson.goal:lesson.exercise)
  }
  const setInput=(input?:AttachedFiles)=>{
    setRequestError(false)
    setFiles(input)
    setLink(undefined)
    if(demo)setDraft('')
    setDemo(false)
    choose('')
  }
  const example=()=>{
    if(creating)return
    if((noModel||hasDraft) && modal?.kind!=='demo'){setModal({kind:'demo'});return}
    setNoModel(false)
    setFiles(undefined)
    setLink(undefined)
    setRequestError(false)
    setDemo(true)
    setDraft(t.example)
    choose('')
  }
  const begin=async ()=>{
    const goal=draft.trim()
    if(!goal || disabled) return
    if(!files && (!demo || noModel)) {attach();return}
    // Preserve the saved request identity across a restart even if the UI
    // language has changed. Editing the draft detaches that exact save.
    const requestLocale=saved.savedToken&&link?.submission?link.submission.locale:locale
    const create={op:'create' as const,goal,locale:requestLocale}
    const submission=link&&files?submitRevision(link,goal,requestLocale,noModel):undefined
    if(link&&submission!==link.submission)setLink({...link,submission})
    const request=files ? {...create,input:files,...(noModel?{no_model:true as const}:{}),
      ...(submission&&revision?{revision,draft_id:submission.id}:{})} : create
    const payload={...request,...(named?{workspace:project.id}:{}),view:selected===null?{}:{focus:selected}}
    if(new TextEncoder().encode(JSON.stringify(payload)).length+1 > 512*1024) {
      setRequestError(true)
      return
    }
    setRequestError(false)
    const result=await engine.run(request)
    if (result) {
      const fresh=result.tasks.find(item=>item.id===result.created_id)
      if(fresh) {setDraft('');setFiles(undefined);setLink(undefined);setDemo(false);setNoModel(false);choose(fresh.id)}
    }
  }
  const canEdit=task?.target && !task.reuse_withdrawn && ['draft','blocked','failed','paused','review','complete','unchanged'].includes(task.state)
  const reopen=task&&canEdit&&!task.manual&&!disabled ? ()=>setModal({kind:'saved',task}):undefined
  const sameSnapshot=modal?.kind==='saved' && task && task.id===modal.task.id &&
    task.base===modal.task.base && task.attempt===modal.task.attempt &&
    task.state===modal.task.state && canEdit && !task.manual && sameReference(task.revision,modal.task.revision) &&
    task.artifact===modal.task.artifact && sameQuestion(task.question,modal.task.question) &&
    task.no_model===modal.task.no_model && sameInconsistency(task.inconsistency,modal.task.inconsistency) &&
    sameConflict(task.conflict,modal.task.conflict) && sameSites(task.expectation_sites,modal.task.expectation_sites)
  const acceptFiles=(next:AttachedFiles)=>{
    if(!sameSnapshot||!task||disabled)return
    setNoModel(!!task.no_model||noModel)
    setRequestError(false)
    setDemo(false)
    setFiles(next)
    setLink({source:reference(task)})
    setDraft(task.title)
    setReports(false);setSelected('');setTab('execution')
    dismissCopy();focus()
  }
  const canRecall=named&&task?.target&&!task.manual&&['draft','paused','failed','blocked'].includes(task.state)
  const review=modal?.kind==='action'||modal?.kind==='recall'?modal:undefined
  const suggestion=useSuggestion<Exclude<Modal,ReviewDialog>>(project.id,task,engine,review,setModal)
  const {needsReview,stale:staleScope,ready,blocked}=suggestion
  const missingProof=needsReview && blocked || !!review?.revisionHold
  const revising=modal?.kind==='action' && !!modal.task.revision && ['run','resume'].includes(modal.op)
  const revisionPanel=(row:Task,approval=false)=>
    <RevisionReview key={[row.id,row.base,row.state,row.attempt].join('/')}
      task={row} previous={tasks.find(item=>item.id===row.revision?.id)} workspace={project.id} locale={locale}
      disabled={disabled||(approval&&staleScope)}
      holdApproval={approval?hold=>setModal(m=>m?.kind==='action'&&m.task===row?{...m,revisionHold:hold}:m):undefined}
      onOrigin={approval?undefined:id=>{choose(id);setTab('evidence')}}/>
  const comparison=ready && <RecallComparison locale={locale} comparison={review?.comparison}
    status={review?.comparing?'loading':review?.comparison?'ready':'idle'}
    disabled={blocked} onOpen={()=>void suggestion.compare()}/>
  const findFix=()=>{
    if(task&&canRecall&&!disabled)return suggestion.open({kind:'recall',task})
  }
  const reuse=async()=>{
    if(blocked||modal?.kind!=='recall'||!modal.recall?.ticket)return
    const {id,digest,ticket}=modal.recall
    const result=await engine.run({op:'reuse',id,digest,ticket})
    if(result?.created_id){dismissCopy();setSelected(result.created_id);setTab('execution')}
  }
  const editCopy=async ()=>{
    if(!task || !canEdit || disabled)return
    const request:Modal={kind:'copy',task}
    setDirty(false)
    setDiscard(false)
    setModal(request)
    const result=await engine.run({op:'source',id:task.id,digest:task.base})
    if(result?.editable)setModal(m=>m===request?{...request,editable:result.editable}:m)
  }
  const copyWithdrawn=modal?.kind==='copy' && !!modal.task.reuse &&
    (!task || task.id!==modal.task.id || !!task.reuse_withdrawn || task.state!==modal.task.state || !connected)
  const saveCopy=async (replacement:string)=>{
    if(modal?.kind!=='copy'||disabled||copyWithdrawn||!modal.editable)return
    const {id,digest}=modal.editable
    const response=await engine.run({op:'branch',id,digest,replacement})
    const fresh=response?.tasks.find(x=>x.id===response.created_id && x.manual && x.parent_id===id)
    if(fresh){
      dismissCopy()
      setReports(false)
      setSelected(fresh.id)
      setTab('execution')
    }
  }
  const open=(op:Effect)=>{
    if(task)return suggestion.open({kind:'action',task,op})
  }
  const retry=modal?.kind==='action' && modal.op==='run' && interrupted(modal.task)
  const copyRules=async()=>{
    if(!task || modal?.kind!=='action' || !['run','resume'].includes(modal.op) ||
      !canCopyRules(task) || staleScope || disabled)return false
    const {id,base,attempt,state}=task
    const result=await engine.run({op:'rules_copy',id,digest:base,attempt,state})
    if(!result?.created_id)return false
    // Leave the next-task composer, unsent attachments and its mode intact.
    dismissCopy()
    setSelected(result.created_id)
    setTab('execution')
    setReports(false)
    return true
  }
  const rulesAlternative=modal?.kind==='action'&&['run','resume'].includes(modal.op)&&canCopyRules(modal.task)&&
    <RulesCopy locale={locale} disabled={disabled||staleScope} create={copyRules}/>
  const confirm=async ()=>{
    if(!modal||disabled||missingProof||staleScope)return
    const request=modal
    if(request.kind==='note'||request.kind==='edit') {
      const text=note.trim()
      if(!text)return
      const result=await engine.run(request.kind==='edit'?{op:'revise',id:request.fact.id,text}:{op:'remember',text})
      if(result){
        setNote('')
        setModal(current=>current===request?undefined:current)
      }
      return
    }
    close()
    if(request.kind==='action') {
      await engine.run(scoped(request.task,request.op))
    } else if(request.kind==='forget') {
      await engine.run({op:'forget',id:request.fact.id})
    }
  }

  const showSearch=()=>setModal({kind:'search'})
  useEffect(()=>{
    const shortcut=(e:KeyboardEvent)=>{
      if(modal || e.isComposing || e.repeat || e.altKey || e.shiftKey || !(e.metaKey||e.ctrlKey))return
      if(!['KeyK','KeyN','KeyO','KeyS','Digit1','Digit2','Digit3'].includes(e.code))return
      e.preventDefault()
      if(e.code==='KeyK')showSearch()
      else if(e.code==='KeyN')choose('')
      else if(e.code==='KeyO')attach()
      else if(e.code==='KeyS')openDraft()
      else {setReports(false);setTab(tabs[Number(e.code.slice(-1))-1])}
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[modal,creating])
  // Retrying the unchanged test would reproduce the same contradiction.
  // Keep the explicit retry available while leading with the two locations.
  const inspectPair=!!(task?.inconsistency||task?.conflict)
  const showPrimary=()=>{
    if(inspectPair){reopen?.();return}
    if(!task || !action)return
    if(action==='export' && tab!=='changes') {setTab('changes');close();return}
    open(action)
  }
  const primary=inspectPair?(task?.conflict?t.testConflict.bothTests:t.testConflict.inspect):action==='export' && tab!=='changes'? t.review : action==='run'?
    (task?.state==='failed'||task?.state==='blocked'?t.restart:t.approve):
    action==='resume'?t.resume:action?t.actions[action]:''
  const actionDisabled=disabled || (!!executing && (action==='run'||action==='resume'))
  const status=(!connected ? (engine.fault?t.disconnected:t.connecting):t.connected)
  const indicator=connected?'on':''
  const state=task?.question?(grouped(task.question)?t.exampleQuestion.batchStatus:t.exampleQuestion.status):task?t.states[task.state]||t.unknown:t.taskOnly
  const attention=task && ['blocked','failed','draft','review'].includes(task.state)
  const busyStart=task && executing===task.id && !isRunning && !['complete','review'].includes(task.state)
  const agreement=(effect:Effect)=>effect==='export'?t.exportApproval:effect==='undo'?t.undoApproval:
    effect==='cancel'?t.cancelApproval:modal?.kind==='action'&&modal.task.manual?t.verifyBody:
    modal?.kind==='action'&&modal.task.no_model?t.noModelApproval:t.localApproval

  const reuseAction=canEdit&&task&&!task.manual&&!task.conflict&&!task.inconsistency&&!task.question&&
    <button className="textLink" disabled={!reopen} onClick={reopen}>
      <Paperclip size={15} aria-hidden/>{savedLabels[locale].open}</button>
  const nav=<>
    <div className="brand" dir="ltr">souldex.ai</div>
    <button className="workspaceName row" aria-label={t.switchProject} title={projectLabel} disabled={!!pending||!!executing||catalogPending} onClick={()=>void openProjects()}>
      <Monitor size={17}/><bdi>{projectLabel}</bdi><ChevronDown size={16}/>
    </button>
    <button className="primary new" onClick={()=>choose('')}><Plus size={19}/>{t.newTask}</button>
    <section className="projects"><h4>{t.projects}</h4>
      <button disabled={creating} onClick={()=>{const found=tasks.find(x=>x.target);if(found)choose(found.id);else attach()}} className="project" aria-current={!reports && (task?!!task.target:!demo)}><Folder size={18}/>{t.localFiles}</button>
      <button disabled={creating} onClick={()=>{const found=tasks.find(x=>!x.target);if(found)choose(found.id);else example()}} className="project" aria-current={!reports && (task?!task.target:demo)}><Folder size={18}/>{t.sandbox}</button>
      <button onClick={()=>{setReports(true);close()}} className="project" aria-current={reports}><ChartNoAxesColumn size={18}/>{t.reports}<small dir="ltr">M1</small></button>
    </section>
    <div className="recent">
      <div className="row recentHead"><h4>{t.recent}</h4><button className="taskFinder" aria-label={t.findTask} aria-keyshortcuts="Meta+k Control+k" title={t.findTask} onClick={showSearch}><Search size={15}/><kbd dir="ltr">⌘K</kbd></button></div>
      {!tasks.length && <p className="muted">{t.empty}</p>}
      {sidebar.map(item=><button key={item.id} aria-current={!reports && item.id===task?.id} onClick={()=>choose(item.id)}>
        {item.id===task?.id&&task.question?<CircleHelp size={16}/>:
          ['complete','unchanged','review'].includes(item.state)? <Check size={16}/> : item.state==='paused'? <CirclePause size={15}/> :
          ['failed','blocked'].includes(item.state) ? <CircleAlert size={15}/> : <Circle size={13} className={active(item)?'pulse':''}/>}
        <span><bdi>{item.title}</bdi><small>{item.manual?(item.reuse?t.reused:t.myEdit)+' · ':item.no_model?t.noInference+' · ':''}{t.states[item.state]||t.unknown}</small></span>
      </button>)}
      {snapshot?.more_tasks&&<button className="textLink" onClick={showSearch}>{t.allTasks}</button>}
    </div>
    <button className="settings" onClick={()=>{setModal({kind:'settings'});void engine.refresh()}}><Settings2 size={18}/>{t.settings}</button>
    <div className="connection">
      <div className="row"><span className={'light '+indicator}/><strong>{t.runtime}</strong><small>{status}</small></div>
      <div className="row runtime"><Cpu size={15}/><bdi dir="ltr">{runtime?.model||'—'}</bdi>
        {missingModel&&<CircleAlert size={15} color="var(--amber)" aria-label={t.modelWarning} role="img"/>}
      </div>
    </div>
  </>

  const readings=<Readings task={task} t={t}/>
  const inspector=<>
    <Memory facts={snapshot?.memory||[]} locale={locale} disabled={disabled} pageMemory={engine.pageMemory} more={snapshot?.more_memory}
      onAdd={()=>{engine.clearError();setNote('');setModal({kind:'note'})}}
      onEdit={fact=>{engine.clearError();setNote(fact.text);setModal({kind:'edit',fact})}}
      onForget={fact=>setModal({kind:'forget',fact})}
      onTask={id=>{choose(id);setTab('evidence')}}/>
    {readings}
    <section className="review">
      <h3>{!task?t.newTask:task.state==='unchanged'?t.noEdit:task.state==='complete'?t.exported:task.state==='cancelled'?t.stopped:
        issue||task.no_model&&task.state==='failed'?state:
        attention?t.beforeRun:state}</h3>
      <p>{!task?t.taskIntro:task.state==='unchanged'?(task.regression_name?t.suiteUnchanged:t.unchanged):
        issue?issue:action==='export'?t.reviewInfo:action==='undo'?t.original:
        task.no_model&&task.state==='failed'?t.noModelFailed:
        task.state==='failed'||task.state==='blocked'?t.failed:action?(task.manual?t.verifyBody:task.no_model?t.noModelApproval:t.localApproval):isRunning?t.running:t.original}</p>
      {(action||inspectPair) && <button className="primary" disabled={actionDisabled} onClick={showPrimary}>{busyStart?t.starting:primary}</button>}
      {task && <div className="reviewLinks">
        {inspectPair && action==='run' && <button className="textLink" disabled={actionDisabled} onClick={()=>open('run')}>{t.restart}</button>}
        {tab!=='evidence' && <button className="textLink" onClick={()=>{setTab('evidence');close()}}>{t.openEvidence}</button>}
      </div>}
      {!task && <button className="textLink" disabled={creating} onClick={attach}>{t.pickFiles}</button>}
    </section>
  </>
  const modalNames={localDraft:draftLabels[locale].title,saved:savedLabels[locale].title,mode:t.nextMode,demo:noModel?t.switchDemo:t.replaceDraft,projects:t.switchProject,recall:t.findFix,copy:t.editCopy,search:t.findTask,edit:t.editNote,nav:t.nav,inspector:t.intelligence,settings:t.settings,note:t.noteTitle,forget:t.removeNote,input:t.attach}
  const modalTitle=modal?.kind==='saved'&&modal.task.question?
    (grouped(modal.task.question)?t.exampleQuestion.batchAdd:t.exampleQuestion.add):
    retry?retryAction(locale):modal?.kind==='action'?(modal.task.manual&&['run','resume'].includes(modal.op)?t.verifyAction:t.actions[modal.op]):modal?modalNames[modal.kind]:''
  return <div className="workspace">
    <nav aria-label={t.nav} className="wideNav">{nav}</nav>
    {reports && <Report locale={locale} back={()=>setReports(false)} toggleLanguage={()=>setLocale(locale==='en'?'he':'en')}
      openMenu={()=>setModal({kind:'nav'})} activeTask={!!isRunning}/>}
    <main hidden={reports}>
      <header className="taskHead">
        <div className="top row">
          <button className="icon compactNav" aria-label={t.nav} onClick={()=>setModal({kind:'nav'})}><Menu size={19}/></button>
          <h1 title={task?.title} dir="auto">{loadingTask?(engine.fault?t.engineError:t.opening):task?.title||t.noTask}</h1>
          <span className={'badge '+(attention?'attention':'')} role="status">{busyStart?t.starting:state}</span>
          <div className="controls row">
            {isRunning && <button className="icon" aria-label={t.pause} disabled={disabled} onClick={()=>void engine.run(scoped(task,'pause'))} title={t.pause}><Pause size={16}/></button>}
            {canCancel && <button className="icon" aria-label={t.cancel} disabled={disabled} onClick={()=>open('cancel')} title={t.actions.cancel}><Square size={14}/></button>}
            <button className="icon" aria-label={t.language} title={t.language} onClick={()=>setLocale(locale==='en'?'he':'en')}><Globe2 size={17}/><span>{locale==='en'?'HE':'EN'}</span></button>
            <button className="icon compactInfo" aria-label={t.inspector} onClick={()=>setModal({kind:'inspector'})}><PanelRight size={18}/></button>
          </div>
        </div>
        <div className="tabs" role="tablist" aria-label={t.inspector} onKeyDown={e=>{
          if (e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return
          e.preventDefault()
          const next=(tabs.indexOf(tab)+(e.key==='ArrowRight'?1:-1)*(locale==='he'?-1:1)+3)%3
          setTab(tabs[next]);document.getElementById('tab-'+tabs[next])?.focus()
        }}>
          {tabs.map(name=><button id={'tab-'+name} key={name} role="tab" tabIndex={name===tab?0:-1}
            aria-controls="pane" aria-selected={name===tab} onClick={()=>setTab(name)}>{t.tabs[name]}</button>)}
        </div>
      </header>
      {requestError && <div className="alert row" role="alert"><CircleAlert size={17}/><div>{t.limitError}</div>
        <button className="icon" aria-label={t.dismiss} onClick={()=>setRequestError(false)}><X size={15}/></button></div>}
      {(engine.fault||engine.commandError) && <div className="alert row" role="alert">
        <CircleAlert size={17}/>
        <div>{engine.fault ? (engine.fault==='protocol'?t.protocolError:t.engineError) :
          <>{t.error} · <bdi>{engine.commandError}</bdi></>}
        </div>
        {engine.fault?<button onClick={()=>void engine.refresh()}>{t.retry}</button>:
          <button className="icon" aria-label={t.dismiss} onClick={engine.clearError}><X size={15}/></button>}
      </div>}
      <div id="pane" role="tabpanel" ref={content} aria-labelledby={'tab-'+tab} tabIndex={0}>
        {task?.target && (!task.manual||canEdit||task.reuse_withdrawn) && tab==='execution' && <div className="editScope row">
          {!task.manual && <div className="taskMode row">
            {task.no_model?<ShieldCheck size={16} aria-hidden/>:<Cpu size={16} aria-hidden/>}
            {t.taskMode}<strong>{task.no_model?t.noInference:t.model}</strong>
          </div>}
          {canRecall && <button className="textLink findFix" disabled={disabled} onClick={()=>void findFix()}><History size={16}/>{t.findFix}</button>}
          {task.manual && <><strong>{task.reuse?t.reused:t.myEdit}</strong><span>{t.noInference}</span>
            {task.parent_id&&tasks.some(item=>item.id===task.parent_id) && <button className="textLink" onClick={()=>choose(task.parent_id!)}>{t.originalTask}</button>}</>}
          {task.reuse && tasks.some(item=>item.id===task.reuse?.origin)&&
            <button className="textLink" onClick={()=>{choose(task.reuse!.origin);setTab('evidence')}}>{t.sourceProof}</button>}
          {reuseAction}
          {canEdit&&<button className="outline" disabled={disabled} onClick={()=>void editCopy()}><PencilLine size={15}/>{t.editCopy}</button>}
        </div>}
        {loadingTask ? <p role="status">{engine.fault?t.engineError:t.opening}</p> : <>
          {tab==='execution' && <Timeline task={task} t={t} fill={example} choose={creating?undefined:attach} files={files} demo={demo} noModel={noModel} onReopen={reopen}
            practice={practice} lesson={practice?lesson.missing:lesson.full} switchSample={canSwitchSample?switchSample:undefined}
            sample={draft||pending ? undefined : tryLocalRepair} evidence={()=>setTab('evidence')}/>}
          {tab==='changes' && <><Diff key={task?.artifact} task={task} t={t}/>{task && <Metadata task={task} t={t}/>}</>}
          {tab==='evidence'&&returnTo&&task?.id===returnTo.origin&&
            <button className="textLink returnToRequest" onClick={()=>choose(returnTo.request)}>
              <History size={16} aria-hidden/>{locale==='he'?'חזרה למשימה שממנה נפתחה ההשוואה':'Back to requesting task'}
            </button>}
          {tab==='evidence' && task?.revision && canEdit && !modal && !reports && revisionPanel(task)}
          {tab==='evidence' && <Evidence key={task&&[task.id,task.base,task.attempt,task.state].join('/')} task={task} t={t} pageEvents={engine.pageEvents} onReopen={reopen} reuseAction={reuseAction}/>}
        </>}
      </div>
      {action && <div className="compactReview"><button className="primary" disabled={actionDisabled} onClick={showPrimary}>{busyStart?t.starting:primary}</button></div>}
      {files&&revision&&<RevisionLink locale={locale} revision={revision} disabled={creating}
        sourceTitle={tasks.find(row=>row.id===revision.id&&row.base===revision.digest)?.title}
        remove={()=>setLink(undefined)}/>}
      <form className="composer" aria-busy={creating} onSubmit={e=>{e.preventDefault();void begin()}}>
        <button type="button" className="attachment" disabled={creating} aria-label={t.attach} title={t.attach} onClick={attach}><Paperclip size={16}/><bdi>{files?.target||(demo?'invoice.ts':t.attachShort)}</bdi></button>
        <textarea ref={composer} readOnly={creating} aria-label={t.typing} title={t.shortcut} dir="auto" placeholder={t.typing} maxLength={1000}
          rows={draft.length>80 || draft.includes('\n')?3:1} value={draft} onChange={e=>setDraft(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void begin()}}}/>
        <DraftButton controller={saved} disabled={creating} locale={locale} open={()=>openDraft()}/>
        <button type="button" className="outline model" aria-haspopup="dialog" aria-expanded={modal?.kind==='mode'}
          disabled={creating} onClick={()=>setModal({kind:'mode'})} title={!noModel&&missingModel?t.modelWarning:t.nextMode}>
          {noModel?<ShieldCheck size={15} aria-hidden/>:missingModel?<CircleAlert color="var(--amber)" size={15} aria-hidden/>:<Cpu size={15} aria-hidden/>}
          {noModel?t.noInference:t.model}<ChevronDown size={13} aria-hidden/>
        </button>
        <button type="submit" className="primary submit" disabled={!draft.trim() || disabled} aria-label={t.submit} title={t.submit}><ArrowUp size={20}/></button>
      </form>
    </main>
    <aside aria-label={t.inspector} className="wideInspector" hidden={reports}><h2>{t.intelligence}</h2>{inspector}</aside>
    {modal && <Dialog key={modal.kind} name={modalTitle} close={t.close} onClose={close} drawer={needsReview||revising?'approveReplay':modal.kind==='recall'?'recallDialog':modal.kind==='copy'?'editorDialog':modal.kind==='input'?'attachDialog':modal.kind==='saved'?'savedDialog':modal.kind==='nav'||modal.kind==='inspector'?modal.kind:''}>
      {modal.kind==='localDraft'&&<LocalDraft locale={locale} controller={saved}
        project={projectLabel} closing={modal.closing} close={close}
        visit={pendingProject&&!pending&&!executing?()=>chooseProject(pendingProject):undefined}/>}
      {modal.kind==='saved'&&<>
        {sameSnapshot?<SavedFiles workspace={project.id} task={modal.task} locale={locale} hasDraft={hasDraft} connected={connected}
          correction={correction} onCorrection={setCorrection}
          answer={answer} onAnswer={setAnswer} discard={discard} guardFailed={guardFailed} onDirtyChange={setDirty}
          noModel={!!modal.task.no_model||noModel} apply={acceptFiles} cancel={close}/>:
          !discard&&<p role="alert">{savedLabels[locale].error}
            {correction.value&&<> {t.exampleQuestion.expected} <bdi dir="ltr">{correction.value}</bdi></>}
            {answer&&<> {t.exampleQuestion.expected} <bdi dir="ltr">{typeof answer==='string'?answer:Object.values(answer).join(' · ')}</bdi></>}
          </p>}
        {discard&&<div className="discardEditor" role="alert">
          <p>{fileChanges?(answer?savedLabels[locale].unsavedAnswer:savedLabels[locale].unsaved):typeof answer==='object'?t.exampleQuestion.batchUnsaved:t.exampleQuestion.unsaved}</p>
          <footer className="row">
            <button className="outline" onClick={dismissCopy}>{fileChanges?savedLabels[locale].discard:typeof answer==='object'?t.exampleQuestion.batchDiscard:t.exampleQuestion.discard}</button>
            <button className="primary" autoFocus onClick={()=>setDiscard(false)}>{t.exampleQuestion.keep}</button>
          </footer>
        </div>}
      </>}
      {modal.kind==='mode' && <ModePicker t={t} runtime={connected?runtime:undefined} noModel={noModel} demo={demo}
        choose={value=>{setNoModel(value);close()}} attach={attach}/>}
      {modal.kind==='demo' && <><p>{noModel?t.switchDemoInfo:t.replaceDraftInfo}</p><footer className="row">
        <button className="outline" onClick={close}>{t.back}</button>
        <button className="primary" onClick={example}>{t.useDemo}</button>
      </footer></>}
      {modal.kind==='projects' && <ProjectPicker locale={locale} current={project} projects={projects} error={catalogFault}
        pending={catalogPending} onChoose={chooseProject} onCreate={name=>void openProjects(name)}/>}
      {modal.kind==='recall' && <RecallPanel locale={locale} task={modal.task} recall={modal.checking?undefined:modal.recall} comparison={comparison}
        choices={modal.choices} onConflicts={pair=>void suggestion.conflicts(pair)}
        onRefresh={modal.conflictExpired&&connected&&task&&!staleScope?
          ()=>void suggestion.open({kind:'recall',task}):undefined}
        error={suggestion.failed?t.missingProof:engine.commandError||engine.fault}
        onForget={id=>setModal({kind:'forget',fact:{id,source:'verified-tool',text:modal.task.target+' · '+modal.recall?.artifact}})}
        pending={!!pending||modal.comparing===true||modal.checking===true} onCancel={close} onReuse={()=>void reuse()} onOrigin={id=>{
          choose(id);setTab('evidence');setReturnTo({request:modal.task.id,origin:id})
        }}/> }
      {modal.kind==='copy' && <>
        {copyWithdrawn&&!discard&&<p role="alert">{t.missingProof}</p>}
        {modal.editable?<div hidden={discard||copyWithdrawn}>
          {modal.task.tree&&<FileScope task={modal.task} t={t}/>}
          <CopyEditor editable={modal.editable} locale={locale} pending={disabled||copyWithdrawn} saving={pending==='branch'}
          error={engine.commandError||engine.fault||(dirty&&guardFailed?t.guardError:undefined)} onCancel={close} onSave={value=>void saveCopy(value)} onDirtyChange={setDirty}/></div>
          :<p role="status">{pending==='source'?t.editorLoading:t.editorFailed}</p>}
        {discard && <div className="discardEditor" role="alert"><p>{t.unsaved}</p><footer className="row">
          <button className="outline" onClick={dismissCopy}>{t.discard}</button>
          <button className="primary" autoFocus onClick={()=>setDiscard(false)}>{t.keepEditing}</button>
        </footer></div>}
      </>}
      {modal.kind==='search' && <TaskSearch tasks={recent} more={snapshot?.more_tasks} pageTasks={engine.pageTasks} choose={choose} t={t}/>}
      {modal.kind==='nav'&& <nav>{nav}</nav>}
      {modal.kind==='inspector'&& <aside>{inspector}</aside>}
      {modal.kind==='settings' && <>
        <div className="row language"><strong>{t.language}</strong>
          {(['en','he'] as const).map(l=><button key={l} onClick={()=>setLocale(l)} aria-pressed={locale===l}>{l==='en'?'English':'עברית'}</button>)}
        </div>
        <dl className="readings">
          <dt>{t.model}</dt><dd dir="ltr">{runtime?.model||'—'}</dd>
          <dt>{t.manifest}</dt><dd>{connected?(runtime?.available?t.installed:t.unavailable):'—'}</dd>
          <dt>{t.runtime}</dt><dd>{status}</dd>
          <dt>{t.guest}</dt><dd>{connected?(runtime?.guest?t.ready:t.unavailable):'—'}</dd>
        </dl>
        {host && connected && <section className="hostInfo">
          <h3>{t.device}</h3>
          <dl className="readings">
            <dt>{t.version}</dt><dd dir="ltr">{host.version} · {host.arch}</dd>
            <dt>{t.capacity}</dt><dd dir="ltr">{host.memory_bytes?(host.memory_bytes/2**30).toFixed(1)+' GiB':'—'}</dd>
            <dt>{t.threads}</dt><dd>{host.parallelism??'—'}</dd>
            <dt>{t.pressure}</dt><dd>{host.pressure==='unknown'?t.unavailable:t[host.pressure]}</dd>
          </dl>
          <MemorySnapshot host={host} locale={locale}/>
          <p>{t.hardwareNote}</p>
        </section>}
        <p>{t.mixed}</p><p>{t.notesScope}</p>
        <dl className="readings hotkeys">
          {[[t.findTask,'⌘ K'],[t.newShortcut,'⌘ N'],[t.pickShortcut,'⌘ O'],[t.jumpShortcut,'⌘ 1 / 2 / 3']].map(([name,key])=>
            <div key={key}><dt>{name}</dt><dd dir="ltr">{key}</dd></div>)}
        </dl>
      </>}
      {modal.kind==='input' && <Attachments t={t} locale={locale} input={files} save={setInput} remove={()=>setInput()}/>}
      {(modal.kind==='note'||modal.kind==='edit') && <><p>{modal.kind==='edit'?t.editInfo:t.noteBody}</p>
        {engine.commandError&&<p className="fileError" role="alert">{engine.commandError}</p>}<textarea className="note" autoFocus rows={5} maxLength={512}
        value={note} onChange={e=>setNote(e.target.value)} dir="auto" placeholder={t.notePlaceholder} aria-label={t.notePlaceholder}/></>}
      {modal.kind==='forget' && <><p dir="auto"><strong>{modal.fact.text}</strong></p><p>{t.forgetInfo}</p>
        {named&&modal.fact.source==='verified-tool'&&<p>{t.retireProof}</p>}</>}
      {modal.kind==='action' && <><p dir="auto"><strong>{modal.task.title}</strong></p>
        <p>{agreement(modal.op)}</p>
        {modal.task.regression_name&&['run','resume'].includes(modal.op)&&<p className="regressionPlan">{t.regressionPlan}</p>}
        {['run','resume'].includes(modal.op)&& !modal.task.manual && <>
          {!modal.task.no_model&&<p>{t.mixed} <bdi dir="ltr">{runtime?.model}</bdi></p>}
          {!modal.task.no_model&&missingModel&&<p className="manifestNotice" role="status"><CircleAlert size={16} aria-hidden/>{t.modelWarning}</p>}
          {retry?<RetryReview task={modal.task} host={connected?host:undefined} locale={locale}
            refresh={engine.refreshMemory} disabled={!!pending||staleScope}/>:
            !modal.task.no_model&&connected&&host&&<MemoryAdvisory host={host} locale={locale}/>}
          <p className="caption"><ShieldCheck size={16}/>{t.original}</p>
        </>}
        {modal.task.manual&&['run','resume'].includes(modal.op)&&<p className="caption"><ShieldCheck size={16}/>{t.noInference} · {t.original}</p>}
        {named&&<p className="caption"><Folder size={15}/><bdi>{projectLabel}</bdi></p>}
        {needsReview && (ready?.preview ? <>
          <Diff task={{...modal.task,patch:ready.preview}} t={t}/>{comparison}
        </> : !suggestion.failed && (modal.checking||pending==='recall')
          ? <p role="status">{t.checkingProof}</p> : <p role="alert">{t.missingProof}</p>)}
        {retry&&rulesAlternative}
        {revising&&revisionPanel(modal.task,true)}
        <Metadata task={modal.task} t={t}/>
        {!retry&&rulesAlternative}</>}
      {['action','note','edit','forget'].includes(modal.kind)&&<footer className="row">
        <button className="outline" onClick={close}>{t.back}</button>
        <button className="primary" onClick={()=>void confirm()} disabled={disabled||missingProof||staleScope||(['note','edit'].includes(modal.kind) && !note.trim()) || (modal.kind==='edit' && note.trim()===modal.fact.text)}>
          {modal.kind==='note'? t.save:modal.kind==='edit'?t.saveChanges:modal.kind==='forget'?t.forget:modalTitle}
        </button>
      </footer>}
    </Dialog>}
  </div>
}
