import {useId, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react'
import {Check, ChevronDown, ShieldAlert, ShieldCheck, ShieldQuestion} from 'lucide-react'
import type {Locale} from './kinds'
import {permissionsSnapshot, syncPermissions, watchPermissions, type AccessMode} from './permissions'
import './Permissions.css'

const labels={
  en:{
    title:'Permissions', heading:'How should SOULDEX approve actions?',
    ask:'Ask for approval', auto:'Approve for me', full:'Full access',
    askHelp:'Ask before running commands, installing packages or starting apps.',
    autoHelp:'Allow routine project checks and package downloads. Ask about other actions.',
    fullHelp:'Allow additional commands without asking. Access stays inside the project.',
    session:'Applies to all chats until you quit SOULDEX.',
    isolated:'This session stays isolated. Original files remain protected.',
    unavailable:'Couldn’t load permissions.', failed:'Couldn’t change permissions.', retry:'Try again',
    run:'Allow this command?', launch:'Start this app?', install:'Install these packages?',
    runHelp:'SOULDEX needs to run this command to check the project in a private copy.',
    launchHelp:'SOULDEX will start the app locally to test how it works.',
    installHelp:'SOULDEX will install prebuilt packages from PyPI in a private copy of the project.',
    modelHelp:'The project can send requests to the local model',
    packages:'Packages', approve:'Allow once', deny:'Deny',
  },
  he:{
    title:'הרשאות', heading:'איך לאשר פעולות של SOULDEX?',
    ask:'לשאול אותי', auto:'לאשר בשבילי', full:'גישה מלאה',
    askHelp:'לבקש אישור לפני הרצת פקודות, התקנת חבילות או הפעלת יישומים.',
    autoHelp:'לאשר בדיקות שגרתיות והורדת חבילות ולשאול על פעולות אחרות.',
    fullHelp:'להריץ פקודות נוספות ללא אישור. הגישה מוגבלת לפרויקט.',
    session:'הבחירה חלה על כל השיחות עד לסגירת SOULDEX.',
    isolated:'העבודה מתבצעת בסביבה מבודדת. קובצי המקור נשארים מוגנים.',
    unavailable:'לא ניתן לטעון את ההרשאות.', failed:'לא ניתן לשנות את ההרשאות.', retry:'ניסיון נוסף',
    run:'לאשר את הפקודה?', launch:'להפעיל את היישום?', install:'להתקין את החבילות?',
    runHelp:'כדי לבדוק את הפרויקט, SOULDEX צריך להריץ את הפקודה בעותק פרטי.',
    launchHelp:'SOULDEX יפעיל את היישום במחשב הזה כדי לבדוק איך הוא עובד.',
    installHelp:'SOULDEX יתקין חבילות מוכנות מ־PyPI בעותק פרטי של הפרויקט.',
    modelHelp:'הפרויקט יוכל לשלוח בקשות למודל המקומי',
    packages:'חבילות', approve:'אישור חד־פעמי', deny:'סירוב',
  },
} as const
const modes=['ask','auto','full'] as const
const icons={ask:ShieldQuestion,auto:ShieldCheck,full:ShieldAlert}
export const usePermissions=()=>useSyncExternalStore(watchPermissions,permissionsSnapshot)

export function PermissionMenu({locale}:{locale:Locale}){
  const t=labels[locale]
  const {mode,isolated,changing,failure,review}=usePermissions()
  const [open,show]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null)
  const menu=useRef<HTMLDivElement>(null)
  const id=useId()
  const Icon=icons[mode]
  const name=failure==='read'?t.title:t[mode]
  const description=failure==='read'?t.title:t.title+' · '+name
  const help={ask:t.askHelp,auto:t.autoHelp,full:t.fullHelp}

  function close(){
    show(false)
    trigger.current?.focus({preventScroll:true})
  }
  async function select(choice:AccessMode){
    if(changing||review)return
    if(await syncPermissions(choice))close()
  }
  useLayoutEffect(()=>{
    if(review)show(false)
  },[review])
  useLayoutEffect(()=>{
    const panel=menu.current,button=trigger.current
    if(!open||!panel||!button)return
    const stage=button.closest('.sdStage')
    const fit=()=>{
      const top=stage?.getBoundingClientRect().top??0
      const space=button.getBoundingClientRect().top-top-22
      panel.style.maxHeight=Math.max(100,Math.floor(space))+'px'
    }
    const dismiss=(e:Event)=>{
      if(e.target instanceof Node&&!panel.contains(e.target)&&!button.contains(e.target))show(false)
    }
    fit()
    const observer=new ResizeObserver(fit)
    if(stage)observer.observe(stage)
    const composer=button.closest('.sdComposer')
    if(composer)observer.observe(composer)
    document.addEventListener('pointerdown',dismiss,true)
    document.addEventListener('focusin',dismiss,true)
    document.addEventListener('scroll',fit,true)
    const selected=panel.querySelector<HTMLButtonElement>('[aria-checked=true],button[data-retry]')
    selected?.focus({preventScroll:true})
    selected?.scrollIntoView({block:'nearest'})
    return ()=>{
      observer.disconnect()
      document.removeEventListener('pointerdown',dismiss,true)
      document.removeEventListener('focusin',dismiss,true)
      document.removeEventListener('scroll',fit,true)
    }
  },[open])

  function reveal(){
    if(!open)void syncPermissions()
    show(!open)
  }
  return <>
    <button type="button" className="sdAccessTrigger" ref={trigger} disabled={!!review}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open?id:undefined}
      aria-label={description} title={description} data-mode={mode}
      onClick={reveal} onKeyDown={e=>{
        if(e.key==='Escape')close()
        if(!open&&(e.key==='ArrowDown'||e.key==='ArrowUp')){e.preventDefault();reveal()}
      }}>
      <Icon size={16} aria-hidden/><span>{name}</span><ChevronDown size={13} aria-hidden/>
    </button>
    {open&&<div className="sdAccessMenu" role="menu" aria-label={t.title} id={id} ref={menu}
      aria-busy={changing} onKeyDown={e=>{
        if(e.key==='Escape'){e.preventDefault();close();return}
        if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return
        const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
        const i=items.indexOf(document.activeElement as HTMLButtonElement)
        e.preventDefault()
        const next=e.key==='Home'?0:e.key==='End'?items.length-1:i+(e.key==='ArrowDown'?1:-1)
        items[(next+items.length)%items.length]?.focus()
      }}>
      <div className="sdAccessHeading">{t.heading}</div>
      {failure&&<div role="alert" className="sdAccessError">
        {failure==='read'?t.unavailable:t.failed}
        <button type="button" data-retry onClick={()=>void syncPermissions()}>{t.retry}</button>
      </div>}
      {failure!=='read'&&modes.map(choice=>{
        const Symbol=icons[choice]
        return <button type="button" key={choice} role="menuitemradio" tabIndex={-1} data-mode={choice}
          aria-checked={mode===choice} aria-disabled={changing} onClick={()=>void select(choice)}>
          <Symbol size={17} aria-hidden/>
          <span>{t[choice]}<small>{help[choice]}</small></span>
          {choice===mode&&<Check size={16} aria-hidden/>}
        </button>
      })}
      <div className="sdAccessScope">{t.session}{isolated&&' '+t.isolated}</div>
    </div>}
  </>
}

// Show argv boundaries, line breaks and direction changes explicitly.
// This display text is never interpreted or supplied to a shell.
function argument(value:string){
  if(/^[\w@./:+,=-]+$/.test(value))return value
  return JSON.stringify(value).replace(/[\p{Cf}\p{Zp}\p{Zl}]/gu,c=>
    '\\u{'+c.codePointAt(0)!.toString(16)+'}')
}

export function PermissionCard({locale}:{locale:Locale}){
  const {review}=usePermissions()
  const id=useId()
  if(!review)return null
  const t=labels[locale]
  if(review.reason==='lookup'){
    const he=locale==='he'
    const service=review.provider==='photo'?'Wikimedia Commons':he?'חיפוש ברשת':'Web search'
    return <section className="sdAccessCard" aria-labelledby={id}>
      <div role="status" aria-live="polite">
        <h3 id={id}><ShieldQuestion size={17} aria-hidden/>{service}</h3>
        <p>{he?'לשלוח את נושא החיפוש הזה לאינטרנט? החיפוש עשוי לכלול תרגום ומילות מפתח.':
          'Send this topic online? The lookup may use a translation and related keywords.'}</p>
      </div>
      <pre dir="auto" tabIndex={0}>{review.topic}</pre>
      <div className="sdAccessActions">
        <button type="button" onClick={()=>review.decide(false)}>{he?'להישאר ללא גלישה':'Stay offline'}</button>
        <button type="button" className="sdPrimary" onClick={e=>{if(e.detail<2)review.decide(true)}}>
          {he?'לחפש הפעם':'Search once'}</button>
      </div>
    </section>
  }
  const {reason,command,resolvedCommand,packages,model,decide}=review
  return <section className="sdAccessCard" aria-labelledby={id}>
    <div role="status" aria-live="polite">
      <h3 id={id}><ShieldQuestion size={17} aria-hidden/>{t[reason]}</h3>
      <p>{reason==='install'?t.installHelp:reason==='launch'?t.launchHelp:t.runHelp}</p>
      {model&&<p>{t.modelHelp} <bdi dir="ltr">{model}</bdi>.</p>}
    </div>
    <pre dir="ltr" tabIndex={0}><code>{command.map(argument).join(' ')}</code></pre>
    {!!resolvedCommand?.length&&<><p>{locale==='he'?'פקודת Node מתוך הקובץ המקומי package.json':'Node command from the local package.json'}</p>
      <pre dir="ltr" tabIndex={0}><code>{resolvedCommand.map(argument).join(' ')}</code></pre></>}
    {!!packages?.length&&<details>
      <summary>{t.packages} · {packages.length}</summary>
      <pre dir="ltr">{packages.map(argument).join('\n')}</pre>
    </details>}
    <div className="sdAccessActions">
      <button type="button" onClick={()=>decide(false)}>{t.deny}</button>
      <button type="button" className="sdPrimary" onClick={e=>{if(e.detail<2)decide(true)}}>{t.approve}</button>
    </div>
  </section>
}
