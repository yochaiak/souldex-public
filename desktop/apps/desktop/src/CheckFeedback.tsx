import { CircleAlert, CircleHelp, Files, Plus } from 'lucide-react'
import type { Copy } from './copy'
import type { Task, TaskCheck, TestConflict } from './engine'
import { exampleCall, examplePrompt, grouped, numericRows } from './ExampleAnswer'
import './checkFeedback.css'

function diagnostic(check:TaskCheck){
  const kind=check.diagnostic?.kind
  if(check.passed || (kind!=='assertion' && kind!=='test_error' && kind!=='budget'))return
  const value=check.diagnostic?.line
  const line=typeof value==='number' && Number.isSafeInteger(value) && value>0 ? value:undefined
  return {kind,line}
}

export function CheckDetail({task,check,t}:{task:Task;check:TaskCheck;t:Copy}){
  if(!(task.tree||task.question||task.inconsistency) || task.state==='cancelled')return null
  const detail=diagnostic(check)
  if(!detail)return null
  const nested=task.inconsistency && detail.line && detail.line>task.inconsistency.primary_line
  return <span className="checkDetail">
    {nested?t.testConflict.inside:t.diagnostic[detail.kind]}{detail.line&&<> · {t.diagnostic.line} {detail.line}</>}
  </span>
}

// The UI receives the ordered checks for the current attempt. A failed
// primary on the original is normally the reason to start the repair.
// A failing regression on the same original prevents the repair altogether.
function problem(task:Task,t:Copy){
  const rows=task.checks
  if(!task.tree||!rows?.length||!['failed','blocked'].includes(task.state)||task.blocked_reason)return
  const width=task.regression_name?2:1
  const group=Math.floor((rows.length-1)/width)
  const checks=rows.slice(group*width)
  const [primary,regression]=checks
  const original=primary.stage==='baseline'
  const failed=checks.filter(row=>!row.passed)
  const check=failed.find(row=>diagnostic(row)?.kind==='budget') ??
    (original&&regression&&!regression.passed?regression:failed[0])
  if(!check?.test_name)return

  const d=t.diagnostic
  const detail=diagnostic(check)
  const info={name:check.test_name,line:detail?.line,original,
    order:group>1?group:undefined,regression:check.test_name===task.regression_name}
  if(detail?.kind==='budget')return {...info,title:d.budgetStop,help:d.checkBudget}
  if(detail?.kind==='test_error')return {...info,title:d.testError,help:d.checkSetup}
  if(original){
    if(info.regression)return {...info,title:t.regressionStopped,help:d.checkOriginal}
    if(task.state==='failed'&&task.no_model&&detail?.kind==='assertion'){
      return {...info,title:d.reproduced,help:d.addExamples}
    }
    return
  }
  const title=failed.length>1?d.both:info.regression&&primary.passed?d.regression:d.primary
  return {...info,title,help:d.checkCopy}
}

const call=(conflict:Pick<TestConflict,'function'|'args'>)=>conflict.function+'('+conflict.args.join(', ')+')'

export function checkFeedback(task:Task,t:Copy):string|undefined{
  if(task.question&&grouped(task.question)){
    return task.question.kind==='text_set'?t.exampleQuestion.batchWhy:examplePrompt(task.question,t)
  }
  if(task.question)return examplePrompt(task.question,t)+' \u2066'+exampleCall(task.question)+'\u2069'
  const same=task.inconsistency
  if(same){
    const expectation=(n:number,value:number)=>t.diagnostic.line+' '+n+' · '+t.testConflict.expected+' \u2066'+value+'\u2069'
    return t.testConflict.sameTitle+'. \u2066'+call(same)+'\u2069. '+expectation(same.primary_line,same.primary_expected)+
      ', '+expectation(same.other_line,same.other_expected)+'. '+t.testConflict.sameReason
  }
  const c=task.conflict
  if(c){
    return t.testConflict.title+'. \u2066'+call(c)+'\u2069 · '+t.primaryTest+' \u2066'+c.primary_expected+
      '\u2069 · '+t.regressionTest+' \u2066'+c.regression_expected+'\u2069. '+t.testConflict.reason
  }
  const issue=problem(task,t)
  if(!issue)return
  const line=issue.line?' · '+t.diagnostic.line+' '+issue.line:''
  return issue.title+' \u2066'+issue.name+'\u2069'+line+'. '+issue.help
}

type Props={task:Task;t:Copy;onReopen?:()=>void}

function Question({task,t,onReopen}:Props){
  const q=task.question!, l=t.exampleQuestion
  const batch=grouped(q)
  const title=q.kind!==undefined?(batch?l.batchTitle:l.title):
    q.rank===q.unknowns?l.validationTitle:batch?l.numericTitle:l.title
  return <section className="exampleQuestion" aria-label={title}>
    <div className="conflictTitle" role="status">
      <CircleHelp size={17} aria-hidden/><strong>{title}</strong>
    </div>
    <p>{batch&&q.kind==='text_set'?l.batchWhy:examplePrompt(q,t)}</p>
    {q.kind!==undefined?<div className="exampleCall">
      <code dir="ltr">{exampleCall(q)}</code>
      {q.kind==='text_set'&&q.extra?.map(axis=>
        <code key={axis} dir="ltr">{exampleCall({...q,probe:axis})}</code>)}
    </div>:numericRows(q).map(({call,parameters,check},i)=>
      <div className="exampleCall" key={i}>
        <code dir="ltr">{call}</code>
        {check&&<span className="validationTag">{l.validation}</span>}
        <div dir="ltr">{parameters.map(p=><bdi key={p}>{p}</bdi>)}</div>
      </div>)}
    <div className="exampleNext">
      <div>
        <span>{l.examples} {q.examples}</span>
        {q.kind!==undefined?<span>{l.rules} {q.rules}</span>
          :q.rank<q.unknowns&&<span>{batch?l.conditions:l.independent} <bdi dir="ltr">{q.rank} / {q.unknowns}</bdi></span>}
      </div>
      <button className="primary" type="button" disabled={!onReopen} onClick={onReopen}>
        <Plus size={15} aria-hidden/>{batch?l.batchAdd:l.add}
      </button>
    </div>
  </section>
}

function Conflict({task,t,onReopen}:Props){
  const l=t.testConflict
  const c=task.inconsistency??task.conflict!
  const same='other_line' in c
  const title=same?l.sameTitle:l.title
  const rows=[
    {label:same?l.failed:t.primaryTest,path:task.test_name,line:c.primary_line,value:c.primary_expected},
    same?{label:l.other,path:task.test_name,line:c.other_line,value:c.other_expected}
      :{label:t.regressionTest,path:task.regression_name,line:c.regression_line,value:c.regression_expected},
  ]
  return <section className={'testConflict'+(same?' sameTestConflict':'')} aria-label={title}>
    <div className="conflictTitle" role="status">
      <CircleAlert size={17} aria-hidden/><strong>{title}</strong>
    </div>
    {same&&<bdi className="conflictPath" dir="ltr">{task.test_name}</bdi>}
    <code className="conflictCall" dir="ltr">{call(c)}</code>
    <div className="conflictCases">
      {rows.map(row=><div key={row.path+':'+row.line} className="conflictCase">
        <div className="conflictMeta">
          <strong>{row.label}</strong>
          <span>{t.diagnostic.line} {row.line}</span>
        </div>
        {!same&&<bdi dir="ltr">{row.path}</bdi>}
        <div className="conflictValue">
          {t.testConflict.expected}<bdi dir="ltr">{row.value}</bdi>
        </div>
      </div>)}
    </div>
    <p>{same?l.sameReason:l.reason}</p>
    <div className="conflictNext">
      <p>{same?l.sameGuidance:l.guidance}</p>
      <button type="button" className="outline" disabled={!onReopen} onClick={onReopen}>
        <Files size={15} aria-hidden/>{same?l.reopen:t.reopenChecks}
      </button>
    </div>
  </section>
}

export function CheckFeedback({task,t,onReopen}:Props){
  if(task.conflict||task.inconsistency)return <Conflict task={task} t={t} onReopen={onReopen}/>
  if(task.question)return <Question task={task} t={t} onReopen={onReopen}/>
  const issue=problem(task,t)
  if(!issue)return null
  return <div role="status" className={'checkFeedback'+(issue.regression?' regressionWarning':'')}>
    <CircleAlert size={17} aria-hidden/>
    <div>
      <strong>{issue.title}</strong>
      <div className="checkLocation">
        <span>{issue.original?t.originalTest:t.changedTest}{issue.order&&' '+issue.order} · {issue.regression?t.regressionTest:t.primaryTest}</span>
        <bdi dir="ltr">{issue.name}</bdi>
        {issue.line&&<span className="checkLine">{t.diagnostic.line} {issue.line}</span>}
      </div>
      <p>{issue.help}</p>
    </div>
  </div>
}
