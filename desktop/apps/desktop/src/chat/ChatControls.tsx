import { useLayoutEffect, useRef, type ReactNode, memo } from 'react'
import { FileText, FileVideo, X } from 'lucide-react'
import { fileSize,previewImage } from './files'
import {pdfReadFor} from './pdfRead'
import {videoReadFor} from './videoAttachment'
import {transcriptReadFor} from './recordingDraft'
import {previewUrl} from './imageEditSource'
import type { Attachment } from './kinds'
import type { Voice } from './voice'
import './attachments.css'

export function SymbolMark() {
  return <svg className="sdMark" width="50" height="50" viewBox="-26 -26 52 52" aria-hidden="true">
    {[0,45,90,135,180,225,270,315].map(angle =>
      <path key={angle} transform={'rotate('+angle+')'} d="M-2 2 C-20 -8 -6 -27 1 -23 C9 -19 12 -8 2 2"
        stroke="currentColor" fill="none" strokeWidth="1.6" strokeLinecap="round"/>)}
  </svg>
}

export function Modal({title,t,close,children,kind=''}:{
  title:string; t:Voice; close:()=>void; children:ReactNode; kind?:string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-focus]')?.focus()
    return ()=>dialog.close()
  },[])
  return <dialog className={'sdModal '+kind} aria-label={title} ref={ref}
    onCancel={event=>{event.preventDefault(); close()}}
    onClick={event=>{
      if (event.currentTarget!==event.target) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX<rect.left || event.clientX>rect.right ||
          event.clientY<rect.top || event.clientY>rect.bottom) close()
    }}>
    {kind!=='sdDrawer' && <div className="sdModalTitle">
      <h2 dir="auto">{title}</h2>
      <button type="button" aria-label={t.close} title={t.close} onClick={close}><X size={18}/></button>
    </div>}
    {children}
  </dialog>
}

const FileCaption=memo(function FileCaption({item,t}:{item:Attachment,t:Voice}){
  const count=item.format==='pdf'||item.format==='xlsx'||item.format==='pptx'?item.text.split('\f').length:0
  const unit=item.format==='xlsx'?[t.sheetOne,t.sheetMany]:item.format==='pptx'?[t.slideOne,t.slideMany]:[t.pageOne,t.pageMany]
  const label=item.format&&({pdf:'PDF',docx:'Word',xlsx:'Excel',pptx:'PowerPoint',image:t.image,video:t.video,transcript:t.transcript})[item.format]
  const pdfRead=pdfReadFor(item)
  const videoRead=videoReadFor(item)
  const transcriptRead=transcriptReadFor(item)
  return <span className="sdAttachmentText">
    <bdi>{item.name}</bdi>
    <small>
      {item.format&&<><bdi>{label}</bdi> · </>}
      {count>0&&<>{count===1?unit[0]:count+' '+unit[1]} · </>}
      {videoRead&&<>{videoRead.frames.length===1?t.videoFrameOne:videoRead.frames.length+' '+t.videoFrames} · </>}
      {transcriptRead&&<>{transcriptRead.cues.length===1?t.transcriptSegmentOne:transcriptRead.cues.length+' '+t.transcriptSegments} · </>}
      <bdi dir="ltr">{fileSize(item)}</bdi>
    </small>
    {pdfRead&&<small>
      {pdfRead.ocrPages.length>0&&(pdfRead.ocrPages.length===1?t.ocrPageOne:pdfRead.ocrPages.length+' '+t.ocrPages)}
      {pdfRead.ocrPages.length>0&&pdfRead.noTextPages.length>0&&' · '}
      {pdfRead.noTextPages.length>0&&(pdfRead.noTextPages.length===1?t.noTextPageOne:pdfRead.noTextPages.length+' '+t.noTextPages)}
    </small>}
  </span>
})

export function Files({items,t,open,remove,disabled}:{
  items?:Attachment[]; t:Voice; open:(f:Attachment)=>void; remove?:(i:number)=>void; disabled?:boolean
}) {
  if (!items?.length) return null
  return <div className="sdFiles" role="group" aria-label={t.files}>
    {items.map((item,i)=>{
      const sampled=videoReadFor(item)?.frames[0]
      const preview=sampled?previewUrl(sampled):previewImage(item)
      return <div className="sdChip" key={i} data-format={item.format??'text'}>
      <button className="sdAttachmentOpen" type="button" onClick={()=>open(item)} title={item.name}
        aria-label={t.openFile+' '+item.name}>
        {preview?<img width={38} height={38} src={preview} alt=""/>:item.format==='video'?<FileVideo size={19} aria-hidden/>:<FileText size={19} aria-hidden/>}
        <FileCaption item={item} t={t}/>
      </button>
      {remove && <button type="button" disabled={disabled} title={t.removeFile}
        aria-label={t.removeFile+' '+item.name} onClick={()=>remove(i)}><X size={14}/></button>}
    </div>})}
  </div>
}
