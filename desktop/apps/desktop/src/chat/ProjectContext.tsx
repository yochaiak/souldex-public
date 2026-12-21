import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, FileCode2, FolderOpen, RefreshCw, Search } from 'lucide-react'
import { catalog } from '../WorkspaceHost'
import { active, effectOf, scoped, useEngine, type Task, type Effect } from '../engine'
import { PageButtons, PageNotice, useHistoryPage } from '../HistoryPage'
import type { Project } from '../ProjectPicker'
import states from '../../../../crates/workbench/task-labels.json'
import { Modal } from './ChatControls'
import type { Controller, Locale } from './kinds'
import { voice } from './voice'
import './projectContext.css'

type Props = {controller: Controller, locale: Locale}
type Browse = Props & {close: (sent?: boolean) => void}

const labels = {
  en: {
    title:'Saved tasks', choose:'Choose a workspace', search:'Search tasks or filenames', empty:'No matching tasks',
    scope:'Browse saved tasks. Opening one never starts work or sends it to a model.',
    unavailable:'Could not read this workspace.', retry:'Try again', back:'All tasks',
    waiting:'This task is running. Closing this window lets it continue.', withdrawn:'This record is no longer available for chat.',
    result:'Task record', attempt:'Attempt', original:'Original', candidate:'Candidate', pass:'Passed', fail:'Failed',
    noChecks:'No recorded checks', patch:'Include changes in the attachment', omitted:'[Excerpt ends here]',
    notice:'Sending saves the text shown here with this chat and shares it with the selected local model.',
    permission:'This task used no model. I allow the local model to read this copy.',
    question:'What do these checks establish, what is still uncertain, and what should I do next?',
    prompt:'Your question', send:'Send to chat', stale:'The record changed or could not be confirmed. Reopen the task.',
    missing:'Select an available local model to send this record.',
    actions:{run:'Run checks',resume:'Resume checks',pause:'Pause',cancel:'Cancel task',export:'Export patch',undo:'Undo export'},
    approval:'Confirm', backOut:'Go back', review:'Review full patch', location:'Export location',
    runner:'Allow one isolated attempt on the saved copy below. Run its tests, try at most one supported edit and verify it. No model will run. The original files stay unchanged.',
    pause:'Revoke the current run. Resuming requires approval for a fresh attempt.',
    cancel:'Permanently cancel this task and hide its changes and diagnostics. Its local record will remain.',
    export:'Save the patch shown below as a new .patch file in this local workspace. The source files stay unchanged.',
    undo:'Delete only the exported .patch file at this location if it is still unchanged. The proposed changes remain available for review.',
    source:'Editable copy', helpers:'Read-only files', applying:'Checking the current record…', rejected:'The operation was not confirmed. Check the latest task status.',
  },
  he: {
    title:'משימות שמורות', choose:'בחירת סביבת עבודה', search:'חיפוש משימה או שם קובץ', empty:'לא נמצאו משימות מתאימות',
    scope:'פתיחת משימה שמורה מיועדת לעיון בלבד. היא לא מפעילה אותה ולא שולחת אותה למודל.',
    unavailable:'לא ניתן לקרוא את סביבת העבודה.', retry:'ניסיון חוזר', back:'כל המשימות',
    waiting:'המשימה פועלת. היא תמשיך גם בסגירת החלון הזה.', withdrawn:'הרשומה הזו כבר אינה זמינה לשיתוף בשיחה.',
    result:'פרטי המשימה', attempt:'ניסיון', original:'מקור', candidate:'שינוי מוצע', pass:'עבר', fail:'נכשל',
    noChecks:'אין בדיקות מתועדות', patch:'לכלול גם את השינויים בקובץ המצורף', omitted:'[סוף הקטע המצורף]',
    notice:'בשליחה, הטקסט המוצג כאן יישמר בשיחה ויועבר למודל המקומי שנבחר.',
    permission:'המשימה הוגדרה ללא מודל. אני מאשר למודל המקומי לקרוא את העותק הזה.',
    question:'מה אפשר להסיק מהבדיקות, מה עדיין לא ברור ומה כדאי לעשות עכשיו?',
    prompt:'השאלה שלך', send:'שליחה לשיחה', stale:'הרשומה השתנתה או שלא ניתן לאמת אותה. יש לפתוח את המשימה מחדש.',
    missing:'כדי לשלוח את הרשומה יש לבחור מודל מקומי זמין.',
    actions:{run:'הרצת בדיקות',resume:'חידוש הבדיקות',pause:'השהיה',cancel:'ביטול המשימה',export:'ייצוא השינויים',undo:'ביטול הייצוא'},
    approval:'אישור', backOut:'חזרה', review:'סקירת כל השינויים', location:'מיקום הקובץ שיוצא',
    runner:'האישור מתיר ניסיון אחד בסביבה מבודדת על העותק השמור של הקבצים המפורטים כאן. יופעלו בדיקות וייבדק לכל היותר תיקון אחד. לא יופעל מודל וקובצי המקור יישארו ללא שינוי.',
    pause:'ההרצה הנוכחית תופסק. כדי לחדש את הבדיקות יידרש אישור לניסיון חדש.',
    cancel:'המשימה תבוטל לצמיתות והשינויים ופרטי האבחון יוסתרו. הרשומה המקומית תישמר.',
    export:'השינויים המוצגים יישמרו בקובץ patch חדש בסביבת העבודה המקומית. קובצי המקור יישארו ללא שינוי.',
    undo:'רק קובץ השינויים שיוצא למיקום הזה יימחק, בתנאי שלא השתנה. השינויים המוצעים יישארו זמינים לסקירה.',
    source:'עותק לעריכה', helpers:'קבצים לקריאה בלבד', applying:'הרשומה העדכנית נבדקת…', rejected:'הפעולה לא אושרה. יש לבדוק את מצב המשימה העדכני.',
  },
}

function record(task: Task, project: Project, locale: Locale, includePatch: boolean) {
  const l = labels[locale]
  const lines = [project.name, task.title, states[locale][task.state]+' · '+l.attempt+' '+task.attempt]
  if (task.target) lines.push(task.target)
  if (task.blocked_reason) lines.push(task.blocked_reason)
  if (!task.checks?.length) lines.push(l.noChecks)
  for (const c of task.checks ?? []) {
    const d = c.diagnostic
    lines.push([c.stage === 'baseline' ? l.original : l.candidate, c.test_name ?? task.test_name,
      c.passed ? l.pass : l.fail, d && d.kind+(d.line ? ' #'+d.line : '')].filter(Boolean).join(' · '))
  }
  if (includePatch && task.patch) {
    const bytes = new TextEncoder().encode(task.patch)
    let end = 4800
    while ((bytes[end] & 192) === 128) end--
    lines.push('', bytes.length <= end ? task.patch : new TextDecoder().decode(bytes.subarray(0, end))+'\n'+l.omitted)
  }
  return lines.join('\n')
}

const shareable = (t: Task) => !t.summary && !active(t) && t.state !== 'cancelled' && !t.reuse_withdrawn
const identity = (t: Task) => JSON.stringify([t.id,t.base,t.attempt,t.state,t.artifact,!!t.manual,!!t.no_model,
  t.target,t.test_name,t.regression_name,t.dependencies,t.export_path])

// Execution is limited to existing immutable no-model grants. Never upgrade
// an inference policy, create a task or apply a patch to a user's checkout.
function operations(task: Task): Effect[] {
  if (task.no_model !== true || task.summary || task.manual || task.reuse || task.reuse_withdrawn ||
      !task.target || !task.test_name || task.state === 'cancelled') return []
  if (active(task)) return ['pause','cancel']
  const op = effectOf(task)
  if (op === 'run' || op === 'resume') return [op,'cancel']
  if (op === 'undo') return task.export_path && task.patch && task.artifact ? [op] : []
  if (op === 'export' && task.patch && task.artifact &&
      task.checks?.some(c=>c.stage==='candidate' && c.passed)) return [op,'cancel']
  return ['failed','review'].includes(task.state) ? ['cancel'] : []
}

function Receipt({controller:c, locale, close, task, project, read, engine}: Browse & {
  task: Task, project: Project, read: () => Promise<Task | undefined>
  engine: ReturnType<typeof useEngine>
}) {
  const l = labels[locale]
  const [patch, include] = useState(false)
  const [granted, grant] = useState(false)
  const [question, edit] = useState<string>(l.question)
  const [sending, wait] = useState(false)
  const [error, fail] = useState('')
  const [approval, review] = useState<Effect>()
  const live = useRef(false)
  useLayoutEffect(() => {live.current = true; return () => {live.current = false}}, [])
  const text = record(task, project, locale, patch)
  const restricted = task.no_model || task.manual
  const available = c.models.includes(c.model)
  const viewing = shareable(task)
  const busy = c.busy || sending || !!engine.pending || (!!engine.executing && !active(task))
  const blocked = busy || !viewing || !available || !question.trim() || (restricted && !granted)
  async function submit(op?: Effect) {
    if (op ? busy || op !== approval : blocked || approval) return
    wait(true)
    fail('')
    const latest = await read()
    if (!live.current) return
    if (!latest || identity(latest) !== identity(task) || latest.patch !== task.patch ||
        record(latest, project, locale, patch) !== text ||
        (op ? !operations(latest).includes(op) : !shareable(latest))) {
      wait(false)
      review(undefined)
      return fail(l.stale)
    }
    if (op) {
      const response = await engine.run(scoped(latest, op))
      if (!live.current) return
      review(undefined)
      wait(false)
      if (!response) fail(l.rejected)
    } else {
      wait(false)
      if (!c.send(question, [{name:'task-record.txt', text}], 'chat')) return fail(l.missing)
      close(true)
    }
  }
  const changes = <pre dir="ltr" tabIndex={0}>{task.patch}</pre>
  return <div className="sdReceipt">
    <pre dir="auto" tabIndex={0} aria-label={l.result}>{text}</pre>
    {active(task) && <p role="status">{l.waiting}</p>}
    {task.state==='complete' && task.export_path && <p>{l.location} <bdi dir="ltr">{task.export_path}</bdi></p>}
    {error && <p role="alert">{error}</p>}
    {approval ? <section className="sdApproval">
      <strong>{l.actions[approval]}</strong>
      <small><bdi>{task.id}</bdi> · <bdi>{task.base.slice(0,12)}</bdi></small>
      {approval==='run' || approval==='resume' ? <>
        <p>{l.runner}</p>
        <small>{l.source} · <bdi>{task.target}</bdi></small>
        <small>{l.helpers}</small>
        <pre dir="ltr">{[task.test_name,task.regression_name,...(task.dependencies ?? [])].filter(Boolean).join('\n')}</pre>
      </> : <p>{l[approval]}</p>}
      {approval==='export' && changes}
      {sending && <p role="status">{engine.executing===task.id ? l.waiting : l.applying}</p>}
      <div className="sdTaskActions">
        <button type="button" disabled={sending} onClick={()=>review(undefined)}>{l.backOut}</button>
        <button type="button" className={approval==='cancel'||approval==='undo'?'sdDelete':'sdPrimary'}
          disabled={busy} onClick={()=>void submit(approval)}>{l.approval} · {l.actions[approval]}</button>
      </div>
    </section> : <>
    {viewing && task.patch && <details><summary>{l.review}</summary>{changes}</details>}
    <div className="sdTaskActions">{operations(task).map(op=>
      <button key={op} type="button" disabled={busy}
        className={op==='cancel'||op==='undo'?'sdDangerText':''}
        onClick={()=>{review(op); fail(''); include(false); grant(false)}}>{l.actions[op]}</button>)}</div>
    {viewing && <>
    {task.patch && <label><input type="checkbox" checked={patch} disabled={sending}
      onChange={e=>{include(e.target.checked); grant(false)}}/>{l.patch}</label>}
    <label className="sdTaskQuestion">{l.prompt}
      <textarea dir="auto" rows={2} value={question} disabled={sending} maxLength={1000} onChange={e=>edit(e.target.value)}/>
    </label>
    <p>{l.notice} <bdi>{c.model}</bdi></p>
    {restricted && <label><input type="checkbox" checked={granted} disabled={sending}
      onChange={e=>grant(e.target.checked)}/>{l.permission}</label>}
    {!available && <p role="alert">{l.missing}</p>}
    <button type="button" className="sdPrimary" disabled={!!blocked} onClick={()=>void submit()}>
      <ArrowUp size={16}/>{l.send}
    </button>
    </>}
    </>}
  </div>
}

function Tasks(props: Browse & {project: Project}) {
  const {project,locale} = props
  const l = labels[locale]
  const [focus, select] = useState('')
  const engine = useEngine(project.id, focus)
  const {snapshot, fault, refresh, run, pageTasks} = engine
  const recent = useMemo(()=>snapshot?.tasks.slice(0, snapshot.recent_count) ?? [], [snapshot])
  const page = useHistoryPage(recent, snapshot?.more_tasks, pageTasks)
  const terms = page.query.toLowerCase().trim().split(/\s+/)
  const rows = page.remote ? page.rows : recent.filter(t=>terms.every(term=>
    [t.title,t.id,t.target,t.test_name,t.regression_name,...(t.dependencies ?? []),states[locale][t.state]]
      .some(field=>field?.toLowerCase().includes(term))))
  const task = snapshot?.focus === focus && snapshot.tasks.find(t=>t.id===focus && !t.summary)
  const read = async () => {
    const answer = await run({op:'list'})
    return answer?.focus === focus ? answer.tasks.find(t=>t.id===focus) : undefined
  }
  return <>
    {focus && <button type="button" className="sdTaskBack" onClick={()=>select('')}><ArrowLeft size={16}/>{l.back}</button>}
    {fault ? <p role="alert">{l.unavailable} <button onClick={()=>void refresh()}>{l.retry}</button></p> :
      !snapshot || (focus && !task) ? <p role="status">{voice[locale].loading}</p> :
      task ? !task.reuse_withdrawn && task.state!=='cancelled' ?
        <Receipt key={identity(task)} {...props} task={task} read={read} engine={engine}/> :
        <p role="status">{states[locale][task.state]} · {l.withdrawn}</p> :
      <>
        <label className="sdTaskSearch"><Search size={16}/>
          <input type="search" dir="auto" aria-label={l.search} placeholder={l.search}
            value={page.query} onChange={e=>page.search(e.target.value)}/>
        </label>
        <PageNotice page={page} locale={locale}/>
        <div className="sdTaskRows" aria-busy={page.blocked}>
          {rows.map(t=><button type="button" key={t.id} disabled={page.blocked} onClick={()=>select(t.id)}>
            <FileCode2 size={17}/><span><bdi>{t.title}</bdi><small>{states[locale][t.state]} · <bdi>{t.id.slice(0,8)}</bdi> {t.target && <bdi>{t.target}</bdi>}</small></span>
          </button>)}
          {!page.blocked && !rows.length && <p role="status">{l.empty}</p>}
        </div>
        <PageButtons page={page} locale={locale} kind="tasks"/>
      </>}
  </>
}

function Picker(props: Browse) {
  const {locale,close} = props
  const l = labels[locale]
  const [projects, set] = useState<Project[]>()
  const [workspace, choose] = useState('local')
  const [retry, refresh] = useState(0)
  useEffect(()=>{
    let live = true
    void catalog().then(({projects})=>{if (live) set([{id:'local',name:voice[locale].local},...projects])},
      ()=>{if (live) set([])})
    return ()=>{live=false}
  },[locale,retry])
  const project = projects?.find(p=>p.id===workspace)
  return <Modal kind="sdTaskPicker" title={l.title} t={voice[locale]} close={()=>close()}>
    <p>{l.scope}</p>
    {!projects ? <p role="status">{voice[locale].loading}</p> : !projects.length ?
      <p role="alert">{l.unavailable} <button onClick={()=>{set(undefined);refresh(n=>n+1)}}><RefreshCw size={14}/>{l.retry}</button></p> :
      projects.length>1&&<select aria-label={l.choose} value={workspace} onChange={e=>choose(e.target.value)}>
        {projects.map(p=><option value={p.id} key={p.id}>{p.name}</option>)}
      </select>}
    {project && <Tasks key={project.id} {...props} project={project}/>}
  </Modal>
}

export function ProjectContext(props: Props) {
  const [open, show] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function close(sent=false) {
    show(false)
    if (sent) trigger.current?.closest('dialog.sdDrawer')?.dispatchEvent(new Event('cancel',{cancelable:true}))
  }
  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" onClick={()=>show(true)}>
      <FolderOpen size={18}/>{labels[props.locale].title}
    </button>
    {open && <Picker key={props.controller.active?.id} {...props} close={close}/>}
  </>
}
