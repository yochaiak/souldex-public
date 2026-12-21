import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {Check,ChevronLeft,ChevronRight,FolderCheck,ShieldCheck,X} from 'lucide-react'
import type {DataCitation,DataReceipt,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'
import {indexFor} from './dataCollection'
import {dataCount,dataSize,duration,fileCount,citationLocation} from './dataDisplay'
import {OriginalSource,type SourceAccess} from './OriginalSource'
import {CopyButton} from './Markdown'

export function LocalStatus({refs,locale,locked}:{refs?:DatasetRef[],locale:Locale,locked:boolean}){
  const he=locale==='he'
  if(!refs?.length&&!locked)return null
  let n=0,bytes=0,live=0,skipped=0
  for(const r of refs??[]){
    if(r.live)live++
    else{n+=r.files;bytes+=r.bytes;skipped+=r.skipped??0}
  }
  const files=live?live+n===1?(he?'מקור אחד':'1 source'):dataCount(live+n,locale)+(he?' מקורות':' sources'):
    fileCount(n,locale)
  const status=locked?(he?'מצב לא מקוון':'Offline mode'):(he?'עיבוד מקומי':'Local processing')
  const details=[status,n&&fileCount(n,locale),bytes&&dataSize(bytes,locale),
    live&&(he?'חיבורים חיים':'Live connections')+' · '+dataCount(live,locale),
    skipped&&(he?'פריטים שלא נכללו':'Skipped entries')+' · '+dataCount(skipped,locale)].filter(Boolean).join(' · ')
  return <div className="sdLocalStatus" title={details} role="group" aria-label={details}>
    {!!(n+live)&&<b>{files}</b>}<ShieldCheck size={16} aria-hidden/>{status}
  </div>
}

export const CollectionInfo=memo(function CollectionInfo({owner,refs,locale,compact}:{owner:string,refs:DatasetRef[],locale:Locale,compact:boolean}){
  const index=indexFor(owner,refs)
  if(!index)return null
  const he=locale==='he',t=(a:string,b:string)=>he?b:a
  const title=index.added===1?t('One new file indexed','קובץ חדש נוסף לאינדקס'):
    dataCount(index.added,locale)+' '+t('files indexed','קבצים באינדקס')
  const time=<bdi title={dataCount(index.elapsed,locale)+t(' ms',' אלפיות השנייה')}>{duration(index.elapsed,locale)}</bdi>
  if(compact)return <div className="sdIndexTime" role="status"><Check size={14} aria-hidden/>{title} · {time}</div>
  // A workbook can contribute several tables but is still one file.
  const files=new Map<string,string>()
  const groups=new Map<string,number>()
  for(const s of index.bundle.sources){
    const id=s.id.split('_')[0]
    if(files.has(id))continue
    const name=s.name.split(' · ')[0]
    files.set(id,name)
    const ext=name.match(/\.([a-z0-9]{1,12})$/i)?.[1]?.toUpperCase()??t('Other','אחר')
    groups.set(ext,(groups.get(ext)??0)+1)
  }
  return <section className="sdCollection">
    <header role="status"><FolderCheck size={23} aria-hidden/><strong>{title}</strong>{time}</header>
    <div>{[...groups].map(([kind,n])=><span key={kind} dir="ltr">{kind}{n>1?' × '+n:''}</span>)}</div>
    <footer>{Array.from(files).slice(0,7).map(([id,name])=><bdi dir="ltr" key={id}>{name}</bdi>)}</footer>
  </section>
})

// A saved quote can include plain text, single-cell rows and cached formulas.
// Fall back to the untouched quote if any row cannot be represented exactly.
function sheet(s:DataCitation){
  if(!/\.(?:xls[xm]?|ods)(?: · |$)/i.test(s.name))return
  const cols=new Set<string>(),rows=[]
  for(const line of s.text.split('\n')){
    if(!line.trim())continue
    let row=''
    const cells=new Map<string,{address:string,value:string}>()
    for(const item of line.split(' | ')){
      const m=/^([A-Z]{1,3})([1-9]\d*)=(.*)$/.exec(item)
      if(!m||cells.has(m[1])||row&&m[2]!==row)return
      const [,col,num,value]=m
      cols.add(col)
      row=num
      cells.set(col,{address:col+num,value})
    }
    rows.push(cells)
  }
  // Avoid expanding an unusually sparse excerpt into a huge DOM.
  if(cols.size<2||cols.size*rows.length>2000)return
  return {rows,cols:[...cols].sort((a,b)=>a.length-b.length||a.localeCompare(b))}
}

function matchingIds(list:DataCitation[]){
  const seen=new Map<string,string>(),shared=new Set<string>()
  for(const s of list){
    for(const id of s.text.match(/\b[A-Za-z]+[-_]\d+\b/g)??[]){
      const key=id.toUpperCase()
      if(seen.has(key)&&seen.get(key)!==s.id)shared.add(key)
      seen.set(key,s.id)
    }
  }
  return shared
}

function Passage({s,locale,shared}:{s:DataCitation,locale:Locale,shared:Set<string>}){
  const grid=sheet(s)
  if(grid)return <div className="sdCellGrid" dir="ltr" tabIndex={0} role="region"
    aria-label={locale==='he'?'תאי המקור':'Source cells'}>
    <table aria-label={s.name}><tbody>
      {grid.rows.map((r,i)=><tr key={i} data-linked={[...r.values()].some(cell=>shared.has(cell.value.toUpperCase()))}>
        {grid.cols.map(col=>{
          const cell=r.get(col)
          const saved=cell?.value.match(/^(.+) \[saved (SUM\([^\]]+\))\]$/i)
          return <td key={col}>{cell&&<><small dir="ltr">{cell.address}</small><bdi>{saved?.[1]??cell.value}</bdi>
            {saved&&<bdi dir={locale==='he'?'rtl':'ltr'}>{locale==='he'?'נוסחה שמורה':'Saved formula'} · <bdi dir="ltr">{saved[2]}</bdi></bdi>}</>}</td>
        })}
      </tr>)}
    </tbody></table>
  </div>
  return <div className="sdSourceExcerpt" tabIndex={0}>{s.text.split('\n').map((line,i)=>
    <div dir="auto" key={i} data-row={line.includes(' | ')}>{line.split(/(\b[A-Za-z]+[-_]\d+\b)/g).map((v,j)=>
      shared.has(v.toUpperCase())?<mark dir="ltr" key={j}>{v}</mark>:v)}</div>)}</div>
}

// No parsing or hidden source copy is needed until a reader is opened.
// Source navigation stays inside this answer. Opening an original is a separate, version-checked action.
function Evidence({list,initial,locale,close,access}:{list:DataCitation[],initial:number,locale:Locale,close:()=>void,access:SourceAccess & {version:string}}){
  const [current,set]=useState(initial)
  const modal=useRef<HTMLDialogElement>(null)
  const dismiss=useRef<HTMLButtonElement>(null)
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  const Prev=he?ChevronRight:ChevronLeft,Next=he?ChevronLeft:ChevronRight
  const shared=useMemo(()=>matchingIds(list),[list])
  const s=list[current],place=citationLocation(s,locale)
  const label=t('Source','מקור')+' S'+(current+1)+' · '+s.name+' · '+place
  useLayoutEffect(()=>{
    modal.current?.showModal()
    dismiss.current?.focus({preventScroll:true})
  },[])
  return <dialog ref={modal} className="sdSourceModal" aria-label={label} onClose={close}
    onClick={e=>{if(e.target===modal.current)modal.current.close()}}
    onKeyDown={e=>{
      if(e.defaultPrevented||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||!(e.target instanceof HTMLElement)||
        e.target.closest('select,.sdCellGrid,.sdSourceExcerpt'))return
      const prev=he?'ArrowRight':'ArrowLeft',next=he?'ArrowLeft':'ArrowRight'
      if(e.key!==prev&&e.key!==next)return
      e.preventDefault()
      set(Math.max(0,Math.min(list.length-1,current+(e.key===next?1:-1))))
    }}>
    <header>
      <div aria-live="polite" aria-atomic="true">
        <strong><bdi className="sdDataIndex">S{current+1}</bdi> <bdi dir="ltr" title={s.name}>{s.name}</bdi></strong>
        <bdi title={s.location}>{place}</bdi>
      </div>
      <CopyButton key={current} text={'[S'+(current+1)+'] '+s.name+' · '+place+'\n'+s.text} locale={locale}
        label={t('Copy excerpt with source','העתקת הקטע עם פרטי המקור')}/>
      <button ref={dismiss} type="button" onClick={()=>modal.current?.close()} aria-label={t('Close evidence','סגירת המקור')}><X size={21}/></button>
    </header>
    <Passage key={current} s={s} locale={locale} shared={shared}/>
    <OriginalSource {...access} source={s} locale={locale}/>
    {list.length>1&&<footer>
      <button type="button" disabled={!current} aria-label={t('Previous source','המקור הקודם')} onClick={()=>set(current-1)}><Prev size={18}/></button>
      <select dir="ltr" aria-label={t('Go to source','מעבר למקור')} value={current} onChange={e=>set(Number(e.target.value))}>
        {list.map((r,i)=><option key={i} value={i}>S{i+1} · {r.name} · {citationLocation(r,locale)}</option>)}
      </select>
      <button type="button" disabled={current===list.length-1} aria-label={t('Next source','המקור הבא')} onClick={()=>set(current+1)}><Next size={18}/></button>
    </footer>}
  </dialog>
}

export const DecisionView=memo(function DecisionView({d,locale,owner,sources}:SourceAccess & {d:DataReceipt,locale:Locale}){
  const {values,formula}=d.decision!
  const [chosen,set]=useState<number>()
  const [expanded,expand]=useState(false)
  const root=useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    const el=root.current!,open=(e:Event)=>{
      const i=(e as CustomEvent<number>).detail
      if(Number.isInteger(i)&&d.citations[i])set(i)
    }
    el.addEventListener('open-evidence',open)
    return ()=>el.removeEventListener('open-evidence',open)
  },[d])
  const he=locale==='he'
  const rest=d.citations.length-4
  return <section className="sdDecision" ref={root}>
    {!!values.length&&<div className="sdMeasures">{values.map(({label,value},i)=>
      <div key={i}><small dir="auto">{label}</small><bdi dir="auto">{value}</bdi></div>)}</div>}
    {!!formula&&<div dir="ltr" className="sdCalc">{formula}</div>}
    <div className="sdDecisionSources" role="group" aria-label={he?'מקורות לתשובה':'Answer sources'}>
      {(expanded?d.citations:d.citations.slice(0,4)).map((r,i)=><button key={i}
        aria-label={(he?'פתיחת מקור ':'Open evidence ')+(i+1)+' · '+r.name+(r.ocr?' · OCR':'')} type="button" aria-haspopup="dialog"
        title={r.name+' · '+citationLocation(r,locale)} onClick={()=>set(i)}>
        <bdi className="sdDataIndex">S{i+1}{r.ocr?' OCR':''}</bdi><bdi dir="ltr">{r.name.split(' · ')[0]}</bdi></button>)}
      {rest>0&&<button type="button" aria-expanded={expanded} onClick={()=>expand(!expanded)}>
        {expanded?(he?'הצגת פחות מקורות':'Show fewer sources'):(he?'לכל המקורות':'All sources')+' ('+d.citations.length+')'}
      </button>}
    </div>
    {chosen!==undefined&&d.citations[chosen]&&<Evidence access={{owner,sources,version:d.version}} list={d.citations} locale={locale} initial={chosen} close={()=>set(undefined)}/>}
  </section>
})

export function RunningTime({started,locale}:{started?:number,locale:Locale}){
  // Restoring a running chat should not restart its elapsed time.
  const [start]=useState(()=>performance.now()-Math.max(0,Date.now()-(started??Date.now())))
  const [ms,set]=useState(()=>performance.now()-start)
  useEffect(()=>{
    const timer=window.setInterval(()=>{if(!document.hidden)set(performance.now()-start)},250)
    return ()=>window.clearInterval(timer)
  },[start])
  return <bdi className="sdRunTime" role="timer">{duration(ms,locale,true)}</bdi>
}
