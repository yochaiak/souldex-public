import type { ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, FileSearch, History, ShieldCheck } from 'lucide-react'
import { words } from './copy'
import { ConflictChoices } from './ConflictChoices'
import type { Locale, Recall, Task } from './engine'
import type { ChangePair, ConflictPage } from './compare'
import { Diff, FileScope } from './Panes'
import './recall.css'

type Props = {
  locale:Locale
  task:Task
  comparison?:ReactNode
  choices?:ConflictPage
  onConflicts:(pair?:ChangePair)=>void
  onRefresh?:()=>void
  recall?:Recall
  error?:string
  pending:boolean
  onCancel:()=>void
  onReuse:()=>void
  onOrigin:(id:string)=>void
  onForget:(id:string)=>void
}

const labels={
  en:{
    expired:'We couldn’t verify the earlier changes. Refresh to see which fixes still match.',
    refresh:'Refresh matches',
    inspect:'Compare earlier changes',inspecting:'Reading earlier changes…',
    ready:'Change from a previous check', loading:'Looking for a verified change in this project…',
    none:'No matching change', noneBody:'This project has no verified change for these inputs.',
    conflict:'Conflicting changes', conflictBody:'More than one change matches these inputs. Review the previous tasks before choosing an edit.',
    rejected:'Previous change failed', rejectedBody:'This change already failed on the current snapshot. Try a different edit.',
    unavailable:'Unable to confirm this change. Reopen the task and try again.',
    source:'Source task', open:'Open source task', proof:'Verification details', count:'Matching changes',
    artifact:'Source patch digest', current:'Current input digest',
    hint:'This passed on the source task. Saving creates a draft. After approval, the current test runs on the original first. If it fails, the copy is checked in a fresh isolated session. No model will run.',
    goalChanged:'Different request',testChanged:'Test changed',check:'Review this suggestion against the current requirements.',
    cancel:'Cancel', reuse:'Create verification task',
  },
  he:{
    expired:'לא ניתן לאמת את השינויים הקודמים. אפשר לרענן כדי לראות אילו תיקונים עדיין מתאימים.',
    refresh:'רענון התיקונים',
    inspect:'השוואת שינויים קודמים',inspecting:'קריאת השינויים הקודמים…',
    ready:'שינוי מבדיקה קודמת', loading:'מתבצע חיפוש של שינוי מאומת בפרויקט הזה…',
    none:'לא נמצא שינוי מתאים', noneBody:'בפרויקט הזה אין שינוי מאומת שמתאים לקלט הנוכחי.',
    conflict:'נמצאו שינויים סותרים', conflictBody:'יותר משינוי אחד מתאים לקלט הזה. כדאי לעיין במשימות הקודמות לפני בחירת התיקון.',
    rejected:'השינוי הקודם נכשל', rejectedBody:'השינוי כבר נכשל בבדיקה של הגרסה הנוכחית. אפשר לנסות עריכה אחרת.',
    unavailable:'לא ניתן לאמת את פרטי השינוי. יש לפתוח את המשימה מחדש ולנסות שוב.',
    source:'משימת מקור', open:'פתיחת משימת המקור', proof:'פרטי האימות', count:'שינויים מתאימים',
    artifact:'טביעת התיקון הקודם', current:'טביעת הקלט הנוכחי',
    hint:'השינוי עבר את הבדיקה במשימת המקור. השמירה תיצור טיוטה. לאחר אישור תרוץ הבדיקה הנוכחית על המקור. אם היא תיכשל, העותק ייבדק בסביבה מבודדת חדשה. לא יופעל מודל.',
    goalChanged:'הבקשה השתנתה',testChanged:'הבדיקה השתנתה',check:'יש לבחון את ההצעה לפי הדרישות הנוכחיות.',
    cancel:'ביטול', reuse:'יצירת משימת בדיקה',
  },
}

export function RecallPanel({locale,task,recall,comparison,choices,onConflicts,onRefresh,error,pending,onCancel,onReuse,onOrigin,onForget}:Props) {
  const l=labels[locale]
  const t=words(locale)
  const match=recall && recall.id===task.id && recall.digest===task.base ? recall : undefined
  const ready=match?.state==='ready' && match.origin && match.artifact && match.ticket &&
    match.preview && task.target ? match : undefined
  const loading=pending && !recall
  const problem=error || (!loading && (!match || (match.state==='ready' && !ready)) ? l.unavailable : '')
  const state=match?.state
  return <div className="recallPanel" aria-busy={pending}>
    {problem ? <p role="alert"><CircleAlert size={17} aria-hidden/><bdi>{onRefresh?l.expired:problem}</bdi></p>
      : loading ? <p role="status"><FileSearch size={17} aria-hidden/>{l.loading}</p>
      : ready ? <>
        <div className="recallHeader">
          <History size={18} aria-hidden/><strong>{l.ready}</strong>
          <code title={l.artifact} dir="ltr">{ready.artifact?.slice(0,12)}</code>
        </div>
        {(ready.goal_changed||ready.test_changed)&&<div className="recallChanged" role="status">
          <strong>{[ready.goal_changed&&l.goalChanged,ready.test_changed&&l.testChanged].filter(Boolean).join(' · ')}</strong>
          <p>{l.check}</p>
        </div>}
        <Diff t={t} task={{...task,patch:ready.preview!}}/>
        {comparison}
        {task.tree&&<FileScope task={task} t={t}/>}
        <div className="recallOrigin">
          <button type="button" className="textLink" disabled={pending} onClick={()=>onOrigin(ready.origin!)}>
            <ArrowUpRight size={15} aria-hidden/>{l.open}
          </button>
          <details>
            <summary>{l.proof}</summary>
            <dl>
              <dt>{l.source}</dt><dd dir="ltr">{ready.origin}</dd>
              <dt>{l.artifact}</dt><dd dir="ltr">{ready.artifact}</dd>
              <dt>{l.current}</dt><dd dir="ltr">{ready.digest}</dd>
              {task.test_name && <><dt>{t.testFile}</dt><dd dir="ltr">{task.test_name}</dd></>}
              <dt>{l.count}</dt><dd>{ready.count}</dd>
            </dl>
            {ready.fact&&<button type="button" className="textLink" disabled={pending} onClick={()=>onForget(ready.fact!)}>{t.forget}</button>}
          </details>
        </div>
        <p className="recallHint"><ShieldCheck size={17} aria-hidden/>{l.hint}</p>
        {task.regression_name&&<p>{t.regressionPlan}</p>}
      </> : state==='conflict'&&match&&choices?
        <ConflictChoices locale={locale} task={task} count={match.count} page={choices} onCompare={onConflicts} onOrigin={onOrigin} disabled={pending}/>
      : state && state!=='ready' && <div className="recallMessage" role="status">
        {state==='none'?<FileSearch size={21} aria-hidden/>:<CircleAlert size={21} aria-hidden/>}
        <div>
          <h3>{l[state]}</h3>
          <p>{state==='conflict'?l.conflictBody:state==='rejected'?l.rejectedBody:l.noneBody}</p>
          {task.target && <bdi dir="ltr">{task.target}</bdi>}
          {state==='conflict'&&<button className="outline inspectConflict" type="button" disabled={pending} onClick={()=>onConflicts()}>
            <History size={16} aria-hidden/>{pending?l.inspecting:l.inspect}
          </button>}
        </div>
      </div>}
    <footer className="row">
      <button type="button" className="outline" onClick={onCancel} disabled={pending && !!ready}>{l.cancel}</button>
      {problem && onRefresh && <button type="button" className="primary" disabled={pending} onClick={onRefresh}>{l.refresh}</button>}
      {ready && !problem && <button type="button" className="primary" disabled={pending} onClick={onReuse}>{l.reuse}</button>}
    </footer>
  </div>
}
