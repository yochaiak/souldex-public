import {useId} from 'react'
import {RotateCcw} from 'lucide-react'
import type {ExpectationSites, Locale, Task} from './engine'
import {limits} from './attachmentScope'
import './expectation.css'

export type Side='primary'|'other'
export type Correction={side:Side; value:string}
export type Literal={start:number; line:number; column:number; value:string}
type Targets=Record<Side,Literal> & {size:number}

export function sameSites(a?:ExpectationSites,b?:ExpectationSites){
  if(a===undefined||b===undefined)return a===b
  return !!a&&!!b&&Object.keys(a).length===3&&Object.keys(b).length===3&&
    a.primary===b.primary&&a.other===b.other&&a.test_sha256===b.test_sha256
}

// The engine derives these sites twice from a complete strict parse, at
// focus and on the explicit snapshot request. Never search for the number
// in the text, since it may also occur in arguments, comments or messages.
export async function bindExpectations(task:Task, text:string, saved?:ExpectationSites):Promise<Targets|undefined>{
  const sites=task.expectation_sites, pair=task.inconsistency
  if(!sameSites(sites,saved))throw Error()
  if(!sites||!pair)return
  const bytes=new TextEncoder().encode(text)
  // WebCrypto is optional in embedded browsers. Both native reads always
  // verify the input digest and the guest receipt in their own transaction.
  if(globalThis.crypto?.subtle){
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
    if(Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')!==sites.test_sha256)throw Error()
  }
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const locate=(offset:number, expected:number, assertion:number, next:number):Literal=>{
    const prefix=decoder.decode(bytes.subarray(0,offset))
    const start=prefix.length, value=String(expected)
    const line=prefix.split('\n').length
    if(line<assertion||line>=next||!text.startsWith(value,start)||
      /[\d.-]$/.test(prefix)||!/[\s,)/]/.test(text.charAt(start+value.length)))throw Error()
    return {start,line,column:start-prefix.lastIndexOf('\n')-1,value}
  }
  const first=pair.primary_line, other=pair.other_line
  return {
    primary:locate(sites.primary,pair.primary_expected,first,first<other?other:Infinity),
    other:locate(sites.other,pair.other_expected,other,other<first?first:Infinity),
    size:bytes.length,
  }
}

const labels={
  en:{
    title:'New expected value', line:'Line', clear:'Clear',
    hint:'Select the assertion to change above. Only the draft will change.',
    same:'This is the saved value.', conflict:'The two expectations would still disagree.',
    format:'Enter a whole number without spaces or leading zeros.',
    limit:'This change would exceed the 16 KiB test limit.',
    ready:'Revised line', locked:'Clear the value to select a different assertion or upload a test.',
  },
  he:{
    title:'ערך צפוי חדש', line:'שורה', clear:'ניקוי',
    hint:'אפשר לבחור למעלה איזו השוואה לעדכן. השינוי יחול רק על הטיוטה.',
    same:'זה הערך שכבר שמור.', conflict:'שתי התוצאות הצפויות עדיין שונות.',
    format:'יש להזין מספר שלם ללא רווחים או אפסים מובילים.',
    limit:'השינוי יחרוג ממגבלת 16 KiB לקובץ הבדיקה.',
    ready:'השורה המעודכנת', locked:'כדי לבחור השוואה אחרת או לטעון בדיקה, יש לנקות את הערך.',
  },
}

type Preview={text?:string; problem?:'same'|'conflict'|'format'|'limit'}

// One editable literal. The user chooses which assertion to revise.
// No default, automatic replacement, or normalization of their input.
export function reviseExpectation(test:string, sites:Targets, edit:Correction):Preview{
  const {side,value}=edit
  if(!value)return {}
  const original=sites[side]
  if(value===original.value)return {problem:'same'}
  if(!Number.isSafeInteger(Number(value))||String(Number(value))!==value)return {problem:'format'}
  if(value!==sites[side==='primary'?'other':'primary'].value)return {problem:'conflict'}
  // Both tokens contain only ASCII digits and an optional leading minus.
  if(sites.size-original.value.length+value.length>limits.test)return {problem:'limit'}
  const start=original.start
  return {text:test.slice(0,start)+value+test.slice(start+original.value.length)}
}

type Props={
  locale:Locale; sites:Targets; edit:Correction; preview:Preview
  reading:boolean; onChange:(value:string)=>void
}
export function ExpectationEditor({locale,sites,edit,preview,reading,onChange}:Props){
  const input=useId(), status=useId()
  const t=labels[locale],site=sites[edit.side]
  const {problem,text}=preview
  const line=text?.split(/\r?\n/)[site.line-1]
  return <div className="expectationEditor">
    <label htmlFor={input}>{t.title}
      <span>{t.line} {site.line} · <bdi dir="ltr">{site.value}{text&&' → '+edit.value}</bdi></span>
    </label>
    <div>
      <input id={input} dir="ltr" type="text" autoComplete="off" spellCheck={false}
        disabled={reading} value={edit.value} aria-describedby={status} aria-invalid={!!problem}
        onChange={e=>onChange(e.currentTarget.value)}/>
      <button type="button" className="textLink" disabled={reading||!edit.value}
        onClick={()=>{onChange('');document.getElementById(input)?.focus()}}>
        <RotateCcw size={14} aria-hidden/>{t.clear}
      </button>
    </div>
    <div id={status} aria-live="polite">
      {problem&&<p className="expectationProblem">{t[problem]}</p>}
      {line!==undefined&&<pre dir="ltr" tabIndex={0} aria-label={t.ready}>{line}</pre>}
      <p>{edit.value?t.locked:t.hint}</p>
    </div>
  </div>
}
