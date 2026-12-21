import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {ChevronDown, FileCheck2, GitCompare, RotateCcw, Upload} from 'lucide-react'
import {bytes, fileKey, inputScope, limits, size, validAttachment, validText} from './attachmentScope'
import {words,type Copy} from './copy'
import {ProjectExamples} from './ProjectExamples'
import {ListRevision,useListRevision} from './ListRevision'
import {useCombinedList} from './CombinedList'
import {ExampleAnswer,prepareExample,combinedCode,type Answer} from './ExampleAnswer'
import {ComparisonRow,comparisonLabels} from './ComparisonRow'
import {bindExpectations, ExpectationEditor, reviseExpectation, type Correction, type Literal} from './ExpectationEdit'
import {stageFiles,type Replacements} from './stageFiles'
import type {AttachedFiles, Locale, Task, TestInconsistency} from './engine'
import './savedFiles.css'

export const savedLabels={
  en:{
    open:'Reuse files',title:'Review saved files',apply:'Use in new draft',cancel:'Cancel',
    loading:'Opening the saved copies…',error:'These files are unavailable or the task changed. Reopen the original task.',
    info:'Review the copies saved with this task. You can select a revised test from disk. The original task and files will stay unchanged.',
    replace:'Load revised test',restore:'Restore saved test',changed:'Revised',original:'Saved',latest:'New version',
    invalid:'Choose a UTF-8 test with the same file name, up to 16 KiB.',
    same:'This file is identical to the saved version.',replacing:'Replace the unfinished draft in this project',
    caution:'This draft will use No model. Creating a task and approving a run are separate steps.',
    approval:'Review all the files and the model setting before creating a task. Execution needs separate approval.',
    loadingTest:'Reading the selected file…',
    changes:'Changes for the new draft',review:'Review changes',
    helpers:'Open a helper to preview or replace its contents for a new draft. Helpers stay read-only during a run.',
    replaceHelper:'Load revised helper',restoreHelper:'Restore saved helper',revisedHelper:'Revised',
    ambiguous:'Another file has this name. Choose the folder again in a new task to avoid mixing up the paths.',
    invalidHelper:'Choose a UTF-8 helper with the exact same file name, up to 48 KiB.',
    overLimit:'Helpers must total at most 160 KiB. Choose a smaller file or restore a saved helper.',
    sensitive:'This file may contain sensitive data. Choose a different revision.',
    guardError:'Closing this window may lose your changes. Use them in a new draft first.',
    unsaved:'Discard the file changes you selected for the new draft?',
    unsavedAnswer:'Discard the revised files and your answer?',discard:'Discard file changes',
    disconnected:'The local engine disconnected. Leave this dialog open to keep your changes while it reconnects.',
  },
  he:{
    open:'שימוש חוזר בקבצים',title:'סקירת קבצים שמורים',apply:'העברה לטיוטה חדשה',cancel:'ביטול',
    loading:'פתיחת העותקים השמורים…',error:'הקבצים אינם זמינים או שהמשימה השתנתה. יש לפתוח שוב את המשימה המקורית.',
    info:'אלה העותקים שנשמרו במשימה. אפשר לטעון בדיקה מעודכנת מהמחשב. המשימה והקבצים המקוריים יישארו ללא שינוי.',
    replace:'טעינת בדיקה מעודכנת',restore:'שחזור הבדיקה השמורה',changed:'עודכנה',original:'הגרסה השמורה',latest:'הגרסה החדשה',
    invalid:'יש לבחור קובץ בדיקה באותו שם, בקידוד UTF-8 ובגודל של עד 16 KiB.',
    same:'הקובץ זהה לגרסה השמורה.',replacing:'להחליף את הטיוטה שטרם נשלחה בפרויקט הזה',
    caution:'הטיוטה תעבוד ללא מודל. יצירת משימה והפעלתה דורשות אישורים נפרדים.',
    approval:'לפני יצירת משימה כדאי לבדוק את הקבצים ואת בחירת המודל. ההרצה דורשת אישור נפרד.',
    loadingTest:'קריאת הקובץ שנבחר…',
    changes:'שינויים בטיוטה החדשה',review:'סקירת שינויים',
    helpers:'אפשר לפתוח קובץ עזר כדי לעיין בו או לבחור גרסה מעודכנת לטיוטה חדשה. בזמן ההרצה קובצי העזר יישארו לקריאה בלבד.',
    replaceHelper:'טעינת קובץ עזר מעודכן',restoreHelper:'שחזור קובץ העזר השמור',revisedHelper:'עודכן',
    ambiguous:'יש קובץ נוסף באותו שם. כדי למנוע בלבול בין הנתיבים, יש לבחור שוב את התיקייה במשימה חדשה.',
    invalidHelper:'יש לבחור קובץ עזר באותו שם בדיוק, בקידוד UTF-8 ובגודל של עד 48 KiB.',
    overLimit:'הגודל הכולל של קובצי העזר מוגבל ל־160 KiB. יש לבחור קובץ קטן יותר או לשחזר קובץ עזר שמור.',
    sensitive:'ייתכן שהקובץ מכיל מידע רגיש. יש לבחור גרסה אחרת.',
    guardError:'סגירת החלון עלולה לגרום לאובדן השינויים. כדאי להעביר אותם לטיוטה חדשה תחילה.',
    unsaved:'לוותר על השינויים בקבצים שבחרת לטיוטה החדשה?',
    unsavedAnswer:'לוותר על הקבצים המעודכנים ועל התשובה?',discard:'ויתור על השינויים בקבצים',
    disconnected:'החיבור למנוע המקומי נותק. כדי לשמור על השינויים עד לחידוש החיבור, יש להשאיר את החלון פתוח.',
  },
}

type FileCopy={name:string;text:string}
type Saved={ok:true;workspace:string;saved_input:{id:string;digest:string;attempt:number;no_model:boolean;input:AttachedFiles;expectation_sites?:Task['expectation_sites']}}
type Props={
  workspace:string;task:Task;locale:Locale;hasDraft:boolean;noModel:boolean;connected:boolean
  answer:Answer;onAnswer:(answer:Answer)=>void;discard:boolean;guardFailed:boolean
  correction:Correction;onCorrection:(change:Correction)=>void
  onDirtyChange:(changed:boolean)=>void
  apply:(files:AttachedFiles)=>void;cancel:()=>void
}
const fields=(v:object,allowed:string[])=>Object.keys(v).every(key=>allowed.includes(key))

export function sameConflict(a?:Task['conflict'],b?:Task['conflict']){
  if(!a||!b)return a===b
  return a.function===b.function&&a.args.join(',')===b.args.join(',')&&
    a.primary_line===b.primary_line&&a.primary_expected===b.primary_expected&&
    a.regression_line===b.regression_line&&a.regression_expected===b.regression_expected
}

export function sameInconsistency(a?:TestInconsistency,b?:TestInconsistency){
  if(!a||!b)return a===b
  return a.function===b.function&&a.args.join(',')===b.args.join(',')&&
    a.primary_line===b.primary_line&&a.primary_expected===b.primary_expected&&
    a.other_line===b.other_line&&a.other_expected===b.other_expected
}

// The response lives in this dialog only. It never enters project history,
// ordinary polling, a global cache or the composer until the user confirms.
async function readSnapshot(workspace:string,task:Task) {
  const message={op:'snapshot',id:task.id,digest:task.base}
  const reply=await invoke<Saved>('request',{message,workspace,view:{focus:task.id}})
  const saved=reply?.saved_input
  if(!reply?.ok||reply.workspace!==workspace||!fields(reply,['ok','workspace','saved_input'])||
    !saved||!fields(saved,['id','digest','attempt','no_model','input','expectation_sites'])||
    saved.id!==task.id||saved.digest!==task.base||saved.attempt!==task.attempt||
    saved.no_model!==!!task.no_model||task.manual||!task.target||task.summary)throw Error()
  const f=saved.input
  if(!validAttachment(f)||fileKey(task)!==fileKey(inputScope(f)))throw Error()
  if(task.inconsistency){
    const lines=f.test.split(/\r?\n/)
    if(!lines[task.inconsistency.primary_line-1]?.trim()||!lines[task.inconsistency.other_line-1]?.trim())throw Error()
  }
  return {files:f,sites:await bindExpectations(task,f.test,saved.expectation_sites)}
}

function TestSource({text,line,count=1}:{text:string;line?:number;count?:number}){
  const box=useRef<HTMLPreElement>(null)
  useLayoutEffect(()=>{
    const pre=box.current
    const mark=pre?.querySelector('mark')
    if(pre&&mark)pre.scrollTop=Math.max(0,mark.offsetTop-35)
  },[text,line,count])
  const lines=text.split(/\r?\n/)
  if(lines.at(-1)==='')lines.pop()
  // One marked range, even for a test with thousands of blank lines.
  return <pre className="savedTest" ref={box} dir="ltr" tabIndex={0}>{line&&line<=lines.length
    ? <>{lines.slice(0,line-1).join('\n')}{line>1?'\n':''}<mark>{lines.slice(line-1,line-1+count).join('\n')}</mark>{line-1+count<lines.length?'\n'+lines.slice(line-1+count).join('\n'):''}</>
    : text}</pre>
}

// Line numbers belong to the saved test only. Highlight both starts, even
// when the second expectation appears earlier than the one that failed.
function AssertionSource({text,issue,t,selection,select,literal}:{
  text:string;issue:TestInconsistency;t:Copy;selection:Correction;select:(value:Correction)=>void;literal?:Literal
}){
  const id=useId()
  const box=useRef<HTMLPreElement>(null)
  const active=selection.side==='primary'?issue.primary_line:issue.other_line
  const jump=(line:number)=>{
    const pre=box.current
    const mark=pre?.querySelector<HTMLElement>('[data-line="'+line+'"]')
    if(!pre||!mark)return
    pre.scrollTop=Math.max(0,mark.offsetTop-35)
    const token=pre.querySelector<HTMLElement>('.savedLiteral')
    if(token&&token.offsetTop+token.offsetHeight>pre.scrollTop+pre.clientHeight)
      pre.scrollTop=token.offsetTop-35
  }
  useLayoutEffect(()=>jump(active),[active])
  const locations=[[issue.primary_line,issue.primary_expected],[issue.other_line,issue.other_expected]]
  const lines=text.split(/\r?\n/)
  const [first,last]=[issue.primary_line,issue.other_line].sort((a,b)=>a-b)
  // Split only the selected value. A single assertion can span many lines.
  const render=(from:number,to:number)=>{
    if(!literal||literal.line<from||literal.line>to)return lines.slice(from-1,to).join('\n')
    const {line,column,value}=literal
    const row=lines[line-1]
    return <>{line>from&&lines.slice(from-1,line-1).join('\n')+'\n'}{row.slice(0,column)}
      <strong className="savedLiteral">{value}</strong>{row.slice(column+value.length)}
      {line<to&&'\n'+lines.slice(line,to).join('\n')}</>
  }
  const mark=(line:number)=><mark data-line={line} data-active={line===active}>{render(line,line)}</mark>
  return <>
    <div className="savedLineLinks" role="group" aria-label={t.testConflict.lines}>
      {locations.map(([line,value])=><button type="button" key={line}
        aria-controls={id} aria-pressed={line===active}
        aria-label={t.diagnostic.line+' '+line+', '+t.testConflict.expected+' '+value}
        disabled={!!selection.value&&line!==active}
        onClick={()=>line===active?jump(line):select({side:line===issue.primary_line?'primary':'other',value:''})}>
        <span>{t.diagnostic.line} {line}</span><bdi dir="ltr">{value}</bdi>
      </button>)}
    </div>
    <pre id={id} ref={box} className="savedTest savedAssertions" dir="ltr" tabIndex={0}>
      {first>1?lines.slice(0,first-1).join('\n')+'\n':''}{mark(first)}{'\n'}
      {last>first+1&&<>{render(first+1,last-1)}{'\n'}</>}{mark(last)}
      {last<lines.length&&<>{'\n'}{render(last+1,lines.length)}</>}
    </pre>
  </>
}

// Helper keys are full validated paths with a JS/TS extension. A helper
// cannot alias either of the two test slots, even in a flat workspace.
type Slot=string
const leaf=(name:string)=>name.split('/').at(-1)!

// Native disclosure keeps the summary in place, but the sticky footer can
// cover the newly exposed controls. Move only this dialog, never the focus.
function revealHelper(helper:HTMLDetailsElement){
  if(!helper.open)return
  const dialog=helper.closest('dialog.savedDialog')
  const header=dialog?.querySelector('.shell>header')
  const footer=dialog?.querySelector('.shell>footer')
  const controls=helper.querySelector('.savedControls,.helperWarning')
  if(!dialog||!header||!footer||!controls)return
  const top=header.getBoundingClientRect().bottom+4
  const bottom=footer.getBoundingClientRect().top-4
  const row=helper.getBoundingClientRect()
  if(row.top<top)dialog.scrollTop+=Math.floor(row.top-top)
  else if(controls.getBoundingClientRect().bottom>bottom){
    dialog.scrollTop+=Math.min(Math.ceil(row.bottom-bottom),Math.floor(row.top-top))
  }
}

// A chosen revision bypasses the folder picker. Check the same obvious
// sensitive markers before preview. Native validation still runs on create.
function sensitiveRevision(text:string){
  const lower=text.replace(/[A-Z]/g,c=>c.toLowerCase())
  if(lower.includes('-----begin ')&&lower.includes('private key-----'))return true
  if(/(?:ghp_|github_pat_|gho_|xoxb-|xoxp-|sk-live-|sk_live_|sk-proj-|aiza|akia|asia|sk-)[a-z0-9_-]{16}/.test(lower))return true
  for(const line of lower.split('\n')){
    let offset=0
    for(const delimiter of line.matchAll(/[:=]/g)){
      let end=delimiter.index
      while(end>offset&&/[ \t'"]/.test(line[end-1]))end--
      const field=line.slice(offset,end)
      offset=delimiter.index+1
      const key=field.split(/[^a-z0-9_-]/).at(-1)!.replace(/[-_]/g,'')
      if(!/(?:secret|password|passwd|apikey|privatekey|token|accesskey|authorization|credential)$/.test(key))continue
      const tail=line.slice(offset).trimStart()
      if(/^['"\x60]/.test(tail)&&tail.slice(1).split(tail[0],1)[0].trim())return true
    }
  }
  return false
}

export function SavedFiles({workspace,task,locale,hasDraft,noModel,connected,answer,onAnswer,correction,onCorrection,discard,guardFailed,onDirtyChange,apply,cancel}:Props){
  const l=savedLabels[locale], t=words(locale)
  const [snapshot,setSnapshot]=useState<Awaited<ReturnType<typeof readSnapshot>>>()
  const [failed,setFailed]=useState(false)
  const [replace,setReplace]=useState(false)
  const [versions,setVersions]=useState<Replacements>({})
  const review=useRef<HTMLElement>(null)
  const [reading,setReading]=useState(false)
  const [error,setError]=useState('')
  const [original,setOriginal]=useState<Partial<Record<Slot,boolean>>>({})
  const dirty=reading||Object.values(versions).some(text=>text!==undefined)
  const mixed=combinedCode(answer)!==undefined
  const combined=useCombinedList(workspace,task,dirty,!!answer&&!mixed)
  const listEdit=useListRevision(workspace,task,dirty?undefined:snapshot?.files.test,!connected||discard)
  const staging=dirty||!!listEdit?.preview
  useLayoutEffect(()=>onDirtyChange(staging),[staging,onDirtyChange])
  useLayoutEffect(()=>()=>onDirtyChange(false),[onDirtyChange])
  useEffect(()=>{
    let active=true
    void readSnapshot(workspace,task).then(value=>{if(active)setSnapshot(value)},()=>{if(active)setFailed(true)})
    return ()=>{active=false}
  },[workspace,task])
  if(discard)return null
  // Keep only the local staging state during a missed poll. The parent
  // unmounts this dialog's contents if the task or attempt actually changes.
  if(!connected)return <>
    <p role="status">{l.disconnected}</p>
    <footer className="row">
      <button type="button" className="outline" onClick={cancel}>{l.cancel}</button>
      <button type="button" className="primary" disabled>{l.apply}</button>
    </footer>
  </>
  if(failed)return <p role="alert">{l.error}</p>
  if(!snapshot)return <p role="status">{l.loading}</p>
  const {files,sites}=snapshot
  const proposal=task.question?prepareExample(task.question,files.test,answer,combined?.codes):undefined
  const correctionPreview=sites?reviseExpectation(files.test,sites,correction):undefined
  const {input,changes}=stageFiles(files,versions,proposal?.text??correctionPreview?.text??listEdit?.preview?.text)
  const helpers=input.dependencies
  const comparison=comparisonLabels[locale]
  const total=helpers?.reduce((n,file)=>n+bytes(file),0)??0
  const paths=[files.target,files.test_name,...(files.regression?[files.regression.name]:[]),...(helpers??[]).map(f=>f.name)]
  const ambiguous=(name:string)=>paths.some(path=>path!==name&&leaf(path).toLowerCase()===leaf(name).toLowerCase())
  const editing=!!answer||!!correction.value||!!listEdit?.preview
  const blocked=reading||!!error||listEdit?.active&&(!listEdit.preview||listEdit.state.busy)||total>limits.total||(hasDraft&&!replace)||
    !!correction.value&&(!correctionPreview?.text||!!versions.test)||
    !!task.question&&(!proposal?.text&&!versions.test||!!answer&&!!versions.test)
  const rows:{slot:Slot;label:string;file:FileCopy;line?:number}[]=[
    {slot:'test',label:t.primaryTest,file:{name:files.test_name,text:files.test},line:task.question?.primary_line??task.conflict?.primary_line??(listEdit?.active?listEdit.site.line:undefined)},
  ]
  if(files.regression)rows.push({slot:'regression',label:t.regressionTest,file:files.regression,line:task.conflict?.regression_line})
  const revise=(slot:Slot,text?:string)=>{
    setVersions(old=>({...old,[slot]:text}))
    setOriginal(old=>({...old,[slot]:false}))
    setError('')
  }
  const read=async(slot:Slot,file:FileCopy,next?:File)=>{
    if(!next||reading||mixed||listEdit?.active||slot==='test'&&editing)return
    const helper=slot!=='test'&&slot!=='regression'
    if(helper&&(slot!==file.name||ambiguous(file.name)))return
    setReading(true)
    setError('')
    try{
      if(next.name!==leaf(file.name)||next.size>(helper?limits.dependency:limits.test)||!next.size||
        next.webkitRelativePath&&next.webkitRelativePath!==file.name)throw Error()
      if(helper&&total-bytes({text:versions[slot]??file.text})+next.size>limits.total){
        setError(l.overLimit)
        return
      }
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await next.arrayBuffer())
      if(!validText(text)||bytes({text})!==next.size)throw Error()
      if(files.tree&&sensitiveRevision(text)){setError(l.sensitive);return}
      if(text===file.text){setError(l.same);return}
      revise(slot,text)
    }catch{setError(file.name+' · '+(helper?l.invalidHelper:l.invalid))}
    finally{setReading(false)}
  }
  const reviewChanges=()=>{
    const panel=review.current
    if(!panel)return
    panel.querySelector('summary')?.focus({preventScroll:true})
    panel.scrollIntoView({block:'start'})
  }
  return <>
    <div className="savedPanel">
      {task.question&&proposal?<ExampleAnswer t={t} combined={combined} locale={locale} question={task.question} answer={answer}
        evidence={workspace!=='local'&&!dirty&&!task.dependencies?.length&&
          (task.question.kind==='filename'||task.question.kind==='text_set'&&(!combined?.codes||!!task.question.extra))&&
          <ProjectExamples key={JSON.stringify([workspace,task.id,task.base,task.attempt,task.question])}
            task={task} workspace={workspace} locale={locale} files={files} answer={answer}/>}
        onAnswer={next=>{onAnswer(next);setOriginal(prev=>({...prev,test:false}));setError('')}}
        proposal={proposal} revised={!!versions.test} reading={reading}/>:!listEdit?.active&&<p>{l.info}</p>}
      {listEdit&&<ListRevision editor={listEdit} locale={locale}/>}
      {task.conflict&&<div className="savedConflict" dir="ltr"><code>{task.conflict.function}({task.conflict.args.join(', ')})</code>
        <strong>{task.conflict.primary_expected} ≠ {task.conflict.regression_expected}</strong></div>}
      {rows.map(({slot,label,file,line})=>{
        const issue=slot==='test'?task.inconsistency:undefined
        const appended=slot==='test'?proposal?.text:undefined
        const replaced=slot==='test'?listEdit?.preview?.text:undefined
        const revised=appended??replaced??versions[slot]
        const changed=revised!==undefined
        const locked=reading||mixed||!!listEdit?.active||slot==='test'&&editing
        const showSaved=!changed||original[slot]
        return <section className="savedCheck" key={slot}>
          <div className="savedHeading"><FileCheck2 size={16} aria-hidden/><h3>{label}</h3>
            {changed?<span>{l.changed}</span>:line?<span>{t.diagnostic.line} {line}</span>:null}
          </div>
          <bdi dir="ltr">{file.name}</bdi>
          {changed&&<div className="savedVersions">{[true,false].map(v=>
            <button key={String(v)} type="button" aria-pressed={!!showSaved===v}
              onClick={()=>setOriginal(prev=>({...prev,[slot]:v}))}>{v?l.original:l.latest}</button>)}</div>}
          {issue&&showSaved?<AssertionSource text={file.text} issue={issue} t={t}
            selection={correction} select={onCorrection} literal={sites?.[correction.side]}/>:
            <TestSource text={showSaved?file.text:revised!} line={showSaved||replaced?line:appended?proposal?.number:undefined}
              count={!showSaved&&appended?proposal?.count:undefined}/>}
          {issue&&sites&&!changed&&correctionPreview&&
            <ExpectationEditor locale={locale} sites={sites} edit={correction}
              preview={correctionPreview} reading={reading}
              onChange={value=>{onCorrection({...correction,value});setError('')}}/>}
          <div className="savedControls">
            <label className="textLink"><Upload size={14} aria-hidden/>{l.replace}
              <input type="file" accept=".ts,.js,.mjs,.mts" disabled={locked}
                aria-label={l.replace+' '+file.name} onChange={e=>{
                  const selected=e.target.files?.[0]
                  e.target.value=''
                  void read(slot,file,selected)
                }}/>
            </label>
            {changed&&<button type="button" className="textLink" disabled={reading} onClick={()=>appended?onAnswer(''):replaced?listEdit?.reset():revise(slot)}>
              <RotateCcw size={14} aria-hidden/>{l.restore}</button>}
          </div>
        </section>
      })}
      <details className="folderPreview">
        <summary><ChevronDown size={15} aria-hidden/><span>{t.editableFile}
          <bdi dir="ltr">{files.target}</bdi></span><small dir="ltr">{size(bytes({text:files.source}))}</small></summary>
        <pre dir="ltr" tabIndex={0}>{files.source}</pre>
      </details>
      {!!helpers?.length&&<p>{l.helpers}</p>}
      {files.dependencies?.map(file=>{
        const slot=file.name
        const revised=versions[slot]
        const showSaved=revised===undefined||original[slot]
        return <details className="folderPreview savedHelper" key={slot} onToggle={e=>revealHelper(e.currentTarget)}>
          <summary><ChevronDown size={15} aria-hidden/><span>{t.dependencies}
            <bdi dir="ltr">{file.name}</bdi></span>
            <small>{revised&&<strong>{l.revisedHelper}</strong>}<bdi dir="ltr">{size(bytes({text:revised??file.text}))}</bdi></small>
          </summary>
          {ambiguous(slot)?<p className="helperWarning">{l.ambiguous}</p>:
            <div className="savedControls">
              <label className="textLink"><Upload size={14} aria-hidden/>{l.replaceHelper}
                <input type="file" accept=".ts,.js,.mjs,.mts" disabled={reading}
                  aria-label={l.replaceHelper+' '+slot} onChange={e=>{
                    const selected=e.target.files?.[0]
                    e.target.value=''
                    void read(slot,file,selected)
                  }}/>
              </label>
              {revised&&<button type="button" className="textLink" disabled={reading} onClick={()=>revise(slot)}>
                <RotateCcw size={14} aria-hidden/>{l.restoreHelper}</button>}
            </div>}
          {revised&&<div className="savedVersions">{[true,false].map(v=>
            <button key={String(v)} type="button" aria-pressed={!!showSaved===v}
              onClick={()=>setOriginal(prev=>({...prev,[slot]:v}))}>{v?l.original:l.latest}</button>)}</div>}
          <pre dir="ltr" tabIndex={0} aria-label={file.name}>{showSaved?file.text:revised}</pre>
        </details>
      })}
      {changes.length>0&&<section ref={review} className="stagedReview recallComparison" aria-label={l.changes}>
        <h3><GitCompare size={17} aria-hidden/>{l.changes}</h3>
        {changes.map(({name,role,previous,current})=>
          <ComparisonRow key={name} name={name} role={comparison.roles[role]} staged
            previous={previous} current={current} l={comparison}/>)}
      </section>}
      <p>{noModel?l.caution:l.approval}</p>
    </div>
    <footer className="row">
      {error?<p role="alert">{error} <button type="button" className="textLink" onClick={()=>setError('')}>{t.dismiss}</button></p>
        :total>limits.total&&<p role="alert">{l.overLimit}</p>}
      {(editing||dirty)&&guardFailed&&<p role="alert">{dirty||correction.value?l.guardError:t.exampleQuestion.guardError}</p>}
      {hasDraft&&<label className="savedReplace"><input type="checkbox" checked={replace} disabled={listEdit?.state.busy}
        onChange={e=>setReplace(e.target.checked)}/>{l.replacing}</label>}
      {changes.length>0&&<button type="button" className="textLink reviewRevisions" onClick={reviewChanges}>
        <GitCompare size={15} aria-hidden/>{l.review} ({changes.length})
      </button>}
      <button type="button" className="outline" onClick={cancel}>{l.cancel}</button>
      <button type="button" className="primary" disabled={blocked}
        onClick={()=>{
          if(blocked)return
          if(listEdit?.preview)void listEdit.read(()=>apply(input))
          else apply(input)
        }}>{reading?l.loadingTest:l.apply}</button>
    </footer>
  </>
}
