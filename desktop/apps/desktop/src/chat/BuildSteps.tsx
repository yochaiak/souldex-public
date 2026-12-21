import {useId,useMemo,useState} from 'react'
import {ArrowRight, Check, ChevronDown, CircleDashed, Files} from 'lucide-react'
import type {Conversation,Locale,Message,Version} from './kinds'
import {verifiedPrefix,workflowFor} from './workflowCheck'
import {resumedChecks} from './taskContinuity'
import {checkDescription,stepDetails,stepSource} from './stepDetails'
import './BuildSteps.css'

type Props={
  message:Message
  conversation?:Conversation
  locale:Locale
  version?:Version
  review?:{number:number,open:boolean,show:()=>void}
  resume?:()=>void
  onExpand?:()=>void
  disabled?:boolean
}

// Roadmap text describes intentions. Checkmarks refer only to workflows
// observed by the runtime. Never promote a model's own progress narration.
export function BuildSteps({message,conversation,version,locale,review,resume,onExpand,disabled}:Props){
  const [expanded,setExpanded]=useState<boolean>()
  const build=message.buildProgress
  const [inspected,inspect]=useState<number>()
  const id=useId()
  const source=stepSource(conversation,message,version)
  const details=useMemo(()=>stepDetails(source,build,version),[source,build,version])
  const rows=build?.roadmap?.milestones
  if(!build||!Array.isArray(rows)||!rows.length||!Array.isArray(build.passed))return null
  const live=message.state==='streaming'
  const he=locale==='he'
  const complete=details?details.checks.length===rows.length:!!(version&&version.report?.ok&&workflowFor(version)?.ok&&
    version.executionSuite?.length===rows.length&&build.passed.length===rows.length)
  const pending=version?.pendingMilestones??0
  const possible=Number.isSafeInteger(pending)&&pending>=0?Math.max(0,rows.length-pending):0
  // An older plan can have a fresh check even without an authored pin.
  // Do not show historical successes contradicted by this version’s report.
  const recorded=details?.checks.length??(pending&&version&&(version.report||build.requirementPin)?
    verifiedPrefix(version,build.passed).length:undefined)
  const inherited=resumedChecks(conversation,message)
  const checked=complete?rows.length:Math.min(rows.length-1,recorded??inherited??build.passed.length,possible)
  const cursor=inherited===undefined?checked:Math.min(rows.length-1,build.passed.length)
  const count=he?('נבדקו '+checked+' מתוך '+rows.length):(checked+' of '+rows.length+' checked')
  const active=rows[cursor]
  const status=complete?(he?'כל השלבים נבדקו':'All steps checked'):
    live?(he?'בעבודה':'In progress'):message.state==='stopped'?(he?'נעצר':'Stopped'):
    message.state==='error'?(he?'העבודה נקטעה':'Interrupted'):(he?'טרם אומת':'Needs checking')
  // A new step can begin before its new file list is available. Never
  // borrow the previous step's file count during that handoff.
  const paths=live&&!build.nextStage&&Array.isArray(message.filePlan?.files)?message.filePlan.files:[]
  const finished=new Set(Array.isArray(build.completedPaths)?build.completedPaths:[])
  const prepared=paths.filter(f=>finished.has(f.path)).length
  const progress=!prepared?'':paths.length===1?(he?'הקובץ מוכן':'File prepared'):
    he?'הוכנו '+prepared+' מתוך '+paths.length+' קבצים':prepared+' of '+paths.length+' files prepared'
  const open=expanded??(live&&rows.length<=4)
  const fileCount=version?Object.keys(version.files??{}).length:0
  const quantity=he?(fileCount===1?'קובץ אחד':fileCount+' קבצים'):(fileCount===1?'1 file':fileCount+' files')
  const state=(i:number)=>i<checked?'checked':i===cursor&&live?'active':i<=cursor?'incomplete':'pending'
  return <div className="sdBuildCard" data-status={complete?'checked':live?'active':'incomplete'}>
    <details className="sdBuildSteps" open={open} onToggle={event=>{
      if(!event.currentTarget.open)inspect(undefined)
      if(event.currentTarget.open!==open)setExpanded(event.currentTarget.open)
    }}>
      <summary onClick={open?undefined:onExpand}>
        <span className="sdPlanHeading">
          <span>{he?'שלבי העבודה':'Project plan'}</span>
          <span className="sdStepCount" aria-live={live?'polite':'off'}>{count}</span>
          <ChevronDown size={16} aria-hidden/>
        </span>
        <span className="sdStepTrack" aria-hidden>
          {rows.map((_,i)=><i key={i} data-state={state(i)}/>)}
        </span>
        {!open&&active&&<span className="sdStepFocus">
          <span className="sdStepStatus">{status}</span>
          <bdi>{active.title}</bdi>
          {progress&&<small>{progress}</small>}
        </span>}
      </summary>
      <ol>
        {rows.map((step,i)=>{
          const current=state(i)
          const label=i<checked?(he?'נבדק':'Checked'):i===cursor?status:
            i<cursor?(he?'טרם אומת':'Needs checking'):he?'בהמשך':'Upcoming'
          const reviewing=open&&inspected===i
          const heading=<span className="sdStepLine">
            <bdi>{step.title}</bdi>
            {i>=checked&&i<=cursor&&<span className="sdStepStatus" aria-hidden>{label}</span>}
          </span>
          return <li key={i} data-state={current} aria-current={current==='active'?'step':undefined}>
            <span className="sdStepMark" role="img" aria-label={label}>
              {current==='checked'?<Check size={11} strokeWidth={2.8} aria-hidden/>:
                current==='incomplete'?<CircleDashed size={16} aria-hidden/>:null}
            </span>
            <div>
              {details?<button className="sdStepInspect" type="button" aria-expanded={reviewing}
                aria-controls={reviewing?id+i:undefined}
                aria-label={(he?'הבקשה והבדיקה עבור ':'Request and check for ')+step.title}
                onClick={()=>{
                  if(!reviewing)onExpand?.()
                  inspect(reviewing?undefined:i)
                }}
                onKeyDown={e=>{if(e.key==='Escape'&&reviewing)inspect(undefined)}}>
                {heading}<ChevronDown size={15} aria-hidden/>
              </button>:heading}
              {details&&reviewing&&<div className="sdStepDetail" id={id+i}>
                <strong>{he?'מתוך הבקשה שלך':'From your request'}</strong>
                {details.groups[i].map((text,n)=><p key={n} dir="auto">{text}</p>)}
                <div className="sdStepFinding" data-checked={!!details.checks[i]}>
                  {details.checks[i]?<Check size={14} aria-hidden/>:<CircleDashed size={14} aria-hidden/>}
                  <span>{checkDescription(details.checks[i],i<build.passed.length,locale)}</span>
                </div>
              </div>}
              {i===cursor&&open&&!reviewing&&step.objective&&<p dir="auto">{step.objective}</p>}
              {i===cursor&&progress&&<small>{progress}</small>}
            </div>
          </li>
        })}
      </ol>
    </details>
    {(review||resume)&&<div className="sdBuildActions">
      {review&&<span className="sdSavedVersion">
        <Files size={15} aria-hidden/>
        <span>{he?'גרסה':'Version'} {review.number}{fileCount>0&&' · '+quantity}</span>
      </span>}
      <div>
        {review&&<button className={resume||review.open?'sdBuildReview':'sdPrimary'} type="button"
          disabled={disabled} onClick={review.show}>
          {review.open?(he?'הסתרת הפרויקט':'Hide project'):(he?'סקירת הגרסה':'Review version')}
        </button>}
        {resume&&<button className="sdPrimary" type="button" disabled={disabled} onClick={resume}>
          {he?'המשך העבודה':'Continue building'}<ArrowRight size={15} aria-hidden/>
        </button>}
      </div>
    </div>}
  </div>
}
