import { useLayoutEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { ArrowLeft, ChevronDown, FolderOpen, Search, ShieldCheck } from 'lucide-react'
import { bytes, distinctPaths, limits, size, validPath, validText } from './attachmentScope'
import { words } from './copy'
import type { AttachedFiles, Locale } from './engine'
import './folder.css'

type Props={
  active:boolean; toggle:(active:boolean)=>void; disabled:boolean; locale:Locale
  input?:AttachedFiles; save:(input:AttachedFiles)=>void; remove:()=>void
}
type Entry={name:string;size:number}
type Grant={ticket:string;files:Entry[];skipped:number;truncated:boolean}
type Selected={name:string;text:string}
type PreviewFile=Selected&{imports?:string[]}
type Missing={name:string;from:string[];isolated:boolean}
const roles=['source','test','regression','dependency'] as const
type Role=typeof roles[number]
type Selection={file:Entry;role:Role}

// Start at the source and tests. An unused helper must not pull in its own
// dependency tree. Only source and helper files are common to the two guests.
function missingImports(files:PreviewFile[],roles:Selection[]):Missing[]{
  const available=new Map(files.map((file,i)=>[file.name,{file,role:roles[i].role}]))
  const paths=new Map<string,Missing>()
  const queue=files.filter((_,i)=>roles[i].role!=='dependency')
  const visited=new Set(queue.map(file=>file.name))
  for(const file of queue){
    for(const name of file.imports??[]){
      if(file.name===name)continue
      const entry=available.get(name)
      if(entry?.role==='source'||entry?.role==='dependency'){
        if(!visited.has(name)){visited.add(name);queue.push(entry.file)}
        continue
      }
      const missing=paths.get(name)??{name,from:[],isolated:!!entry}
      if(!missing.from.includes(file.name))missing.from.push(file.name)
      paths.set(name,missing)
    }
  }
  return [...paths.values()]
}
const labels={
  en:{
    choose:'Choose folder', replace:'Choose another folder', flat:'Use separate files',
    intro:'Choose files from different folders and keep their relative paths.',
    privacy:'Only names and sizes are listed. Preview reads the files you select.',
    exclusions:'The list excludes hidden, sensitive, generated, linked and unsupported entries. Review the contents for private data before attaching.',
    skipped:'Skipped entries', truncated:'Partial list. Choose a smaller folder to see more.',
    assign:'Choose a source and a failing primary test. A regression test and helpers are optional.',
    limits:'Source up to 96 KiB, each test up to 16 KiB. Up to 12 helpers, 48 KiB each and 160 KiB total.',
    collision:'Use unique paths with consistent folder capitalization.',
    count:'Choose up to 12 helpers, 160 KiB in total.', role:'Role for', none:'Skip',
    source:'Source', test:'Primary test', regression:'Regression', dependency:'Helper',
    search:'Search paths', noMatches:'No matching paths.', empty:'No supported files in this folder.',
    more:'Show more files', picked:'Selected', shown:'Listed', selectedOnly:'Selected only',
    preview:'Preview selected files', change:'Change selection', loading:'Opening folder…', reading:'Reading selected files…',
    missing:'Missing imports', importer:'Imported by', addHelper:'Preview with helper', max:'maximum',
    unavailable:'This path is missing from the list. Check the name and folder.',
    isolated:'Tests run separately. Put shared code in a helper.',
    incomplete:'The checks may fail to load without these files.',
    saved:'These are the copies in this draft. Selecting another folder leaves them in place until you attach a new selection.',
    folder_unavailable:'The native folder picker is unavailable. You can still choose separate files.',
    folder_link:'The selected path includes a link. Choose the original folder directly.',
    folder_open:'Could not open this directory. Choose another folder or select separate files.',
    folder_missing:'The selected directory could not be found. Choose an existing folder.',
    folder_not_directory:'This selection is not a directory. Choose a local folder.',
    folder_rescan:'The folder changed during the scan. Choose it again.',
    folder_denied:'macOS denied access to the folder. Choose a readable local directory.',
    folder_list:'Could not start listing this directory. Choose a different folder.',
    folder_enumerate:'The directory listing was interrupted. Try a smaller folder.',
    folder_transport:'No folder list was received from the desktop app. Choose the folder again.',
    folder_invalid:'The folder listing or selection is invalid. Choose the folder again.',
    folder_expired:'Folder access has expired. Choose the folder again.',
    folder_changed:'A selected file changed. Choose the folder again to review its current contents.',
    folder_limit:'The selection exceeds the allowed size or file count.',
    folder_unreadable:'A selected file could not be read. Check its permissions and UTF-8 encoding.',
    folder_sensitive:'A selected file may contain sensitive data. Remove it from the selection.',
  },
  he:{
    choose:'בחירת תיקייה', replace:'בחירת תיקייה אחרת', flat:'בחירת קבצים בנפרד',
    intro:'אפשר לבחור קבצים מתיקיות שונות ולשמור על הנתיבים היחסיים שלהם.',
    privacy:'ברשימה מופיעים רק שמות וגדלים. התצוגה המקדימה תקרא רק את הקבצים שנבחרו.',
    exclusions:'הרשימה מסננת פריטים מוסתרים, רגישים, מחוללים, מקושרים או לא נתמכים. לפני הצירוף כדאי לבדוק שאין בקבצים מידע פרטי.',
    skipped:'פריטים שדולגו', truncated:'הרשימה חלקית. כדאי לבחור תיקייה קטנה יותר.',
    assign:'יש לבחור קובץ מקור ובדיקה ראשית שנכשלת. אפשר להוסיף בדיקת רגרסיה וקובצי עזר.',
    limits:'עד 96 KiB למקור ועד 16 KiB לכל בדיקה. עד 12 קובצי עזר, 48 KiB לקובץ ו־160 KiB בסך הכול.',
    collision:'יש לבחור נתיבים ייחודיים ולהקפיד על אותיות גדולות וקטנות בשמות התיקיות.',
    count:'אפשר לבחור עד 12 קובצי עזר ובסך הכול עד 160 KiB.', role:'תפקיד עבור', none:'דילוג',
    source:'מקור', test:'בדיקה ראשית', regression:'רגרסיה', dependency:'קובץ עזר',
    search:'חיפוש נתיבים', noMatches:'לא נמצאו נתיבים מתאימים.', empty:'לא נמצאו קבצים נתמכים בתיקייה.',
    more:'הצגת קבצים נוספים', picked:'נבחרו', shown:'ברשימה', selectedOnly:'רק הנבחרים',
    preview:'תצוגה מקדימה לקבצים', change:'שינוי הבחירה', loading:'פותחים תיקייה…', reading:'קוראים את הקבצים שנבחרו…',
    missing:'קבצים חסרים בייבוא', importer:'נדרש בקבצים', addHelper:'תצוגה מקדימה עם קובץ העזר', max:'עד',
    unavailable:'הנתיב לא מופיע ברשימה. כדאי לבדוק את השם והתיקייה.',
    isolated:'הבדיקות רצות בנפרד. קוד משותף צריך להיות בקובץ עזר.',
    incomplete:'בלי הקבצים האלה ייתכן שהבדיקות לא ייטענו.',
    saved:'אלה העותקים שבטיוטה. בחירת תיקייה אחרת לא תחליף אותם עד לצירוף הקבצים החדשים.',
    folder_unavailable:'בחירת תיקייה אינה זמינה. אפשר לבחור קבצים בנפרד.',
    folder_link:'הנתיב שנבחר כולל קישור. יש לבחור ישירות בתיקייה המקורית.',
    folder_open:'לא ניתן לפתוח את התיקייה. אפשר לבחור תיקייה אחרת או קבצים בנפרד.',
    folder_missing:'התיקייה שנבחרה לא נמצאה. יש לבחור תיקייה קיימת.',
    folder_not_directory:'הפריט שנבחר אינו תיקייה. יש לבחור תיקייה מקומית.',
    folder_rescan:'התיקייה השתנתה במהלך הסריקה. יש לבחור אותה שוב.',
    folder_denied:'‏macOS חסמה את הגישה לתיקייה. יש לבחור תיקייה מקומית עם הרשאת קריאה.',
    folder_list:'לא ניתן להתחיל בסריקת התיקייה. כדאי לבחור תיקייה אחרת.',
    folder_enumerate:'סריקת התיקייה נעצרה. כדאי לבחור תיקייה קטנה יותר.',
    folder_transport:'רשימת הקבצים לא התקבלה מהיישום. יש לבחור שוב את התיקייה.',
    folder_invalid:'רשימת הקבצים או הבחירה אינה תקינה. יש לבחור שוב את התיקייה.',
    folder_expired:'תוקף הגישה לתיקייה פג. יש לבחור שוב את התיקייה.',
    folder_changed:'אחד הקבצים השתנה. יש לבחור שוב את התיקייה כדי לראות את התוכן העדכני.',
    folder_limit:'מספר הקבצים או הגודל הכולל חורגים מהמגבלה.',
    folder_unreadable:'לא ניתן לקרוא אחד מהקבצים שנבחרו. יש לבדוק הרשאות וקידוד UTF-8.',
    folder_sensitive:'ייתכן שאחד הקבצים מכיל מידע רגיש. יש להסיר אותו מהבחירה.',
  },
}

function release(ticket?:string){
  if(ticket)void invoke('release_folder',{ticket}).catch(()=>{/* The next picker revokes any prior grant. */})
}
function validGrant(g:Grant){
  return typeof g?.ticket==='string' && g.ticket.length>0 && typeof g.truncated==='boolean' &&
    Number.isSafeInteger(g.skipped) && g.skipped>=0 && Array.isArray(g.files) &&
    g.files.every(f=>validPath(f?.name,true)&&Number.isSafeInteger(f.size)&&f.size>0&&f.size<=limits.source) &&
    new Set(g.files.map(f=>f.name)).size===g.files.length
}
function message(error:unknown,locale:Locale,listing=false){
  const l=labels[locale]
  return typeof error==='string'&&error.startsWith('folder_')&&Object.hasOwn(l,error)
    ? l[error as keyof typeof l]:listing?l.folder_transport:l.folder_unreadable
}

export function FolderPicker({active,toggle,disabled,locale,input,save,remove}:Props){
  const t=words(locale), l=labels[locale]
  const saved=input?.tree?input:undefined
  const [grant,setGrant]=useState<Grant>()
  const [selected,setSelected]=useState<Selection[]>([])
  const [query,setQuery]=useState('')
  const [selectedOnly,setSelectedOnly]=useState(false)
  const [limit,setLimit]=useState(60)
  const [preview,setPreview]=useState<AttachedFiles|undefined>(saved)
  const [missing,setMissing]=useState<Missing[]>([])
  const [error,setError]=useState('')
  const [pending,setPending]=useState<'loading'|'reading'>()
  const ticket=useRef<string|undefined>(undefined)
  const generation=useRef(0)
  const heading=useRef<HTMLDivElement>(null)
  const choice={source:t.editableFile,test:t.primaryTest,regression:t.regressionTest,dependency:t.dependencies}
  function revoke(){
    generation.current++
    release(ticket.current)
    ticket.current=undefined
  }
  useLayoutEffect(()=>revoke,[])
  useLayoutEffect(()=>{
    if(!active)return
    heading.current?.closest('dialog')?.scrollTo(0,0)
    heading.current?.focus({preventScroll:true})
  },[active,grant,preview])

  function back(){
    revoke()
    setMissing([])
    setPending(undefined);setGrant(undefined);setPreview(saved);setError('')
    toggle(false)
  }
  async function choose(){
    if(disabled||pending)return
    revoke()
    const request=generation.current
    setMissing([])
    setPending('loading');toggle(true);setError('');setGrant(undefined);setPreview(undefined)
    setQuery('');setLimit(60);setSelected([]);setSelectedOnly(false)
    try{
      if(!isTauri())throw 'folder_unavailable'
      const result=await invoke<Grant|null>('choose_folder')
      if(request!==generation.current){release(result?.ticket);return}
      if(result===null){setPreview(saved);toggle(!!saved);return}
      if(!validGrant(result)){release(result?.ticket);throw 'folder_invalid'}
      ticket.current=result.ticket
      setGrant(result)
    }catch(reason){
      if(request===generation.current){setError(message(reason,locale,true));setPreview(saved)}
    }finally{
      if(request===generation.current)setPending(undefined)
    }
  }
  function selection(file:Entry,role:Role|''){
    const next=selected.filter(s=>s.file.name!==file.name)
    if(role){
      if(file.size>limits[role]){
        setError([file.name,file.size+' B',l[role]+' · '+l.max+' '+size(limits[role])].join(' · '))
        return
      }
      if(role!=='dependency'&&next.some(s=>s.role===role))return
      next.push({file,role})
      const helpers=next.filter(s=>s.role==='dependency')
      if(helpers.length>limits.count||helpers.reduce((n,x)=>n+x.file.size,0)>limits.total){setError(l.count);return}
      if(!distinctPaths(next.map(s=>s.file.name))){setError(l.collision);return}
    }
    return next
  }
  function assign(file:Entry,role:Role|''){
    if(pending||!grant)return
    setError('')
    const next=selection(file,role)
    if(!next)return
    setSelected(next)
    if(!next.length)setSelectedOnly(false)
  }
  const source=selected.find(s=>s.role==='source')
  const test=selected.find(s=>s.role==='test')
  const regression=selected.find(s=>s.role==='regression')
  async function read(add?:Entry){
    if(!grant||!source||!test||pending||ticket.current!==grant.ticket)return
    const next=add?selection(add,'dependency'):selected
    if(!next)return
    const request=generation.current
    const ordered=[source,test,...(regression?[regression]:[]),...next.filter(s=>s.role==='dependency')]
    const names=ordered.map(s=>s.file.name)
    setPending('reading');setError('')
    try{
      const files=await invoke<PreviewFile[]>('read_folder',{ticket:grant.ticket,names})
      if(request!==generation.current)return
      if(!Array.isArray(files)||files.length!==names.length)throw 'folder_invalid'
      for(const [i,f] of files.entries()){
        if(f?.name!==names[i]||typeof f.text!=='string')throw 'folder_invalid'
        if(f.imports!==undefined&&(!Array.isArray(f.imports)||f.imports.length>32||
          !f.imports.every(name=>validPath(name,true))))throw 'folder_invalid'
        if(bytes(f)!==ordered[i].file.size)throw 'folder_changed'
        if(!validText(f.text)){setError(f.name+' · '+t.invalidText);return}
      }
      const [original,primary,...others]=files.map(({name,text})=>({name,text}))
      const extra=regression?others.shift():undefined
      setSelected(next)
      setMissing(missingImports(files,ordered))
      setPreview({tree:true,target:original.name,source:original.text,test_name:primary.name,test:primary.text,
        ...(extra?{regression:extra}:{}),...(others.length?{dependencies:others}:{})})
    }catch(reason){
      if(request!==generation.current)return
      setError(message(reason,locale))
      if(reason==='folder_expired'||reason==='folder_changed'){
        revoke();setPending(undefined);setGrant(undefined);setMissing([]);setPreview(saved)
      }
    }finally{
      if(request===generation.current)setPending(undefined)
    }
  }
  if(!active)return <div className="folderEntry">
    <button type="button" className="outline" onClick={()=>void choose()} disabled={disabled}>
      <FolderOpen size={17} aria-hidden/>{l.choose}
    </button>
    <small>{l.intro}</small>
  </div>

  const byName=new Map(selected.map(item=>[item.file.name,item.role]))
  const needle=query.trim().toLowerCase()
  const visible=grant?.files.filter(f=>(!selectedOnly||byName.has(f.name))&&f.name.toLowerCase().includes(needle))??[]
  const parts:{role:Role;file:Selected}[]=preview?[
    {role:'source',file:{name:preview.target,text:preview.source}},
    {role:'test',file:{name:preview.test_name,text:preview.test}},
    ...(preview.regression?[{role:'regression' as const,file:preview.regression}]:[]),
    ...(preview.dependencies??[]).map(file=>({role:'dependency' as const,file})),
  ]:[]
  return <>
    <div className="folderPanel" aria-busy={!!pending}>
      <div className="folderActions" ref={heading} tabIndex={-1}>
        <button type="button" className="textLink" onClick={back}><ArrowLeft size={15} aria-hidden/>{l.flat}</button>
        <button type="button" className="outline" onClick={()=>void choose()} disabled={!!pending}>
          <FolderOpen size={16} aria-hidden/>{l.replace}
        </button>
      </div>
      {pending==='loading'&&<p role="status">{l.loading}</p>}
      {grant&&<>
        {!preview&&<><p>{l.assign}</p><p className="folderHint">{l.privacy} {l.limits}</p></>}
        <div className="folderCounts">
          <span>{l.shown} {grant.files.length}</span><span>{l.skipped} {grant.skipped}</span>
          <strong role="status">{l.picked} {selected.length}</strong>
        </div>
        {grant.truncated&&<p role="status" className="folderWarning">{l.truncated}</p>}
      </>}
      {grant&&!preview&&<>
        <div className="pathTools">
          <label><Search size={15} aria-hidden/>
            <input type="search" dir="auto" aria-label={l.search} placeholder={l.search} value={query}
              onChange={e=>{setQuery(e.target.value);setLimit(60)}} autoComplete="off" spellCheck={false}/>
          </label>
          <button type="button" aria-pressed={selectedOnly} disabled={!selected.length}
            onClick={()=>{setSelectedOnly(!selectedOnly);setQuery('');setLimit(60)}}>{l.selectedOnly}</button>
        </div>
        <div className="folderList">
          {visible.slice(0,limit).map(file=>{
            const role=byName.get(file.name)
            return <div key={file.name} className="folderItem" data-picked={!!role}>
              <div><bdi dir="ltr">{file.name}</bdi><small dir="ltr">{size(file.size)}</small></div>
              <select aria-label={l.role+' '+file.name} value={role??''} disabled={!!pending}
                onChange={e=>assign(file,e.target.value as Role|'')}>
                <option value="">{l.none}</option>
                {roles.map(key=><option key={key} value={key}
                  disabled={key!=='dependency'&&role!==key&&selected.some(s=>s.role===key)}>{l[key]}</option>)}
              </select>
            </div>
          })}
          {!visible.length&&<p role="status">{grant.files.length?l.noMatches:l.empty}</p>}
          {visible.length>limit&&<button type="button" className="textLink" onClick={()=>setLimit(limit+60)}>{l.more}</button>}
        </div>
      </>}
      {preview&&<>
        {!grant&&<p>{l.saved}</p>}
        {grant&&missing.length>0&&<section className="importHints" aria-label={l.missing}>
          <strong>{l.missing} ({missing.length})</strong>
          <p>{l.incomplete}</p>
          {missing.map(item=>{
            const file=grant.files.find(f=>f.name===item.name)
            return <div className="importHint" key={item.name}>
              <bdi dir="ltr">{item.name}</bdi>
              <small>{l.importer} {item.from.map(name=><bdi key={name} dir="ltr">{name}</bdi>)}</small>
              {item.isolated?<p>{l.isolated}</p>:file?
                <button type="button" className="outline" disabled={!!pending}
                  aria-label={l.addHelper+' '+file.name} onClick={()=>void read(file)}>
                  {l.addHelper} <bdi dir="ltr">{size(file.size)}</bdi>
                </button>:<p>{l.unavailable}</p>}
            </div>
          })}
        </section>}
        <h3>{t.attachedScope} ({parts.length})</h3>
        {parts.map(({file,role})=><details className="folderPreview" key={file.name} open>
          <summary>
            <ChevronDown size={16} aria-hidden/>
            <span>{choice[role]}<bdi dir="ltr">{file.name}</bdi></span>
            <small dir="ltr">{size(bytes(file))}</small>
          </summary>
          <pre dir="ltr" tabIndex={0}>{file.text}</pre>
        </details>)}
        {preview.regression&&<p>{t.regressionPlan}</p>}
      </>}
      {(grant||preview)&&<p className="folderHint">{l.exclusions}</p>}
      {preview&&<p className="privacy"><ShieldCheck size={16} aria-hidden/>{t.privateCopy}</p>}
    </div>
    <footer className="row folderFooter">
      {error&&<p role="alert" className="fileError">{error}</p>}
      {input&&<button className="textLink" type="button" disabled={!!pending} onClick={()=>{revoke();remove()}}>{t.removeFiles}</button>}
      {grant&&preview&&<button className="textLink" type="button" disabled={!!pending}
        onClick={()=>{setPreview(undefined);setMissing([]);setError('')}}>{l.change}</button>}
      {preview?<button type="button" className="primary" disabled={!!pending}
        onClick={()=>{revoke();save(preview)}}>{pending?l.reading:t.attachBoth}</button>:
        grant&&<button type="button" className="primary" disabled={!!pending||!source||!test}
          onClick={()=>void read()}>{pending==='reading'?l.reading:l.preview}</button>}
    </footer>
  </>
}
