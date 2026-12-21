import {useEffect, useMemo, useRef, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {ChevronLeft, ChevronRight, FileText, FolderOpen, Search} from 'lucide-react'
import {Modal} from './ChatControls'
import {voice} from './voice'
import type {Controller, Locale, Files} from './kinds'
import {maxBytes,maxFiles,validateProject} from './projectFiles'
import {fileBytes, inspectSelection, readSelection, withinLimit, type ProjectSelection, type Omission} from './projectIntake'
import {workspaceLabels} from './workspaceLabels'
import './projectImport.css'

type Props={controller:Controller;locale:Locale;dismissMenu:()=>void}
type Request={type:'import';selection:ProjectSelection}|{type:'new'|'unsupported'}
const pageSize=64
const notes={
  en:{
    heading:'Omitted files',private:'Unsafe or private paths are not displayed.',
    binary:'Binary or control characters',credential:'Possible access key or password',encoding:'Unsupported text encoding',
    changed:'File changed',unreadable:'Could not read',unsupported:'Unsupported file type',
    tooLarge:'Over 512 KiB',duplicate:'Conflicting file name',unselected:'Not selected',more:'Show more',
  },
  he:{
    heading:'קבצים שלא נכללו',private:'נתיבים פרטיים או לא בטוחים אינם מוצגים.',
    binary:'תוכן בינארי או תווי בקרה',credential:'חשד לפרטי גישה',encoding:'קידוד UTF-8 לא תקין',
    changed:'הקובץ השתנה',unreadable:'קריאת הקובץ נכשלה',unsupported:'סוג הקובץ אינו נתמך',
    tooLarge:'מעל 512 KiB',duplicate:'שם הקובץ אינו ייחודי',unselected:'לא נבחר',more:'הצגת קבצים נוספים',
  },
}

function Omissions({locale,rows,hidden,unscanned}:{locale:Locale;rows:[string,Omission][];hidden:number;unscanned:number}){
  const [max,limit]=useState(pageSize)
  const t=notes[locale]
  if(!rows.length&&!hidden&&!unscanned)return null
  return <details className="sdImportSkipped">
    <summary>{t.heading} · {rows.length+hidden+unscanned}</summary>
    {hidden>0&&<small>{t.private} ({hidden})</small>}
    {unscanned>0&&<small>{workspaceLabels[locale].skipped} · {unscanned}</small>}
    <ul>{rows.slice(0,max).map(([name,why],i)=>
      <li key={i}><bdi dir="ltr">{name}</bdi><span>{t[why]}</span></li>)}
    </ul>
    {max<rows.length&&<button onClick={()=>limit(max+pageSize)}>{t.more}</button>}
  </details>
}

export function useProjectPicker({controller:c,locale,dismissMenu}:Props) {
  const field=useRef<HTMLInputElement>(null)
  const [request,show]=useState<Request>()
  function start(value:Request) {
    dismissMenu()
    show(value)
  }
  function open(){
    const input=field.current
    if(c.busy || !input) return
    if (!('webkitdirectory' in input)||!('webkitRelativePath' in File.prototype)) {
      start({type:'unsupported'})
      return
    }
    input.webkitdirectory=true
    input.click()
  }
  return {
    open,
    create:()=>start({type:'new'}),
    picker:<>
      <input type="file" data-project="" hidden multiple tabIndex={-1} ref={field}
        onChange={event=>{
          const input=event.currentTarget
          const files=input.files
          if(!files?.length)return
          const selection=inspectSelection(files)
          input.value=''
          start({type:'import',selection})
        }}/>
      {request && <ProjectImport controller={c} locale={locale} request={request} close={()=>show(undefined)}/>}
    </>,
  }
}

function ProjectImport({controller:c,locale,request,close}:{
  controller:Controller;locale:Locale;request:Request;close:()=>void
}){
  const p=workspaceLabels[locale], t=voice[locale]
  const source=request.type==='import'?request.selection:undefined
  const items=source?.items??[]
  const [title,rename]=useState(source?.title||'')
  const [chosen,choose]=useState(()=>withinLimit(items))
  const [ready,setReady]=useState(new Map<string,string>())
  const [seen,count]=useState(0)
  const [rejected,record]=useState(new Map<string,Omission>())
  const [focus,inspect]=useState('')
  const [error,warn]=useState('')
  const [query,filter]=useState('')
  const [page,jump]=useState(0)
  const [saving,wait]=useState(false)
  const [picking,pickPending]=useState(false)
  const [emptyFolder,confirmedEmptyFolder]=useState(false)
  const operation=useRef<AbortController|null>(null)
  const pool=useMemo(()=>items.filter(f=>!rejected.has(f.name)),[items,rejected])
  const results=useMemo(()=>{
    const key=query.trim().toLowerCase()
    return key?pool.filter(i=>i.name.toLowerCase().includes(key)):pool
  },[pool,query])
  const selected=useMemo(()=>pool.filter(i=>chosen.has(i.name)),[chosen,pool])
  const unread=useMemo(()=>selected.filter(i=>!ready.has(i.name)),[selected,ready])
  const reading=unread.length>0, pending=saving||reading||picking
  const missing=useMemo(()=>{
    if(!source)return []
    const rows=Array.from(rejected)
    for(const item of pool) if(!chosen.has(item.name))rows.push([item.name,'unselected'])
    return rows.concat(source.filtered)
  },[source,pool,chosen,rejected])
  const size=selected.reduce((sum,item)=>sum+item.size,0)
  const pages=Math.ceil(results.length/pageSize)
  const current=Math.max(0,Math.min(page,pages-1))
  const creating=request.type==='new'
  const available=creating||!!pool.length
  const sample='# '+title.trim()+'\n'
  const validTitle=title.trim() && !/[\p{C}\\\/:<>|"*?]/u.test(title)
  const allowed=!!validTitle && (creating || (selected.length>0 && size<=maxBytes &&
    selected.length<=maxFiles && selected.length===ready.size))
  const Left=locale==='he'?ChevronRight:ChevronLeft
  const Right=locale==='he'?ChevronLeft:ChevronRight

  // Folder approval grants local reads. Kept bytes live in this dialog only.
  // Selecting another file checks it before the confirmation is re-enabled.
  useEffect(()=>{
    if(!unread.length)return
    const op=new AbortController()
    operation.current=op
    count(0)
    const failures=new Map<string,Omission>()
    async function prepare(){
      try{
        const read=await readSelection(unread,op.signal,count,(name,issue)=>failures.set(name,issue))
        if(op.signal.aborted)return
        if(failures.size){
          record(old=>new Map([...old,...failures]))
          choose(old=>new Set([...old].filter(name=>!failures.has(name))))
        }
        setReady(old=>new Map([...old,...read]))
      }catch{
        if(op.signal.aborted)return
        choose(new Set(ready.keys()))
        warn(p.invalid)
      }
    }
    // Let an immediate close (including a Strict Mode remount) cancel first.
    queueMicrotask(()=>{if(!op.signal.aborted)void prepare()})
    return ()=>op.abort()
  },[unread,ready,p.invalid])

  function select(next:Set<string>){
    if(pending)return
    warn('')
    if(!next.has(focus))inspect('')
    setReady(old=>new Map([...old].filter(([name])=>next.has(name))))
    choose(next)
  }
  function change(name:string,include:boolean){
    const next=new Set(chosen)
    if(include)next.add(name)
    else next.delete(name)
    select(next)
  }
  function cancel(){
    if(saving||picking)return
    operation.current?.abort()
    close()
  }
  async function chooseEmptyFolder(){
    if(pending||c.busy)return
    pickPending(true)
    confirmedEmptyFolder(false)
    warn('')
    try{
      const selection=await invoke<{ticket:string;empty:boolean}|null>('choose_folder')
      if(!selection)return
      if(typeof selection.ticket!=='string'||!selection.ticket)throw Error('folder_invalid')
      // The native scanner confirms the entire directory, even entries
      // excluded from the file catalog. No path or contents are retained.
      await invoke('release_folder',{ticket:selection.ticket})
      if(selection.empty!==true){warn(p.emptyRequired);return}
      confirmedEmptyFolder(true)
    }catch{warn(p.emptyUnavailable)}
    finally{pickPending(false)}
  }
  async function save(){
    if(pending||c.busy||!allowed)return
    const files:Files=creating?{'README.md':sample}:Object.fromEntries(ready)
    try {validateProject(files)}
    catch {warn(p.invalid);return}
    wait(true)
    warn('')
    try{
      if(await c.openProject(title.trim(),files)){close();return}
    }catch{ /* Keep the reviewed bytes for another attempt. */ }
    wait(false)
    warn(p.error)
  }
  return <Modal kind="sdImport" title={creating?p.create:p.open} t={t} close={cancel}>
    <div className="sdImportMain" aria-busy={pending}>
      {available ? <>
        <label className="sdImportTitle">
          {creating?p.name:<FolderOpen aria-hidden size={19}/>}
          <input aria-label={p.name} dir={title?'auto':undefined} value={title} maxLength={64}
            disabled={saving} data-focus={creating?'':undefined} onChange={e=>rename(e.target.value)}/>
        </label>
        {title&&!validTitle&&<p role="alert">{p.invalid}</p>}
        <p>{creating?p.newInfo:p.after}</p>
        {!!c.active?.versions.length && <small>{p.newChat}</small>}
        {creating&&<>
          <button type="button" disabled={pending||c.busy} onClick={chooseEmptyFolder}><FolderOpen size={15}/>{p.emptyFolder}</button>
          {emptyFolder&&<small role="status">{p.emptySelected}</small>}
          <div className="sdImportSeed"><FileText size={15}/>README.md<pre dir="ltr">{sample}</pre></div>
        </>}
      </>:<>
        <p role="alert">{request.type==='unsupported'?p.unsupported:p.noText}</p>
        {source && <p>{p.empty}</p>}
      </>}
      {source && <>
        {available && <details className="sdImportReview">
          <summary>
            <span>{p.review}</span>
            <span className="sdImportCounts" role="status">
              {reading?<>{p.reading} · <bdi dir="ltr">{seen} / {unread.length}</bdi></>:
                <>{p.selected} {selected.length} · <bdi dir="ltr">{fileBytes(size)}</bdi></>}
            </span>
          </summary>
          <small>{p.reviewInfo} {p.limits}</small>
          <div className="sdImportFilter">
            <label><Search size={15}/><input type="search" dir={query?'auto':undefined}
              aria-label={p.searchImport} placeholder={p.searchImport} value={query}
              onChange={e=>{filter(e.target.value);jump(0)}}/></label>
            <button disabled={pending||!chosen.size} onClick={()=>select(new Set())}>{p.clear}</button>
            <button disabled={pending||!results.length} onClick={()=>select(withinLimit(
              [...selected,...results.filter(item=>!chosen.has(item.name))]))}>{p.all}</button>
          </div>
          <div className="sdImportList" key={current+'-'+query} role="group" aria-label={p.files}>
            {!results.length && <p>{p.none}</p>}
            {results.slice(current*pageSize,(current+1)*pageSize).map((item,index)=>{
              const on=chosen.has(item.name)
              const loaded=ready.has(item.name)
              return <div key={item.name}>
                <div className="sdImportRow">
                  <input id={'sd-path-'+index} aria-label={item.name} type="checkbox" checked={on}
                    disabled={pending||(!on&&(size+item.size>maxBytes||selected.length>=maxFiles))}
                    onChange={e=>change(item.name,e.target.checked)}/>
                  {loaded?<button type="button" aria-expanded={focus===item.name}
                    onClick={()=>inspect(focus===item.name?'':item.name)}><bdi dir="ltr">{item.name}</bdi></button>:
                    <label htmlFor={'sd-path-'+index}><bdi dir="ltr">{item.name}</bdi></label>}
                  <small dir="ltr">{fileBytes(item.size)}</small>
                </div>
                {loaded && focus===item.name && <pre dir="ltr" tabIndex={0}>{ready.get(item.name)}</pre>}
              </div>
            })}
          </div>
          {pages>1 && <div className="sdImportPages">
            <button aria-label={p.prev} disabled={current===0} onClick={()=>jump(current-1)}><Left size={16}/></button>
            <bdi dir="ltr">{current+1} / {pages}</bdi>
            <button aria-label={p.next} disabled={current+1>=pages} onClick={()=>jump(current+1)}><Right size={16}/></button>
          </div>}
        </details>}
        <Omissions locale={locale} rows={missing} hidden={source.excluded-source.filtered.length}
          unscanned={source.unscanned}/>
      </>}
    </div>
    {!!error && <p className="sdDangerText" role="alert">{error}</p>}
    <div className="sdButtons">
      <button disabled={saving||picking} onClick={cancel}>{available?t.cancel:t.close}</button>
      {available && <button className="sdPrimary" onClick={save} disabled={pending||c.busy||!allowed}>
        {saving?p.saving:creating?p.createAction:p.confirm}
      </button>}
    </div>
  </Modal>
}
