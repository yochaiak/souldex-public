import {createIllustration,type Illustration} from './illustration'
import {findPhoto,type Photo} from './commons'
import {photoQuery,visualIntent,explicitImageGeneration} from './visualIntent'
import {generateLocalImage,preferLocalImage,type ImageDiscovery} from './generatedImage'
import type {ImageEdit} from './imageEdit'
import type {Locale,Message} from './kinds'
import type {Turn} from './pantheon'

type Hooks={
  signal:AbortSignal
  phase:(text:string)=>void
  ui:(en:string,he:string)=>string
  call:(purpose:'illustration',turns:Turn[])=>Promise<string>
  modelAvailable?:boolean
  owner?:string
  imageStatus?:ImageDiscovery
  selected?:'draw'|'photo'
}
export async function visualTurn(messages:Message[],locale:Locale,h:Hooks,selected=h.selected):
  Promise<{content:string,illustration?:Illustration,photo?:Photo,imageEdit?:ImageEdit}|undefined>{
  const last=messages.at(-1)
  if(!last)return
  const intent=visualIntent(last,messages.at(-2),selected)
  if(!intent)return
  const t=(en:string,he:string)=>locale==='he'?he:en
  const blocked=t('I can help with a non-explicit illustration.','אפשר ליצור כאן איור ללא תוכן מיני או עירום.')
  const {signal,phase,ui}=h
  signal.throwIfAborted()
  if(intent.kind==='unsafe')return {content:blocked}
  if(preferLocalImage(h.imageStatus)&&explicitImageGeneration(messages)){
    const status=h.imageStatus
    if(!status||status==='unknown'||!h.owner)return {content:t('I couldn’t check the local image model. Try the request again.','לא הצלחתי לבדוק את מודל התמונות המקומי. נסו את הבקשה שוב.')}
    if(!status.installed)return {content:t('The local image pack is incomplete or changed. Review Local models.','חבילת התמונות המקומית חסרה או השתנתה. בדקו את ניהול המודלים המקומיים.')}
    if(!status.runtimeCandidate)return {content:t('The compatible local image runtime is unavailable. Review Local models.','המנוע המקומי המתאים ליצירת תמונות אינו זמין. בדקו את ניהול המודלים המקומיים.')}
    return generateLocalImage(h.owner,last,locale,h,status.ready)
  }
  let note=''
  if(intent.kind==='photo'){
    // A model can request a tool, never supply its network arguments.
    // Require the same publicly visible topic as the composer preview.
    const query=photoQuery(messages)
    if(query){
      phase(ui('Looking for a picture on Wikimedia Commons','חיפוש תמונה בוויקישיתוף'))
      const photo=await findPhoto(query,signal)
      signal.throwIfAborted()
      if(photo)return {content:intent.generate?t('I found an existing photograph on Wikimedia Commons.','מצאתי צילום קיים בוויקישיתוף.'):'',photo}
    }
    if(!intent.allowDrawing||h.modelAvailable===false)return {content:query?
      t('I couldn’t retrieve a matching photograph with attribution.','לא הצלחתי למצוא צילום מתאים עם ייחוס למקור.'):
      t('I kept this request offline. I can draw locally or look up a photograph of a public subject.',
        'השארתי את הבקשה במחשב. אפשר ליצור איור מקומי או לחפש צילום של נושא ציבורי.')}
    note=query?t('I couldn’t retrieve a suitable picture, so I drew this locally.',
      'לא מצאתי תמונה מתאימה, אז יצרתי איור מקומי.'):t('I drew this locally.','יצרתי את האיור במחשב.')
  }
  if(h.modelAvailable===false)return {content:t('The local drawing model is unavailable.','מודל האיור המקומי אינו זמין.')}
  phase(ui('Drawing your illustration','יצירת האיור'))
  try{
    const illustration=await createIllustration(last.content,h.call,signal,intent.kind==='draw'?intent.previous:undefined)
    signal.throwIfAborted()
    return {content:note,illustration}
  }catch(error){
    signal.throwIfAborted()
    if(error instanceof Error&&error.message==='illustration_unsafe')return {content:blocked}
    throw error
  }
}
