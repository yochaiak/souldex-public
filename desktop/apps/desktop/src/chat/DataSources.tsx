import {memo,useLayoutEffect,useRef,useState} from 'react'
import {ChevronDown,Database,RefreshCw,X} from 'lucide-react'
import {CollectionInfo} from './CollectionView'
import {byteCount,dataCount,dataSize,fileCount} from './dataDisplay'
import type {DatasetRef} from './dataTypes'
import type {Controller,Locale} from './kinds'

// Inspect the last authorized selection without reopening a drive, starting
// a query or disclosing a path. Old grants may only have an aggregate count.
function SourceDetails({source:d,locale,close,refresh,refreshDisabled}:{
  source:DatasetRef,locale:Locale,close:()=>void,refresh?:()=>void,refreshDisabled:boolean
}){
  const panel=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{panel.current?.showModal()},[])
  const t=(en:string,he:string)=>locale==='he'?he:en
  const formats=Object.entries(d.formats??{}).sort(([a,n],[b,m])=>m-n||a.localeCompare(b))
  const completeFormats=formats.length>0&&formats.every(([ext,n])=>/^[a-z0-9]+$/i.test(ext)&&Number.isSafeInteger(n)&&n>0)&&
    formats.reduce((n,[,count])=>n+count,0)===d.files
  const sizes=d.formatBytes
  const completeSizes=sizes&&Object.keys(sizes).length===formats.length&&
    formats.every(([ext])=>Number.isSafeInteger(sizes[ext])&&sizes[ext]>=0)&&
    formats.reduce((n,[ext])=>n+sizes[ext],0)===d.bytes
  const reasons=[
    [t('Unsupported file types','סוגי קבצים שאינם נתמכים'),d.exclusions?.unsupported??0],
    [t('Hidden or excluded entries','פריטים מוסתרים או מוחרגים'),d.exclusions?.hidden??0],
    [t('Symbolic links','קישורים סמליים'),d.exclusions?.links??0],
    [t('Other mounted drives','כוננים אחרים שמחוברים בתוך התיקייה'),d.exclusions?.nested??0],
    [t('Other entries','פריטים אחרים'),d.exclusions?.other??0]
  ] as const
  const completeReasons=reasons.every(([,n])=>Number.isSafeInteger(n)&&n>=0)&&
    reasons.reduce((n,[,count])=>n+count,0)===d.skipped
  const title=t('Source details','פרטי המקור')
  return <dialog ref={panel} className="sdDataDialog sdSourceInfo" onClose={close} aria-label={title}>
    <header><strong>{title}</strong>
      <button type="button" aria-label={t('Close','סגירה')} onClick={()=>panel.current?.close()}><X size={17}/></button>
    </header>
    <bdi dir="auto">{d.name}</bdi>
    {d.live?<p>{t('Local database · read-only access. Each query reads a fresh snapshot.',
      'מסד נתונים מקומי בגישה לקריאה בלבד. בכל שאילתה נקרא עותק עדכני.')}</p>:<>
      <strong>{fileCount(d.files,locale)} · <bdi>{dataSize(d.bytes,locale)}</bdi></strong>
      {d.bytes>=1000&&<small><bdi>{byteCount(d.bytes,locale)}</bdi>
        {d.bytes>=1024&&<> · <bdi dir="ltr">{dataSize(d.bytes,locale,true)}</bdi></>}</small>}
      {completeFormats&&<>
        <dl>{formats.map(([ext,n])=><div key={ext}>
          <dt dir="ltr">{ext.toUpperCase()}</dt><dd>{dataCount(n,locale)}
            {completeSizes&&<> · <bdi title={byteCount(sizes[ext],locale)}>{dataSize(sizes[ext],locale)}</bdi></>}</dd>
        </div>)}</dl>
        {(d.formats?.parquet??0)>1&&<p>{t('You can query compatible Parquet files together.',
          'אפשר לנתח יחד קובצי Parquet בעלי מבנה תואם.')}</p>}
      </>}
      {!!d.skipped&&<section>
        <strong>{t('Skipped entries','פריטים שלא נכללו')} · {dataCount(d.skipped,locale)}</strong>
        {completeReasons?<dl>{reasons.filter(([,n])=>n>0).map(([label,n])=><div key={label}>
          <dt>{label}</dt><dd>{dataCount(n,locale)}</dd>
        </div>)}</dl>:<p>{t('Refresh the sources to check why entries were skipped.',
          'רעננו את המקורות כדי לבדוק מדוע חלק מהפריטים לא נכללו.')}</p>}
        {(d.exclusions?.nested??0)>0&&<p>{t('Select each drive separately to include its files.',
          'כדי לכלול את הקבצים בכל כונן, בחרו כל כונן בנפרד.')}</p>}
      </section>}
      <small>{t('Counts reflect the last source scan. Refresh sources to check for changes.',
        'הנתונים משקפים את הסריקה האחרונה. רעננו את המקורות כדי לבדוק אם חלו שינויים.')}</small>
    </>}
    {refresh&&<button type="button" className="sdSourceRefresh" disabled={refreshDisabled} onClick={()=>{
      panel.current?.close()
      refresh()
    }}><RefreshCw size={15} aria-hidden/>{t('Refresh sources','רענון מקורות')}</button>}
  </dialog>
}

export const DataChips=memo(function DataChips({c,locale,disabled,pending}:{
  c:Controller,locale:Locale,disabled:boolean,pending:(active:boolean)=>void
}){
  const he=locale==='he'
  const sources=c.active?.datasets
  const [selected,choose]=useState<DatasetRef>()
  const [refreshState,setRefresh]=useState<'refreshing'|'complete'|'interrupted'>()
  const refreshJob=useRef(false)
  const refreshButton=useRef<HTMLButtonElement>(null)
  async function refresh(){
    if(!sources?.length||!c.manageData||c.busy||disabled||refreshJob.current)return
    refreshJob.current=true
    refreshButton.current?.focus({preventScroll:true})
    setRefresh('refreshing')
    pending(true)
    try{
      setRefresh(await c.manageData({op:'list'})?'complete':'interrupted')
    }catch{setRefresh('interrupted')}
    finally{refreshJob.current=false;pending(false)}
  }
  if(!sources?.length)return null
  const title=he?'פרטי המקור':'Source details'
  const refreshing=refreshState==='refreshing'
  const blocked=disabled||c.busy||refreshing
  return <><CollectionInfo owner={c.active!.id} refs={sources} locale={locale} compact={!!c.active?.messages.length}/>
    {c.manageData&&<div className="sdDataRefresh">
      <button type="button" ref={refreshButton} aria-disabled={blocked} disabled={blocked&&!refreshing}
        onClick={()=>void refresh()}><RefreshCw size={15} aria-hidden/>{he?'רענון מקורות':'Refresh sources'}</button>
      <small role="status" aria-live="polite">{refreshState==='complete'?(he?'רענון המקורות הושלם':'Source refresh completed'):
        refreshState==='interrupted'?(he?'רענון המקורות לא הושלם. אפשר לנסות שוב.':'Source refresh did not complete. Try again.'):null}</small>
    </div>}
    <div className="sdDataChips sdDatasetList" role="group" aria-label={he?'מקורות מקומיים':'Local sources'}>
      {sources.map(d=><div key={d.id}>
        <button type="button" className="sdDataset" aria-haspopup="dialog" title={title+' · '+d.name}
          onClick={()=>choose(d)}>
          <Database size={15} aria-hidden/><bdi dir="auto" title={d.name}>{d.name}</bdi>
          <span>
            {d.files>1&&<small>{fileCount(d.files,locale)}</small>}
            {d.live?<small>{he?'חיבור חי':'Live connection'}</small>:<small dir="auto">{dataSize(d.bytes,locale)}</small>}
            {!!d.skipped&&<small className="sdSkipped">{he?'לא נכללו':'Skipped'} · {dataCount(d.skipped,locale)}</small>}
          </span>
          <ChevronDown size={13} aria-hidden/>
        </button>
        <button type="button" disabled={c.busy} title={he?'ניתוק המקור':'Disconnect source'} aria-label={(he?'ניתוק ':'Disconnect ')+d.name}
          onClick={()=>void c.manageData?.({op:'revoke',sources:[d.id]})}><X size={14}/></button>
      </div>)}
    </div>
    {selected&&sources.includes(selected)&&<SourceDetails source={selected} locale={locale} close={()=>choose(undefined)}
      refresh={c.manageData?()=>void refresh():undefined} refreshDisabled={blocked}/>}
  </>
})
