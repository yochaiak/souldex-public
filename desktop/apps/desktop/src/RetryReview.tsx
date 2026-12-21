import { History, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { words } from './copy'
import type { Locale, Runtime, Task } from './engine'
import { MemoryAdvisory } from './MemorySnapshot'
import './retryReview.css'

type Props={
  task:Task
  host?:NonNullable<Runtime['host']>
  locale:Locale
  refresh:()=>Promise<void>
  disabled:boolean
}

const labels={
  en:{
    copy:'Create draft without a model',approve:'Approve new attempt',
    plan:'Keep these files in a separate task. Local rules can propose a fix or ask for another example. You choose when to run it.',
    copyFailed:'Could not confirm the new draft. Check recent tasks before trying again.',
    title:'Review the interruption',previous:'Model call interrupted',
    none:'No stop by the memory guard was recorded.',
    current:'Current memory pressure',refresh:'Refresh memory reading',checking:'Checking…',
    approval:'Refreshing does not run the model. Approval starts a new attempt with the same input.',
  },
  he:{
    copy:'יצירת טיוטה ללא מודל',approve:'אישור ניסיון חדש',
    plan:'אותם קבצים יישמרו במשימה נפרדת. הכללים המקומיים עשויים למצוא תיקון או לבקש דוגמה נוספת. ההרצה תדרוש אישור.',
    copyFailed:'לא ניתן לאשר שהטיוטה נוצרה. כדאי לבדוק את המשימות האחרונות לפני ניסיון נוסף.',
    title:'פרטי העצירה',previous:'הפנייה למודל נקטעה',
    none:'לא תועדה עצירה מצד מנגנון ההגנה על הזיכרון.',
    current:'לחץ הזיכרון כעת',refresh:'רענון מדידת הזיכרון',checking:'המדידה מתעדכנת…',
    approval:'הרענון לא מפעיל את המודל. ניסיון חדש עם אותו קלט יתחיל רק לאחר אישור.',
  },
}

export const retryAction=(locale:Locale)=>labels[locale].approve
export const interrupted=(task:Task)=>task.state==='blocked' && !task.manual && !task.no_model &&
  !task.summary && task.usage_pending==='model' && task.model_calls?.at(-1)?.finish==='interrupted' &&
  !!task.model_calls.at(-1)?.trace
export const canCopyRules=(task:Task)=>!!task.target && !task.manual && !task.no_model &&
  !task.summary && ['draft','failed','paused','blocked'].includes(task.state)

export function RulesCopy({locale,disabled,create}:{
  locale:Locale;disabled:boolean;create:()=>Promise<boolean>
}){
  const [failed,setFailed]=useState(false)
  const l=labels[locale]
  const copy=async()=>{
    if(disabled)return
    const created=await create()
    setFailed(!created)
  }
  return <section className="rulesCopy">
    <button type="button" className="outline" aria-describedby="rulesCopyPlan" disabled={disabled} onClick={()=>void copy()}>
      <ShieldCheck size={16} aria-hidden/>{l.copy}
    </button>
    <p id="rulesCopyPlan">{l.plan}</p>
    {failed&&<p className="fileError" role="alert">{l.copyFailed}</p>}
  </section>
}

export function RetryReview({task,host,locale,refresh,disabled}:Props){
  const [reading,setReading]=useState(false)
  const [failed,setFailed]=useState(false)
  const call=task.model_calls?.at(-1)
  if(!interrupted(task)||!call?.trace)return null
  const t=words(locale)
  const l=labels[locale]
  const trace=t.calls.trace
  const {phase,guard}=call.trace
  const pressure=failed||!host?'unknown':host.pressure
  const update=async()=>{
    if(disabled||reading)return
    setReading(true)
    try{await refresh();setFailed(false)}
    catch{setFailed(true)}
    finally{setReading(false)}
  }
  return <section className="retryReview" aria-label={l.title}>
    <div className="retryPrevious">
      <div><History size={16} aria-hidden/><span>{t.attempt} <bdi dir="ltr">{task.attempt}</bdi> · {l.previous}</span></div>
      <strong>{guard==='none'?l.none:trace.stops[guard]}</strong>
      <p>{trace.phase} · {trace.phases[phase]}</p>
    </div>
    <div className="retryCurrent">
      <div>
        <span>{l.current}</span>
        <output aria-label={l.current}>{reading?l.checking:pressure==='unknown'?t.unavailable:t[pressure]}</output>
      </div>
      <button type="button" className="outline" onClick={()=>void update()} disabled={disabled||reading} aria-busy={reading}>
        <RefreshCw size={15} aria-hidden/>{l.refresh}
      </button>
    </div>
    {host&&!failed&&!reading&&<MemoryAdvisory host={host} locale={locale}/>}
    <p className="retryApproval">{l.approval}</p>
  </section>
}
