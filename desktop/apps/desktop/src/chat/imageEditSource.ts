// Original bytes are never properties of a message. This short-lived
// cache is keyed by the in-memory attachment object and capped across chats.
const MiB=1024*1024
export const pixelBudget=16_777_216
export const edge=8192
export const maxPngBytes=25*MiB/4*3
export const boundedSize=(width:number,height:number)=>Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&
  width>0&&height>0&&width<=edge&&height<=edge&&width*height<=pixelBudget
export type Raster={blob:Blob,width:number,height:number,previewOnly:boolean}
const live=new WeakMap<object,Raster>()
let queue:{key:WeakRef<object>,size:number}[]=[]

export function retainRaster(key:object,item:Raster){
  if(!boundedSize(item.width,item.height)||item.blob.size>maxPngBytes)return
  queue=queue.filter(x=>x.key.deref()&&x.key.deref()!==key)
  let bytes=queue.reduce((sum,x)=>sum+x.size,item.blob.size)
  while(queue.length&&(queue.length>=6||bytes>24*MiB)){
    const first=queue.shift()!
    const old=first.key.deref()
    if(old)live.delete(old)
    bytes-=first.size
  }
  live.set(key,item)
  queue.push({key:new WeakRef(key),size:item.blob.size})
}

// Validate the first JPEG frame before allowing WebKit to allocate its
// bitmap. This also applies to a reloaded thumbnail from the local history.
function jpegSize(bytes:Uint8Array){
  const n=bytes.length
  if(n<14||bytes[0]!==255||bytes[1]!==216||bytes[n-2]!==255||bytes[n-1]!==217)return
  const word=(i:number)=>bytes[i]*256+bytes[i+1]
  let i=2,frame:{width:number,height:number}|undefined
  for(let k=0;k<128&&i+4<n;k++){
    if(bytes[i++]!==255)return
    while(bytes[i]===255)i++
    const marker=bytes[i++],len=word(i)
    if(len<2||i+len>n)return
    if(marker===218)return frame
    if(marker>=192&&marker<=207&&![196,200,204].includes(marker)){
      if(frame||![192,193,194].includes(marker)||len<11||bytes[i+2]!==8)return
      const height=word(i+3),width=word(i+5),channels=bytes[i+7]
      if(!boundedSize(width,height)||len!==8+channels*3||![1,3,4].includes(channels))return
      frame={width,height}
    }
    i+=len
  }
}

const previews=new WeakMap<object,{encoded:string,width:number,height:number}>()
function thumbnail(ref:{thumbnail?:string}){
  const data=ref.thumbnail
  if(!data||typeof data!=='string'||data.length>240*1024||data.length%4)return
  const cached=previews.get(ref)
  if(cached?.encoded===data)return cached
  if(!/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(data))return
  try{
    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0))
    const size=jpegSize(bytes)
    if(!size||Math.max(size.width,size.height)>560)return
    const source={...size,encoded:data}
    previews.set(ref,source)
    return source
  }catch{return}
}
export const previewUrl=(ref:{thumbnail?:string})=>thumbnail(ref)?'data:image/jpeg;base64,'+ref.thumbnail:undefined
export function rasterFor(ref:{thumbnail?:string}):Raster|undefined{
  const original=live.get(ref)
  if(original)return original
  const preview=thumbnail(ref)
  if(!preview)return
  const {width,height,encoded}=preview
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
  return {width,height,blob:new Blob([bytes],{type:'image/jpeg'}),previewOnly:true}
}

// This is called only after the local ImageIO reader validates the single
// still frame. File names and browser-reported MIME types are not trusted.
export function retainOriginal(ref:object,raw:ArrayBuffer,width:number,height:number){
  if(raw.byteLength>12*MiB||!boundedSize(width,height))return
  const data=new Uint8Array(raw),view=new DataView(raw)
  let type:string
  if(data[0]===255&&data[1]===216){
    const size=jpegSize(data)
    if(!size||!(size.width===width&&size.height===height||size.width===height&&size.height===width))return
    type='image/jpeg'
  }else if(data.length>=24&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a){
    const w=view.getUint32(16),h=view.getUint32(20)
    if(view.getUint32(12)!==0x49484452||!boundedSize(w,h)||!(width===w&&height===h||width===h&&height===w))return
    type='image/png'
  }else if(data.length>=16&&view.getUint32(0)===0x52494646&&view.getUint32(8)===0x57454250)type='image/webp'
  else if(data.length>=16&&view.getUint32(4)===0x66747970)type='image/heic'
  else return
  retainRaster(ref,{blob:new Blob([raw],{type}),width,height,previewOnly:false})
}
