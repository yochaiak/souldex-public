import {canvasPng,pngBytes} from './canvasPng'
import {useMemo,useRef,useState} from 'react'
import {Download,Expand,FolderOpen,LoaderCircle,X} from 'lucide-react'
import {CopyButton} from './Markdown'
import {illustrationSize,illustrationSvg,type Illustration} from './illustration'
import type {Locale} from './kinds'
import {studio,uid} from './tools'
import './illustration.css'

const words={
  en:{kind:'Illustration',expand:'View full size',close:'Close image',save:'Save image',copy:'Copy SVG',
    reveal:'Show in Finder',invalid:'This illustration couldn’t be displayed.',
    failed:'Couldn’t save the image.',missing:'Couldn’t show the saved image.'},
  he:{kind:'איור',expand:'הצגה בגודל מלא',close:'סגירת התמונה',save:'שמירת התמונה',copy:'העתקת SVG',
    reveal:'הצגה ב־Finder',invalid:'לא ניתן להציג את האיור הזה.',
    failed:'לא ניתן לשמור את התמונה.',missing:'לא ניתן להציג את התמונה השמורה.'}
}

type Art={source:string,svg:string,width:number,height:number,title:string,description:string}
type Props={illustration:Illustration,locale:Locale,owner:string}
type Saved={version:string,hash:string}

function render(illustration:Illustration):Art|undefined{
  try{
    // The serializer revalidates the complete scene after loading a chat.
    const svg=illustrationSvg(illustration)
    const {width,height}=illustrationSize(illustration.aspect)
    return {svg,source:'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg),
      width:width*2,height:height*2,title:illustration.title,description:illustration.description}
  }catch{return}
}

async function saveImage(art:Art,id:string):Promise<Saved>{
  const image=new Image()
  image.src=art.source
  await image.decode()
  const canvas=document.createElement('canvas')
  canvas.width=art.width
  canvas.height=art.height
  let png:string
  try{
    const context=canvas.getContext('2d',{alpha:true})
    if(!context)throw Error('illustration_export')
    context.drawImage(image,0,0,art.width,art.height)
    png=await pngBytes(await canvasPng(canvas))
  }finally{canvas.width=canvas.height=0}
  const version=uid()
  const saved=await studio<{name:string,bytes:number,hash:string}>({
    op:'write_image',id,version,title:art.title,png
  })
  if(!/^[a-f0-9]{64}$/.test(saved.hash)||!Number.isSafeInteger(saved.bytes)||saved.bytes<1)
    throw Error('illustration_export')
  const {matches}=await studio<{matches:boolean}>({op:'verify_image',id,version,hash:saved.hash})
  if(matches!==true)throw Error('illustration_export')
  return {version,hash:saved.hash}
}

export function IllustrationView({illustration,locale,owner}:Props){
  const t=words[locale]
  const art=useMemo(()=>render(illustration),[illustration])
  const dialog=useRef<HTMLDialogElement>(null)
  const saving=useRef(false)
  const [active,setActive]=useState(false)
  const [problem,setProblem]=useState('')
  const [saved,setSaved]=useState<Saved&{owner:string,art:Art}>()
  if(!art)return <p className="sdArtError" role="status">{t.invalid}</p>
  const receipt=saved?.owner===owner&&saved.art===art?saved:undefined
  async function perform(){
    if(!art||saving.current)return
    saving.current=true
    setActive(true)
    setProblem('')
    try{
      if(!receipt){
        const result=await saveImage(art,owner)
        setSaved({...result,owner,art})
      }else{
        const {version,hash}=receipt
        const result=await studio<{matches:boolean}>({op:'reveal_image',id:owner,version,hash})
        if(result.matches!==true)throw Error('illustration_missing')
      }
    }catch{
      setProblem(receipt?t.missing:t.failed)
      if(receipt)setSaved(undefined)
    }finally{
      saving.current=false
      setActive(false)
    }
  }
  const Icon=active?LoaderCircle:receipt?FolderOpen:Download
  const action=receipt?t.reveal:t.save
  return <figure className="sdArt" style={{maxWidth:Math.min(680,Math.round(520*art.width/art.height))}}>
    <button className="sdArtOpen" type="button" onClick={()=>dialog.current?.showModal()}
      aria-label={t.expand+' · '+art.title} title={t.expand}>
      <img alt={art.description} src={art.source} width={art.width} height={art.height} decoding="async"/>
      <span><Expand size={17} aria-hidden/></span>
    </button>
    <figcaption>
      <span className="sdArtCaption">
        <strong><bdi>{art.title}</bdi></strong>
        <small>{t.kind} · <bdi dir="ltr">{art.width} × {art.height}</bdi></small>
      </span>
      <div className="sdArtActions">
        <CopyButton text={art.svg} locale={locale} label={t.copy}/>
        <button type="button" className="sdArtSave" onClick={()=>void perform()} disabled={active}
          aria-busy={active} title={receipt?t.reveal:t.save+' · PNG'}>
          <Icon size={16} className={active?'sdSpin':undefined} aria-hidden/>{action}
        </button>
      </div>
    </figcaption>
    {problem&&<p role="alert" className="sdArtError">{problem}</p>}
    <dialog className="sdArtDialog" ref={dialog} aria-label={art.title}
      onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close()}}>
      <img src={art.source} alt={art.description} decoding="async"/>
      <button type="button" aria-label={t.close} onClick={()=>dialog.current?.close()}><X size={20} aria-hidden/></button>
    </dialog>
  </figure>
}
