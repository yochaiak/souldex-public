import type { RepairSample } from './repairSamples'
import { Calculator, CaseUpper, Check, CircleAlert, ChevronDown, Clock3, FileCode2, FileDiff, FileSearch, FileText, ListChecks, Percent, ShieldCheck, Tags, X } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { words, type Copy } from './copy'
import { active, type AttachedFiles, type Task } from './engine'
import { inputScope } from './attachmentScope'
import { CheckDetail, CheckFeedback, checkFeedback } from './CheckFeedback'
import { ModelCalls } from './ModelCalls'
export { checkFeedback }

const clocks=new Map<string,Intl.DateTimeFormat>()
function stamp(unix:number, t:Copy, long=false) {
  const locale=t===words('he')?'he-IL':'en-US'
  const key=locale+String(long)
  let clock=clocks.get(key)
  if(!clock){
    clock=new Intl.DateTimeFormat(locale,{...(long?{dateStyle:'medium'}:{}),timeStyle:long?'short':'medium'})
    clocks.set(key,clock)
  }
  return clock.format(unix*1000)
}

function duration(ms: number) {
  if (!ms) return '—'
  return ms < 1000 ? Math.round(ms)+' ms' : ms < 60000 ? (ms / 1000).toFixed(2)+' s' :
    Math.floor(ms / 60000)+' min '+Math.floor(ms/1000%60)+' s'
}

function size(n: number) {
  if (!n) return '—'
  return n < 2**30 ? (n / 2**20).toFixed(1)+' MiB' : (n / 2**30).toFixed(2)+' GiB'
}

export function Readings({task,t}:{task?:Task,t:Copy}) {
  const u=task?.usage
  const missing=task?.usage_pending
  const waiting=!!task && active(task)
  const lowerBound=(value:number,display:string,partial:boolean)=>{
    if(!partial)return display
    return value>0?'≥ '+display:'—'
  }
  const count=(n:number)=>lowerBound(n,n.toLocaleString(),missing==='model')
  return <section className="usage">
    <h3>{t.resources}</h3>
    {missing && <div className="meterNotice" role="status">
      <strong>{waiting?t.measuring:t.partial}</strong>
      <p>{missing==='model'?t.pendingModel:t.pendingGuest}</p>
    </div>}
    {u && Object.values(u).some(n=>typeof n==='number' && n>0)
      ? <dl className="readings">
          <dt>{t.memory}</dt><dd dir="ltr">{lowerBound(u.peak_bytes,size(u.peak_bytes),!!missing)}</dd>
          <dt>{t.cpu}</dt><dd dir="ltr">{lowerBound(u.cpu_ms,duration(u.cpu_ms),!!missing)}</dd>
          <dt>{t.elapsed}</dt><dd dir="ltr">{lowerBound(u.elapsed_ms,duration(u.elapsed_ms),waiting||!!missing)}</dd>
          <dt>{t.tokens}</dt><dd dir="ltr">{count(u.input+u.output)}</dd>
          <dt>{t.input} / {t.output}</dt><dd><bdi dir="ltr">{count(u.input)}</bdi> / <bdi dir="ltr">{count(u.output)}</bdi></dd>
        </dl>
      : !missing && !task?.model_calls?.length && <><p>{t.noRun}</p><p className="muted">{t.statsNote}</p></>}
    {task&&<ModelCalls task={task} t={t}/>}
  </section>
}

function BlockReason({task,t}:Props) {
  if(task?.state!=='blocked'||!task.blocked_reason)return null
  const pressure=task.blocked_reason==='memory_pressure'
  const trace=task.model_calls?.at(-1)?.trace
  const stop=trace&&trace.guard!=='none'?trace.guard:undefined
  const labels=t.calls.trace
  const title=stop?labels.stops[stop]:pressure?t.memoryStop:t.missingWorker
  const help=stop?labels.retry:pressure?t.pressureHelp:t.workerHelp
  return <div className="blockReason" role="status">
    <CircleAlert size={17}/>
    <div>
      <strong>{title}</strong>
      {trace&&trace.phase!=='unavailable'&&<p>{labels.phase} · {labels.phases[trace.phase]}</p>}
      <p>{help}</p>
      {trace&&task.target&&<p>{labels.copy}</p>}
    </div>
  </div>
}

function Stage({num,title,done,current,fail,children}:{num:number,title:string,done?:boolean,current?:boolean,fail?:boolean,children:ReactNode}) {
  return <li className={done?'done':current?'now':fail?'failed':''}>
    <span className="marker" aria-hidden>{done?<Check size={16}/>:fail?<X size={15}/>:num}</span>
    <h3>{title}</h3>{children}
  </li>
}

type Props={task?:Task;t:Copy}
type CheckProps=Props & {onReopen?:()=>void}

function Checks({task,t,onReopen}:CheckProps) {
  if(!task?.checks?.length)return null
  const suites=task.regression_name?2:1
  const repeated=task.checks.length>2*suites
  return <>
    <CheckFeedback task={task} t={t} onReopen={onReopen}/>
    <div className="checkRows">{task.checks.map((check,i)=>
      <div className="row" key={i}>
        <span className={check.passed?'pass':'fail'}>{check.passed?<Check size={15}/>:<X size={15}/>}</span>
        <span className="checkLabel">{check.stage==='baseline'?t.originalTest:t.changedTest}
          {repeated&&check.stage==='candidate'&&' '+Math.floor(i/suites)}
          {check.test_name&&<> · {check.test_name===task.regression_name?t.regressionTest:t.primaryTest}
            <bdi dir="ltr">{check.test_name}</bdi></>}
          <CheckDetail task={task} check={check} t={t}/>
        </span>
        <small dir="ltr">{duration(check.cpu_ms)} CPU</small>
        <strong className={check.passed?'pass':'fail'}>{check.passed?t.passed:t.failedTest}</strong>
      </div>
    )}</div>
  </>
}

export function FileScope({task,t}:{task:ReturnType<typeof inputScope>; t:Copy}){
  return <dl className="folderScope" aria-label={t.attachedScope}>
    <dt>{t.editableFile}</dt><dd><bdi dir="ltr">{task.target}</bdi></dd>
    <dt>{t.primaryTest}</dt><dd><bdi dir="ltr">{task.test_name}</bdi></dd>
    {task.regression_name&&<><dt>{t.regressionTest}</dt><dd><bdi dir="ltr">{task.regression_name}</bdi></dd></>}
    {!!task.dependencies?.length&&<><dt>{t.dependencies}</dt>
      <dd>{task.dependencies.map(name=><bdi key={name} dir="ltr">{name}</bdi>)}</dd></>}
  </dl>
}

type TimelineProps=CheckProps & {fill:()=>void;choose?:()=>void;sample?:(sample:RepairSample)=>void;practice?:boolean;lesson?:string;switchSample?:()=>void;evidence:()=>void;files?:AttachedFiles;demo:boolean;noModel:boolean}

export function Timeline({task,t,fill,choose,evidence,files,demo,noModel,sample,practice,lesson,switchSample,onReopen}:TimelineProps) {
  const hasResult=task?.state==='complete' || task?.state==='review'
  const unchanged=task?.state==='unchanged'
  const failed=['failed','blocked','cancelled'].includes(task?.state||'')
  const event=task?.events.at(-1)
  const target=task?task.target:files?.target
  const scope=task??inputScope(files)
  const treeStopped=(task?.tree||task?.question||task?.inconsistency)&&failed
  const withoutModel=task?task.no_model:noModel
  const test=task?task.test_name:files?.test_name
  const dependencies=(task?task.dependencies:files?.dependencies?.map(file=>file.name))||[]
  const empty=!task&&!files&&!demo
  return <ol className={hasResult||unchanged?"timeline reviewed":"timeline"}>
    <Stage num={1} title={t.stageOne} current={!task} done={!!task}>
      {scope.tree&& (hasResult||unchanged)?<FileScope task={scope} t={t}/>:
        hasResult||unchanged?<div className="fileSummary">
        <span><FileCode2 size={16}/><bdi dir="ltr">{target||'invoice.ts'}</bdi></span>
        {test&&<span><ListChecks size={16}/><bdi dir="ltr">{test}</bdi></span>}
        {dependencies.length>0&&<span className="dependencySummary">{t.dependencies} ({dependencies.length})</span>}
      </div>:<>
      <p>{empty?t.explain:scope.tree?t.treeSelected:target?t.selected:t.scope}</p>
      {empty && <div className="row attachAction">
        <button className="primary" disabled={!choose} onClick={choose}><FileCode2 size={17}/>{t.pickFiles}</button>
        {sample&&<div className="samplePanel">
          <h4 id="sampleHeading">{t.sampleGroup}</h4>
          <div className="repairExamples" role="group" aria-labelledby="sampleHeading">
          <button type="button" onClick={()=>sample('timecode')} aria-label={t.timeSample} aria-describedby="timeHint">
            <Clock3 size={17} aria-hidden/><span>{t.sampleNames.timecode}<small id="timeHint">{t.timeHint}</small></span>
          </button>
          <button type="button" onClick={()=>sample('labels')} aria-label={t.labelsSample} aria-describedby="labelsHint">
            <Tags size={17} aria-hidden/><span>{t.sampleNames.labels}<small id="labelsHint">{t.labelsHint}</small></span>
          </button>
          <button type="button" onClick={()=>sample('tariff')} aria-label={t.tariffSample} aria-describedby="tariffHint">
            <Calculator size={17} aria-hidden/><span>{t.sampleNames.tariff}<small id="tariffHint">{t.tariffHint}</small></span>
          </button>
          <button type="button" onClick={()=>sample('initials')} aria-label={t.initialsSample} aria-describedby="initialsHint">
            <CaseUpper size={17} aria-hidden/><span>{t.sampleNames.initials}<small id="initialsHint">{t.initialsHint}</small></span>
          </button>
          <button type="button" onClick={()=>sample('bounds')} aria-label={t.boundsSample} aria-describedby="boundsHint">
            <Percent size={17} aria-hidden/><span>{t.sampleNames.bounds}<small id="boundsHint">{t.boundsHint}</small></span>
          </button>
          <button type="button" onClick={()=>sample('filenames')} aria-label={t.filenameSample} aria-describedby="filenameHint">
            <FileText size={17} aria-hidden/><span>{t.sampleNames.filenames}<small id="filenameHint">{t.filenameHint}</small></span>
          </button>
          </div>
        </div>}
      </div>}
      <div className="fixture">
        {scope.tree?<FileScope task={scope} t={t}/>:<>
        <header><FileCode2 size={18}/><strong dir="ltr">{target||'invoice.ts'}</strong><bdi>{target?.endsWith('js')?'JavaScript':t.languageName}</bdi></header>
        {test && <header><ListChecks size={18}/><strong dir="ltr">{test}</strong><bdi>{t.locked}</bdi></header>}
        {dependencies.length>0&&<div className="localScope"><strong>{t.dependencies}</strong>
          {dependencies.map(name=><bdi dir="ltr" key={name}>{name}</bdi>)}</div>}
        </>}
        {(task || !target) && <div>
          <span>{task?t.request:t.starter}</span>
          <p dir="auto">{task?.title||t.example}</p>
          {empty && <button className="textLink" onClick={fill}>{t.useDemo}</button>}
        </div>}
        {switchSample&&<div className="sampleLesson">
          <p role="status">{lesson}</p>
          <button type="button" className="outline" onClick={switchSample}>
            {practice?t.practiceReset:t.practiceStart}
          </button>
        </div>}
        {!task && !empty && <div className="editAttachment"><button className="textLink" disabled={!choose} onClick={choose}>{t.replace}</button></div>}
      </div></>}
    </Stage>
    <Stage num={2} title={task?.reuse?t.verifySuggestion:task?.manual?t.verifyCopy:t.stageTwo} done={hasResult||unchanged} current={!!task&&!hasResult&&!failed&&!unchanged} fail={failed}>
      {task?.reuse_withdrawn && <p role="alert">{t.missingProof}</p>}
      {!task?.reuse_withdrawn && !hasResult && !unchanged && !failed && <p>{task?.reuse?t.suggestionPlan:task?.manual?t.manualPlan:withoutModel?t.noModelPlan:target||empty?t.autoPlan:t.plan}</p>}
      {!task?.reuse_withdrawn&&!!scope.regression_name&&(!task||task.state==='draft')&&<p className="regressionPlan">{t.regressionPlan}</p>}
      {task?.no_model && task.state==='failed' && !checkFeedback(task,t) && <p role="status">{t.noModelFailed}</p>}
      <BlockReason task={task} t={t}/>
      <Checks task={task} t={t} onReopen={onReopen}/>
      {task?.reuse_withdrawn ? null : !task || task.state==='draft'
        ? <p className="caption"><ShieldCheck size={16}/>{task?.manual?t.verifyBody:withoutModel?t.noModelPermission:t.permission}</p>
        : !hasResult && !unchanged && <button className="eventPreview" onClick={evidence}>
            <ListChecks size={17}/>
            <span>{treeStopped?t.diagnostic.more:event ? <bdi>{event.detail || event.kind}</bdi> : t.states[task.state]}</span>
            {event && !treeStopped && <time dir="ltr">{stamp(event.at,t)}</time>}
          </button>}

    </Stage>
    <Stage num={3} title={unchanged?t.noEdit:failed?t.noChanges:t.stageThree} done={task?.state==='complete'||unchanged} current={task?.state==='review'}>
      {!hasResult && !failed && <p>{unchanged?(scope.regression_name?t.suiteUnchanged:t.unchanged):t.reviewInfo}</p>}
      {task?.patch && <Diff t={t} task={task}/>}
      {hasResult && <button className="textLink proof" onClick={evidence}>{t.openEvidence}</button>}
      {task?.export_path && <p dir="ltr" className="exportPath">{task.export_path}</p>}
    </Stage>
  </ol>
}

export function Diff({task,t}:Props) {
  if (!task?.patch) return <div className="empty"><FileDiff/><h3>{t.noChanges}</h3><p>{t.noChangesBody}</p></div>
  const lines=task.patch.replace(/\n$/,'').split('\n')
  const add=lines.slice(2).filter(l=>l.startsWith('+')).length
  const del=lines.slice(2).filter(l=>l.startsWith('-')).length
  return <details open className="diff">
    <summary><ChevronDown size={16}/><bdi>{task.target||'invoice.ts'}</bdi><span className="stats" dir="ltr"><span title={t.added}>+{add}</span> <span title={t.removed}>−{del}</span></span></summary>
    <pre tabIndex={0} dir="ltr" aria-label={t.preview}>{lines.map((line,i)=>
      <span key={i} className={i<2||line.startsWith('@@')?'meta':line.startsWith('+')?'add':line.startsWith('-')?'del':''}>{line}{'\n'}</span>)}</pre>
  </details>
}

export function Metadata({task,t}:{task:Task;t:Copy}) {
  return <dl className={task.tree?'identity folderIdentity':'identity'}>
    {task.target && !task.manual && <><dt>{t.taskMode}</dt><dd className="modeValue">{task.no_model?t.noInference:t.model}</dd></>}
    <dt>{task.tree?t.editableFile:t.module}</dt><dd dir="ltr">{task.target||'invoice.ts'}</dd>
    {task.test_name&&<><dt>{task.tree?t.primaryTest:t.testFile}</dt><dd dir="ltr">{task.test_name}</dd></>}
    {task.regression_name&&<><dt>{t.regressionTest}</dt><dd dir="ltr">{task.regression_name}</dd></>}
    {!!task.dependencies?.length && <><dt>{t.dependencies}</dt>
      <dd dir="ltr">{task.dependencies.map(name=><div key={name}>{name}</div>)}</dd></>}
    {task.manual && <><dt>{task.reuse?t.reused:t.myEdit}</dt><dd>{t.noInference}</dd><dt>{t.originalTask}</dt><dd dir="ltr">{task.parent_id}</dd></>}
    {task.reuse && <><dt>{t.sourceProof}</dt><dd dir="ltr">{task.reuse.origin}<br/>{task.reuse.artifact}</dd></>}
    <dt>{t.id}</dt><dd dir="ltr">{task.id}</dd>
    <dt>{t.snapshot}</dt><dd dir="ltr">{task.base}</dd>
    {task.artifact && <><dt>{t.artifact}</dt><dd dir="ltr">{task.artifact}</dd></>}
    {task.export_path && <><dt>{t.path}</dt><dd dir="ltr">{task.export_path}</dd></>}
  </dl>
}

type HistoryReader=(id:string,before:number)=>Promise<Task|undefined>
type EvidenceProps=CheckProps & {pageEvents:HistoryReader;reuseAction?:ReactNode}
export function Evidence({task,t,pageEvents,onReopen,reuseAction}:EvidenceProps) {
  if(!task) return <div className="empty"><FileSearch/><h3>{t.noEvidence}</h3><p>{t.draftInfo}</p></div>
  return <Journal task={task} t={t} pageEvents={pageEvents} onReopen={onReopen} reuseAction={reuseAction}/>
}

function Journal({task,t,pageEvents,onReopen,reuseAction}:EvidenceProps & {task:Task}){
  const [pages,setPages]=useState<number[]>([])
  const [page,setPage]=useState<Task>()
  const [reading,setReading]=useState(false)
  const [failed,setFailed]=useState(false)
  const heading=useRef<HTMLDivElement>(null)
  const shown=page??task
  const start=shown.event_start??1
  const total=task.event_total??task.events.length
  const visible=shown.events.length
  const navigate=async (next:number[])=>{
    if(reading)return
    setFailed(false)
    const cursor=next.at(-1)
    if(cursor){
      setReading(true)
      const record=await pageEvents(task.id,cursor)
      setReading(false)
      if(!record||record.base!==task.base||record.attempt!==task.attempt||record.state!==task.state){
        setFailed(true)
        return
      }
      setPage(record)
    }else setPage(undefined)
    setPages(next)
    requestAnimationFrame(()=>heading.current?.scrollIntoView({block:'start'}))
  }
  const events=<>
    {(total>visible||!!page)&&<div className="eventNav row" aria-busy={reading}>
      <button className="outline" disabled={reading||start<=1} onClick={()=>void navigate([...pages,start])}>{t.olderEvents}</button>
      <button className="outline" disabled={reading||!page} onClick={()=>void navigate(pages.slice(0,-1))}>{t.newerEvents}</button>
      {pages.length>1&&<button className="textLink" disabled={reading} onClick={()=>void navigate([])}>{t.latest}</button>}
    </div>}
    {failed&&<p role="alert">{t.historyError}</p>}
    <ol start={start}>{shown.events.map((event,i)=><li key={start+i}>
      <div className="row"><strong dir="auto">{event.kind}</strong><time dir="ltr">{stamp(event.at,t)}</time></div>
      {event.detail && !(task.tree&&task.state==='cancelled') && <pre dir="auto">{event.detail}</pre>}
    </li>)}</ol>
  </>
  return <section className="evidence">
    <div className="row eventHeading" ref={heading}><h3>{t.history}</h3><span aria-live="polite">
      {total===1?t.oneEvent:<><bdi dir="ltr">{total>visible?start+'–'+(start+visible-1)+' / ':''}{total}</bdi> {t.eventCount}</>}
    </span></div>
    <div className="row journalMeta"><span className="row"><Clock3 size={15}/>{stamp(task.created,t,true)} · {t.attempt} {task.attempt}</span>{reuseAction}</div>
    <Checks task={task} t={t} onReopen={onReopen}/>
    <ModelCalls task={task} t={t}/>
    {task.state==='cancelled' && <p>{t.cancelledDetails}</p>}
    {(task.tree||task.question||task.inconsistency)&&['failed','blocked'].includes(task.state)
      ? <details className="technicalEvents"><summary>{t.diagnostic.journal}</summary>{events}</details>
      : events}
    {active(task) && <p>{t.running}</p>}
    <Metadata task={task} t={t}/>
  </section>
}
