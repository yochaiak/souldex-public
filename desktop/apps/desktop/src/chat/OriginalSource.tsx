import {useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'
import {FileSearch, X, ZoomIn, ZoomOut} from 'lucide-react'
import {dataError,dataJob} from './dataBridge'
import type {DataCitation,DatasetRef} from './dataTypes'
import type {Locale} from './kinds'
import './original-source.css'

export type SourceAccess={owner:string,sources:DatasetRef[]}
type Props=SourceAccess & {version:string,source:DataCitation,locale:Locale}
type Target={kind:'line'|'page',slot:number,number:number,offset:number}
type Row={number:number,text:string,before:boolean,after:boolean}
type Preview={png:string,width:number,height:number}|{lines:Row[]}
type Reply={version:string,name:string,target:Target,preview:Preview}
type PreviewResult={preview:Preview}|{error:string,retry:boolean}

function locate({owner,sources,version,source:s}:Props):Target|undefined{
  const id=/^[a-f0-9]{32}$/
  if(!id.test(owner)||!sources.length||sources.length>128||sources.some(r=>r.live||!id.test(r.id)||
    !Number.isSafeInteger(r.files)||r.files<1||!/^[a-f0-9]{64}$/.test(r.version))||
    sources.map(r=>r.version).join(':')!==version||!/^t(?:0|[1-9]\d{0,5})$/.test(s.id)||
    /[\\/\p{Cc}]/u.test(s.name))return
  // Only single, machine-generated positions are actionable. No filename,
  // arbitrary location string or excerpt is passed to the native worker.
  const position=/^(page|line) ([1-9]\d{0,6})(?: · \+([1-9]\d{0,6}))?$/.exec(s.location)
  if(!position)return
  const slot=Number(s.id.slice(1)),number=Number(position[2]),offset=Number(position[3]??0)
  if(slot>=250000||slot>=sources.reduce((n,r)=>n+r.files,0))return
  if(position[1]==='page'&&number<=50000&&/\.pdf$/i.test(s.name))return {kind:'page',slot,number,offset:0}
  if(position[1]==='line'&&number<=8388608&&offset<8388608&&/\.(txt|log|md|markdown)$/i.test(s.name))
    return {kind:'line',slot,number,offset}
}

function checked(reply:Reply,props:Props,target:Target){
  const {preview:p,target:r}=reply
  if(reply.version!==props.version||reply.name!==props.source.name||r?.slot!==target.slot||
      r.kind!==target.kind||r.number!==target.number||r.offset!==target.offset)throw Error('data_changed')
  if(target.kind==='line'&&'lines' in p&&Array.isArray(p.lines)&&p.lines.length<=5&&
      p.lines.some(row=>row.number===target.number)&&p.lines.every((row,i)=>
        row.number===Math.max(1,target.number-2)+i&&row.number<=target.number+2&&
        typeof row.text==='string'&&row.text.length<=4096&&typeof row.before==='boolean'&&typeof row.after==='boolean'))return p
  if(target.kind==='page'&&'png' in p&&typeof p.png==='string'&&p.png.length<=342000&&
      /^iVBORw0KGgoAAAANSUhEUgAA[A-Za-z0-9+/]+={0,2}$/.test(p.png)&&
      [p.width,p.height].every(n=>Number.isInteger(n)&&n>0&&n<=1800)){
    // Pin the browser's decode size to the same bound as the rasterizer.
    const header=new DataView(Uint8Array.from(atob(p.png.slice(0,32)),c=>c.charCodeAt(0)).buffer)
    if(header.getUint32(16)===p.width&&header.getUint32(20)===p.height)return p
  }
  throw Error('data_verification')
}

export function OriginalSource(props:Props){
  const target=locate(props)
  return target?<Reader key={JSON.stringify([props.owner,props.version,props.source.name,target])}
    {...props} target={target}/>:null
}

function Reader(props:Props & {target:Target}){
  const {owner,sources,target,source,locale}=props
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  const modal=useRef<HTMLDialogElement>(null)
  const closeButton=useRef<HTMLButtonElement>(null)
  const job=useRef<AbortController|null>(null)
  const [opened,show]=useState(false),[zoomed,zoom]=useState(false)
  const [result,set]=useState<PreviewResult>()
  const preview=result&&'preview' in result?result.preview:undefined
  const failure=result&&'error' in result?result:undefined
  const page=target.kind==='page'
  const label=page?t('View original page','הצגת עמוד המקור'):t('View line in context','הצגת השורה בהקשר')
  const place=(page?t('Page','עמוד'):t('Line','שורה'))+' '+target.number
  useLayoutEffect(()=>{
    if(!opened)return
    modal.current?.showModal()
    return ()=>{job.current?.abort();job.current=null}
  },[opened])
  async function request(){
    if(job.current)return
    const active=new AbortController()
    job.current=active
    set(undefined)
    zoom(false)
    const timeout=window.setTimeout(()=>active.abort(),90000)
    try{
      const reply=await dataJob<Reply>(owner,{op:'citation',sources:sources.map(r=>r.id),
        versions:sources.map(r=>r.version),target},active.signal,()=>{})
      if(job.current===active&&!active.signal.aborted)set({preview:checked(reply,props,target)})
    }catch(e){
      if(job.current!==active)return
      const code=e instanceof Error?e.message:String(e)
      const retry=active.signal.aborted||['data_busy','data_memory','data_disk','data_missing'].includes(code)
      const error=active.signal.aborted?t('The preview timed out.','תם הזמן לתצוגה המקדימה.'):
        code==='data_memory'?t('Memory is tight. Try the preview again when memory is available.',
          'אין מספיק זיכרון. נסו לפתוח שוב את התצוגה כשהזיכרון יתפנה.'):
        code==='data_unavailable'?t('The original preview is unavailable on this Mac. The saved excerpt is still available.',
          'תצוגת המקור אינה זמינה במחשב הזה. הקטע השמור עדיין זמין.'):
        ['data_changed','data_missing','data_expired','data_excluded','data_busy','data_disk'].includes(code)?dataError(e,locale):
        t('I couldn’t show this location. The saved excerpt is still available.',
          'לא ניתן להציג את המיקום הזה. הקטע השמור עדיין זמין.')
      set({error,retry})
    }finally{
      window.clearTimeout(timeout)
      if(job.current===active)job.current=null
    }
  }
  function open(){
    show(true)
    void request()
  }
  function retry(){
    // Keep a keyboard user inside the dialog as the retry action disappears.
    closeButton.current?.focus({preventScroll:true})
    void request()
  }
  return <>
    <button type="button" className="sdOpenOriginal" aria-haspopup="dialog" onClick={open}>
      <FileSearch size={15} aria-hidden/>{label}</button>
    {opened&&createPortal(<dialog className="sdSourceModal sdOriginal" ref={modal} dir={he?'rtl':'ltr'}
      aria-label={label+' · '+place} onKeyDown={e=>e.stopPropagation()}
      onClose={e=>{e.stopPropagation();job.current?.abort();job.current=null;set(undefined);show(false)}}
      onClick={e=>{e.stopPropagation();if(e.target===modal.current)modal.current.close()}}>
      <header>
        <div><strong><bdi dir="ltr" title={source.name}>{source.name}</bdi></strong><bdi>{place}</bdi></div>
        {preview&&'png' in preview&&<button type="button" aria-pressed={zoomed}
          aria-label={t('Actual size','גודל מקורי')} onClick={()=>zoom(!zoomed)}>
          {zoomed?<ZoomOut size={19}/>:<ZoomIn size={19}/>}</button>}
        <button type="button" ref={closeButton} aria-label={t('Close preview','סגירת התצוגה המקדימה')} onClick={()=>modal.current?.close()}><X size={20}/></button>
      </header>
      <div role="status" aria-live="polite" className={preview?'sdOriginalReady':undefined}>
        {preview?t('Original preview ready','תצוגת המקור מוכנה'):
          failure?.error??t('Checking the source version…','בדיקת גרסת המקור…')}
      </div>
      {failure&&<div className="sdOriginalActions">
        <button type="button" onClick={()=>modal.current?.close()}>{t('Back to saved excerpt','חזרה לקטע השמור')}</button>
        {failure.retry&&<button type="button" className="sdOriginalRetry" onClick={retry}>{t('Retry preview','ניסיון חוזר לתצוגה')}</button>}
      </div>}
      {preview&&('png' in preview?<div className="sdOriginalPage" dir="ltr" tabIndex={0} data-zoom={zoomed}>
          <img alt={place} width={preview.width} height={preview.height} src={'data:image/png;base64,'+preview.png}/>
        </div>:<div className="sdOriginalLines" tabIndex={0}>
          {preview.lines.map(r=><div key={r.number} aria-current={target.number===r.number?'location':undefined}>
            <bdi dir="ltr">{r.number}</bdi><span dir="auto">{r.before?'…':''}{r.text}{r.after?'…':''}</span>
          </div>)}
        </div>)}
      {preview&&<footer>{page?
        t('Static preview. PDF annotations and interactive forms are omitted.','תצוגה סטטית ללא הערות או טפסים אינטראקטיביים.'):
        t('The cited line is highlighted.','השורה המצוטטת מודגשת.')}</footer>}
    </dialog>,document.body)}
  </>
}
