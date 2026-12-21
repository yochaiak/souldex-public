import {useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {AlertCircle, ArrowRightToLine, Braces, Check, CornerDownLeft, Eye, FolderCode, FolderOpen, FileText, ListChecks, RotateCw, Square, X} from 'lucide-react'
import type {Controller, Locale, Version} from './kinds'
import {studio, type Frame} from './tools'
import {startPreview,type PreviewAction as Action,type PreviewPhase} from './livePreview'
import {usePermissions} from './PermissionControls'
import {CopyButton} from './Markdown'
import {Modal} from './ChatControls'
import {voice} from './voice'
import {lineDiff, type Line} from './versionDiff'
import {ProjectPane} from './ProjectPane'
import {workspaceLabels} from './workspaceLabels'
import {previewFiles} from './projectFiles'
import './preview.css'

type Props={controller:Controller,locale:Locale,addText?:(text:string)=>void}
type Send=(action:Action)=>boolean
const reject:Send=()=>false
const navKeys=['Enter','Backspace','Escape','Delete','Home','End','PageUp','PageDown',
  'ArrowUp','ArrowDown','ArrowLeft','ArrowRight']
const copy={
  en:{source:'Source',checks:'Checks',version:'Version',folder:'Show in Finder',file:'File',
    changes:'Changes',compare:'Compare this file with its parent version',sameFile:'No changes to this file.',
    missingParent:'Parent version unavailable.',added:'Added',removed:'Removed',context:'Unchanged',
    addedFile:'New file',removedFile:'Deleted file',unchanged:'unchanged lines',noEnd:'No final newline',
    fullFiles:'This comparison is too large for inline changes. Full file contents are shown below.',emptyFile:'Empty file',
    disk:'The files on disk differ from this saved version.',unavailable:'Could not open the project folder.',
    empty:'No saved version yet.',open:'Opening local preview…',reload:'Restart preview',
    verify:'Checking the saved version…',install:'Installing packages in a private copy…',
    model:'Connecting to the local model…',launch:'Starting the app…',approval:'Waiting for your approval',
    denied:'You declined this action. The app is stopped.',installError:'Couldn’t install the project’s packages.',
    modelError:'The local model is unavailable.',startError:'This version couldn’t start.',
    running:'Running locally',stop:'Stop preview',temporary:'Temporary copy. Changes here are discarded when you stop.',
    failed:'The local preview stopped. Restart it to try again.',insert:'Insert',field:'Text for the selected field',
    viewport:'Interactive preview. Click to focus, type or scroll.',saved:'When saved',live:'Current preview',
    blank:'No visible text, controls or graphics detected.',errors:'Browser errors',controls:'Controls',
    loaded:'Loaded',missing:'Not detected',probe:'Test one button in a separate copy',noButton:'No suitable button in view.',
    changed:'Text or controls changed.',same:'No change in text or controls detected.',waiting:'Testing…'},
  he:{source:'קוד',checks:'בדיקות',version:'גרסה',folder:'הצגה ב־Finder',file:'קובץ',
    changes:'שינויים',compare:'השוואת הקובץ לגרסת המקור שלו',sameFile:'הקובץ לא השתנה.',
    missingParent:'גרסת המקור אינה זמינה.',added:'נוסף',removed:'נמחק',context:'ללא שינוי',
    addedFile:'קובץ חדש',removedFile:'קובץ שנמחק',unchanged:'שורות ללא שינוי',noEnd:'ללא ירידת שורה בסוף',
    fullFiles:'ההשוואה ארוכה מדי לתצוגת שינויים לפי שורות. התוכן המלא מוצג בהמשך.',emptyFile:'קובץ ריק',
    disk:'הקבצים בתיקייה שונים מהגרסה השמורה.',unavailable:'לא ניתן לפתוח את תיקיית הפרויקט.',
    empty:'עדיין אין גרסה שמורה.',open:'פתיחת תצוגה מקומית…',reload:'הפעלה מחדש של התצוגה',
    verify:'בדיקת הגרסה השמורה…',install:'התקנת חבילות בעותק פרטי…',
    model:'התחברות למודל המקומי…',launch:'הפעלת היישום…',approval:'ממתין לאישור שלך',
    denied:'הפעולה לא אושרה. היישום נעצר.',installError:'התקנת החבילות של הפרויקט נכשלה.',
    modelError:'המודל המקומי אינו זמין.',startError:'לא ניתן להפעיל את הגרסה הזו.',
    running:'פועל במחשב הזה',stop:'עצירת התצוגה',temporary:'זהו עותק זמני. השינויים בו יימחקו בסיום התצוגה.',
    failed:'התצוגה המקומית נעצרה. אפשר להפעיל אותה מחדש.',insert:'הוספה',field:'טקסט לשדה שנבחר',
    viewport:'תצוגה אינטראקטיבית. אפשר ללחוץ, להקליד ולגלול.',saved:'בעת השמירה',live:'בתצוגה הנוכחית',
    blank:'לא זוהו טקסט, פקדים או גרפיקה גלויים.',errors:'שגיאות דפדפן',controls:'פקדים',
    loaded:'נטען',missing:'לא זוהה',probe:'בדיקת כפתור בעותק נפרד',noButton:'לא נמצא כפתור מתאים באזור המוצג.',
    changed:'נמצא שינוי בטקסט או בפקדים.',same:'לא זוהה שינוי בטקסט או בפקדים.',waiting:'מתבצעת בדיקה…'},
}

export function FileChanges({locale,previous,current,parentIndex,currentIndex,name,other,pick}:{
  locale:Locale; previous?:string; current?:string; parentIndex:number; currentIndex:number; name:string
  other?:string;pick:(path:string)=>void
}){
  const t=copy[locale]
  const delta=useMemo(()=>previous===current?null:lineDiff(previous??'',current??''),[previous,current])
  const from=t.version+' '+(parentIndex+1), to=t.version+' '+(currentIndex+1)
  const state=previous===undefined?t.addedFile:current===undefined?t.removedFile:previous===current?t.sameFile:''
  function row(line:Line) {
    const mark=line.kind==='added'?'+':line.kind==='removed'?'−':''
    const end=line.text.endsWith('\r\n')?'CRLF':line.text.endsWith('\r')?'CR':
      line.text.endsWith('\n')?'':t.noEnd
    return <div className="sdPvLine" data-change={line.kind} key={line.old+'-'+line.current}>
      <span className="sdPvNumber">{line.old}</span><span className="sdPvNumber">{line.current}</span>
      <span className="sdPvSign" aria-hidden>{mark}</span>
      <span className="sdPvLineText"><span className="sdPvSr">{t[line.kind]} </span><code>{line.text}</code>
        {end && <bdi className="sdPvEol">{end}</bdi>}
      </span>
    </div>
  }
  return <>
    <div className="sdPvCompare" role="status">
      <span>{from}</span><span aria-hidden>{locale==='he'?'←':'→'}</span><span>{to}</span>
      {state && <span>{state}</span>}
      {previous===current && other && <button type="button" onClick={()=>pick(other)}>
        {t.changes} · <bdi dir="ltr">{other}</bdi>
      </button>}
      {delta && <span dir="ltr" className="sdPvCounts">
        <b><span className="sdPvSr">{t.added} </span>+{delta.added}</b>
        <b><span className="sdPvSr">{t.removed} </span>−{delta.removed}</b>
      </span>}
    </div>
    {previous===current ? <pre dir="ltr" tabIndex={0}><code>{current}</code></pre> :
      <div className="sdPvDiff" role="region" tabIndex={0} aria-label={t.changes+' · '+name}>
        {delta ? <div dir="ltr">{delta.blocks.map(({rows,hidden},i)=>hidden ?
          <details className="sdPvGap" key={i}>
            <summary dir={locale==='he'?'rtl':'ltr'}>{rows.length} {t.unchanged}</summary>
            {rows.map(row)}
          </details>:rows.map(row))}</div> :
          <div className="sdPvFull"><p>{t.fullFiles}</p>
            {[previous,current].map((value,i)=>value===undefined?null:
              <div key={i}><h3>{i?to:from}</h3>
                {!value ? <p>{t.emptyFile}</p>:<>
                  {!/[\n\r]$/.test(value) && <small>{t.noEnd}</small>}
                  <pre dir="ltr" tabIndex={0}><code>{value}</code></pre>
                </>}
              </div>)}
          </div>}
      </div>}
  </>
}

type Failure='disk'|'denied'|'installError'|'modelError'|'startError'|'failed'
function usePreview(version:Version|undefined, busy:boolean,owner:string,model:string) {
  const viewport=useRef<HTMLDivElement>(null)
  const send=useRef<Send>(reject)
  const [frame,setFrame]=useState<Frame>()
  const [test,setTest]=useState<Frame|null>()
  const [failed,setFailed]=useState<Failure>()
  const [phase,setPhase]=useState<PreviewPhase>('open')
  const [revision,restart]=useState(0)
  useLayoutEffect(()=>{
    setFrame(undefined)
    setFailed(undefined)
    setTest(undefined)
    if (busy || !version) return
    let stopped=false, pending=false, timer=0, previous='', stable=0
    const queue:Action[]=[]
    const container=viewport.current!
    const session=startPreview({
      version,owner,model,
      width:Math.min(1920,Math.max(320,container.clientWidth||960)),
      height:Math.min(1200,Math.max(240,container.clientHeight||700)),
      phase:next=>{if(!stopped)setPhase(next)}
    })
    // Never queue refreshes behind input. Static or hidden views back off.
    function tick(){
      if(stopped) return
      if(document.hidden || !container.getClientRects().length) timer=window.setTimeout(tick,1000)
      else send.current({op:'snapshot'})
    }
    async function run(open=false){
      pending=true
      try{
        while(!stopped && (open || queue.length)) {
          const action=open?undefined:queue.shift()
          open=false
          const next=await (action?session.send(action):session.ready)
          if(stopped) return
          if(action?.op==='inspect') setTest(next)
          else {
            stable=next.image===previous?Math.min(stable+1,5):0
            previous=next.image
            setFrame(next)
          }
        }
        if(!stopped) timer=window.setTimeout(tick,Math.min(2200,105*2**stable))
      }catch(error){
        void session.close()
        if(!stopped) {
          send.current=reject
          const reason=error instanceof Error?error.message:String(error)
          setFailed(reason==='project_stale'?'disk':reason==='permission_denied'?'denied':
            reason==='preview_install'?'installError':reason==='preview_launch'?'startError':
            reason==='preview_model'||reason==='runtime_inference'?'modelError':'failed')
          setFrame(undefined)
          setTest(undefined)
        }
      }finally{ pending=false }
    }
    void run(true)
    send.current=action=>{
      if(stopped || queue.length>=48) return false
      window.clearTimeout(timer)
      const last=queue.at(-1)
      if(last?.op==='scroll' && action.op==='scroll'){
        last.dx=Math.max(-8192,Math.min(8192,last.dx+action.dx))
        last.dy=Math.max(-8192,Math.min(8192,last.dy+action.dy))
      }else queue.push(action)
      if(action.op==='inspect') setTest(null)
      if(!pending) void run()
      return true
    }
    function wheel(event:WheelEvent){
      if(event.ctrlKey || !previous) return
      event.preventDefault()
      const scale=event.deltaMode===1?16:event.deltaMode===2?container.clientHeight:1
      const delta=(x:number)=>Math.min(8192,Math.max(-8192,x*scale))
      send.current({op:'scroll',dx:delta(event.deltaX),dy:delta(event.deltaY)})
    }
    container.addEventListener('wheel',wheel,{passive:false})
    return ()=>{
      stopped=true
      queue.length=0
      send.current=reject
      window.clearTimeout(timer)
      void session.close()
      container.removeEventListener('wheel',wheel)
    }
  },[version?.id,owner,busy,revision,model])
  return {viewport,frame,test,failed,phase,send,reload:()=>restart(r=>r+1)}
}

export function Preview(props:Props) {
  const {controller:c}=props
  const chat=c.active
  const version=chat?.versions.find(v=>v.id===chat.selected)??chat?.versions.at(-1)
  const server=version?.executionPlan?.kind==='server'
  const project=server||chat?.project||version?.project
  const [selection,switchView]=useState<string>()
  const identity=JSON.stringify([chat?.id,version?.id,project])
  const switched=selection===identity&&!(server&&c.busy)
  const web=useMemo(()=>project&&version&&!server?previewFiles(version.files):undefined,[project,version?.files,server])
  // A new version, history navigation or foreground task must never launch
  // a server implicitly, even when it also contains a static index.html.
  useLayoutEffect(()=>{if(!switched)switchView(undefined)},[switched])
  const toggle=()=>switchView(switched?undefined:identity)
  if(version&&(project?(!switched||(!server&&!web)):switched))return <ProjectPane key={version.id} {...props}
    version={version} Changes={FileChanges} openPreview={!project||web||server?toggle:undefined}/>
  return <BrowserPreview {...props} web={web} exit={project?toggle:undefined} inspectFiles={toggle}/>
}

function BrowserPreview({controller:c,locale,addText,web,exit,inspectFiles}:Props&{web?:Version['files'];exit?:()=>void;inspectFiles:()=>void}) {
  const p=workspaceLabels[locale]
  const [excerpt,editExcerpt]=useState<string>()
  const textLabel=locale==='he'?'טקסט מהתצוגה':'Preview text'
  const t=copy[locale], v=voice[locale]
  const chat=c.active, versions=chat?.versions??[]
  const version=versions.find(item=>item.id===chat?.selected)??versions.at(-1)
  const [tab,switchTab]=useState<'preview'|'source'|'checks'>('preview')
  const [file,pick]=useState('index.html')
  const [changes,compare]=useState(false)
  const [input,write]=useState('')
  const [notice,notify]=useState<'unavailable'|'disk'>()
  const server=version?.executionPlan?.kind==='server'
  const {review}=usePermissions()
  const {viewport,frame,test,failed,phase,send,reload}=usePreview(version&&web?{...version,files:web}:version,c.busy,
    chat?.id??'',c.models.includes(c.model)?c.model:'')
  const enabled=!!frame && !failed && !c.busy
  const image=useRef<HTMLImageElement>(null)
  const currentIndex=version?versions.indexOf(version):-1
  const parentIndex=version?.parent?versions.findIndex(v=>v.id===version.parent):-1
  const parent=parentIndex>=0 && parentIndex<currentIndex?versions[parentIndex]:undefined
  const comparing=!!parent && changes
  const names=Object.keys(version?.files??{})
  if(comparing) for(const key of Object.keys(parent.files)) if(!names.includes(key)) names.push(key)
  const name=names.includes(file)?file:names[0]
  const selected=useRef(version)
  useLayoutEffect(()=>{
    selected.current=version
    editExcerpt(undefined)
    notify(undefined)
    write('')
    compare(false)
    switchTab('preview')
  },[version?.id,chat?.id])

  async function reveal(){
    if(!version || !chat || c.busy) return
    notify(undefined)
    try{
      const r=await studio<{matches:boolean}>({op:'reveal',id:version.owner??chat.id,
        version:version.id,files:version.files})
      if(selected.current===version && !r.matches) notify('disk')
    }catch{if(selected.current===version) notify('unavailable')}
  }
  function key(e:KeyboardEvent){
    if(!enabled || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return
    if(navKeys.includes(e.key) || /^[ -~]$/.test(e.key)){
      e.preventDefault()
      send.current({op:'key',key:e.key})
    }else if([...e.key].length===1){
      e.preventDefault()
      send.current({op:'text',text:e.key})
    }
  }
  const status=c.busy?(c.phase || v.loading):!version?t.empty:failed?t[failed]:
    !frame?review?t.approval:t[phase]:''
  const tabs=[['preview',v.preview,Eye],['source',t.source,Braces],['checks',t.checks,ListChecks]] as const
  return <section className="sdPv" aria-label={v.preview} dir={locale==='he'?'rtl':'ltr'}>
    <div className="sdPvTop">
      <strong dir="auto" title={version?.title}>{version?.title || v.preview}</strong>
      {!!version && <select aria-label={t.version} disabled={c.busy} value={version.id}
        onChange={e=>c.chooseVersion(e.target.value)}>
        {versions.map((item,i)=><option key={item.id} value={item.id}>{t.version} {i+1}</option>)}
      </select>}
      <button type="button" aria-label={textLabel} title={textLabel} disabled={!enabled||!frame?.text}
        onClick={()=>editExcerpt(frame?.text)}><FileText size={17}/></button>
      <button type="button" aria-label={t.folder} title={t.folder} disabled={!version || c.busy}
        onClick={reveal}><FolderOpen size={17}/></button>
      <button type="button" aria-label={v.back} title={v.back} onClick={c.togglePreview}><X size={18}/></button>
    </div>
    {excerpt!==undefined&&<Modal title={textLabel} t={v} close={()=>editExcerpt(undefined)} kind="sdPreviewText">
      <p>{locale==='he'?'אפשר לערוך, להעתיק או לצרף את הטקסט. הוא יישאר בטיוטה עד השליחה.':
        'Edit, copy or attach this text. It stays in your draft until you send it.'}</p>
      {(frame?.text.length??0)>=8192&&<p>{locale==='he'?'מוצגת תחילת הטקסט בלבד.':'Only the beginning of the text was captured.'}</p>}
      <textarea aria-label={textLabel} value={excerpt} onChange={e=>editExcerpt(e.target.value)}
        rows={12} dir="auto" maxLength={24000}/>
      <div>
        {!!excerpt.trim()&&<CopyButton showLabel locale={locale} label={v.copyFile} text={excerpt}/>}
        <button type="button" className="sdPrimary" disabled={!addText||!excerpt.trim()} onClick={()=>{
          addText?.(excerpt)
          editExcerpt(undefined)
        }}>{locale==='he'?'צירוף לטיוטה':'Attach to draft'}</button>
      </div>
    </Modal>}
    {notice && <p className="sdPvNotice" role="alert">{t[notice]}</p>}
    <div className="sdPvTabs" role="group" aria-label={v.preview}>
      {exit?<button type="button" onClick={exit}><FolderCode size={15}/>{p.overview}</button>:
       tabs.map(([id,title,Icon])=><button key={id} type="button" aria-pressed={tab===id}
        disabled={!version || c.busy} onClick={()=>switchTab(id)}><Icon size={15}/>{title}
        {id==='checks' && frame?.errors.length ? <span>{frame.errors.length}</span>:null}
      </button>)}
      {!exit&&<button type="button" title={p.overview} aria-label={p.overview}
        disabled={!version||c.busy} onClick={inspectFiles}><FolderCode size={16}/></button>}
      {server&&enabled&&<span className="sdPvLive" role="status" title={t.temporary}>{t.running}</span>}
      {server&&!failed&&exit&&<button type="button" title={t.stop} aria-label={t.stop}
        onClick={exit}><Square size={13} fill="currentColor"/></button>}
      <button type="button" className="sdPvRestart" title={t.reload} aria-label={t.reload}
        disabled={c.busy || !version || !!review} onClick={()=>{switchTab('preview');reload()}}><RotateCw size={16}/></button>
    </div>
    {server&&enabled&&!!frame?.errors.length&&<details className="sdPvWarnings">
      <summary>{t.errors} · {frame.errors.length}</summary>
      {frame.errors.map(message=><p dir="auto" key={message}>{message}</p>)}
    </details>}
    <div className="sdPvView" ref={viewport} hidden={tab!=='preview' && !c.busy}>
      {status?<div className="sdPvStatus" role="status"><span>{status}</span>
        {c.busy?<button type="button" onClick={c.stop}><Square size={12} fill="currentColor"/>{v.stop}</button>:
          failed&&failed!=='disk'?<button type="button" onClick={reload}>{t.reload}</button>:null}
      </div>:frame && <img className="sdPvFrame" src={frame.image} ref={image} alt={frame.title || v.preview}
        role="application" aria-label={t.viewport} tabIndex={0} draggable={false}
        onClick={e=>{
          const b=e.currentTarget.getBoundingClientRect()
          e.currentTarget.focus({preventScroll:true})
          if(e.detail===0) return
          const point=(v:number,n:number,size:number)=>Math.min(size-1,Math.max(0,Math.floor(v*size/n)))
          send.current({op:'click',x:point(e.clientX-b.left,b.width,frame.width),
            y:point(e.clientY-b.top,b.height,frame.height)})
        }} onKeyDown={key} onPaste={e=>{
          const text=e.clipboardData.getData('text/plain')
          if(text && text.length<=4096){e.preventDefault();send.current({op:'text',text})}
        }}/>}
    </div>
    {tab==='preview' && !c.busy && version && frame?.textEntry && <form className="sdPvKeys" onSubmit={e=>{
      e.preventDefault()
      if(enabled && input && send.current({op:'text',text:input})){write('');image.current?.focus()}
    }}>
      <input aria-label={t.field} placeholder={t.field} disabled={!enabled} maxLength={4096}
        dir="auto" value={input} onChange={e=>write(e.target.value)}/>
      <button type="submit" disabled={!enabled || !input}>{t.insert}</button>
      <button type="button" aria-label="Tab" title="Tab" disabled={!enabled}
        onClick={()=>send.current({op:'key',key:'Tab'})}><ArrowRightToLine size={16}/></button>
      <button type="button" aria-label="Enter" title="Enter" disabled={!enabled}
        onClick={()=>send.current({op:'key',key:'Enter'})}><CornerDownLeft size={16}/></button>
    </form>}
    {tab==='source' && !c.busy && version && <div className="sdPvCode">
      <div className="sdPvCompareBar">
        <select aria-label={t.file} value={name} dir="ltr" onChange={e=>pick(e.target.value)}>
          {names.map(key=><option key={key} value={key}>
            {key}{comparing && version.files[key]!==parent.files[key]?' •':''}
          </option>)}
        </select>
        {parent && <button type="button" title={t.compare} aria-pressed={comparing}
          onClick={()=>compare(!comparing)}>{t.changes}</button>}
        {version.parent && !parent && <small>{t.missingParent}</small>}
      </div>
      {comparing?<FileChanges key={name} locale={locale} name={name}
        other={names.find(key=>version.files[key]!==parent.files[key])} pick={pick}
        previous={parent.files[name]} current={version.files[name]} parentIndex={parentIndex} currentIndex={currentIndex}/>:
        <pre key={name} dir="ltr" tabIndex={0}><code>{version.files[name]}</code></pre>}
    </div>}
    {tab==='checks' && !c.busy && version && <div className="sdPvChecks">
      <h3>{t.saved}</h3>
      {version.checks.map((check,i)=><p key={i}><Check size={15}/><bdi>{check}</bdi></p>)}
      <h3>{t.live}</h3>
      {status?<p role="status">{status}</p>:frame && <>
        <p><bdi>{frame.title}</bdi><bdi dir="ltr">{frame.width} × {frame.height}</bdi></p>
        {frame.blank && <p className="sdPvIssue"><AlertCircle size={15}/>{t.blank}</p>}
        {[...(frame.styleAssets??[{path:'style.css',loaded:frame.styleLoaded}]),
          ...(frame.scriptAssets??[{path:'app.js',loaded:frame.scriptLoaded}])].map(({path,loaded},index)=>
          <p key={index+':'+path}><bdi>{path}</bdi><span>{loaded?t.loaded:t.missing}</span></p>)}
        <p>{t.controls} · {frame.controls.length}</p>
        <button type="button" disabled={test===null} onClick={()=>send.current({op:'inspect'})}>
          {test===null?t.waiting:t.probe}
        </button>
        {test?.inspection && <p role="status">{test.inspection.clicked?
          <><bdi>{test.inspection.clicked}</bdi>{test.inspection.changed?t.changed:t.same}</>:t.noButton}</p>}
        {(!!frame.errors.length || !!test?.errors.length) && <h3>{t.errors}</h3>}
        {[...new Set([...frame.errors,...(test?.errors??[])])].map(msg=>
          <p key={msg} className="sdPvIssue"><AlertCircle size={15}/><bdi>{msg}</bdi></p>)}
      </>}
    </div>}
  </section>
}
