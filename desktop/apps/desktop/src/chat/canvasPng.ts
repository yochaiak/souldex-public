import {boundedSize,maxPngBytes} from './imageEditSource'

// Desktop WebKit's PNG encoder can change colour type or append auxiliary
// chunks. Serialize the final pixels as a single canonical RGBA image for
// the strict native validator. Never copy metadata from the original file.
const table=Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=n&1?0xedb88320^(n>>>1):n>>>1
  return n>>>0
})

function chunk(type:string,data:Uint8Array){
  const bytes=new Uint8Array(data.length+12)
  const view=new DataView(bytes.buffer)
  view.setUint32(0,data.length)
  for(let i=0;i<4;i++)bytes[4+i]=type.charCodeAt(i)
  bytes.set(data,8)
  let crc=0xffffffff
  for(let i=4;i<bytes.length-4;i++)crc=table[(bytes[i]^crc)&255]^(crc>>>8)
  view.setUint32(bytes.length-4,crc^0xffffffff)
  return bytes
}

export async function canvasPng(canvas:HTMLCanvasElement,signal?:AbortSignal){
  const {width,height}=canvas
  signal?.throwIfAborted()
  if(!boundedSize(width,height))throw Error('size')
  const context=canvas.getContext('2d')
  if(!context)throw Error('canvas')
  const header=new Uint8Array(13)
  const info=new DataView(header.buffer)
  info.setUint32(0,width)
  info.setUint32(4,height)
  header.set([8,6],8)
  const parts:BlobPart[]=[new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header)]
  const stride=width*4
  const rows=Math.max(1,Math.floor(262144/(stride+1)))
  let y=0
  // Bound the extra uncompressed allocation to a strip of rows. PNG's
  // Sub filter improves compression of photographs and preserves alpha.
  const stream=new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller){
      signal?.throwIfAborted()
      const count=Math.min(rows,height-y)
      const pixels=context.getImageData(0,y,width,count).data
      const data=new Uint8Array((stride+1)*count)
      let k=0
      for(let row=0;row<count;row++){
        data[k++]=1
        const start=row*stride
        for(let j=0;j<stride;j++)data[k++]=pixels[start+j]-(j<4?0:pixels[start+j-4])
      }
      controller.enqueue(data)
      y+=count
      if(y===height)controller.close()
    }
  })
  const reader=stream.pipeThrough(new CompressionStream('deflate'),{signal}).getReader()
  let size=45
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(!value.length)continue
      size+=value.length+12
      if(size>maxPngBytes||parts.length>=8192)throw Error('size')
      parts.push(chunk('IDAT',value))
    }
  }finally{
    await reader.cancel().catch(()=>{})
  }
  signal?.throwIfAborted()
  parts.push(chunk('IEND',new Uint8Array()))
  return new Blob(parts,{type:'image/png'})
}

export function pngBytes(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const file=new FileReader()
    file.onerror=()=>reject(Error('encode'))
    file.onload=()=>{
      const value=file.result,prefix='data:image/png;base64,'
      if(typeof value!=='string'||!value.startsWith(prefix)||value.length-prefix.length!==Math.ceil(blob.size/3)*4)
        return reject(Error('encode'))
      resolve(value.slice(prefix.length))
    }
    file.readAsDataURL(blob)
  })
}
