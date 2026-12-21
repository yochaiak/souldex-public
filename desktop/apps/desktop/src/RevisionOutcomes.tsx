import { useId } from 'react'
import { keys } from './compare'
import type { Comparison, Locale, RevisionRef, Task } from './engine'

type Result='pass'|'assertion'|'error'|'budget'
type Stage={
  stage:'baseline'|'candidate'; primary:Result; regression?:Result; passed:boolean; shared_budget?:true
}
type Side={attempt:number;status:'empty'|'unavailable'|'recorded';stages:Stage[]}
export type Outcomes={previous:Side;current:Side}

const result=(v:unknown)=>v==='pass'||v==='assertion'||v==='error'||v==='budget'

function validSide(side:Side,{attempt,state}:Pick<RevisionRef,'attempt'|'state'>,noModel:boolean,regression:boolean){
  if(!keys(side,['attempt','status','stages'])||side.attempt!==attempt||
    !Number.isSafeInteger(attempt)||attempt<0||!Array.isArray(side.stages))return false
  const {stages,status}=side
  if(status==='unavailable')return !stages.length&&attempt>0
  if(status==='empty')return !stages.length&&(!attempt||state==='blocked'||state==='paused')
  if(status!=='recorded'||!attempt||!stages.length||stages.length>(noModel?2:3))return false
  for(const [index,row] of stages.entries()){
    const shared=row?.shared_budget===true
    if(!keys(row,['stage','primary','passed',...(regression?['regression']:[]),...(shared?['shared_budget']:[])])||
      row.stage!==(index===0?'baseline':'candidate')||!result(row.primary)||regression&&!result(row.regression))return false
    const exhausted=row.primary==='budget'||row.regression==='budget'
    if(shared&&(!regression||exhausted))return false
    const passed=!shared&&row.primary==='pass'&&(!regression||row.regression==='pass')
    if(row.passed!==passed)return false
    if(index<stages.length-1&&(passed||shared||exhausted||
      index===0&&(row.primary!=='assertion'||regression&&row.regression!=='pass')))return false
  }
  const passed=stages[stages.length-1].passed
  if(state==='review'||state==='complete')return passed&&stages.length>1
  if(state==='unchanged')return passed&&stages.length===1
  if(state==='failed')return !passed
  return state==='blocked'||state==='paused'
}

export function validOutcomes(pair:Outcomes,task:Task,previous:Task){
  // The source summary may now describe a later attempt. Compare the receipts
  // saved with this revision, never substitute the latest task's checks.
  const source=task.revision
  const guard=!!task.regression_name
  return !!source&&keys(pair,['previous','current'])&&
    validSide(pair.previous,source,!!previous.no_model,guard)&&
    validSide(pair.current,task,!!task.no_model,guard)
}

const labels={
  en:{
    title:'Check results',previous:'Source task',current:'Current task',attempt:'Attempt',
    baseline:'Before editing',candidate:'Edit',primary:'Primary test',regression:'Regression test',
    verdict:{pass:'Passed',assertion:'Assertion failed',error:'Test error',budget:'Budget exhausted'},
    shared:'Combined check budget exhausted. This stage failed.',
    originalPass:'The original code passes the revised tests without an edit. This alone does not show that the original failure was fixed.',
    regressionChange:'The regression test passed on the source input and failed on the current input before any edit.',
    initial:'No checks yet.',empty:'No check results were recorded for this attempt.',
    unavailable:'The results for this attempt could not be verified.',
    tests:'The tests changed.',helpers:'The helper files changed.',both:'The tests and helper files changed.',
    caution:'These results cover different conditions.',same:'Tests and helper files match.',sameTests:'Tests match.',
  },
  he:{
    title:'תוצאות הבדיקות',previous:'משימת המקור',current:'המשימה הנוכחית',attempt:'ניסיון',
    baseline:'לפני תיקון',candidate:'תיקון',primary:'בדיקה ראשית',regression:'בדיקת רגרסיה',
    verdict:{pass:'עברה',assertion:'כשל בהשוואה',error:'שגיאת בדיקה',budget:'חריגה מהתקציב'},
    shared:'תקציב הבדיקות המשותף אזל. השלב נכשל.',
    originalPass:'הקוד המקורי עובר את הבדיקות המעודכנות ללא שינוי. התוצאה הזו לבדה אינה מוכיחה שהכשל המקורי נפתר.',
    regressionChange:'בדיקת הרגרסיה עברה בקלט המקורי ונכשלה בקלט הנוכחי עוד לפני התיקון.',
    initial:'טרם בוצעו בדיקות.',empty:'לא נרשמו תוצאות בדיקה לניסיון הזה.',
    unavailable:'לא ניתן לאמת את תוצאות הבדיקות לניסיון הזה.',
    tests:'הבדיקות השתנו.',helpers:'קובצי העזר השתנו.',both:'הבדיקות וקובצי העזר השתנו.',
    caution:'תנאי הבדיקה שונים בין המשימות.',same:'הבדיקות וקובצי העזר זהים.',sameTests:'הבדיקות זהות.',
  },
}

export function RevisionOutcomes({locale,outcomes,files}:{
  locale:Locale;outcomes:Outcomes;files:Comparison['files']
}){
  const l=labels[locale]
  const id=useId()
  const tests=files.some(f=>f.changed&&(f.role==='test'||f.role==='regression'))
  const helpers=files.some(f=>f.changed&&f.role==='dependency')
  // Only compare original inputs. A later edit may have its own outcome.
  const [before,now]=[outcomes.previous.stages[0],outcomes.current.stages[0]]
  const comparable=(row?:Stage)=>!!row&&!row.shared_budget&&
    (row.primary==='pass'||row.primary==='assertion')
  const regressionChange=!tests&&comparable(before)&&comparable(now)&&
    before.regression==='pass'&&now.regression==='assertion'
  const originalPass=tests&&!helpers&&before?.primary==='assertion'&&
    !before.shared_budget&&(!before.regression||before.regression==='pass')&&now?.passed
  const scope=tests&&helpers?l.both:tests?l.tests:helpers?l.helpers:
    files.some(f=>f.role==='dependency')?l.same:l.sameTests
  return <section className="revisionOutcomes" aria-labelledby={id}>
    <h5 id={id}>{l.title}</h5>
    <p className="outcomeScope" data-tests={tests?'changed':'same'} data-helpers={helpers?'changed':'same'}>
      {scope}{(tests||helpers)&&' '+l.caution}
    </p>
    {regressionChange&&<p className="outcomeRegressionChange">{l.regressionChange}</p>}
    {originalPass&&<p className="outcomeOriginalPass">{l.originalPass}</p>}
    <div className="outcomeGrid">
      {(['previous','current'] as const).map(side=>{
        const {attempt,status,stages}=outcomes[side]
        return <section key={side} className="outcomeSide" data-side={side} data-attempt={attempt}
          data-status={status} aria-labelledby={id+side}>
          <h6 id={id+side}>
            {l[side]}{attempt>0&&<span>{l.attempt} <bdi dir="ltr">{attempt}</bdi></span>}
          </h6>
          {status!=='recorded'&&<p>{!attempt?l.initial:l[status]}</p>}
          {stages.map((row,i)=>{
            const label=i?l.candidate+' '+i:l.baseline
            return <div key={i} className="outcomeStage" role="group" aria-label={label}
              data-stage={row.stage} data-passed={row.passed}>
              <strong>{label}</strong>
              {row.shared_budget&&<p className="outcomeBudget">{l.shared}</p>}
              <dl>
                <dt>{l.primary}</dt>
                <dd data-role="primary" data-result={row.primary}>{l.verdict[row.primary]}</dd>
                {row.regression&&<>
                  <dt>{l.regression}</dt>
                  <dd data-role="regression" data-result={row.regression}>{l.verdict[row.regression]}</dd>
                </>}
              </dl>
            </div>
          })}
        </section>
      })}
    </div>
  </section>
}
