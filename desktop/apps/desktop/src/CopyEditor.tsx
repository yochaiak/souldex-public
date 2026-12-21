import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, LockKeyhole, RotateCcw, ShieldCheck, Undo2, Upload, X } from 'lucide-react'
import type { Editable, Locale } from './engine'
import './editor.css'

type Props = {
  editable: Editable
  locale: Locale
  pending: boolean
  saving: boolean
  error?: string
  onCancel: () => void
  onSave: (text:string) => void
  onDirtyChange?: (dirty:boolean) => void
}

const copy = {
  en: {
    original:'Original', edited:'Edited copy', views:'Version', label:'Source copy', locked:'Read only',
    load:'Load corrected file', reset:'Reset', undo:'Undo', loaded:'Loaded', restored:'Restored original',
    cancel:'Cancel', save:'Create verification task', busy:'Creating draft…', dismiss:'Dismiss message',
    hint:'Save a new draft. After approval, the same public checks run on your copy without a model. Your original stays unchanged.',
    change:'First change at line', same:'No changes', prior:'Saved copy', line:'line', lines:'lines',
    size:'The copy must fit within 96 KiB, including line endings.',
    invalid:'Use nonempty UTF-8 source code without null characters.',
    unreadable:'Could not read this file. Choose a UTF-8 text file.',
    identical:'This file matches the current copy.', mixed:'Use consistent LF or CRLF line endings.',
  },
  he: {
    original:'מקור', edited:'עותק לעריכה', views:'גרסה', label:'עותק קובץ המקור', locked:'לקריאה בלבד',
    load:'טעינת קובץ מתוקן', reset:'איפוס', undo:'ביטול הפעולה', loaded:'נטען', restored:'המקור שוחזר',
    cancel:'ביטול', save:'יצירת משימת בדיקה', busy:'הטיוטה נשמרת…', dismiss:'סגירת ההודעה',
    hint:'תישמר טיוטה חדשה. לאחר אישור ירוצו אותן בדיקות גלויות על העותק, ללא מודל. הקובץ המקורי יישאר ללא שינוי.',
    change:'השינוי הראשון בשורה', same:'אין שינויים', prior:'עותק שמור', line:'שורה', lines:'שורות',
    size:'גודל העותק מוגבל ל־96 KiB כולל סיומות השורה.',
    invalid:'יש להזין קוד בקידוד UTF-8 ללא תווי אפס. העותק לא יכול להיות ריק.',
    unreadable:'לא ניתן לקרוא את הקובץ. יש לבחור קובץ טקסט בקידוד UTF-8.',
    identical:'הקובץ זהה לעותק הנוכחי.', mixed:'יש להשתמש בסיומות שורה אחידות מסוג LF או CRLF.',
  },
}

const maxBytes=96*1024
const bom='\uFEFF'
const utf8=new TextEncoder()

// Textareas expose LF. Keep the original byte conventions outside the editing
// buffer, including the optional signature and missing final line terminator.
function toBuffer(text:string) {
  return text.replace(/^\uFEFF/,'').replaceAll('\r\n','\n')
}
function toSource(buffer:string, original:string) {
  let text=buffer.replace(/^\uFEFF/,'')
  if(original.endsWith('\n')){
    if(!text.endsWith('\n')) text+='\n'
  } else {
    let end=text.length
    while(end>0 && text[end-1]==='\n')end--
    text=text.slice(0,end)
  }
  if(original.includes('\r\n'))text=text.replaceAll('\n','\r\n')
  return (original.startsWith(bom)?bom:'')+text
}
function invalid(text:string, t:typeof copy.en) {
  if(!text.trim() || /[\u0000\ud800-\udfff]/u.test(text))return t.invalid
  if(utf8.encode(text).byteLength>maxBytes)return t.size
  return ''
}
function firstChangedLine(original:string, next:string) {
  if (original===next) return 0
  let line=1
  for(let i=0;i<original.length && original[i]===next[i];i++) {
    if(original[i]==='\n')line++
  }
  return line
}

export function CopyEditor({editable,locale,pending,saving,error,onCancel,onSave,onDirtyChange}:Props) {
  const t=copy[locale]
  const {source,replacement,target}=editable
  const original=useMemo(()=>toBuffer(source),[source])
  const [buffer,setBuffer]=useState(()=>toBuffer(replacement??source))
  const [originalView,setOriginalView]=useState(false)
  const [previous,setPrevious]=useState<{text:string;file?:string}>()
  const [fileError,setFileError]=useState('')
  const [reading,setReading]=useState(false)
  const picker=useRef<HTMLInputElement>(null)
  const area=useRef<HTMLTextAreaElement>(null)
  const numbers=useRef<HTMLPreElement>(null)
  const candidate=useMemo(()=>toSource(buffer,source),[buffer,source])
  const dirty=candidate!==(replacement??source)
  const changedLine=useMemo(()=>firstChangedLine(source,candidate),[source,candidate])
  const problem=invalid(candidate,t) || fileError
  const busy=saving||reading
  const ready=!pending && !reading && !problem && dirty && !!changedLine && !originalView
  const current=originalView?original:buffer
  const lines=current.split('\n').length
  const gutter=useMemo(()=>lines>4096?'':Array.from({length:lines},(_,i)=>i+1).join('\n'),[lines])
  const bytes=utf8.encode(originalView?source:candidate).byteLength

  useLayoutEffect(()=>{onDirtyChange?.(dirty)},[dirty,onDirtyChange])
  const reposition=useRef(true)
  useLayoutEffect(()=>{
    if(reposition.current && area.current){
      area.current.setSelectionRange(0,0)
      area.current.scrollTo(0,0)
      reposition.current=false
    }
  },[current,originalView,previous])
  useEffect(()=>{
    if(numbers.current && area.current)numbers.current.scrollTop=area.current.scrollTop
  },[current])

  function replace(next:string,file?:string) {
    reposition.current=true
    setPrevious({text:buffer,file})
    setOriginalView(false)
    setBuffer(next)
    setFileError('')
  }

  async function load(file?:File) {
    if(!file || busy)return
    setFileError('')
    setReading(true)
    try {
      if(file.size>maxBytes){setFileError(t.size);return}
      const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer())
      const other=raw.replaceAll('\r\n','')
      if(other.includes('\r') || (other.includes('\n') && raw.includes('\r\n'))){
        setFileError(t.mixed)
        return
      }
      const next=toBuffer(raw)
      const text=toSource(next,source)
      const reason=invalid(text,t)
      if(reason || text===candidate){setFileError(reason||t.identical);return}
      replace(next,file.name)
    } catch {setFileError(t.unreadable)}
    finally {setReading(false)}
  }

  function jumpToChange() {
    const node=area.current
    if(!node)return
    let start=0
    for(let line=1;line<changedLine;line++){
      const end=current.indexOf('\n',start)
      if(end<0)break
      start=end+1
    }
    node.focus()
    node.setSelectionRange(start,start)
    node.scrollTop=Math.max(0,changedLine-3)*parseFloat(getComputedStyle(node).lineHeight)
    node.scrollLeft=0
  }

  return <>
    <div className="copyEditor">
      <div className="editorTools">
        <div className="editorName"><FileCode2 size={18} aria-hidden/><bdi dir="ltr">{target}</bdi></div>
        <div className="editorButtons">
          <input ref={picker} hidden type="file" accept=".ts,.js,.mts,.mjs" disabled={busy}
            aria-label={t.load} onChange={e=>{void load(e.currentTarget.files?.[0]);e.currentTarget.value=''}}/>
          <button type="button" className="outline" disabled={busy} onClick={()=>picker.current?.click()}>
            <Upload size={15} aria-hidden/>{t.load}
          </button>
          <button type="button" disabled={busy || buffer===original} onClick={()=>replace(original)}>
            <RotateCcw size={15} aria-hidden/>{t.reset}
          </button>
        </div>
      </div>
      <div className="editorSheet">
        <div className="editorSwitch" role="group" aria-label={t.views}>
          <button type="button" aria-pressed={originalView} onClick={()=>{reposition.current=!originalView;setOriginalView(true)}}>
            <LockKeyhole size={13} aria-hidden/>{t.original}
          </button>
          <button type="button" aria-pressed={!originalView} onClick={()=>{reposition.current=originalView;setOriginalView(false)}}>{t.edited}</button>
          <span dir="ltr">UTF-8{source.startsWith(bom)?' BOM':''} · {source.includes('\r\n')?'CRLF':'LF'}</span>
        </div>
        <div className={'editorBody'+(originalView?' readOnly':'')} dir="ltr">
          {gutter && <pre className="editorNumbers" aria-hidden ref={numbers}>{gutter}</pre>}
          <textarea ref={area} aria-label={t.label} value={current} readOnly={originalView||busy}
            dir="ltr" wrap="off" spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
            onChange={e=>{setBuffer(e.currentTarget.value);setPrevious(undefined);setFileError('')}}
            onScroll={e=>{if(numbers.current)numbers.current.scrollTop=e.currentTarget.scrollTop}}/>
        </div>
        <div className="editorInfo">
          {originalView?<span>{t.locked}</span>:replacement && !dirty?<span>{t.prior}</span>:changedLine?
            <button type="button" className="textLink" onClick={jumpToChange}>{t.change} {changedLine}</button>
            :<span>{t.same}</span>}
          <span>{lines} {lines===1?t.line:t.lines} · <bdi dir="ltr">{bytes.toLocaleString(locale)} B</bdi></span>
        </div>
      </div>
      {previous && <div className="editorNotice" role="status">
        <span>{previous.file?<>{t.loaded} <bdi dir="ltr">{previous.file}</bdi></>:t.restored}</span>
        <button type="button" disabled={busy} onClick={()=>{
          reposition.current=true;setOriginalView(false);setBuffer(previous.text);setPrevious(undefined);setFileError('')
        }}><Undo2 size={15} aria-hidden/>{t.undo}</button>
      </div>}
      {(problem||error) && <div className="editorNotice error" role="alert">
        <bdi>{problem||error}</bdi>
        {fileError && <button type="button" onClick={()=>setFileError('')} aria-label={t.dismiss}><X size={16} aria-hidden/></button>}
      </div>}
      <p className="editorHint"><ShieldCheck size={17} aria-hidden/>{t.hint}</p>
    </div>
    <footer className="row editorActions">
      <button type="button" className="outline" disabled={saving} onClick={onCancel}>{t.cancel}</button>
      <button type="button" className="primary" disabled={!ready} onClick={()=>{if(ready)onSave(candidate)}}>
        {saving?t.busy:t.save}
      </button>
    </footer>
  </>
}
