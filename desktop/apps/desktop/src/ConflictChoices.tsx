import { ArrowUpRight, ChevronDown, GitCompare } from 'lucide-react'
import { words } from './copy'
import { useState } from 'react'
import type { Locale, Task } from './engine'
import type { ChangePair, ConflictPage } from './compare'
import { Diff } from './Panes'
import './conflictChoices.css'

type Props={
  locale:Locale
  task:Task
  count:number
  page:ConflictPage
  onCompare:(pair:ChangePair)=>void
  onOrigin:(id:string)=>void
  disabled:boolean
}

const labels={
  en:{
    heading:'Conflicting changes',
    controls:'Choose changes to compare',first:'First change',second:'Second change',
    compare:'Compare',loading:'Checking both changes…',newest:'newest',oldest:'oldest',
    invalid:'Choose two different change numbers.',
    showing:(a:number,b:number,count:number)=>'Comparing changes '+a+' and '+b+' of '+count+'.',
    info:'Each change passed its own checks. Original patches are ordered by when the source task was created, newest first. No change can be applied while the conflict remains.',
    partial:(n:number)=>'Showing 2 of '+n+' changes.',
    change:'Change',source:'Source task',digest:'Patch digest',
    goal:'Different request',sameGoal:'Same request',test:'Test changed',sameTest:'Same test',
    evidence:'Open evidence for change',
  },
  he:{
    heading:'נמצאו שינויים סותרים',
    controls:'בחירת שינויים להשוואה',first:'שינוי ראשון',second:'שינוי שני',
    compare:'השוואה',loading:'השינויים נבדקים…',newest:'החדש ביותר',oldest:'הישן ביותר',
    invalid:'יש לבחור שני מספרי שינוי שונים.',
    showing:(a:number,b:number,count:number)=>'השוואת שינויים '+a+' ו־'+b+' מתוך '+count+'.',
    info:'כל שינוי עבר את הבדיקות במשימת המקור שלו. התיקונים מסודרים לפי מועד יצירת המשימה, מהחדשה לישנה. כל עוד יש סתירה, אי אפשר להחיל אף אחד מהם.',
    partial:(n:number)=>'מוצגים 2 מתוך '+n+' שינויים.',
    change:'שינוי',source:'משימת המקור',digest:'טביעת התיקון',
    goal:'הבקשה השתנתה',sameGoal:'אותה בקשה',test:'הבדיקה השתנתה',sameTest:'אותה בדיקה',
    evidence:'פתיחת הראיות לשינוי',
  },
}

function PairChooser({locale,count,page,onCompare,disabled}:Pick<Props,'locale'|'count'|'page'|'onCompare'|'disabled'>){
  const l=labels[locale]
  const [values,setValues]=useState(()=>page.pair.map(String))
  const [a,b]=values.map(Number)
  const valid=a!==b&&values.every(v=>/^[1-9][0-9]*$/.test(v)&&Number(v)<=count)
  const changed=a!==page.pair[0]||b!==page.pair[1]
  const change=(slot:number,value:string)=>setValues(prev=>prev.map((v,i)=>slot===i?value:v))
  return <>
    <fieldset className="choiceSelect" aria-label={l.controls} disabled={disabled}>
      {[l.first,l.second].map((label,i)=><label key={label}>
        <span>{label}</span>
        {count<=100?<select value={values[i]} onChange={e=>change(i,e.currentTarget.value)}>
          {Array.from({length:count},(_,i)=><option key={i} value={i+1}>
            {i+1}{i===0?' · '+l.newest:i===count-1?' · '+l.oldest:''}
          </option>)}
        </select>:<input type="text" inputMode="numeric" dir="ltr" maxLength={String(count).length} value={values[i]}
          autoComplete="off" onChange={e=>change(i,e.currentTarget.value)}/>}
      </label>)}
      <button type="button" className="primary" disabled={!valid||!changed}
        onClick={()=>onCompare([a,b])}><GitCompare size={16} aria-hidden/>{l.compare}</button>
    </fieldset>
    {!valid&&<p role="alert" className="pairError">{l.invalid}</p>}
    <p role="status" className="choicePartial">{disabled?l.loading:
      page.pair[0]===1&&page.pair[1]===2?l.partial(count):l.showing(...page.pair,count)}</p>
  </>
}

export function ConflictChoices({locale,task,count,page,onCompare,onOrigin,disabled}:Props){
  const l=labels[locale]
  const t=words(locale)
  const [first,second]=page.choices
  const show=task.target&&count>=2&&first&&second&&first.artifact!==second.artifact&&
    first.origin!==second.origin&&first.preview!==second.preview
  // Even a shared 12-character prefix must not make the patches look identical.
  let prefix=12
  while(show&&prefix<64&&first.artifact.slice(0,prefix)===second.artifact.slice(0,prefix))prefix++
  return <section className="conflictChoices" aria-label={l.heading}>
    <h3><GitCompare size={19} aria-hidden/>{l.heading}</h3>
    <p>{l.info}</p>
    {show&&count>2&&<PairChooser locale={locale} count={count} page={page} onCompare={onCompare} disabled={disabled}/>}
    {show&&!disabled&&<div className="choiceGrid">
      {[first,second].map((change,index)=>{
        const number=page.pair[index]
        const open=l.evidence+' '+number
        return <article className="conflictChoice" key={change.artifact} aria-label={l.change+' '+number}>
          <div className="choiceSource">
            <details>
              <summary>
                <span>{l.change} {number}</span>
                <code className="choiceDigest" dir="ltr">{change.artifact.slice(0,prefix)}</code>
                <ChevronDown size={15} aria-hidden/>
              </summary>
              <dl>
                <dt>{l.source}</dt><dd dir="ltr">{change.origin}</dd>
                <dt>{l.digest}</dt><dd dir="ltr">{change.artifact}</dd>
              </dl>
            </details>
            <h4 className="choiceTitle"><bdi>{change.title}</bdi></h4>
            <p className="choiceFlags">
              {change.goal_changed?l.goal:l.sameGoal} · {change.test_changed?l.test:l.sameTest}
            </p>
          </div>
          <Diff task={{...task,patch:change.preview}} t={t}/>
          <button type="button" className="textLink" disabled={disabled} onClick={()=>onOrigin(change.origin)}>
            <ArrowUpRight size={16} aria-hidden/>{open}
          </button>
        </article>
      })}
    </div>}
  </section>
}
