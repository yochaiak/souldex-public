import {memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Download, Eye, FileCode, Files, Folder, FolderOpen, Info, LoaderCircle, PanelLeft, Play, Search, Square, Undo2, X} from 'lucide-react'
import type {Behavior, CheckResult, Controller, Locale, ProbeResult, Version} from './kinds'
import {CopyButton} from './Markdown'
import {Modal} from './ChatControls'
import {studio} from './tools'
import {changedPaths,changeCounts,comparePaths} from './projectFiles'
import {fileBytes} from './projectIntake'
import {messagesFor,pythonTestsMessage} from './projectRun'
import {workflowFor,workflowMessage,type WorkflowEvidence} from './workflowCheck'
import {fixedSuite} from './projectEvidence'
import {retainedMessage} from './retained'
import {workspaceLabels} from './workspaceLabels'
import {voice} from './voice'
import {patchVersions,pendingPatch,savedPatch,type PatchReview} from './projectPatch'
import {ProjectJobs} from './ProjectJobs'
import './projectPane.css'

type Labels=typeof workspaceLabels.en
type Tree={children:Map<string,Tree>; paths:string[]}
type Changes=typeof import('./Preview').FileChanges

function buildTree(paths:string[]) {
  const root:Tree={children:new Map(),paths:[]}
  for (const path of paths) {
    let branch=root
    for (const directory of path.split('/').slice(0,-1)) {
      if(!branch.children.has(directory))branch.children.set(directory,{children:new Map(),paths:[]})
      branch=branch.children.get(directory)!
    }
    branch.paths.push(path)
  }
  return root
}
function branch(node:Tree,leaf:(name:string)=>React.ReactNode,current:string,prefix='',depth=0):React.ReactNode {
  return <>
    {Array.from(node.children,([name,child])=>{
      const path=prefix+name+'/'
      return <details key={path} open={depth<1||current.startsWith(path)}>
        <summary title={path}><Folder size={13}/><bdi dir="ltr">{name}</bdi></summary>
        <div>{branch(child,leaf,current,path,depth+1)}</div>
      </details>
    })}
    {node.paths.map(leaf)}
  </>
}

function escaped(query:string) {
  return query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
}

function Source({name,source,query,locale}:{
  name:string;source:string;query:string;locale:Locale
}){
  const [cursor,focus]=useState(0)
  const t=workspaceLabels[locale]
  const matches=useMemo(()=>{
    if(!query)return []
    const regex=new RegExp(escaped(query),'giu')
    const starts:number[]=[]
    let match:RegExpExecArray|null
    while((match=regex.exec(source)))starts.push(match.index)
    return starts
  },[source,query])
  const hit=matches[cursor]
  const marker=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    marker.current?.scrollIntoView({block:'center',inline:'nearest'})
  },[hit,query])
  return <>
    <div className="sdSourceHeading">
      <bdi dir="ltr">{name}</bdi>
      <CopyButton locale={locale} label={t.copyFile} text={source}/>
    </div>
    {matches.length>0&&<div className="sdFindActions">
      <span>{t.matches} <bdi dir="ltr">{cursor+1} / {matches.length}</bdi></span>
      <button title={t.prevMatch} aria-label={t.prevMatch} disabled={matches.length===1}
        onClick={()=>focus((cursor-1+matches.length)%matches.length)}><ArrowUp size={14}/></button>
      <button title={t.nextMatch} aria-label={t.nextMatch} disabled={matches.length===1}
        onClick={()=>focus((cursor+1)%matches.length)}><ArrowDown size={14}/></button>
    </div>}
    <pre dir="ltr" aria-label={name} tabIndex={0}><code>
      {hit===undefined?source:<>{source.slice(0,hit)}<mark ref={marker}>{source.slice(hit,hit+query.length)}</mark>{source.slice(hit+query.length)}</>}
    </code></pre>
  </>
}

const ProjectBrowser=memo(function ProjectBrowser({current,base,currentIndex,baseIndex,locale,Changes,initial=''}:{
  current:Version;base?:Version;currentIndex:number;baseIndex:number;locale:Locale;Changes:Changes;initial?:string
}) {
  const t=workspaceLabels[locale]
  const [input,search]=useState('')
  const query=useDeferredValue(input.trim())
  const [collapsed,collapse]=useState(false)
  const [file,pick]=useState(initial)
  const results=useMemo(()=>{
    const paths=base?changedPaths(base.files,current.files):Object.keys(current.files).sort(comparePaths)
    if(!query)return paths
    const test=new RegExp(escaped(query),'iu')
    return paths.filter(path=>test.test(path)||test.test(current.files[path]??'')||test.test(base?.files[path]??''))
  },[current.files,base?.files,query])
  const tree=useMemo(()=>buildTree(results),[results])
  const home=!query&&!base?results.find(p=>/^(?:README\.md|index\.html)$/i.test(p))||results.find(p=>!!current.files[p]):undefined
  const name=results.includes(file)?file:home||results[0]
  function entry(path:string) {
    const status=!base?undefined:base.files[path]===undefined?'added':current.files[path]===undefined?'removed':'edited'
    const label=status?t[status]+' · '+path:path
    return <button type="button" aria-label={path} key={path} title={label} data-status={status}
      aria-current={path===name} onClick={()=>pick(path)}>
      <FileCode size={13}/><bdi dir="ltr">{query?path:path.split('/').at(-1)}</bdi>
      {status&&<span aria-label={t[status]}>{status==='added'?'+':status==='removed'?'−':'M'}</span>}
    </button>
  }
  return <div className="sdExplorer">
    <div className="sdExplorerTop">
      <button type="button" aria-label={collapsed?t.showTree:t.hideTree} title={collapsed?t.showTree:t.hideTree}
        aria-expanded={!collapsed} onClick={()=>collapse(!collapsed)}><PanelLeft size={16}/></button>
      <label><Search size={14}/><input type="search" aria-label={t.fileSearch} placeholder={t.fileSearch} maxLength={128}
        dir={input?'auto':undefined} value={input} onChange={e=>{search(e.target.value);if(e.target.value)collapse(false)}}/></label>
      <small role="status">{locale==='he'?results.length===1?'קובץ אחד':results.length+' קבצים':
        results.length+(results.length===1?' file':' files')}</small>
    </div>
    <div className="sdExplorerBody">
      {!collapsed && !!name && <div className="sdTree" dir="ltr" role="group" aria-label={t.tree}>
        {query ? results.map(entry) : branch(tree,entry,name)}
      </div>}
      {name?<div className="sdPvCode sdWorkspaceFile">
        {base?<><div className="sdSourceHeading"><bdi dir="ltr">{name}</bdi></div>
          <Changes key={name} locale={locale} previous={base.files[name]} current={current.files[name]}
            parentIndex={baseIndex} currentIndex={currentIndex} name={name} pick={pick}/>
        </>:<Source key={JSON.stringify([name,query])} name={name} source={current.files[name]} locale={locale} query={query}/>}
      </div>:<p className="sdExplorerEmpty">{query?t.none:t.noChanges}</p>}
    </div>
  </div>
})

const evidence={
  en:{
    title:'Suggested examples',project:'Project tests',syntax:'Syntax only',missing:'Unavailable',
    source:'The local model suggested these inputs and expected results. They may miss what you intended. They are separate from the project’s own tests.',
    improved:'The updated version now matches all the examples.',
    same:'Both versions matched the same examples.',
    unavailable:'Some examples couldn’t be compared.',
    review:'One or more results differed from the examples. Check what you expected.',
    regressed:'A result changed. Check whether it’s what you intended.',
    success:'Project tests passed.',fixed:'Project tests now pass.',failure:'Some project tests failed.',
    invalid:'The code couldn’t be read correctly.',basic:'The code passed a basic check. No project tests ran.',
    unchecked:'No project tests ran.',blocked:'The checks couldn’t finish.',untried:'This version hasn’t been checked yet.',
    reviewTitle:'A result needs your attention',doneTitle:'Checks passed',incompleteTitle:'More review needed',
    failedTitle:'A check failed',emptyTitle:'Check this version',try:'Check again',run:'Run checks',
    compare:'Compare versions',back:'Back to changes',export:'Export changes',details:'More details',
    all:'See all files',files:'files changed',oneFile:'One file changed',original:'Original version',
    wait:'Checking this version…',working:'Working on the project…',error:'This action couldn’t be completed.',
    matched:'Matched',before:'Before',after:'After',
    inputs:'Arguments',expected:'Expected',match:'Match',mismatch:'Mismatch',
    reasons:{probe_import:'The module could not be loaded.',probe_export:'The function was not available.',
      probe_call:'The call raised an error.',probe_value:'The return value could not be compared.',
      probe_timeout:'The call timed out.',probe_limit:'A resource limit was reached.',
      probe_runtime:'The local runtime was unavailable.',probe_output:'The output could not be read.',
      missing_module:'This version does not contain the module.',probe_unavailable:'The example check was unavailable.'},
  },
  he:{
    title:'דוגמאות מוצעות',project:'בדיקות הפרויקט',syntax:'תחביר בלבד',missing:'לא זמין',
    source:'המודל המקומי הציע את הקלטים ואת התוצאות הצפויות. ייתכן שהן שונות ממה שהתכוונת. הדוגמאות נפרדות מבדיקות הפרויקט.',
    improved:'אחרי השינוי כל התוצאות תואמות לדוגמאות.',
    same:'שתי הגרסאות התאימו לאותן דוגמאות.',
    unavailable:'לא ניתן היה להשוות חלק מהדוגמאות.',
    review:'יש הבדל בין התוצאות לדוגמאות. כדאי לבדוק איזו תוצאה רצית.',
    regressed:'אחת התוצאות השתנתה. כדאי לבדוק אם זה השינוי שרצית.',
    success:'בדיקות הפרויקט עברו.',fixed:'עכשיו בדיקות הפרויקט עוברות.',failure:'חלק מבדיקות הפרויקט נכשלו.',
    invalid:'נמצאה בעיה בקריאת הקוד.',basic:'הקוד עבר בדיקה בסיסית. בדיקות הפרויקט לא הורצו.',
    unchecked:'בדיקות הפרויקט לא הורצו.',blocked:'לא ניתן היה להשלים את הבדיקות.',untried:'הגרסה הזו עדיין לא נבדקה.',
    reviewTitle:'כדאי לבדוק את התוצאה',doneTitle:'הבדיקות עברו',incompleteTitle:'נדרשת בדיקה נוספת',
    failedTitle:'בדיקה נכשלה',emptyTitle:'בדיקת הגרסה',try:'בדיקה חוזרת',run:'הרצת בדיקות',
    compare:'השוואת גרסאות',back:'חזרה לשינויים',export:'ייצוא שינויים',details:'פרטים נוספים',
    all:'הצגת כל הקבצים',files:'קבצים השתנו',oneFile:'קובץ אחד השתנה',original:'הגרסה המקורית',
    wait:'בדיקת הגרסה…',working:'העבודה על הפרויקט נמשכת…',error:'לא ניתן היה להשלים את הפעולה.',
    matched:'התאמות',before:'לפני',after:'אחרי',
    inputs:'קלט',expected:'תוצאה צפויה',match:'התאמה',mismatch:'אי־התאמה',
    reasons:{probe_import:'לא ניתן היה לטעון את המודול.',probe_export:'הפונקציה לא הייתה זמינה.',
      probe_call:'הקריאה לפונקציה הסתיימה בשגיאה.',probe_value:'לא ניתן היה להשוות את הערך שהוחזר.',
      probe_timeout:'הזמן שהוקצה לקריאה הסתיים.',probe_limit:'ההרצה הגיעה למגבלת משאבים.',
      probe_runtime:'סביבת ההרצה המקומית לא הייתה זמינה.',probe_output:'לא ניתן היה לקרוא את הפלט.',
      missing_module:'המודול אינו קיים בגרסה זו.',probe_unavailable:'בדיקת הדוגמאות לא הייתה זמינה.'},
  },
}
function matched(probe:ProbeResult,total:number) {
  if(!total || probe.status==='unavailable' || probe.results.length!==total ||
    probe.results.some(row=>row.error||!Object.hasOwn(row,'actual')))return
  const count=probe.results.filter(row=>row.ok).length
  if ((probe.status==='pass')!==(count===total)) return
  return count
}

function exampleResult(behavior:Behavior) {
  const {cases,before,after}=behavior
  const size=cases.length
  const prior=matched(before,size), current=matched(after,size)
  const state=after.status==='fail' ? prior===size?'regressed':'review':
    current===undefined||prior===undefined?'unavailable':prior===size?'same':'improved'
  return {state,prior,current} as const
}

type Tone='good'|'unknown'|'review'
function ReviewIcon({tone}:{tone:Tone}){
  const Icon=tone==='good'?CircleCheck:tone==='review'?CircleAlert:Info
  return <Icon className="sdReviewIcon" aria-hidden data-tone={tone} size={17}/>
}

function projectResult(report:CheckResult|undefined,locale:Locale):{label:string;tone:Tone}{
  const t=evidence[locale]
  if(!report)return {label:t.untried,tone:'unknown'}
  if(report.kind==='none')return {
    label:report.errors.some(e=>e!=='no_supported_files')?t.blocked:t.unchecked,tone:'unknown',
  }
  if(report.typescript?.ok===false)return {label:locale==='he'?'בדיקת TypeScript נכשלה.':'TypeScript check failed.',tone:'review'}
  if(!report.ok)return {label:report.kind==='syntax'?t.invalid:report.tests?t.failure:t.blocked,tone:'review'}
  if(report.typescript&& !report.tests)return {label:locale==='he'?'בדיקת הטיפוסים עברה. בדיקות הפרויקט לא הורצו.':'Type check passed. No project tests ran.',tone:'unknown'}
  if(report.kind==='syntax'||!report.tests)return {label:t.basic,tone:'unknown'}
  const fixed=fixedSuite(report)
  return {label:fixed?t.fixed:t.success,tone:'good'}
}

function BehaviorReview({behavior,locale,earlier=false}:{behavior:Behavior;locale:Locale;earlier?:boolean}){
  const t=evidence[locale]
  const he=locale==='he'
  const title=earlier?(he?'דוגמאות מעריכה קודמת':'Examples from an earlier edit'):t.title
  const {cases,before,after}=behavior
  const size=cases.length
  const {state,prior,current}=exampleResult(behavior)
  const checked=he?size===1?'הדוגמה שנבדקה עברה.':size+' דוגמאות שנבדקו עברו.':
    size===1?'One complete example passed.':size+' complete examples passed.'
  const label=earlier?retainedMessage(behavior,locale):
    behavior.partial&&state==='improved'?checked:t[state]
  const tone=state==='review'||state==='regressed'?'review':state==='improved'||earlier&&state==='same'?'good':'unknown'
  function reason(code:string) {
    return Object.hasOwn(t.reasons,code)?t.reasons[code as keyof typeof t.reasons]:t.missing
  }
  function score(label:string,n?:number) {
    return <span>{label} <strong>{n===undefined?t.missing:<bdi dir="ltr">{n} / {size}</bdi>}</strong></span>
  }
  function outcome(probe:ProbeResult,index:number) {
    const result=probe.results[index]
    if (!result||result.error||!Object.hasOwn(result,'actual'))return <>
      <strong className="sdMissing">{t.missing}</strong>
      {result?.error&&result.error!==probe.error&&<small>{reason(result.error)}</small>}
    </>
    return <>
      <strong className="sdMatch" data-ok={result.ok}>
        {result.ok?<Check size={13}/>:<CircleAlert size={13}/>}
        {result.ok?t.match:t.mismatch}
      </strong>
      <code dir="ltr">{JSON.stringify(result.actual)}</code>
    </>
  }
  return <details className="sdBehavior sdEvidence" data-outcome={state}>
    <summary>
      <ReviewIcon tone={tone}/><span>{label}</span><ChevronDown aria-hidden size={16}/>
    </summary>
    <div className="sdEvidenceContent">
      <div className="sdExampleTop">
        <h3>{title}</h3>
        <div className="sdScores" aria-label={t.matched} role="group">
          <span>{t.matched}</span>
          {score(t.before,prior)}{score(t.after,current)}
        </div>
      </div>
      <div className="sdExampleScope"><bdi dir="ltr">{behavior.path}</bdi><code dir="ltr">{behavior.exportName}</code></div>
      <p>{!earlier?t.source:before.status==='pass'?
        (he?'הדוגמאות מעריכות קודמות עברו גם בגרסה שלפני השינוי הנוכחי.':
          'These examples from earlier edits passed on the version just before this change.'):
        (he?'לא הצלחתי לאמת את הדוגמאות בגרסה הקודמת.':
          'I couldn’t verify the earlier examples on the previous version.')}</p>
      {behavior.partial&&<p>{he?'חלק מהדוגמאות היו חסרות. בדקתי רק דוגמאות שלמות.':'Some suggestions were incomplete. I checked only the complete examples.'}</p>}
      <div className="sdExamples">
      <table aria-label={title}>
        <thead><tr>{[t.inputs,t.expected,t.before,t.after].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{cases.map((item,i)=><tr key={i}>
          <td><span aria-hidden>{t.inputs}</span><code dir="ltr">{JSON.stringify(item.args)}</code></td>
          <td><span aria-hidden>{t.expected}</span><code dir="ltr">{JSON.stringify(item.expected)}</code></td>
          <td><span aria-hidden>{t.before}</span>{outcome(before,i)}</td>
          <td><span aria-hidden>{t.after}</span>{outcome(after,i)}</td>
        </tr>)}</tbody>
      </table>
      {before.error&&<p><strong>{t.before}</strong>{reason(before.error)}</p>}
      {after.error&&<p><strong>{t.after}</strong>{reason(after.error)}</p>}
      </div>
    </div>
  </details>
}

function Result({report,t,title,locale}:{report:CheckResult;t:Labels;title:string;locale:Locale}){
  const l=evidence[locale]
  const errors=report.errors.filter(e=>e!=='no_supported_files')
  const status=report.kind==='none'?(errors.length?l.missing:t.unsupportedCheck):report.ok?t.ok:t.bad
  const python=pythonTestsMessage(report,locale)
  return <section className="sdCheckOutcome">
    <h3>{title}{report.kind!=='none' && <small> · {report.kind==='tests'?l.project:report.typescript?'TypeScript':l.syntax}</small>}</h3>
    <p className={report.kind!=='none'&&!report.ok?'sdPvIssue':''}>
      {report.kind!=='none' && (report.ok?<Check size={15}/>:<CircleAlert size={15}/>)}
      <strong>{status}</strong>
      <span>{t.syntax} · {report.syntax}</span><span>{t.tests} · {report.tests}</span>
      {report.typescript&&<span>TypeScript · {report.typescript.files} · {report.typescript.ok?t.ok:t.bad}</span>}
    </p>
    {python&&<p>{python}</p>}
    {errors.map((error,index)=><pre key={index} tabIndex={0} dir="auto">{error}</pre>)}
  </section>
}

function WorkflowResult({result,tone,locale}:{result?:WorkflowEvidence;tone:Tone;locale:Locale}){
  const he=locale==='he'
  const action=he?{install:'התקנת חבילות',launch:'הפעלת היישום',run:'פקודת הפרויקט',browser:'בדיקת הממשק',discover:'כלים זמינים',restart:'הפעלה מחדש עם הנתונים שנשמרו'}:
    {install:'Install packages',launch:'Start app',run:'Run command',browser:'Check interface',discover:'Find tools',restart:'Restart with saved data'}
  const stepNames:Record<string,string>=he?
    {fill:'הזנה',click:'לחיצה',select:'בחירה',press:'מקש',see:'הצגה',reload:'טעינה מחדש',gone:'וידוא הסרה'}:
    {fill:'Fill',click:'Click',select:'Select',press:'Press',see:'See',reload:'Reload',gone:'Confirm removal'}
  const label=workflowMessage(result,locale)
  if(!result)return <p className="sdWorkflowResult"><ReviewIcon tone={tone}/>{label}</p>
  return <details className="sdEvidence sdWorkflowResult">
    <summary><ReviewIcon tone={tone}/><span>{label}</span><ChevronDown size={16} aria-hidden/></summary>
    <div className="sdEvidenceContent">
      <section className="sdCheckOutcome">
        <h3>{result.recheck?(he?'בדיקה חוזרת':'Latest recheck'):(he?'בעת השמירה':'When saved')}
          <small> · {new Date(result.checkedAt).toLocaleString(he?'he-IL':'en',{dateStyle:'short',timeStyle:'short'})}</small>
        </h3>
        {result.receipts.map((r,i)=><div key={i}>
          <p><ReviewIcon tone={r.ok?'good':'review'}/>{action[r.action]}
            {r.command.length>0&&<bdi dir="ltr">{r.command.join(' ')}</bdi>}
          </p>
          {r.steps?.map((s,j)=><p key={j}>
            <ReviewIcon tone={s.ok?'good':'review'}/>{stepNames[s.action]} <bdi>{s.target}</bdi>
          </p>)}
        </div>)}
        {result.usesModel&&<p><ReviewIcon tone={result.modelCalls?'good':'unknown'}/>
          {result.modelCalls?(he?'התקבלה תשובה מהמודל המקומי.':'The local model responded.'):
            (he?'לא אומתה תשובה מהמודל המקומי.':'No local model response was verified.')}
        </p>}
        {result.issue&&<pre tabIndex={0} dir="auto">{result.issue}</pre>}
      </section>
    </div>
  </details>
}

type Props={controller:Controller;locale:Locale;version:Version;openPreview?:()=>void;Changes:Changes}
export function ProjectPane({controller:c,locale,version,openPreview,Changes}:Props) {
  const t=workspaceLabels[locale],v=voice[locale]
  const chat=c.active!
  const list=chat.versions, index=list.indexOf(version)
  const parent=list.findIndex(item=>item.id===version.parent)
  const hasParent=parent>=0 && parent<index
  const [tab,show]=useState<'files'|'changes'|'checks'>(hasParent?'changes':'files')
  const [compare,setBase]=useState(hasParent?parent:0)
  const [focus,inspect]=useState('')
  const [expanded,expand]=useState(false)
  const back=useRef<HTMLButtonElement>(null)
  const restoreFocus=useRef(false)
  const rows=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    if(focus)back.current?.focus({preventScroll:true})
    else if(restoreFocus.current){
      rows.current?.querySelector<HTMLButtonElement>('[data-return=true]')?.focus()
      restoreFocus.current=false
    }
  },[focus])
  const lastFile=useRef('')
  const [working,wait]=useState<'checks'|'review'|'patch'|'resume'|'dismiss'|'reveal'>()
  const [review,setReview]=useState<PatchReview>()
  const [hiddenPatch,hidePatch]=useState('')
  const [error,warn]=useState('')
  const pending=!!working||c.busy
  const stats=useMemo(()=>index>0?changeCounts(list[compare].files,version.files):undefined,
    [index,list,compare,version.files])
  const changed=useMemo(()=>index>0?changedPaths(list[compare].files,version.files):[],[index,list,compare,version.files])
  const count=stats?stats.added+stats.modified+stats.removed:0
  const interrupted=pendingPatch(chat,version)
  const patchable=!interrupted&&index>compare&&count>0&&!!patchVersions(chat,list[compare].id)
  const previousPatch=savedPatch(chat,version)
  const patch=previousPatch?.path!==hiddenPatch?previousPatch:undefined
  const patchParent=patch?list.findIndex(item=>item.id===patch.parent):-1
  const he=locale==='he'
  const reveal=he?'הצגה ב־Finder':'Show in Finder'
  async function action(type:NonNullable<typeof working>){
    if(pending)return
    warn('');wait(type)
    try {
      if(type==='checks') {
        show('checks')
        await c.runChecks()
      } else if(type==='review'){
        const result=patchable&&await c.reviewPatch(list[compare].id)
        if(result)setReview(result)
        else warn(t.errorPatch)
      } else if(type==='patch'){
        if(!review||review.parent!==list[compare].id||review.version!==version.id||!await c.savePatch(review))
          warn(t.errorPatch)
        setReview(undefined)
      } else if(type==='resume'){
        if(!await c.savePatch())warn(t.errorPatch)
      } else if(type==='dismiss'){
        if(!await c.dismissPatch())warn(t.errorPatch)
      } else if(patch){
        await studio({op:'reveal_patch',id:patch.id,version:patch.version,parent:patch.parent,
          patch:patch.path.split('/').at(-1),sha256:patch.sha256,bytes:patch.bytes})
      }
    } catch {
      if(type==='patch')setReview(undefined)
      warn(type==='checks'?t.errorCheck:type==='reveal'?(he?'הצגת הקובץ נכשלה.':'Could not reveal the saved file.'):t.errorPatch)
    } finally {wait(undefined)}
  }
  const report=version.report
  const behavior=report?.behavior
  const l=evidence[locale]
  const executable=!!version.executionPlan
  const workflow=workflowFor(version)
  const previewOnly=!executable&&!report&&version.browser
  const previewLabel=version.browser?.changed?
    (he?'התצוגה נפתחה והגיבה ללחיצה':'The preview opened and responded to a click'):
    (he?'התצוגה נפתחה. לא אומתה פעולה.':'The preview opened. No interaction was verified.')
  const staticReport=report&&{...report,ok:report.staticOK??report.ok}
  const tests=projectResult(staticReport,locale)
  const workflowTone:Tone=workflow?.status==='failed'?'review':workflow?.ok&&workflow.status==='passed'?'good':'unknown'
  const project=previewOnly?{label:previewLabel,tone:version.browser?.changed?'good' as const:'unknown' as const}:
    executable&&tests.tone!=='review'?{label:workflowMessage(workflow,locale),tone:workflowTone}:tests
  const examples=behavior&&exampleResult(behavior).state
  const retained=report?.retained??[]
  const priorChange=retained.find(b=>b.after.status==='fail')
  const priorUnknown=retained.find(b=>b.after.status==='unavailable')
  const issue=examples==='regressed'||examples==='review'||!!priorChange
  const failed=project.tone==='review'
  const incomplete=examples==='unavailable'||project.tone==='unknown'||!!priorUnknown
  const tone=failed||issue?'review':incomplete?'unknown':'good'
  const countExamples=(behavior?.cases.length??0)+retained.reduce((n,b)=>n+b.cases.length,0)
  const passed=executable?(he?'בדיקת ההרצה עברה':'Run verified'):countExamples>0?
    (he?countExamples===1?'הבדיקות ודוגמה אחת עברו':'הבדיקות ו־'+countExamples+' דוגמאות עברו':
      'Tests and '+countExamples+(countExamples===1?' example':' examples')+' passed'):l.doneTitle
  const heading=failed?l.failedTitle:issue?l.reviewTitle:previewOnly?(he?'בדיקת התצוגה':'Preview check'):!report?l.emptyTitle:incomplete?l.incompleteTitle:passed
  const summary=failed?project.label:priorChange?retainedMessage(priorChange,locale):
    examples&&(issue||examples==='unavailable')?l[examples]:priorUnknown?retainedMessage(priorUnknown,locale):project.label
  const summarized=report&&(['en','he'] as const).map(lang=>messagesFor(report,lang)).find(
    rows=>rows.every((row,i)=>row===version.checks[i]))
  const other=version.checks.slice(summarized?.length??0)
  const missingParent=!!version.parent&&!hasParent
  const checking=working==='checks'
  const changedTitle=count===1?l.oneFile:count>0?count+' '+l.files:he?'אין שינויים':'No changes'
  const patchTitle=he?'סקירת השינויים מגרסה '+(compare+1)+' לגרסה '+(index+1):'Review changes from version '+(compare+1)+' to version '+(index+1)
  const checkButton=<button type="button" className="sdCheckAgain" onClick={()=>void action('checks')} disabled={pending}>
    <Play size={14} aria-hidden/>{report?l.try:l.run}
  </button>
  return <section className="sdPv sdRepository" aria-label={t.overview}>
    <div className="sdPvTop">
      <strong title={version.title} dir="auto">{version.title}</strong>
      {list.length>1&&<select aria-label={t.version} title={t.chooseVersion} disabled={pending} value={version.id}
        onChange={event=>c.chooseVersion(event.target.value)}>
        {list.map((item,i)=><option key={item.id} value={item.id}>{t.version} {i+1}</option>)}
      </select>}
      {hasParent&&<button title={t.restore} aria-label={t.restore} onClick={()=>c.chooseVersion(list[parent].id)}
        disabled={pending}><Undo2 size={16}/></button>}
      <button title={v.back} aria-label={v.back} onClick={c.togglePreview}><X size={17}/></button>
    </div>
    {(c.busy||working)&&<div className="sdRepoStatus" role="status">
      <LoaderCircle size={15} className="sdSpin"/><span>{checking?c.phase||l.wait:working==='patch'?t.saving:l.working}</span>
      {c.busy&&(!working||checking)&&<button onClick={c.stop}><Square size={13} fill="currentColor"/>{v.stop}</button>}
    </div>}
    {interrupted&&<div className="sdRepoStatus" role="status">
      <span>{he?'אפשר להמשיך בייצוא שאושר.':'The approved export can be resumed.'}</span>
      <button disabled={pending} onClick={()=>void action('resume')}>{he?'המשך ייצוא':'Resume export'}</button>
      <button disabled={pending} onClick={()=>void action('dismiss')}
        title={he?'קובץ שכבר נשמר יישאר בדיסק':'Any file already written stays on disk'}>{he?'ביטול המשך':'Dismiss pending export'}</button>
    </div>}
    {patch&&<div className="sdRepoStatus" role="status">
      <details><summary>{he?'השינויים יוצאו לקובץ':'Changes exported'} · {t.version} {patchParent+1} {he?'←':'→'} {t.version} {index+1}</summary><bdi dir="ltr">{patch.path}</bdi></details>
      <button disabled={pending} onClick={()=>void action('reveal')} aria-label={reveal} title={reveal}><FolderOpen size={16}/></button>
      <button onClick={()=>hidePatch(patch.path)} aria-label={v.dismiss}><X size={15}/></button>
    </div>}
    {(error||c.error)&&<div className="sdPvNotice" role="alert">
      <details><summary>{l.error}</summary>{error||c.error}</details>
      <button aria-label={v.dismiss} onClick={()=>error?warn(''):c.dismissError()}><X size={14}/></button>
    </div>}
    <div className="sdPvTabs" role="group" aria-label={t.overview}>
      <button aria-pressed={tab==='files'} onClick={()=>show('files')}><Files size={15}/>{t.files}</button>
      <button aria-pressed={tab==='changes'} onClick={()=>{inspect('');show('changes')}}>{t.changes}</button>
      <button aria-pressed={tab==='checks'} onClick={()=>show('checks')}>{t.checks}
        {(tone==='review'||examples==='unavailable'||priorUnknown)&&<CircleAlert className="sdExampleAlert" size={14} aria-hidden/>}</button>
      {openPreview&&<button title={t.showPreview} disabled={pending} onClick={openPreview}><Eye size={15}/>{t.preview}</button>}
    </div>
    {tab==='files'?<ProjectBrowser current={version} currentIndex={index} baseIndex={compare} locale={locale} Changes={Changes}/>
    :tab==='checks'?<div className="sdPvChecks sdReview">
      <div className="sdReviewHeading">
        <h2>{checking?l.wait:heading}</h2>
        {checkButton}
      </div>
      {executable&&!checking&&<WorkflowResult result={workflow} tone={workflowTone} locale={locale}/>}
      {report&&staticReport ? <>
        <details className="sdEvidence sdProjectResult">
          <summary><ReviewIcon tone={tests.tone}/><span>{tests.label}</span><ChevronDown size={16} aria-hidden/></summary>
          <div className="sdEvidenceContent">
            <Result t={t} report={staticReport} title={t.current} locale={locale}/>
            {report.baseline && <Result t={t} report={report.baseline} title={t.previous} locale={locale}/>}
          </div>
        </details>
        {behavior && <BehaviorReview behavior={behavior} locale={locale}/>}
        {retained.map(b=><BehaviorReview key={b.path+'#'+b.exportName} behavior={b} locale={locale} earlier/>)}
      </>:!executable&&<p>{project.label}</p>}
      {(other.length>0||!!version.activity?.length)&&<details className="sdWorkDetails">
        <summary>{l.details}</summary>
        {other.map((item,i)=><p key={i} dir="auto">{item}</p>)}
        {!!version.activity?.length && <><h3>{t.activity}</h3>
          {version.activity.map((item,i)=><p key={i} dir="auto">{item}</p>)}</>}
      </details>}
      <ProjectJobs c={c} locale={locale} version={version}/>
    </div>:focus&&stats?<>
      <div className="sdDiffBack">
        <button type="button" ref={back} onClick={()=>{restoreFocus.current=true;inspect('')}}>
          <ChevronRight aria-hidden size={15}/>{l.back}
        </button>
        <span>{t.version} {compare+1} {he?'←':'→'} {t.version} {index+1}</span>
      </div>
      <ProjectBrowser key={compare} current={version} base={list[compare]} currentIndex={index}
        baseIndex={compare} locale={locale} Changes={Changes} initial={focus}/>
    </>:<div className="sdReview sdRevision">
      <h2>{stats?changedTitle:l.original}</h2>
      {stats&&compare!==parent&&<small>{he?'בהשוואה לגרסה':'Compared with version'} {compare+1}</small>}
      {!stats&&<p>{t.initial}</p>}
      {stats&&<button type="button" className="sdReviewLink" onClick={()=>show('checks')}>
        <ReviewIcon tone={tone}/><span>{summary}</span><ChevronRight aria-hidden size={16}/>
      </button>}
      <div className="sdReviewFiles" ref={rows}>
        {(expanded?changed:changed.slice(0,7)).map(name=>{
          const kind=!Object.hasOwn(list[compare].files,name)?'added':!Object.hasOwn(version.files,name)?'removed':'edited'
          return <button type="button" data-return={lastFile.current===name} key={name} onClick={()=>{lastFile.current=name;inspect(name)}}>
            <FileCode aria-hidden size={16}/><bdi dir="ltr">{name}</bdi>
            <span data-kind={kind}>{t[kind]}</span><ChevronRight aria-hidden size={16}/>
          </button>
        })}
      </div>
      {!expanded&&changed.length>7&&<button type="button" className="sdShowAll" onClick={()=>expand(true)}>{l.all}</button>}
      {stats&&<div className="sdRevisionActions">
        {patchable&&<button type="button" title={patchTitle} onClick={()=>void action('review')} disabled={pending}>
          <Download size={15}/>{l.export}</button>}
        <details className="sdWorkDetails">
          <summary>{l.compare}</summary>
          <label className="sdCompareTo">
            {he?'השוואה מול':'Compare with'}
            <select value={compare} disabled={pending} onChange={e=>{setBase(Number(e.target.value));expand(false);setReview(undefined);warn('')}}>
              {list.slice(0,index).map((item,i)=><option key={item.id} value={i}>{t.version} {i+1}</option>)}
            </select>
            {missingParent&&<small>{t.absent}</small>}
          </label>
          <div className="sdChangesSummary">
            <b>{t.added} {stats.added}</b><span>{t.edited} {stats.modified}</span>
            <b data-removed>{t.removed} {stats.removed}</b>
            <bdi dir="ltr" title={he?'גודל הקבצים שהשתנו, לפני ואחרי':'Size of changed files, before and after'}>
              {fileBytes(stats.beforeBytes)} → {fileBytes(stats.afterBytes)}
            </bdi>
          </div>
        </details>
      </div>}
    </div>}
    {review&&<Modal title={patchTitle} t={v} close={()=>{if(working!=='patch')setReview(undefined)}} kind="sdPatchReview">
      <p>{count===1?l.oneFile:count+' '+l.files} · <bdi dir="ltr">{fileBytes(review.bytes)}</bdi></p>
      {review.shownBytes<review.bytes&&<p>{he?'מוצגת תחילת קובץ השינויים. אפשר לסקור את שאר הקבצים ברשימת השינויים. הייצוא יכלול את ההשוואה המלאה.':
        'Showing the beginning of this patch. Review the remaining files in the Changes list. The exported patch contains the complete comparison.'}</p>}
      <pre tabIndex={0} data-focus dir="ltr" aria-label={he?'תוכן קובץ השינויים':'Patch contents'}>{review.preview}</pre>
      <div className="sdButtons">
        <button disabled={pending} onClick={()=>setReview(undefined)}>{he?'ביטול':'Cancel'}</button>
        <button className="sdPrimary" disabled={pending} onClick={()=>void action('patch')}>
          {working==='patch'?(he?'שומר…':'Saving…'):(he?'שמירת קובץ שינויים':'Save patch')}
        </button>
      </div>
    </Modal>}
  </section>
}
