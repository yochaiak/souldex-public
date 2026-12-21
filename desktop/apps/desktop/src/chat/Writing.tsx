import {useEffect,useMemo,useState} from 'react'
import {Sheet,Presentation,ChevronDown, Download, FileText, FolderOpen, LoaderCircle, X} from 'lucide-react'
import {CopyButton, Markdown} from './Markdown'
import type {Controller, Locale, Message, Writing, WritingFormat} from './kinds'
import {writingBlocks} from './writingFormat'
import './writing.css'
import {OfficePane} from './OfficePane'
import {OfficeSourcePane} from './OfficeSourcePane'
import {officeSourceText,readOfficeSource,usesSourceOfficePreview,type OfficeSource} from './officeSourcePreview'

type Props={doc:Writing,controller:Controller,locale:Locale}

const words={
  en:{open:'Open document',show:'Show in Finder',pdf:'Save as PDF',docx:'Save as Word',
    close:'Close document',copy:'Copy text',version:'Version',from:'from',versions:'Document versions',
    openError:'Couldn’t show the file in Finder.',saveError:'Couldn’t save the copy.'},
  he:{open:'פתיחת המסמך',show:'הצגה ב־Finder',pdf:'שמירה כ־PDF',docx:'שמירה כ־Word',
    close:'סגירת המסמך',copy:'העתקת טקסט',version:'גרסה',from:'על בסיס',versions:'גרסאות המסמך',
    openError:'לא ניתן להציג את הקובץ ב־Finder.',saveError:'לא ניתן לשמור את העותק.'},
}

function detail(doc:Writing){
  const n=doc.bytes
  const size=n<1000?n+' B':n<1_000_000?Math.ceil(n/1000)+' KB':(n/1_000_000).toFixed(1)+' MB'
  return ({pdf:'PDF',docx:'Word · DOCX',pptx:'PowerPoint · PPTX',xlsx:'Excel · XLSX'}[doc.format])+' · '+size
}

function useFileAction({controller,doc,locale}:Props){
  const t=words[locale]
  const [request,set]=useState<{id:string,format:WritingFormat,pending:boolean}>()
  const current=request?.id===doc.id?request:undefined
  const busy=controller.busy||!!current?.pending
  async function reveal(format?:WritingFormat){
    if(busy)return
    const task={id:doc.id,format:format??doc.format,pending:true}
    set(task)
    let ok=false
    try{ok=await controller.revealWriting(doc,format)}
    catch{ /* The same short error covers both native failures and a stale file. */ }
    set(previous=>previous!==task?previous:ok?undefined:{...task,pending:false})
  }
  const Spinner=<LoaderCircle className="sdSpin" size={16} aria-hidden/>
  const show=<button type="button" className="sdWritingShow" title={t.show} aria-label={t.show}
    disabled={busy} onClick={()=>void reveal()}>
    {current?.pending&&current.format===doc.format?Spinner:<FolderOpen size={17} aria-hidden/>}
    <span>{t.show}</span>
  </button>
  const error=current&&!current.pending &&
    <p className="sdWritingError" role="alert">{current.format===doc.format?t.openError:t.saveError}</p>
  return {busy,reveal,show,error,saving:current?.pending&&current.format!==doc.format,Spinner}
}

export function WritingCard(props:Props){
  const {doc,controller,locale}=props
  const t=words[locale]
  const action=useFileAction(props)
  return <div className="sdWritingCard">
    <div className="sdWritingFile">
      <button type="button" className="sdWritingOpen" title={doc.name} aria-label={t.open+' · '+doc.title}
        disabled={controller.busy} onClick={()=>controller.showWriting(doc.id)}>
        <span className="sdWritingIcon" data-format={doc.format}>{doc.format==='xlsx'?<Sheet size={23} aria-hidden/>:doc.format==='pptx'?<Presentation size={23} aria-hidden/>:<FileText size={23} aria-hidden/>}</span>
        <span className="sdWritingCaption"><bdi>{doc.title}</bdi><small dir="ltr">{detail(doc)}</small></span>
      </button>
      {action.show}
    </div>
    {action.error}
  </div>
}

// A conversation may contain several unrelated documents, as well as
// branches with the same title. Only follow IDs in this visible history.
function family(messages:Message[],doc:Writing){
  const roots=new Map<string,string>()
  const all:Writing[]=[]
  for(const m of messages){
    const d=m.writing
    if(!d || m.role!=='assistant'||(m.state&&m.state!=='done')||roots.has(d.id))continue
    roots.set(d.id,d.parent?roots.get(d.parent)??d.parent:d.id)
    all.push(d)
  }
  const root=roots.get(doc.id)
  return all.filter(d=>roots.get(d.id)===root)
}

function copyText(doc:Writing){
  let number=0
  try{
    const paragraphs=writingBlocks(doc.body).map(({kind,text,rows})=>{
      if(kind==='number')return (++number)+'. '+text
      number=0
      if(kind==='bullet')return '• '+text
      if(rows)return rows.map(row=>row.join('\t')).join('\n')
      return text
    })
    const chart=doc.media?.chart
    if(chart)paragraphs.push([chart.title,...chart.labels.map((label,i)=>[label,chart.values[i],chart.unit].join('\t')),
      chart.source].filter(Boolean).join('\n'))
    for(const photo of doc.media?.photos??[])paragraphs.push([photo.title,photo.credit,photo.license,photo.source,photo.licenseUrl].filter(Boolean).join('\n'))
    return [doc.title,...paragraphs].join('\n\n')
  }catch{return doc.title+'\n\n'+doc.body}
}

function useOfficeSource(doc:Writing,allowed:boolean,needed:boolean){
  const [state,set]=useState<{source?:OfficeSource,failed:boolean}>({failed:needed&&!allowed})
  useEffect(()=>{
    if(!needed||!allowed)return
    let current=true
    void readOfficeSource(doc).then(source=>{
      if(current)set({source,failed:false})
    },()=>{
      if(current)set({failed:true})
    })
    return ()=>{current=false}
  },[doc.id,doc.owner,doc.hash,doc.bytes,doc.name,doc.format,allowed,needed])
  return state
}

export function WritingPane(props:Props){
  const {doc,controller}=props
  const allowed=!!controller.active?.messages.some(m=>m.role==='assistant'&&m.writing===doc)
  const key=JSON.stringify([doc.id,doc.owner,doc.hash,doc.bytes,doc.name,doc.format,controller.active?.id,allowed,doc.officePreview])
  return <WritingPaneContent key={key} {...props} allowed={allowed}/>
}

function WritingPaneContent(props:Props&{allowed:boolean}){
  const {doc,controller,locale}=props
  const t=words[locale]
  const messages=controller.active?.messages
  const drafts=useMemo(()=>family(messages??[],doc),[messages,doc])
  const labels=new Map(drafts.map((d,i)=>[d.id,i+1]))
  const sourceMode=usesSourceOfficePreview(doc)
  const checked=useOfficeSource(doc,props.allowed,sourceMode)
  const source=checked.source
  const text=useMemo(()=>sourceMode?(source?(doc.format==='docx'?'':doc.title+'\n\n')+officeSourceText(doc.format,source,locale):''):copyText(doc),
    [doc,locale,sourceMode,source])
  const action=useFileAction(props)
  const other=doc.format==='pdf'?'docx':'pdf'
  const office=doc.format==='pptx'||doc.format==='xlsx'
  const saveLabel=office||sourceMode?(locale==='he'?'שמירת הטקסט כ־PDF':'Save text as PDF'):t[other]
  return <section className="sdWritingPane" aria-label={doc.title}>
    <div className="sdWritingBar">
      {drafts.length>1?<label className="sdWritingPick">
        <span>{t.version} {labels.get(doc.id)}</span><ChevronDown size={14} aria-hidden/>
        <select className="sdWritingDrafts" aria-label={t.versions} value={doc.id} disabled={controller.busy}
          onChange={e=>controller.showWriting(e.target.value)}>
          {drafts.map(d=><option key={d.id} value={d.id}>
            {t.version} {labels.get(d.id)}{d.parent&&labels.has(d.parent)?' · '+t.from+' '+labels.get(d.parent):''} · {d.title} ({d.format.toUpperCase()})
          </option>)}
        </select>
      </label>:<bdi className="sdWritingName" title={doc.name}>{doc.name}</bdi>}
      <div className="sdWritingActions">
        {(!sourceMode||source)&&<CopyButton key={doc.id} locale={locale} text={text} label={t.copy}/>}
        {action.show}
        <button type="button" className="sdWritingSave" aria-label={saveLabel} title={saveLabel}
          disabled={action.busy||sourceMode&&!source} onClick={()=>void action.reveal(other)}>
          {action.saving? action.Spinner:<Download size={16} aria-hidden/>}
          <span>{saveLabel}</span><bdi aria-hidden>{other==='pdf'?'PDF':'Word'}</bdi>
        </button>
        <button type="button" className="sdWritingClose" aria-label={t.close} title={t.close}
          onClick={()=>controller.togglePreview()}><X size={18} aria-hidden/></button>
      </div>
    </div>
    {action.error}
    {sourceMode?<OfficeSourcePane key={doc.id} doc={doc} locale={locale} source={source} failed={checked.failed}/>:
      office?<OfficePane key={doc.id} doc={doc} locale={locale}/>:<div key={doc.id} className="sdWritingScroll" tabIndex={0} role="region" aria-label={doc.title}>
      <article className="sdWritingPaper" dir="auto">
        <h1 dir="auto">{doc.title}</h1>
        <Markdown text={doc.body} locale={locale}/>
      </article>
    </div>}
  </section>
}
