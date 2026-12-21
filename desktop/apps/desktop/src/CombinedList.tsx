import {invoke} from '@tauri-apps/api/core'
import {Columns2, ListChecks} from 'lucide-react'
import {useLayoutEffect, useRef, useState} from 'react'
import {validQuestion} from './attachmentScope'
import {keys} from './compare'
import type {ExampleQuestion, ListProbe, Locale, Task} from './engine'
import './combinedList.css'

const labels={
  en:{
    open:'Compare combined results', back:'Answer separately', reset:'Clear and answer separately', busy:'Checking possible results…',
    error:'Combined results are unavailable. You can still answer separately.',
    title:'Which list should this return?',
    help:'Choose one result to add a single test. Each option fits the saved examples.',
    selected:'Review the new test below. Clear your choice to answer separately.',
    axes:{empty:['Keep empty','Skip empty'],trim:['Keep spaces','Trim spaces'],
      case:['Keep B and b','Keep B only'],nfc:['Keep both forms of é','Keep one form of é']},
  },
  he:{
    open:'השוואת תוצאות משולבות',back:'מענה בנפרד',reset:'ניקוי הבחירה ומענה בנפרד',busy:'בדיקת התוצאות האפשריות…',
    error:'התוצאות המשולבות אינן זמינות. אפשר לענות על כל שאלה בנפרד.',
    title:'איזו רשימה אמורה להתקבל?',
    help:'בחירת תוצאה תוסיף בדיקה אחת. כל האפשרויות מתאימות לדוגמאות השמורות.',
    selected:'אפשר לעיין בבדיקה החדשה למטה. כדי לענות בנפרד, יש לנקות את הבחירה.',
    axes:{empty:['להשאיר ערך ריק','לדלג על ערך ריק'],trim:['להשאיר רווחים','להסיר רווחים'],
      case:['לשמור גם B וגם b','לשמור רק B'],nfc:['לשמור את שני הייצוגים של é','לשמור ייצוג אחד של é']},
  },
}

export const mixedInput='[""," A ","B","b","é","e\\u0301"]'
const flags={empty:2,trim:1,case:8,nfc:4}
const axes=Object.keys(flags) as ListProbe[]
export const bit=(code:number,p:ListProbe)=>Number(!!(code&flags[p]))

// Only fixed literals may enter a new test. Neither user input nor an IPC
// field supplies JS. Render the combining mark as an escape in both panes.
export function mixedResult(code:number){
  const labels=[
    ...(bit(code,'empty')?[]:['']),
    bit(code,'trim')?'A':' A ',
    ...(bit(code,'case')?['B']:['B','b']),
    ...(bit(code,'nfc')?['é']:['é','e\u0301']),
  ]
  return JSON.stringify(labels).replace('\u0301','\\u0301')
}

type Question=Extract<ExampleQuestion,{kind:'text_set'}>
type Response={ok:true;workspace:string;list_choices:{
  id:string;digest:string;state:'failed';attempt:number;probes:ListProbe[];codes:number[]
}}

export function validCodes(codes:unknown):codes is number[]{
  return Array.isArray(codes)&&codes.length>=2&&codes.length<=16&&
    codes.every((v,i)=>Number.isInteger(v)&&v>=0&&v<=15&&!Object.is(v,-0)&&(!i||v>codes[i-1]))
}

export function listDifferences(locale:Locale,previous:number,code:number){
  return axes.filter(p=>bit(previous,p)!==bit(code,p)).map(p=>labels[locale].axes[p][bit(code,p)])
}

function varying(codes:number[]){
  return axes.filter(p=>codes.some(c=>bit(c,p)!==bit(codes[0],p)))
}

async function read(task:Task,workspace:string){
  const {id,state,attempt,base:digest,question:q}=task
  if(!(workspace==='local'||/^[a-f0-9]{24}$/.test(workspace))||q?.kind!=='text_set'||
    !validQuestion(task)||task.dependencies?.length)throw Error()
  const message={op:'list_choices',id,state,attempt,digest}
  const data=await invoke<Response>('request',{message,workspace,view:{focus:id}})
  if(!keys(data,['ok','workspace','list_choices'])||data.ok!==true||data.workspace!==workspace)throw Error()
  const s=data.list_choices
  const expected=[q.probe,...(q.extra??[])]
  if(!keys(s,['id','state','attempt','digest','probes','codes'])||
    s.id!==id||s.state!==state||s.attempt!==attempt||s.digest!==digest||
    !Array.isArray(s.probes)||s.probes.length!==expected.length||s.probes.some((p,i)=>p!==expected[i])||
    !validCodes(s.codes)||s.codes.length!==q.rules)throw Error()
  const fields=varying(s.codes)
  if(!expected.every(p=>fields.includes(p))||q.extra&&fields.length!==expected.length)throw Error()
  return s.codes
}

type Status='idle'|'error'|'busy'|number[]
export function useCombinedList(workspace:string,task:Task,unavailable:boolean,individual:boolean){
  const [status,setStatus]=useState<Status>('idle')
  const version=useRef(0)
  const q=task.question
  const enabled=q?.kind==='text_set'&&q.rules>2&&!task.dependencies?.length&&!unavailable&&!individual
  const binding=JSON.stringify([workspace,task.id,task.base,task.attempt,task.state,q])
  useLayoutEffect(()=>{
    setStatus('idle')
    return ()=>{version.current++}
  },[binding,enabled])
  useLayoutEffect(()=>{
    if(status!=='busy')return
    const timer=window.setTimeout(()=>{version.current++;setStatus('error')},8000)
    return ()=>window.clearTimeout(timer)
  },[status])
  if(!enabled)return
  const toggle=async()=>{
    const token=++version.current
    if(Array.isArray(status)||status==='busy'){setStatus('idle');return}
    setStatus('busy')
    try{
      const codes=await read(task,workspace)
      if(token===version.current)setStatus(codes)
    }catch{
      if(token===version.current)setStatus('error')
    }
  }
  return {toggle,status,codes:Array.isArray(status)?status:undefined}
}

export type Combined=ReturnType<typeof useCombinedList>
export function CombinedToggle({mode,locale,reset}:{mode:NonNullable<Combined>;locale:Locale;reset?:()=>void}){
  const t=labels[locale], open=!!mode.codes
  const Icon=open?ListChecks:Columns2
  return <div className="combinedToggle">
    <button className="textLink" type="button" aria-expanded={open} onClick={()=>{reset?.();void mode.toggle()}}>
      <Icon size={15} aria-hidden/>{reset?t.reset:open||mode.status==='busy'?t.back:t.open}
    </button>
    {mode.status==='busy'&&<span role="status">{t.busy}</span>}
    {mode.status==='error'&&<p role="alert">{t.error}</p>}
  </div>
}

export const combinedHelp=(locale:Locale,selected:boolean)=>selected?labels[locale].selected:labels[locale].help

// Wrap only between entries so whitespace inside a label stays visible.
export function Literal({value}:{value:string}){
  // Calls may contain long user-defined identifiers, so keep them breakable.
  return value.split(/(?<=[(,])/).map((s,i)=><span className={s.length<=14?'combinedPart':undefined} key={i}>{s}</span>)
}

export function CombinedList({q,codes,selected,locale,choose,disabled}:{
  q:Question;codes:number[];selected?:number;locale:Locale;choose:(code:number)=>void;disabled:boolean
}){
  const l=labels[locale]
  const fields=varying(codes)
  return <fieldset className="textAnswers combinedChoices" disabled={disabled}>
    <legend>{l.title}</legend>
    <code id="combinedInput" dir="ltr">{q.callee}(<wbr/><Literal value={mixedInput}/>)</code>
    <div>{codes.map(code=><label key={code}>
      <input type="radio" name="combined-result" value={code} checked={selected===code}
        aria-describedby="combinedInput answerHint" onChange={()=>choose(code)}/>
      <span><code dir="ltr"><Literal value={mixedResult(code)}/></code>
        <small>{fields.map(p=>l.axes[p][bit(code,p)]).join(' · ')}</small>
      </span>
    </label>)}</div>
  </fieldset>
}
