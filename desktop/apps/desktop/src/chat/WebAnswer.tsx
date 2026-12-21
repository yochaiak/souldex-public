import {memo,useMemo,useState} from 'react'
import {ArrowUpRight,ChevronDown,Globe2} from 'lucide-react'
import {CopyButton,Markdown} from './Markdown'
import {sourceNumbers} from './documentContext'
import type {Locale,Message} from './kinds'
import {webPages,type WebPage,type WebReading} from './webEvidence'
import {openWebSource} from './webTools'
import './webAnswer.css'

// A reader can always inspect the saved text offline. Only this button
// asks the native shell to open a page in the user's default browser.
function BrowserLink({page,locale,compact=false}:{page:WebPage,locale:Locale,compact?:boolean}){
  const [busy,setBusy]=useState(false)
  const [failed,setFailed]=useState(false)
  const he=locale==='he'
  const label=he?'פתיחה בדפדפן':'Open in browser'
  async function open(){
    if(busy)return
    setBusy(true)
    setFailed(false)
    try{await openWebSource(page.url)}
    catch{setFailed(true)}
    finally{setBusy(false)}
  }
  return <>
    <button type="button" className="sdWebOpen" aria-label={label+' · '+page.host}
      title={label+' · '+page.url} disabled={busy} onClick={()=>void open()}>
      {!compact&&label}<ArrowUpRight size={16} aria-hidden/>
    </button>
    {failed&&<div className="sdWebError" role="alert">
      {he?'לא ניתן לפתוח את הדף.':'Couldn’t open this page.'}
      <CopyButton text={page.url} locale={locale} label={he?'העתקת הקישור':'Copy link'} showLabel/>
    </div>}
  </>
}

export function WebHeading({page,locale}:{page:WebPage,locale:Locale}){
  const he=locale==='he'
  const date=new Date(page.retrievedAt)
  return <header className="sdWebHeading">
    <h2 dir="auto">{page.title}</h2>
    <div className="sdWebAddress">
      <bdi dir="ltr">{page.url}</bdi>
      <CopyButton text={page.url} locale={locale} label={he?'העתקת הקישור':'Copy link'}/>
    </div>
    <div className="sdWebVisit">
      <time dateTime={date.toISOString()}>{he?'נקרא ב־':'Retrieved '}
        <bdi>{date.toLocaleString(he?'he-IL':'en-US',{dateStyle:'medium',timeStyle:'short'})}</bdi>
      </time>
      <BrowserLink page={page} locale={locale}/>
    </div>
  </header>
}

type Props={message:Message,locale:Locale,open:(reading:WebReading)=>void,onExpand:()=>void}
export const WebAnswer=memo(function WebAnswer({message,locale,open,onExpand}:Props){
  const he=locale==='he'
  const [expanded,expand]=useState(false)
  const pages=useMemo(()=>webPages(message),[message])
  const cited=new Set(sourceNumbers(message.content,message.web?.length??0))
  const primary=pages.filter(p=>cited.has(p.number))
  const shown=expanded||!primary.length?pages:primary
  const more=pages.length-primary.length
  const label=(p:WebPage)=>(he?'הצגת מקור ':'View source ')+p.number+' · '+p.host+' · '+p.title
  function view(p:WebPage){open({pages,index:pages.indexOf(p)})}
  return <>
    {message.content&&<Markdown text={message.content} locale={locale} cite={n=>{
      const p=pages.find(page=>page.number===n)
      return p?<button type="button" className="sdCite" aria-label={label(p)}
        title={p.host+' · '+p.title} onClick={()=>view(p)}><bdi>{n}</bdi></button>:null
    }}/>}
    {!!pages.length&&<div className="sdWebSources">
      <div className="sdWebLegend">
        <Globe2 size={15} aria-hidden/>
        {primary.length&&!expanded?(he?'מקורות ברשת':'Web sources'):(he?'דפים שנקראו':'Pages reviewed')}
        {!!primary.length&&more>0&&<button type="button" aria-expanded={expanded}
          onClick={()=>{onExpand();expand(!expanded)}}>
          {expanded?(he?'רק מקורות שצוטטו':'Cited only'):
            (he?'כל הדפים שנקראו':'All pages reviewed')+' ('+pages.length+')'}
          <ChevronDown size={14} aria-hidden/>
        </button>}
      </div>
      <div className="sdWebList">
        {shown.map(p=><div key={p.number} className="sdWebItem">
          <button type="button" className="sdWebSource" aria-label={label(p)}
            title={p.title+' · '+p.host} onClick={()=>view(p)}>
            <bdi className="sdWebNumber">{p.number}</bdi>
            <span><bdi dir="ltr">{p.host}</bdi><bdi dir="auto">{p.title}</bdi></span>
          </button>
          <BrowserLink page={p} locale={locale} compact/>
        </div>)}
      </div>
    </div>}
  </>
})
