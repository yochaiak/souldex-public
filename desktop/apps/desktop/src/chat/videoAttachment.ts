import type {Attachment,VideoRead} from './kinds'
import type {Voice} from './voice'
import {previewUrl} from './imageEditSource'
import {stamp} from './recordingDraft'

type Frame={timeMs:number,text:string,labels:string[],thumbnail?:string}
export type VideoReceipt={name:string,bytes:number,sha256:string,durationMs:number,audio:boolean,attempted:number,frames:Frame[],cancelled?:boolean}
const invalid=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u
const size=(s:string)=>new TextEncoder().encode(s).length
const milliseconds=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=900000

export function videoReadFor(file:Attachment|undefined):VideoRead|undefined{
  if(file?.format!=='video'||!file.videoRead)return
  const read=file.videoRead
  if(!milliseconds(read.durationMs)||!read.durationMs||typeof read.audio!=='boolean'||typeof read.sha256!=='string'||
    !/^[0-9a-f]{64}$/.test(read.sha256)||!Number.isInteger(read.attempted)||read.attempted<1||read.attempted>6||
    !Array.isArray(read.frames)||!read.frames.length||read.frames.length>read.attempted||file.text.split('\f').length!==read.frames.length)return
  if(read.frames.some((frame,i)=>!frame||!milliseconds(frame.timeMs)||frame.timeMs>=read.durationMs||
    i>0&&frame.timeMs<=read.frames[i-1].timeMs||frame.thumbnail!==undefined&&!previewUrl(frame)))return
  return read
}

// Retain only the sampled, locally observed text and re-encoded previews.
// An original video or opaque file handle never enters the conversation.
export function videoAttachment(receipt:VideoReceipt,t:Voice):Attachment{
  if(!receipt||typeof receipt.name!=='string'||!receipt.name.trim()||receipt.name.length>255||/[\/\\\p{C}]/u.test(receipt.name)||
    !/\.(?:mp4|mov|m4v)$/i.test(receipt.name)||!Number.isSafeInteger(receipt.bytes)||receipt.bytes<1||receipt.bytes>512*1024*1024||
    !Array.isArray(receipt.frames)||receipt.frames.length>6||!receipt.frames.length)throw Error('studio_video_invalid')
  const sections=receipt.frames.map(frame=>{
    if(!frame||!milliseconds(frame.timeMs)||typeof frame.text!=='string'||size(frame.text)>128*1024||invalid.test(frame.text)||
      !Array.isArray(frame.labels)||frame.labels.length>6||frame.labels.some(s=>typeof s!=='string'||s.length>100||invalid.test(s))||
      frame.thumbnail!==undefined&&!previewUrl(frame))throw Error('studio_video_invalid')
    const lines=[t.videoFrame+' · '+stamp(frame.timeMs)]
    if(frame.labels.length)lines.push(t.imageLabels+' · '+frame.labels.join(', '))
    if(frame.text.trim())lines.push(t.imageText+'\n'+frame.text.trim())
    if(lines.length===1)lines.push(t.imageMissing)
    return lines.join('\n\n')
  })
  const text=sections.join('\f')
  if(size(text)>1024*1024)throw Error('studio_video_limit')
  const file:Attachment={name:receipt.name,format:'video',bytes:receipt.bytes,text,videoRead:{
    durationMs:receipt.durationMs,sha256:receipt.sha256,audio:receipt.audio,attempted:receipt.attempted,
    frames:receipt.frames.map(frame=>({timeMs:frame.timeMs,...(frame.thumbnail?{thumbnail:frame.thumbnail}:{})}))}}
  if(!videoReadFor(file))throw Error('studio_video_invalid')
  return file
}

export function videoError(error:unknown,t:Voice){
  switch(error instanceof Error?error.message:error){
    case 'studio_video_invalid':return t.videoInvalid
    case 'studio_video_limit':return t.videoLimit
    case 'studio_video_unavailable':return t.videoUnavailable
    case 'data_busy':return t.readBusy
    default:return t.readError
  }
}
