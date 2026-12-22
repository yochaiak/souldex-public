import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {ChevronLeft,ChevronRight,FileText,Globe2,ImageIcon,Search,X} from 'lucide-react'
import type {Locale,Message} from './kinds'
import {CopyButton,Markdown} from './Markdown'
import {imageHebrewOcrNote,resolveSource,sourceLabel,sourceNumbers,type Reading} from './documentContext'
import type {WebReading} from './webEvidence'
import {WebHeading} from './WebAnswer'
import {previewImage} from './files'
import {pdfReadFor} from './pdfRead'
import {videoReadFor} from './videoAttachment'
import {previewUrl} from './imageEditSource'
import {stamp,transcriptReadFor} from './recordingDraft'
import {ocrTableReadFor} from './ocrTableRead'
import {OcrTableReview} from './OcrTableReview'
import './reader.css'

type AnswerProps={message:Message,messages:Message[],locale:Locale,open:(reading:Reading)=>void}
export const DocumentAnswer=memo(function DocumentAnswer({message,messages,locale,open}:AnswerProps){
  const he=locale==='he'
  const [expanded,expand]=useState(false)
  const sources=message.sources??[]
  const available=sources.map((_,i)=>resolveSource(messages,message,i+1))
  const unavailableVideo=sources.some((ref,i)=>ref?.format==='video'&&ref.videoSha256!==undefined&&!available[i])
  const cited=sourceNumbers(message.content,sources.length).filter(n=>available[n-1])
  const shown=cited.length?cited:available.flatMap((v,i)=>v?[i+1]:[])
  function link(n:number,inline=false){
    const item=available[n-1]
    if(!item?.source)return null
    const ref=item.source
    const title=ref.name+' · '+sourceLabel(ref,locale)
    const label=(he?'הצגת מקור ':'View source ')+n+' · '+title
    return <button type="button" key={n} className={inline?'sdCite':'sdSourceLink'}
      title={title} aria-label={label} onClick={()=>open(item)}>
      <bdi>{n}</bdi>
      {!inline&&<><span dir="auto">{ref.name}</span><small>{sourceLabel(ref,locale)}</small></>}
    </button>
  }
  return <>
    <Markdown text={message.content} locale={locale} cite={n=>link(n,true)}/>
    {unavailableVideo&&<small role="status">{he?
      'לא ניתן לאמת את ההפניה לסרטון השמור. צרפו את הסרטון מחדש כדי לבדוק את הקטע.':
      'The saved video citation could not be verified. Attach the video again to check the passage.'}</small>}
    {shown.length>0&&<div className="sdSources">
      <span>{cited.length?(he?'מקורות':'Sources'):(he?'קטעים שנקראו':'Passages reviewed')}</span>
      {(expanded?shown:shown.slice(0,3)).map(n=>link(n))}
      {!expanded&&shown.length>3&&<button className="sdMoreSources" type="button" onClick={()=>expand(true)}
        aria-label={he?'כל המקורות':'Show all sources'}><bdi>+{shown.length-3}</bdi></button>}
    </div>}
  </>
})

type Point={section:number,start:number,end:number}
function matches(parts:string[],query:string){
  const hits:Point[]=[]
  if(!query.trim())return hits
  const pattern=new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu')
  for(const [section,part] of parts.entries()){
    for(const m of part.matchAll(pattern)){
      hits.push({section,start:m.index,end:m.index+m[0].length})
      if(hits.length===1000)return hits
    }
  }
  return hits
}

function flow(text:string){
  if(!text)return null
  if(text.length>64000)return text
  const groups=text.split(/(\n{2,})/g)
  if(groups.length>800)return text
  return groups.map((part,i)=>{
    if(!part)return null
    if(i%2)return <span className="sdReadingBreak" key={i}>{part}</span>
    const lines=part.split('\n')
    const columns=lines.map(line=>line.trim().split(/(?:\t+| {3,})/))
    if(columns.length<=80&&columns.every(row=>row.length===columns[0].length)&&
      columns[0].length>1&&columns[0].length<=6){
      return <span className="sdReadingTable" key={i}>
        {columns.map((row,j)=><span key={j}>{row.map((value,k)=><span key={k} dir="auto">{value}</span>)}</span>)}
      </span>
    }
    const heading=lines.length>1&&lines[0].length>3&&lines[0].length<=58&&lines[1].length>lines[0].length&&
      !/[.,!?;:״]$/.test(lines[0])&&/^[\p{Lu}א-ת]/u.test(lines[0])
    return <span key={i} className="sdReadingText">{heading?
      <><strong>{lines[0]}</strong>{part.slice(lines[0].length)}</>:part}</span>
  })
}
function excerpt(text:string,point?:Point,literal=false){
  const render=literal?(value:string)=>value:flow
  if(!point)return render(text)
  return <>{render(text.slice(0,point.start))}<mark>{render(text.slice(point.start,point.end))}</mark>{render(text.slice(point.end))}</>
}

export function SourceReader({reading,locale,close,attachTable}:{reading:Reading|WebReading,locale:Locale,close:()=>void,
  attachTable?:(name:string,csv:string)=>Promise<boolean>}){
  const {file,source}='file' in reading?reading:{file:undefined,source:undefined}
  const pages='pages' in reading?reading.pages:undefined
  const pdf=file?.format==='pdf',image=file?.format==='image',video=file?.format==='video',transcript=file?.format==='transcript',he=locale==='he'
  const pdfRead=useMemo(()=>pdfReadFor(file),[file])
  const tables=useMemo(()=>ocrTableReadFor(file),[file])
  const videoRead=useMemo(()=>videoReadFor(file),[file])
  const transcriptRead=useMemo(()=>transcriptReadFor(file),[file])
  const sheet=file?.format==='xlsx',slide=file?.format==='pptx'
  const thumbnail=useMemo(()=>file&&previewImage(file),[file])
  const parts=useMemo(()=>'pages' in reading?reading.pages.map(p=>p.text):reading.file.text.split('\f'),[reading])
  const origin='pages' in reading?reading.index:source?.section??0
  const [index,setIndex]=useState(origin)
  const [query,search]=useState('')
  const [at,jump]=useState(0)
  const viewport=useRef<HTMLDivElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const hits=useMemo(()=>matches(parts,query),[parts,query])
  const active=hits[at]
  const position=active?.section??(index<parts.length?index:origin)
  const page=pages?.[position]
  const name=page?.host??file?.name??''
  const location=active??(!query&&source&&index===origin?{section:origin,start:source.start,end:source.start+source.text.length}:undefined)
  const single=pdf||page||sheet||slide||video||transcript
  const start=single?position:Math.floor(position/12)*12
  const shown=parts.slice(start,start+(single?1:12))
  const unit=page?(he?'מקור':'Source'):pdf?(he?'עמוד':'Page'):sheet?(he?'גיליון':'Sheet'):
    slide?(he?'שקופית':'Slide'):video?(he?'תמונה שנדגמה':'Sampled frame'):transcript?(he?'קטע':'Passage'):(he?'פסקה':'Paragraph')
  const previous=he?'הקודם':'Previous', next=he?'הבא':'Next'
  const escape=he?'סגירת המקור':'Close source'
  const find=page?(he?'חיפוש במקורות':'Find in sources'):image?(he?'חיפוש בטקסט שזוהה':'Find in image text'):
    video?(he?'חיפוש בתמונות שנדגמו':'Find in sampled frames'):transcript?(he?'חיפוש בתמלול':'Find in transcript'):(he?'חיפוש במסמך':'Find in document')
  const move=(step:number)=>jump(n=>hits.length?(n+step+hits.length)%hits.length:0)
  useLayoutEffect(()=>{
    setIndex(origin);search('');jump(0)
    viewport.current?.focus({preventScroll:true})
  },[reading,origin])
  useLayoutEffect(()=>{
    const view=viewport.current
    if(!view)return
    const target=view.querySelector('mark')??(!page&&!image&&view.querySelector('[aria-current=true]'))
    if(!target){view.scrollTop=0;return}
    view.scrollTop+=target.getBoundingClientRect().top-view.getBoundingClientRect().top-view.clientHeight*.2
  },[reading,position,at,query,page,image])
  useEffect(()=>{
    function key(e:KeyboardEvent){
      if(document.querySelector('dialog[open]'))return
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){
        e.preventDefault();input.current?.focus();input.current?.select()
      }
      if(e.key==='Escape'&&!e.isComposing){
        e.preventDefault()
        if(query){search('');jump(0)}
        else close()
      }
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  },[query,close])
  function backToSource(){setIndex(origin);jump(0);search('')}
  return <section className="sdReader" aria-label={name} lang={locale}>
    <div className="sdReaderTop">
      {page?<Globe2 size={20} aria-hidden/>:image?<ImageIcon size={20} aria-hidden/>:<FileText size={20} aria-hidden/>}
      <div><bdi title={name}>{name}</bdi>
        <small>{page?(he?'קטעים שנשמרו מהאתר':'Saved web excerpts'):image?(he?'זיהוי מקומי בתמונה':'On-device image analysis'):
          video?(he?'דגימות מקומיות מסרטון':'On-device video samples'):
          transcript?(he?'תמלול מקומי עם זמנים משוערים':'Local transcript with estimated times'):
          (pdf?'PDF':sheet?'Excel':slide?'PowerPoint':'Word')+' · '+(he?'טקסט שחולץ':'Extracted text')}</small>
      </div>
      <CopyButton key={page?.url??name} text={page?.text??file?.text.replaceAll('\f','\n\n')??''} locale={locale}
        label={page?(he?'העתקת הקטעים':'Copy excerpts'):image?(he?'העתקת הניתוח':'Copy image analysis'):
          video?(he?'העתקת ממצאי הדגימה':'Copy sampled observations'):transcript?(he?'העתקת התמלול':'Copy transcript'):(he?'העתקת טקסט המסמך':'Copy document text')}/>
      <button type="button" onClick={close} aria-label={escape} title={escape}><X size={18}/></button>
    </div>
    <div className="sdReaderTools">
      <label className="sdReaderSearch"><Search size={15}/>
        <input ref={input} aria-label={find} placeholder={find} value={query} dir="auto" maxLength={256}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();move(e.shiftKey?-1:1)}}}
          onChange={e=>{search(e.target.value);jump(0)}}/>
        {!!query&&<button aria-label={he?'ניקוי':'Clear search'} onClick={()=>{search('');jump(0);input.current?.focus()}}><X size={14}/></button>}
      </label>
      {query?<div className="sdReaderNav">
        <span role="status" dir="auto">{hits.length?(at+1)+' / '+hits.length+(hits.length===1000?'+':''):(he?'אין התאמות':'No matches')}</span>
        <button aria-label={previous} disabled={hits.length<2} onClick={()=>move(-1)}><ChevronLeft size={16}/></button>
        <button aria-label={next} disabled={hits.length<2} onClick={()=>move(1)}><ChevronRight size={16}/></button>
      </div>:page?<div className="sdReaderNav">
        <button aria-label={previous} disabled={!position} onClick={()=>setIndex(position-1)}><ChevronLeft size={16}/></button>
        <span aria-live="polite">{unit} <bdi>{page.number}</bdi></span>
        <button aria-label={next} disabled={position>=parts.length-1} onClick={()=>setIndex(position+1)}><ChevronRight size={16}/></button>
      </div>:image?null:<div className="sdReaderNav">
        <button aria-label={previous} disabled={!index} onClick={()=>setIndex(i=>i-1)}><ChevronLeft size={16}/></button>
        <span>{unit} <bdi>{parts.length===1?1:
          <input type="number" aria-label={unit} min={1} max={parts.length} key={index} defaultValue={index+1}
            onFocus={e=>e.currentTarget.select()}
            onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
            onBlur={e=>{
              const n=e.currentTarget.valueAsNumber
              if(Number.isInteger(n)&&n>0&&n<=parts.length)setIndex(n-1)
              else e.currentTarget.value=String(index+1)
            }}/> } / {parts.length}</bdi></span>
        <button aria-label={next} disabled={index>=parts.length-1} onClick={()=>setIndex(i=>i+1)}><ChevronRight size={16}/></button>
      </div>}
    </div>
    <div className="sdReaderScroll" ref={viewport} tabIndex={0}>
      <div className="sdReaderPaper">
        {page?<WebHeading page={page} locale={locale} key={page.url}/>:image?<>
          {thumbnail&&<img className="sdReaderImage" src={thumbnail} alt={name}/>}
          {file.hebrewOcr!==true&&<p className="sdReaderImageNote">{imageHebrewOcrNote(locale)}</p>}
          <p className="sdReaderImageNote">{he?'הזיהוי האוטומטי עלול לכלול טעויות. נשמרים הניתוח ותצוגה מקדימה בלבד.':
            'Recognition can make mistakes. The chat saves only the analysis and a preview.'}</p>
        </>:<div className="sdReaderMeta">
          <span>{unit} {position+1}</span>
          {source&&!query&&origin===index&&<CopyButton text={source.text} locale={locale} label={he?'העתקת הקטע':'Copy passage'} showLabel/>}
        </div>}
        {sheet&&<p className="sdReaderImageNote">{he?
          'מוצגים תאים גלויים. כוכבית מסמנת תוצאה שמורה של נוסחה. היא עשויה להיות חסרה או לא מעודכנת. נוסחאות אינן מופעלות.':
          'Visible cells only. An asterisk marks a saved formula result, which may be missing or out of date. Formulas never run.'}</p>}
        {slide&&<p className="sdReaderImageNote">{he?
          'מוצגים טקסט השקופיות ונתוני תרשימים שנשמרו, אם זמינים. העיצוב, המדיה והערות המרצה אינם מוצגים.':
          'Slide text and saved chart cache data are shown where available. Layout, media and speaker notes are omitted.'}</p>}
        {transcriptRead&&<p className="sdReaderImageNote">{he?'זיהוי דיבור מקומי, זמן משוער':'Locally recognized speech, estimated time'} · <bdi dir="ltr">{stamp(transcriptRead.cues[position].startMs)} – {stamp(transcriptRead.cues[position].endMs)}</bdi><br/>
          {he?'יתכנו טעויות בתמלול. זהות הדוברים אינה מאומתת.':'Transcription can contain errors. Speaker identities are unverified.'}</p>}
        {pdfRead?.ocrPages.includes(position+1)&&<p className="sdReaderImageNote">{he?
          'הטקסט בעמוד הזה זוהה ב־OCR מתוך תמונת העמוד. יתכנו טעויות בזיהוי. אפשר להשוות לקובץ המקורי.':
          'Text on this page was recognized from the page image using OCR. Compare it with the original PDF to check for recognition errors.'}</p>}
        {pdfRead?.noTextPages.includes(position+1)&&<p className="sdReaderImageNote">{pdfRead.attemptedPages.includes(position+1)?
          (he?'ניסיון חילוץ הטקסט מעמוד זה לא הניב טקסט קריא.':'The extraction attempt returned no readable text for this page.'):
          (he?'עמוד זה מעבר למגבלת ה־OCR של הקובץ המצורף.':'This page is beyond the attachment OCR limit.')}</p>}
        {tables?.attemptedPages.includes(position+1)&&!tables.tables.some(table=>table.page===position+1)&&
          <p className="sdReaderImageNote">{he?'לא זוהתה כאן טבלה מלבנית מתאימה.':'No supported rectangular table was detected here.'}</p>}
        {tables?.limited&&pdfRead?.ocrPages.includes(position+1)&&<p className="sdReaderImageNote">
          {he?'זיהוי מבנה הטבלאות היה חלקי או לא זמין.':'The local table-layout scan was incomplete or unavailable.'}</p>}
        {tables?.tables.filter(table=>table.page===position+1).map((table,i)=><OcrTableReview key={name+'-'+position+'-'+i}
          table={table} index={i} name={name} locale={locale} attach={attachTable}/>)}
        {videoRead&&<>
          <p className="sdReaderImageNote">{he?'זמן הדגימה':'Sample timestamp'} <bdi dir="ltr">{stamp(videoRead.frames[position]?.timeMs??0)}</bdi>
            {' · '}{videoRead.frames.length} / {videoRead.attempted} {he?'דגימות זמינות':'samples available'}
            {' · '}{he?'משך מדווח':'Reported duration'} <bdi dir="ltr">{stamp(videoRead.durationMs)}</bdi></p>
          {videoRead.frames[position]&&previewUrl(videoRead.frames[position])&&<img className="sdReaderImage"
            src={previewUrl(videoRead.frames[position])} alt={name+' · '+stamp(videoRead.frames[position].timeMs)}/>}
          <p className="sdReaderImageNote">{videoRead.audio?(he?'בסרטון נמצא ערוץ שמע. התצוגה כוללת דגימות חזותיות בלבד.':'An audio track was detected. This view contains sampled visual observations.'):
            (he?'הזיהוי מתייחס לתמונות שנדגמו ועשוי לכלול טעויות.':'Observations describe sampled frames and may contain recognition errors.')}</p>
          <details className="sdVideoDigest"><summary>{source?.format==='video'&&source.videoSha256===undefined?
            (he?'מזהה SHA-256 של הקובץ המצורף השמור':'Saved attachment SHA-256'):
            (he?'מזהה SHA-256 של קובץ המקור':'Source file SHA-256')}</summary>
            <code dir="ltr">{videoRead.sha256}</code></details>
        </>}
        {shown.map((part,i)=><div key={start+i} dir="auto" className="sdReaderParagraph" aria-current={position===start+i?true:undefined}>
          {part?excerpt(part,location?.section===start+i?location:undefined,image||!!page||sheet||slide||video||transcript):<em>{sheet||slide?
            (he?'אין כאן טקסט גלוי.':'No visible text here.'):(he?'לא נמצא טקסט קריא בעמוד הזה.':'No readable text on this page.')}</em>}
        </div>)}
      </div>
    </div>
    {(source||page)&&(origin!==index||query)&&<div className="sdReaderReturn">
      <button onClick={backToSource}>{page?(he?'חזרה למקור שנבחר':'Back to selected source'):(he?'חזרה לקטע המקורי':'Back to cited passage')}</button>
    </div>}
  </section>
}
