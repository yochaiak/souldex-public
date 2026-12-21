import { useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen, LoaderCircle } from 'lucide-react'
import { Modal } from './ChatControls'
import { candidates, collect, maxFiles, maxRead, suggested, type Candidate } from './folderSelection'
import { fileSize } from './files'
import type { Attachment } from './kinds'
import { voice, type Voice } from './voice'
import './folder.css'

const labels={
  en:{
    button:'Attach folder', title:'Choose project context', start:'Read selected files',
    notice:'Sending saves the attached paths and excerpts in this local chat.',
    risk:'Use a trusted folder. The picker can hide symbolic links and automatic filters can miss secrets.',
    guide:'The selection uses your message, file names and project manifests. Choose up to 8 files and 512 KiB.',
    noPrompt:'Type your question first for a more specific selection. Choose up to 8 files and 512 KiB.',
    skipped:'Outside this shortlist', limit:'Some files are hidden, unsupported, too large or filtered for privacy. At most 48 eligible files are shown.',
    unsupported:'Folder selection is unavailable here. Attach individual text files instead.',
    noFiles:'No supported source or documentation files found. Choose a smaller project folder or attach individual text files.',
    result:'Check the exact attachment. The model may receive a shorter excerpt if its context is limited.',
    filtered:'Files excluded after reading', preview:'Attachment preview', add:'Attach excerpts', back:'Change selection',
    empty:'The selection contained no readable, eligible excerpts. Try different files.',
    reading:'Reading locally…', chosen:'Selected', included:'Included',
  },
  he:{
    button:'צירוף תיקייה', title:'בחירת קבצים מהפרויקט', start:'קריאת הקבצים שנבחרו',
    notice:'הנתיבים והקטעים שיצורפו יישמרו בשיחה המקומית בעת השליחה.',
    risk:'כדאי לבחור תיקייה מוכרת. חלון הבחירה עלול להסתיר קישורים סמליים והסינון עשוי להחמיץ מידע רגיש.',
    guide:'הבחירה מתבססת על ההודעה שלך, שמות הקבצים וקובצי הגדרות הפרויקט. עד 8 קבצים בנפח כולל של 512 KiB.',
    noPrompt:'למיקוד הבחירה כדאי לכתוב את השאלה לפני בחירת התיקייה. עד 8 קבצים בנפח כולל של 512 KiB.',
    skipped:'מחוץ לרשימה', limit:'קבצים מוסתרים, גדולים, לא נתמכים או רגישים עשויים להיפסל. מוצגים עד 48 קבצים מתאימים.',
    unsupported:'בחירת תיקייה אינה זמינה כאן. אפשר לצרף קובצי טקסט בנפרד.',
    noFiles:'לא נמצאו קובצי קוד או תיעוד מתאימים. אפשר לבחור תיקייה קטנה יותר או לצרף קובצי טקסט בנפרד.',
    result:'זהו תוכן הקובץ שיצורף. אם ההקשר מוגבל, המודל עשוי לקבל חלק ממנו.',
    filtered:'קבצים שהוחרגו לאחר הקריאה', preview:'תצוגת הקובץ המצורף', add:'צירוף הקטעים', back:'שינוי הבחירה',
    empty:'לא נמצאו קטעי טקסט מתאימים בקבצים שנבחרו. אפשר לנסות קבצים אחרים.',
    reading:'קריאה מקומית…', chosen:'נבחרו', included:'צורפו לתצוגה',
  },
}
type Catalog=ReturnType<typeof candidates>

function Selection({catalog,t,question,existing,close,accept}:{
  catalog:Catalog;t:Voice;question:string;existing:Attachment[];close:()=>void;accept:(item:Attachment)=>void
}) {
  const l=t===voice.he?labels.he:labels.en
  const [picked,setPicked]=useState(()=>suggested(catalog.items))
  const [ready,preview]=useState<Awaited<ReturnType<typeof collect>>>()
  const [pending,wait]=useState(false)
  const [error,warn]=useState('')
  const operation=useRef<AbortController|undefined>(undefined)
  useLayoutEffect(()=>()=>operation.current?.abort(),[])
  const size=picked.reduce((sum,item)=>sum+item.file.size,0)
  function check(item:Candidate,add:boolean) {
    setPicked(add?[...picked,item]:picked.filter(i=>i!==item))
    warn('')
  }
  async function read(){
    if (!picked.length || pending) return
    wait(true)
    warn('')
    const handle=new AbortController()
    operation.current=handle
    try {
      const result=await collect(catalog.items.filter(item=>picked.includes(item)),question,existing,handle.signal)
      if (handle.signal.aborted) return
      if (result) preview(result)
      else warn(l.empty)
    } catch (e) {
      if (!handle.signal.aborted) warn(e instanceof Error&&e.message==='limit'?t.tooLarge:t.readError)
    } finally {
      if (!handle.signal.aborted) wait(false)
    }
  }
  return <Modal t={t} title={ready?l.preview:l.title} close={close} kind="sdFolder">
    <div className="sdFolderBody">
      <p>{l.notice}</p>
      {!ready && <small>{l.risk}</small>}
      {ready ? <>
        <small>{l.result}</small>
        <div className="sdFolderSummary">
          <span>{l.included} {ready.included}</span>
          {ready.included<picked.length && <span>{l.filtered} {picked.length-ready.included}</span>}
          <bdi dir="ltr">{fileSize(ready.file)}</bdi>
        </div>
        <pre role="region" aria-label={l.preview} tabIndex={0} dir="ltr">{ready.file.text}</pre>
      </> : <>
        <p>{question.trim()?l.guide:l.noPrompt}</p>
        <div className="sdFolderSummary">
          <span>{l.chosen} {picked.length}</span>
          <bdi dir="ltr">{Math.ceil(size/1024)} KiB</bdi>
          {!!catalog.omitted && <span title={l.limit}>{l.skipped} {catalog.omitted}</span>}
        </div>
        <div className="sdFolderList" role="group" aria-label={t.files}>
          {catalog.items.map(item=>{
            const chosen=picked.includes(item)
            return <label key={item.path}>
              <input type="checkbox" checked={chosen} aria-label={item.path}
                onChange={e=>check(item,e.currentTarget.checked)}
                disabled={pending || (!chosen && (picked.length>=maxFiles || size+item.file.size>maxRead))}/>
              <bdi dir="ltr">{item.path}</bdi>
              <small dir="ltr">{Math.ceil(item.file.size/1024)} KiB</small>
            </label>
          })}
        </div>
        {!!catalog.omitted && <small>{l.limit}</small>}
      </>}
      {error && <p className="sdDangerText" role="alert">{error}</p>}
    </div>
    <div className="sdButtons">
      <button type="button" onClick={close}>{t.cancel}</button>
      {ready ? <>
        <button type="button" onClick={()=>preview(undefined)}>{l.back}</button>
        <button type="button" className="sdPrimary" onClick={()=>accept(ready.file)}>{l.add}</button>
      </> :
        <button className="sdPrimary" type="button" disabled={!picked.length || pending} onClick={read}>
          {pending && <LoaderCircle size={15} className="sdSpin"/>}{pending?l.reading:l.start}
        </button>}
    </div>
  </Modal>
}

export function FolderPicker({t,question,existing,disabled,add,warn}:{
  t:Voice;question:string;existing:Attachment[];disabled:boolean;add:(item:Attachment)=>void;warn:(text:string)=>void
}){
  const l=t===voice.he?labels.he:labels.en
  const input=useRef<HTMLInputElement>(null)
  const [catalog,set]=useState<Catalog>()
  function choose() {
    const picker=input.current!
    if (!('webkitdirectory' in picker) || !('webkitRelativePath' in File.prototype)) {
      warn(l.unsupported)
      return
    }
    if (existing.length>=5) { warn(t.tooMany); return }
    picker.webkitdirectory=true
    picker.click()
  }
  return <>
    <input type="file" ref={input} hidden webkitdirectory="" multiple tabIndex={-1}
      onChange={e=>{
        const list=e.currentTarget.files
        if (!list?.length) return
        const catalog=candidates(list,question)
        e.currentTarget.value=''
        if (!catalog.items.length) warn(l.noFiles)
        else {warn('');set(catalog)}
      }}/>
    <button type="button" disabled={disabled} aria-label={l.button} title={l.button} onClick={choose}>
      <FolderOpen size={19}/>
    </button>
    {catalog && <Selection catalog={catalog} t={t} question={question} existing={existing}
      close={()=>set(undefined)} accept={item=>{set(undefined); add(item)}}/>}
  </>
}
