import {invoke} from '@tauri-apps/api/core'
import {ListFilter, RotateCcw} from 'lucide-react'
import {useLayoutEffect,useMemo,useRef,useState} from 'react'
import {bytes,limits,validExportName} from './attachmentScope'
import {Literal,mixedInput,mixedResult,validCodes,listDifferences} from './CombinedList'
import {keys} from './compare'
import {reference,sameReference,validReference,type Locale,type RevisionRef,type Task} from './engine'
import './listRevision.css'

const labels={
  en:{
    change:'Change list result',saved:'Saved result',line:'Line',keep:'Keep saved result',
    choose:'Which result should replace it?',updated:'New expectation',
    detail:'Each option shows what would change. All other checks stay as saved.',
    busy:'Checking the saved test and its verification…',
    failed:'Could not confirm the saved result. You can still use the original files or load a revised test.',
    expired:'The saved rule could not be confirmed again. Your choice is still here. Retry or keep the saved result.',
    wait:'Checking again…',
  },
  he:{
    change:'שינוי התוצאה ברשימה',saved:'התוצאה השמורה',line:'שורה',keep:'חזרה לתוצאה השמורה',
    choose:'איזו תוצאה תחליף אותה?',updated:'התוצאה הצפויה החדשה',
    detail:'בכל אפשרות מופיעים השינויים לעומת התוצאה השמורה. שאר הבדיקות יישארו כפי שהן.',
    busy:'בדיקת התוצאה השמורה ונתוני האימות…',
    failed:'לא ניתן לאמת את התוצאה. אפשר להשתמש בקבצים השמורים או לטעון בדיקה מעודכנת.',
    expired:'האימות החוזר נכשל. הבחירה שלך נשמרה בחלון הזה. אפשר לנסות שוב או לחזור לתוצאה המקורית.',
    wait:'מתבצעת בדיקה חוזרת…',
  },
}

type Site={line:number;prefix:string;call:string;previous:number;eol:string;before:string}
type Reply={ok:true;workspace:string;revise_list:RevisionRef&{line:number;previous:number;codes:number[]}}

// This prefilter is for the affordance only. The engine replays the proof.
// The bridge returns indices only. The replacement is limited to one exact
// output array at the end of the already-opened, local primary test.
function savedSite(task:Task,test:string):Site|undefined{
  if(!task.revision||task.manual||task.reuse||task.summary||task.question||task.conflict||
    task.inconsistency||task.dependencies?.length||task.model_calls?.length||task.usage_pending||
    task.usage.input!==0||task.usage.output!==0||task.attempt<1||
    !['review','complete'].includes(task.state)||!validReference(reference(task)))return
  const eol=test.endsWith('\r\n')?'\r\n':'\n'
  if(!test.endsWith(eol))return
  const body=test.slice(0,-eol.length)
  const start=body.lastIndexOf('\n')+1
  const last=body.slice(start)
  const head=/^([$A-Za-z_][$A-Za-z_0-9]{0,127})(?:\.(?:strict\.)?(?:deepEqual|deepStrictEqual))?\(([$A-Za-z_][$A-Za-z_0-9]{0,127})\(/.exec(last)
  if(!head||head[1]===head[2]||!validExportName(head[1])||!validExportName(head[2]))return
  const prefix=head[0]+mixedInput+'), '
  if(!last.startsWith(prefix))return
  const before=body.slice(0,start)
  for(let previous=0;previous<16;previous++){
    if(last===prefix+mixedResult(previous)+')'){
      return {line:before.split('\n').length,previous,before,prefix,eol,call:head[2]+'('+mixedInput+')'}
    }
  }
}

function replacement(site:Site,code:number){
  const line=site.prefix+mixedResult(code)+')'
  return {line,text:site.before+line+site.eol}
}

async function load(workspace:string,task:Task,site:Site){
  const ref=reference(task)
  const message={op:'revise_list',...ref}
  const data=await invoke<Reply>('request',{message,workspace,view:{focus:task.id}})
  if(!keys(data,['ok','workspace','revise_list'])||data.ok!==true||data.workspace!==workspace)throw Error()
  const r=data.revise_list
  if(!keys(r,['id','digest','attempt','state','line','previous','codes'])||
     !sameReference(ref,r)||r.line!==site.line||r.previous!==site.previous||
     !validCodes(r.codes)||!r.codes.includes(r.previous)||
     r.codes.some(c=>bytes(replacement(site,c))>limits.test))throw Error()
  return r.codes
}

type State={codes?:number[];selected?:number;busy?:boolean;failed?:boolean}

export function useListRevision(workspace:string,task:Task,test:string|undefined,hidden:boolean){
  const site=useMemo(()=>test?savedSite(task,test):undefined,[task,test])
  const [state,set]=useState<State>({})
  const token=useRef(0)
  useLayoutEffect(()=>{
    set({})
    return ()=>{token.current++}
  },[site,workspace])
  useLayoutEffect(()=>{
    if(hidden){
      token.current++
      set(old=>old.busy?{...old,busy:false}:old)
    }
  },[hidden])
  useLayoutEffect(()=>{
    if(!state.busy)return
    const timer=window.setTimeout(()=>{
      token.current++
      set(old=>({...old,busy:false,failed:true}))
    },8000)
    return ()=>clearTimeout(timer)
  },[state.busy])
  if(!site)return
  const {codes,selected}=state
  const preview=selected!==undefined&&codes?.includes(selected)&&selected!==site.previous
    ?replacement(site,selected):undefined
  const read=async(commit?:()=>void)=>{
    if(state.busy||hidden||commit&&!preview)return
    const n=++token.current
    set({...state,busy:true,failed:false})
    try{
      const fresh=await load(workspace,task,site)
      if(token.current!==n)return
      if(commit){
        if(fresh.join(',')!==codes?.join(','))throw Error()
        set({...state,busy:false,failed:false})
        commit()
      }else set({codes:fresh})
    }catch{
      if(token.current===n)set({...state,busy:false,failed:true})
    }
  }
  const reset=()=>{token.current++;set({})}
  const choose=(code:number)=>{
    if(!state.busy&&codes?.includes(code)&&code!==site.previous)set({codes,selected:code})
  }
  return {site,state,preview,active:!!codes||!!state.busy,read,reset,choose}
}

export function ListRevision({editor,locale}:{editor:NonNullable<ReturnType<typeof useListRevision>>;locale:Locale}){
  const {site,state,preview,read,reset,choose}=editor
  const {codes,busy,selected,failed}=state
  const t=labels[locale]
  const alert=useRef<HTMLParagraphElement>(null)
  const heading=useRef<HTMLLegendElement>(null)
  useLayoutEffect(()=>{
    if(failed)alert.current?.scrollIntoView({block:'center'})
    else if(codes)heading.current?.focus({preventScroll:true})
  },[codes,failed])
  if(!codes)return <div className="listRevision">
    <button type="button" className="textLink" onClick={()=>void read()} disabled={busy}>
      <ListFilter size={15} aria-hidden/>{t.change}
    </button>
    {busy&&<p role="status">{t.busy}</p>}
    {failed&&<p role="alert" ref={alert}>{t.failed}</p>}
  </div>
  const options=codes.filter(c=>c!==site.previous).map(code=>({
    code,changes:listDifferences(locale,site.previous,code),
  })).sort((a,b)=>a.changes.length-b.changes.length||a.code-b.code)
  return <section className="listRevision exampleAnswer" aria-label={t.change}>
    <div className="revisionSource">
      <strong>{t.saved} · {t.line} {site.line}</strong>
      <button type="button" className="textLink" onClick={reset}>
        <RotateCcw size={14} aria-hidden/>{t.keep}
      </button>
    </div>
    <code dir="ltr" id="revisionSaved"><Literal value={site.call}/> → <Literal value={mixedResult(site.previous)}/></code>
    <fieldset className="textAnswers combinedChoices" disabled={busy}>
      <legend ref={heading} tabIndex={-1}>{t.choose}</legend>
      <p id="revisionNote">{t.detail}</p>
      <div>{options.map(({code,changes})=><label key={code}>
        <input type="radio" name="revision-result" value={code} checked={selected===code}
          aria-describedby="revisionSaved revisionNote" onChange={()=>choose(code)}/>
        <span><code dir="ltr"><Literal value={mixedResult(code)}/></code>
          <small>{changes.join(' · ')}</small></span>
      </label>)}</div>
    </fieldset>
    {preview&&<div className="examplePreview" role="status">
      <small>{t.updated} · {t.line} {site.line}</small>
      <code dir="ltr"><Literal value={preview.line}/></code>
    </div>}
    {busy&&<p role="status">{t.wait}</p>}
    {failed&&<p role="alert" ref={alert}>{t.expired}</p>}
  </section>
}
