import {memo,useRef,useState} from 'react'
import {ArrowUpRight,Expand,X} from 'lucide-react'
import {usablePhoto,type Photo} from './commons'
import type {Locale} from './kinds'
import {CopyButton} from './Markdown'
import {openWebSource} from './webTools'
import './illustration.css'

// Restoring an answer, inspecting the image and copying attribution work
// offline. The WebView never navigates to a remote file or embeds one.
export const PhotoView=memo(function PhotoView({photo,locale}:{photo:Photo,locale:Locale}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [problem,setProblem]=useState(false)
  const [unreadable,setUnreadable]=useState(false)
  const he=locale==='he'
  const invalid=he?'לא ניתן להציג את התמונה השמורה.':'Couldn’t display the saved picture.'
  if(!usablePhoto(photo))return <p className="sdArtError" role="alert">{invalid}</p>
  const title=photo.title.replace(/\.jpe?g$/iu,'')
  const src='data:image/jpeg;base64,'+photo.data
  const credited=[photo.title,photo.credit,photo.source,photo.license,photo.licenseUrl].filter(Boolean).join('\n')
  const expand=he?'הצגה בגודל מלא':'View full size'
  async function open(url:string){
    setProblem(false)
    try{await openWebSource(url)}
    catch{setProblem(true)}
  }
  return <figure className="sdArt sdPhoto" style={{maxWidth:Math.min(680,Math.round(520*photo.width/photo.height),photo.width)}}>
    {unreadable?<p role="alert" className="sdArtError">{invalid}</p>:
      <button className="sdArtOpen" type="button" onClick={()=>dialog.current?.showModal()}
        aria-label={expand+' · '+title} title={expand}>
        <img alt={title} src={src} width={photo.width} height={photo.height}
          decoding="async" onError={()=>setUnreadable(true)}/>
        <span><Expand size={17} aria-hidden/></span>
      </button>}
    <figcaption>
      <span className="sdArtCaption">
        <strong><bdi>{title}</bdi></strong>
        {photo.credit&&<small><bdi>{photo.credit}</bdi></small>}
      </span>
      <div className="sdArtActions">
        <button type="button" title={photo.source} onClick={()=>void open(photo.source)}>
          {he?'ויקישיתוף':'Wikimedia Commons'}<ArrowUpRight size={14} aria-hidden/>
        </button>
        <button type="button" title={photo.licenseUrl} dir="ltr" onClick={()=>void open(photo.licenseUrl)}>
          {photo.license}<ArrowUpRight size={14} aria-hidden/>
        </button>
        <CopyButton text={credited} locale={locale} label={he?'העתקת פרטי המקור':'Copy attribution'}/>
      </div>
    </figcaption>
    {problem&&<p role="alert" className="sdArtError">{he?'לא ניתן לפתוח את הקישור.':'Couldn’t open the link.'}</p>}
    <dialog className="sdArtDialog" ref={dialog} aria-label={title}
      onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close()}}>
      <img src={src} alt={title} decoding="async"/>
      <button type="button" aria-label={he?'סגירת התמונה':'Close image'} onClick={()=>dialog.current?.close()}>
        <X size={20} aria-hidden/>
      </button>
    </dialog>
  </figure>
})
