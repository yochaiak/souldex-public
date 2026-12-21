import {studio,uid} from './tools'
import {publicAddress} from './researchIntent'

export type Photo={title:string,source:string,credit:string,license:string,licenseUrl:string,data:string,width:number,height:number}

// Recheck stored messages as well as fresh IPC responses. Only JPEG bytes
// can be used as image sources. Attribution URLs are separate user actions.
export function usablePhoto(photo:Photo):boolean{
  if(!photo||![photo.title,photo.credit,photo.license,photo.licenseUrl,photo.source].every(
      s=>typeof s==='string'&&s.length<2048&&!/\p{C}/u.test(s))||!photo.title.trim())return false
  return /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/u.test(photo.source)&&!!publicAddress(photo.source)&&
    /^https:\/\/creativecommons\.org\/(?:licenses\/by(?:-sa)?|publicdomain\/(?:zero|mark))\/[1-4]\.[05]\/(?:[a-z-]+\/)?$/u.test(photo.licenseUrl)&&
    (/^(?:Public domain|CC0)$/u.test(photo.license)||(/^CC BY(?:-SA)? [1-4]\.[05]$/u.test(photo.license)&&!!photo.credit))&&
    [photo.width,photo.height].every(n=>Number.isSafeInteger(n)&&n>=120&&n<=1920)&&
    photo.width*photo.height<=1_800_000&&typeof photo.data==='string'&&photo.data.length<=1024*1024&&
    /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(photo.data)
}

export async function findPhoto(topic:string,signal:AbortSignal,index=0){
  signal.throwIfAborted()
  const id=uid()
  const stop=()=>void studio({op:'web_stop',id}).catch(()=>{})
  signal.addEventListener('abort',stop,{once:true})
  try{
    const result=await studio<Photo>({op:index===1?'web_photo_2':'web_photo',id,value:topic})
    signal.throwIfAborted()
    return usablePhoto(result)?result:undefined
  }catch{signal.throwIfAborted();return}
  finally{signal.removeEventListener('abort',stop)}
}
