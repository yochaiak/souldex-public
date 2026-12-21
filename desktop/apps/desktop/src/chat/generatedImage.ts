import type {Locale,Message} from './kinds'
import {validEdit,type ImageEdit} from './imageEdit'
import {retainRaster,type Raster} from './imageEditSource'
import {rasterPreview} from './imageEditCanvas'
import {studio,uid} from './tools'

const MODEL='x/flux2-klein:4b'
type Hooks={signal:AbortSignal,phase:(text:string)=>void,ui:(en:string,he:string)=>string}
type Result={content:string,imageEdit?:ImageEdit}
type Generation={error?:string,errorStage?:string,phaseProgress?:number,cancelled?:boolean,probed?:boolean,ready?:boolean,model?:string,png?:string,sha256?:string}
export type ImageStatus={present:boolean,installed:boolean,runtimeCandidate:boolean,ready:boolean,plan?:'sequential'|'streaming'}
export type ImageDiscovery=ImageStatus|'unknown'
const pending=new WeakMap<Message,{owner:string,result:Promise<Result>}>()

export async function localImageStatus(locale:Locale):Promise<ImageStatus>{
  const result=await studio<ImageStatus>({op:'local_models',action:'image_status',locale})
  if(!result||typeof result.present!=='boolean'||typeof result.installed!=='boolean'||
    typeof result.runtimeCandidate!=='boolean'||typeof result.ready!=='boolean'||
    result.installed&&!result.present||result.runtimeCandidate&&!result.installed||
    result.ready&&!result.runtimeCandidate||result.plan!==undefined&&result.plan!=='sequential'&&result.plan!=='streaming')throw Error('image_status')
  return result
}

// An unsuccessful native discovery cannot silently grant an online lookup.
export const preferLocalImage=(status?:ImageDiscovery)=>status==='unknown'||status?.present===true

export async function generateLocalImage(owner:string,last:Message,locale:Locale,h:Hooks,ready:boolean):Promise<Result>{
  const previous=pending.get(last)
  if(previous?.owner===owner)return previous.result
  const t=(en:string,he:string)=>locale==='he'?he:en
  const {signal,phase,ui}=h
  signal.throwIfAborted()
  const prompt=last.content.trim()
  if(new TextEncoder().encode(prompt).length>2048)return {content:t('Describe the image in a shorter prompt to generate it locally.','תארו את התמונה בבקשה קצרה יותר כדי ליצור אותה במחשב.')}
  const task=(async():Promise<Result>=>{
    const job=uid()
    const stop=()=>void studio({op:'local_models',action:'image_cancel',locale,job}).catch(()=>{})
    signal.addEventListener('abort',stop,{once:true})
    try{
      const action=ready?'image_generate':'image_probe'
      phase(ready?ui('Generating an image on this Mac','יצירת תמונה במחשב'):
        ui('Verifying the local model and generating your image','אימות המודל המקומי ויצירת התמונה המבוקשת'))
      const reply=await studio<Generation>({op:'local_models',action,locale,job,prompt})
      signal.throwIfAborted()
      if(reply.cancelled)throw Error('image_cancelled')
      if(reply.error){
        const progress=reply.phaseProgress
        if(reply.error==='pressure'&&typeof progress==='number'&&Number.isInteger(progress)&&progress>=1&&progress<=138){
          const stage=progress>=138?'finalize':progress>=136?'decode':progress>=30?'denoise':'encode'
          throw Error('image_pressure_'+stage)
        }
        throw Error(reply.error==='timeout'&&reply.errorStage==='startup'?'image_startup_timeout':reply.error)
      }
      if(reply.probed!==true||reply.ready!==true||reply.model!==MODEL||typeof reply.png!=='string'||
        reply.png.length>2*1024*1024||!/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(reply.png)||
        typeof reply.sha256!=='string'||!/^[a-f0-9]{64}$/.test(reply.sha256))throw Error('receipt')
      const raster:Raster={width:512,height:512,previewOnly:false,
        blob:new Blob([Uint8Array.from(atob(reply.png),c=>c.charCodeAt(0))],{type:'image/png'})}
      const thumbnail=await rasterPreview(raster,signal)
      if(!thumbnail)throw Error('preview')
      signal.throwIfAborted()
      const version=uid()
      phase(ui('Saving the generated PNG','שמירת תמונת PNG שנוצרה'))
      // Preserve the native normalized image bytes. The owner-scoped file
      // receipt must match the native generation digest and its exact size.
      const saved=await studio<{name:string,bytes:number,hash:string}>({op:'write_image',id:owner,version,
        title:t('Generated image','תמונה שנוצרה'),png:reply.png})
      const imageEdit:ImageEdit={owner,version,name:saved.name,hash:saved.hash,bytes:saved.bytes,
        width:512,height:512,thumbnail,previewOnly:false,generatedBy:MODEL}
      if(!validEdit(imageEdit)||saved.hash!==reply.sha256||saved.bytes!==raster.blob.size)throw Error('receipt')
      const verified=await studio<{matches:boolean}>({op:'verify_image',id:owner,version,hash:saved.hash})
      if(verified?.matches!==true)throw Error('receipt')
      signal.throwIfAborted()
      retainRaster(imageEdit,raster)
      return {content:t('I generated and saved this image on this Mac.','יצרתי ושמרתי את התמונה במחשב הזה.'),imageEdit}
    }catch(error){
      signal.throwIfAborted()
      const key=error instanceof Error?error.message:String(error)
      return {content:key==='image_unverified'?
        t('The local image model must be verified again. Try another image request to recheck it.','יש לאמת מחדש את מודל התמונות המקומי. נסו בקשת תמונה נוספת כדי לבדוק אותו.'):
        key==='runtime'||key==='integrity'||key==='storage'?
        t('The local image model or runtime could not be verified. Review Local models.','לא ניתן היה לאמת את מודל התמונות או המנוע המקומי. בדקו את ניהול המודלים המקומיים.'):
        key==='image_pressure_encode'?
        t('Local image generation reached this Mac’s memory budget while encoding the prompt.','יצירת התמונות הגיעה לתקציב הזיכרון של המחשב במהלך קידוד הבקשה.'):
        key==='image_pressure_denoise'?
        t('Local image generation reached this Mac’s memory budget while constructing the image.','יצירת התמונות הגיעה לתקציב הזיכרון של המחשב במהלך בניית התמונה.'):
        key==='image_pressure_decode'?
        t('Local image generation reached this Mac’s memory budget while decoding the image.','יצירת התמונות הגיעה לתקציב הזיכרון של המחשב במהלך פענוח התמונה.'):
        key==='image_pressure_finalize'?
        t('Local image generation reached this Mac’s memory budget after decoding, before the image could be verified and saved.','יצירת התמונה הגיעה לתקציב הזיכרון של המחשב לאחר הפענוח, לפני שניתן היה לאמת ולשמור אותה.'):
        key==='pressure'?
        t('Local image generation could not stay within this Mac’s memory budget. Try again if more memory becomes available.','לא ניתן היה ליצור את התמונה במסגרת תקציב הזיכרון של המחשב. נסו שוב כשיתפנה זיכרון.'):
        key==='data_busy'||key==='runtime_busy'?
        t('The device is busy. Try the local image generation again later.','המכשיר עמוס. נסו שוב ליצור תמונה מקומית מאוחר יותר.'):
        key==='disk'?t('Local image generation requires at least 20 GiB of free storage.','ליצירת תמונה מקומית נדרשים לפחות 20 GiB אחסון פנוי.'):
        key==='image_startup_timeout'?t('Local image generation timed out while starting its graphics runtime.','תם הזמן שהוקצב להפעלת מנוע הגרפיקה המקומי.'):
        key==='timeout'?t('The local image generator did not finish within its time limit.','מנוע יצירת התמונות המקומי לא סיים בזמן שהוקצב.'):
        key==='image_cancelled'?t('Local image generation was cancelled.','יצירת התמונה המקומית בוטלה.'):
        t('I couldn’t finish and verify the local image.','לא הצלחתי להשלים ולאמת את התמונה המקומית.')}
    }finally{signal.removeEventListener('abort',stop)}
  })()
  pending.set(last,{owner,result:task})
  return task
}
