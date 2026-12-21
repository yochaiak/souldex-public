import {canvasPng} from './canvasPng'
import type {Operation} from './imageEditOps'
import {boundedSize,maxPngBytes,type Raster} from './imageEditSource'

type Size={width:number,height:number}
type Frame=Size&{x:number,y:number}
function divisor(a:number,b:number):number{return b?divisor(b,a%b):a}

function next({width:w,height:h}:Size,op:Operation):Frame{
  let width=w,height=h,x=0,y=0
  if(op.kind==='rotate'&&op.degrees!==180){width=h;height=w}
  if(op.kind==='resize'){
    const ratio=op.percent===undefined?(op.width!==undefined?op.width/w:op.height!/h):op.percent/100
    if(!(ratio>0))throw Error('size')
    width=op.width??Math.max(1,Math.round(w*ratio))
    height=op.height??Math.max(1,Math.round(h*ratio))
  }
  if(op.kind==='crop'){
    width=op.width;height=op.height
    if(width<1||height<1)throw Error('size')
    if(op.ratio){
      const factor=divisor(width,height)
      width/=factor;height/=factor
      const scale=Math.floor(Math.min(w/width,h/height))
      width*=scale;height*=scale
    }
    x=op.x??Math.floor((w-width)/2)
    y=op.y??Math.floor((h-height)/2)
    if(x<0||y<0||x+width>w||y+height>h)throw Error('crop')
  }
  if(!boundedSize(width,height))throw Error('size')
  return {width,height,x,y}
}

function canvas({width,height}:Size){
  const node=document.createElement('canvas')
  node.width=width;node.height=height
  const ctx=node.getContext('2d',{alpha:true})
  if(!ctx)throw Error('canvas')
  return ctx
}

function dispose(image:HTMLCanvasElement|ImageBitmap){
  if('close' in image)image.close()
  else image.width=image.height=0
}

async function draw(ctx:CanvasRenderingContext2D,input:HTMLCanvasElement|ImageBitmap,frame:Frame,op:Operation,signal:AbortSignal){
  const {width,height,x,y}=frame
  if(op.kind==='rotate'){
    if(op.degrees===90)ctx.setTransform(0,1,-1,0,width,0)
    else if(op.degrees===270)ctx.setTransform(0,-1,1,0,0,height)
    else ctx.setTransform(-1,0,0,-1,width,height)
  }
  if(op.kind==='mirror'){
    if(op.vertical)ctx.setTransform(1,0,0,-1,0,height)
    else ctx.setTransform(-1,0,0,1,width,0)
  }
  if(op.kind==='crop')ctx.drawImage(input,x,y,width,height,0,0,width,height)
  else if(op.kind==='resize'){
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(input,0,0,width,height)
  }else ctx.drawImage(input,0,0)
  if(op.kind==='gray'){
    // Process one strip at a time to preserve alpha and avoid another
    // full-size decoded image. Yield between strips for cancellation.
    const step=Math.max(1,Math.floor(524288/width))
    for(let row=0;row<height;row+=step){
      if(row)await new Promise(resolve=>setTimeout(resolve,0))
      signal.throwIfAborted()
      const pixels=ctx.getImageData(0,row,width,Math.min(step,height-row))
      const d=pixels.data
      for(let i=0;i<d.length;i+=4){
        const tone=Math.round(.2126*d[i]+.7152*d[i+1]+.0722*d[i+2])
        d[i]=d[i+1]=d[i+2]=tone
      }
      ctx.putImageData(pixels,0,row)
    }
  }
}

function preview(node:HTMLCanvasElement|ImageBitmap){
  const scale=Math.min(1,512/Math.max(node.width,node.height))
  const width=Math.max(1,Math.round(node.width*scale)),height=Math.max(1,Math.round(node.height*scale))
  const ctx=canvas({width,height})
  try{
    ctx.fillStyle='white'
    ctx.fillRect(0,0,width,height)
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(node,0,0,width,height)
    const uri=ctx.canvas.toDataURL('image/jpeg',.74)
    const prefix='data:image/jpeg;base64,'
    if(uri.startsWith(prefix)&&uri.length-prefix.length<=240*1024)return uri.slice(prefix.length)
  }finally{dispose(ctx.canvas)}
}

export async function rasterPreview(input:Raster,signal:AbortSignal){
  signal.throwIfAborted()
  const bitmap=await createImageBitmap(input.blob)
  try{
    signal.throwIfAborted()
    if(bitmap.width!==input.width||bitmap.height!==input.height)throw Error('size')
    return preview(bitmap)
  }finally{bitmap.close()}
}

export async function renderEdit(input:Raster,steps:Operation[],signal:AbortSignal){
  signal.throwIfAborted()
  if(!steps.length||steps.length>5||!boundedSize(input.width,input.height)||!input.blob.size||input.blob.size>maxPngBytes)
    throw Error('size')
  let preceding:Size=input
  const frames=steps.map(op=>{
    const frame=next(preceding,op)
    // A bounded preview does not preserve the original pixel coordinates.
    if(input.previewOnly&&(op.kind==='crop'&&!op.ratio||op.kind==='resize'&&
      (frame.width>preceding.width||frame.height>preceding.height)))throw Error('original')
    preceding=frame
    return frame
  })
  let image:ImageBitmap|HTMLCanvasElement=await createImageBitmap(input.blob)
  try{
    if(image.width!==input.width||image.height!==input.height)throw Error('orientation')
    for(const [i,step] of steps.entries()){
      signal.throwIfAborted()
      const ctx=canvas(frames[i])
      try{await draw(ctx,image,frames[i],step,signal)}
      catch(e){dispose(ctx.canvas);throw e}
      dispose(image)
      image=ctx.canvas
    }
    signal.throwIfAborted()
    const node=image as HTMLCanvasElement
    const blob=await canvasPng(node,signal)
    signal.throwIfAborted()
    if(!blob?.size||blob.type!=='image/png'||blob.size>maxPngBytes)throw Error('size')
    return {blob,width:node.width,height:node.height,thumbnail:preview(node),previewOnly:input.previewOnly}
  }finally{dispose(image)}
}
