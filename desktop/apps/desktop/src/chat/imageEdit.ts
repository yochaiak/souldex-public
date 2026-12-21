import {pngBytes} from './canvasPng'
import type {Locale,Message} from './kinds'
import {studio,uid} from './tools'
import {rasterFor,maxPngBytes,boundedSize,retainRaster} from './imageEditSource'
import {editRequest,type Operation} from './imageEditOps'
import {renderEdit} from './imageEditCanvas'

type Hooks={signal:AbortSignal,phase:(s:string)=>void,ui:(en:string,he:string)=>string}
export type ImageEdit={owner:string,version:string,hash:string,name:string,bytes:number,
  width:number,height:number,thumbnail?:string,previewOnly:boolean,generatedBy?:'x/flux2-klein:4b'}
type Result={content:string,imageEdit?:ImageEdit}
type Source={name:string,thumbnail?:string}

function request(messages:Message[]){
  const last=messages.at(-1)
  if(!last||last.role!=='user'||last.mode==='build'||last.mode==='chat')return
  const steps=editRequest(last.content)
  if(!steps)return
  const previous=messages.at(-2)
  let files:Source[]=(last.attachments??[]).filter(f=>f.format==='image')
  if(!last.attachments?.length&&previous?.role==='assistant'&&previous.state==='done'){
    if(previous.imageEdit)files=[previous.imageEdit]
    else if(previous.sources?.some(s=>s.format==='image'))files=messages.at(-3)?.attachments?.filter(f=>f.format==='image')??[]
  }
  if(!files.length)return
  return {last,steps,source:files.length===1?files[0]:undefined}
}

export function imageEditIntent(messages:Message[]){return !!request(messages)}

export function validEdit(value:ImageEdit){
  return !!value&&/^[a-f0-9]{32}$/.test(value.owner)&&/^[a-f0-9]{32}$/.test(value.version)&&
    /^[a-f0-9]{64}$/.test(value.hash)&&typeof value.name==='string'&&value.name.length<=200&&
    /^[^/\\\p{C}]+\.png$/u.test(value.name)&&Number.isSafeInteger(value.bytes)&&value.bytes>0&&
    value.bytes<=maxPngBytes&&boundedSize(value.width,value.height)&&
    (value.generatedBy===undefined||value.generatedBy==='x/flux2-klein:4b'&&value.width===512&&value.height===512&&!value.previewOnly)
}
export async function revealEdit(edit:ImageEdit){
  if(!validEdit(edit))return false
  const result=await studio<{matches:boolean}>({op:'reveal_image',id:edit.owner,version:edit.version,hash:edit.hash})
  return result?.matches===true
}

function summary(steps:Operation[],he:boolean){
  return steps.map(op=>{
    if(op.kind==='gray')return he?'גווני אפור':'Grayscale'
    if(op.kind==='mirror')return op.vertical?(he?'היפוך אנכי':'Vertical flip'):(he?'היפוך אופקי':'Horizontal flip')
    if(op.kind==='crop')return he?'חיתוך':'Crop'
    if(op.kind==='resize')return he?'שינוי גודל':'Resize'
    return op.degrees===180?'180°':op.degrees===90?(he?'90° ימינה':'90° clockwise'):(he?'90° שמאלה':'90° counterclockwise')
  }).join(' · ')
}

// The same turn can reach both planning and execution. Coalesce it by
// message identity and never retry a write whose receipt is uncertain.
const pending=new WeakMap<Message,{owner:string,content:string,result:Promise<Result>}>()
export async function editImageTurn(owner:string,messages:Message[],locale:Locale,h:Hooks):Promise<Result|undefined>{
  const plan=request(messages)
  if(!plan)return
  const {last,steps,source}=plan
  const {phase,ui,signal}=h
  signal.throwIfAborted()
  const he=locale==='he',t=(en:string,heb:string)=>he?heb:en
  if(!source)return {content:t('Attach one image so I can tell which original to edit.','יש לצרף תמונה אחת כדי שאדע איזו תמונה לערוך.')}
  if(!steps.length)return {content:t(
    'I couldn’t apply that whole edit. I can rotate by quarter turns, mirror, crop, resize or convert to grayscale. Please specify the direction or dimensions.',
    'לא ניתן לבצע את כל העריכה שביקשת. אפשר לסובב בכפולות של 90°, להפוך אופקית או אנכית, לחתוך, לשנות גודל או להמיר לגווני אפור. יש לציין כיוון או מידות.')}
  const existing=pending.get(last)
  if(existing?.owner===owner&&existing.content===last.content)return existing.result
  const input=rasterFor(source)
  if(!input)return {content:t('Attach a still image up to 8192 pixels per side and 16 megapixels for editing.',
    'לעריכה יש לצרף תמונה ללא הנפשה, עד 8192 פיקסלים בכל צד ועד 16 מגה־פיקסל.')}
  async function perform():Promise<Result>{
    phase(ui('Editing the image on this device','עריכת התמונה במחשב'))
    let writing=false
    try{
      const raster=await renderEdit(input!,steps,signal)
      const png=await pngBytes(raster.blob)
      signal.throwIfAborted()
      const title=Array.from(source!.name.replace(/\.[^.]+$/u,'')).slice(0,70).join('')+(he?' עריכה':' edited')
      const version=uid()
      phase(ui('Saving a separate PNG','שמירת קובץ PNG נפרד'))
      writing=true
      const saved=await studio<{name:string,bytes:number,hash:string}>({op:'write_image',id:owner,version,title,png})
      const {width,height,thumbnail,previewOnly}=raster
      const imageEdit:ImageEdit={owner,version,name:saved.name,hash:saved.hash,bytes:saved.bytes,width,height,thumbnail,previewOnly}
      if(!validEdit(imageEdit)||saved.bytes!==raster.blob.size)throw Error('receipt')
      const check=await studio<{matches:boolean}>({op:'verify_image',id:owner,version,hash:saved.hash})
      if(check?.matches!==true)throw Error('receipt')
      signal.throwIfAborted()
      retainRaster(imageEdit,raster)
      const details=summary(steps,he)+' · '+width+' × '+height+' px'
      const note=previewOnly?t(
        'Only the saved preview was available. I edited that lower-resolution copy. Reattach the original to edit at full resolution.',
        'רק התצוגה המקדימה הייתה זמינה, ולכן נערך עותק ברזולוציה נמוכה. לעריכה בגודל מלא יש לצרף את המקור מחדש.'):
        t('I saved a new PNG. The original is unchanged.','שמרתי קובץ PNG חדש. התמונה המקורית נשארה ללא שינוי.')
      return {content:details+'\n\n'+note,imageEdit}
    }catch(error){
      signal.throwIfAborted()
      if(writing)return {content:t('I couldn’t verify the saved image. The original is unchanged.',
        'לא הצלחתי לאמת את הקובץ שנשמר. התמונה המקורית נשארה ללא שינוי.')}
      const reason=error instanceof Error?error.message:''
      if(input!.previewOnly)return {content:t('Only the preview is available. Reattach the original to apply this edit accurately.',
        'רק התצוגה המקדימה זמינה. יש לצרף את המקור מחדש כדי לבצע את העריכה במדויק.')}
      if(reason==='crop')return {content:t('That crop goes beyond the image. Use a smaller area within its edges.',
        'החיתוך חורג מגבולות התמונה. יש לבחור שטח קטן יותר בתוך התמונה.')}
      if(reason==='size')return {content:t('That size cannot be exported. Choose smaller, positive pixel dimensions.',
        'לא ניתן לייצא במידות האלה. יש לבחור מידות חיוביות וקטנות יותר בפיקסלים.')}
      return {content:t('I couldn’t decode or edit this image. Please attach a still PNG or JPEG.',
        'לא הצלחתי לקרוא או לערוך את התמונה. יש לצרף תמונת PNG או JPEG ללא הנפשה.')}
    }
  }
  const result=perform()
  pending.set(last,{owner,content:last.content,result})
  return result
}
