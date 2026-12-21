import {useState} from 'react'
import {FolderOpen} from 'lucide-react'
import {type ImageEdit,revealEdit,validEdit} from './imageEdit'
import {previewUrl} from './imageEditSource'
import type {Locale} from './kinds'
import './illustration.css'

export function ImageEditView({edit,locale}:{edit:ImageEdit,locale:Locale}){
  const [busy,setBusy]=useState(false)
  const [missing,setMissing]=useState(false)
  const he=locale==='he'
  if(!validEdit(edit))return <p role="status">{he?'לא ניתן לאמת את פרטי הקובץ.':'The file details could not be verified.'}</p>
  const preview=previewUrl(edit)
  async function show(){
    if(busy)return
    setBusy(true)
    try{setMissing(!(await revealEdit(edit)))}
    catch{setMissing(true)}
    finally{setBusy(false)}
  }
  return <figure className="sdArt" style={{maxWidth:Math.min(560,Math.max(240,450*edit.width/edit.height))}}>
    {preview&&<img src={preview} alt={edit.name} decoding="async" style={{display:'block',width:'100%',
      objectFit:'contain',maxHeight:480,borderRadius:'16px 16px 0 0'}}/>}
    <figcaption>
      <span className="sdArtCaption">
        <strong><bdi>{edit.name}</bdi></strong>
        <small>{edit.generatedBy?(he?'נוצר מקומית':'Generated locally')+' · FLUX.2 Klein 4B · PNG':
          edit.previewOnly?(he?'עותק מתצוגה מקדימה':'From preview'):'PNG'} · <bdi dir="ltr">{edit.width} × {edit.height} px</bdi></small>
      </span>
      <button type="button" className="sdArtSave" onClick={()=>void show()} disabled={busy} aria-busy={busy}>
        <FolderOpen size={16}/>{he?'הצגה ב־Finder':'Show in Finder'}
      </button>
    </figcaption>
    {missing&&<p role="alert" className="sdArtError">{he?'הקובץ חסר או השתנה.':'The saved image is missing or has changed.'}</p>}
  </figure>
}
