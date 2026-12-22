import type {Attachment,PdfRead} from './kinds'
import type {Voice} from './voice'
import {studio} from './tools'
import {previewUrl,retainOriginal} from './imageEditSource'
import {excludedIn} from './selectionExclusion'
import {validPdfRead} from './pdfRead'
import {validPptxBodyEnds} from './officeImport'
import {validOcrTableRead} from './ocrTableRead'

const MiB=1024*1024
const plainLimit=256*1024
const encoder=new TextEncoder()
const size=(s:string)=>encoder.encode(s).length
const invalid=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u
const canonical=(name:string)=>name.normalize().toLowerCase()

export function fileSize(file:Attachment){
  const bytes=file.bytes??size(file.text)
  if(bytes<1024)return bytes+' B'
  return bytes<MiB?Math.ceil(bytes/1024)+' KB':Math.round(10*bytes/MiB)/10+' MB'
}

// Each chunk is divisible by three, so only the final one can add padding.
function base64(buffer:ArrayBuffer){
  const data=new Uint8Array(buffer) as Uint8Array&{toBase64?:()=>string}
  if(data.toBase64)return data.toBase64()
  const chunks:string[]=[]
  const step=3*8192
  for(let i=0;i<data.length;i+=step)chunks.push(btoa(String.fromCharCode(...data.subarray(i,i+step))))
  return chunks.join('')
}

// Keep a small, session-only working set for exact edits. The attachment
// and the chat journal still contain just the extracted sections.
const officeSources=new WeakMap<Attachment,ArrayBuffer>()
let officeQueue:{key:WeakRef<Attachment>,size:number}[]=[]
function retainOffice(file:Attachment,raw:ArrayBuffer){
  officeQueue=officeQueue.filter(item=>item.key.deref())
  let bytes=officeQueue.reduce((total,item)=>total+item.size,raw.byteLength)
  while(officeQueue.length&&(officeQueue.length>=6||bytes>24*MiB)){
    const first=officeQueue.shift()!,previous=first.key.deref()
    if(previous)officeSources.delete(previous)
    bytes-=first.size
  }
  officeQueue.push({key:new WeakRef(file),size:raw.byteLength})
  officeSources.set(file,raw)
}

export function officeData(file:Attachment){
  const raw=officeSources.get(file)
  return raw&&base64(raw)
}

function extractionError(error:unknown,t:Voice){
  switch(error instanceof Error?error.message:error){
    case 'studio_image_invalid':return t.imageInvalid
    case 'studio_image_unavailable':return t.imageUnavailable
    case 'studio_image_limit':return t.imageSize
    case 'studio_read_empty':return t.documentEmpty
    case 'studio_read_limit':return t.documentLimit
    case 'studio_read_locked':return t.documentLocked
    case 'studio_read_invalid':return t.documentInvalid
    case 'studio_read_unavailable':return t.documentUnavailable
    default:return t.readError
  }
}

type Observations={width:number,height:number,bytes:number,labels:string[],text:string,thumbnail:string,hebrewOcr?:boolean}

// Only locally re-encoded previews are eligible. Never interpret an
// attachment name, OCR string or model response as a URL or as markup.
export function previewImage(file:Attachment){
  if(file.format==='image')return previewUrl(file)
}

async function inspectImage(raw:ArrayBuffer,t:Voice){
  const item=await studio<Observations>({op:'read_image',data:base64(raw)})
  if(item?.bytes!==raw.byteLength||![item.width,item.height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=16384)||
    item.width*item.height>50_000_000||!Array.isArray(item.labels)||item.labels.length>6||
    item.labels.some(s=>typeof s!=='string'||s.length>100||invalid.test(s))||
    item.hebrewOcr!==undefined&&typeof item.hebrewOcr!=='boolean'||
    typeof item.text!=='string'||invalid.test(item.text)||size(item.text)>MiB)throw Error('studio_image_invalid')
  const lines=[t.image+' · '+item.width+' × '+item.height+' px']
  if(item.labels.length)lines.push(t.imageLabels+' · '+item.labels.join(', '))
  if(item.text.trim())lines.push(t.imageText+'\n'+item.text.trim())
  if(lines.length===1)lines.push(t.imageMissing)
  const text=lines.join('\n\n')
  const thumbnail=item.thumbnail
  if(thumbnail&&!previewImage({format:'image',name:'',text,thumbnail}))throw Error('studio_image_invalid')
  return {text,thumbnail:thumbnail||undefined,width:item.width,height:item.height,hebrewOcr:item.hebrewOcr}
}

// The native reader receives bytes only. The draft retains the extracted
// text and source size. Only this boundary may introduce a form feed.
async function extract(raw:ArrayBuffer,format:'pdf'|'docx'|'xlsx'|'pptx'){
  const result=await studio<{sections:string[],bytes:number,pdfRead?:unknown,pptxBodyEnds?:unknown,ocrTableRead?:unknown}>({op:'read_document',format,data:base64(raw)})
  const text=extractedText(result,raw.byteLength,format)
  const pdfRead=format==='pdf'?validPdfRead(result.pdfRead,result.sections):undefined
  if(result.pdfRead!==undefined&&!pdfRead)throw Error('studio_read_invalid')
  const pptxBodyEnds=format==='pptx'?validPptxBodyEnds(result.pptxBodyEnds,result.sections):undefined
  if(result.pptxBodyEnds!==undefined&&!pptxBodyEnds)throw Error('studio_read_invalid')
  const ocrTableRead=format==='pdf'?validOcrTableRead(result.ocrTableRead,pdfRead):undefined
  if(format!=='pdf'&&result.ocrTableRead!==undefined)throw Error('studio_read_invalid')
  return {text,pdfRead,pptxBodyEnds,ocrTableRead}
}

export function extractedText(result:{sections:string[],bytes:number},expectedBytes:number,format:'pdf'|'docx'|'xlsx'|'pptx'){
  if(result?.bytes!==expectedBytes||!Array.isArray(result.sections))throw Error('studio_read_invalid')
  const {sections}=result
  if(sections.length>({pdf:2048,xlsx:128,pptx:512,docx:16384}[format]))throw Error('studio_read_limit')
  let bytes=Math.max(0,sections.length-1)
  for(const part of sections){
    if(typeof part!=='string'||invalid.test(part))throw Error('studio_read_invalid')
    bytes+=size(part)
    if(bytes>MiB)throw Error('studio_read_limit')
  }
  if(!sections.some(s=>s.trim()))throw Error('studio_read_empty')
  return sections.join('\f')
}

type ReadOptions={signal?:AbortSignal,progress?:(name:string,position:number,total:number)=>void}

export async function readFiles(files:File[],current:Attachment[],t:Voice,{signal,progress}:ReadOptions={}){
  const items=current.slice()
  const errors:string[]=[]
  let plain=0,total=0
  for(const item of items){
    const bytes=size(item.text)
    total+=bytes
    if(!item.format)plain+=bytes
  }
  const slots=Math.max(0,5-items.length)
  const excluded=excludedIn(files)
  const admitted=files.filter(file=>!excluded(file))
  if(admitted.length<files.length)errors.push(t.excludedFile)
  if(admitted.length>slots)errors.push(t.tooMany)
  const candidates=admitted.slice(0,slots)
  for(const [index,file] of candidates.entries()){
    signal?.throwIfAborted()
    const name=file.name
    if(!name.trim()||/[\/\\\p{C}]/u.test(name)||name.length>255){
      errors.push(t.invalidName)
      continue
    }
    const reject=(reason:string)=>errors.push('\u2068'+name+'\u2069 — '+reason)
    const format=/\.pdf$/i.test(name)?'pdf':/\.docx$/i.test(name)?'docx':
      /\.xlsx$/i.test(name)?'xlsx':/\.pptx$/i.test(name)?'pptx':
      /\.(?:png|jpe?g|heic|heif|webp)$/i.test(name)||/^image\/(?:png|jpeg|heic|heif|webp)$/i.test(file.type)?'image':undefined
    if(items.some(f=>canonical(f.name)===canonical(name))){reject(t.duplicate);continue}
    if(!file.size){reject(format==='image'?t.imageInvalid:format?t.documentEmpty:t.invalid);continue}
    if(format?file.size>12*MiB:file.size+plain>plainLimit){reject(format==='image'?t.imageSize:format?t.documentSize:t.tooLarge);continue}
    if(total>=2*MiB){reject(t.totalLimit);continue}
    // Position in the admitted selection, not a fraction of completed work.
    progress?.(name,index+1,candidates.length)
    try {
      const raw=await file.arrayBuffer()
      signal?.throwIfAborted()
      if(raw.byteLength!==file.size){reject(t.readError);continue}
      let text:string,image:Awaited<ReturnType<typeof inspectImage>>|undefined,pdfRead:PdfRead|undefined,
        pptxBodyEnds:Attachment['pptxBodyEnds'],ocrTableRead:Attachment['ocrTableRead']
      if(format==='image'){
        image=await inspectImage(raw,t)
        signal?.throwIfAborted()
        text=image.text
      }else if(format){
        const extracted=await extract(raw,format)
        text=extracted.text;pdfRead=extracted.pdfRead;pptxBodyEnds=extracted.pptxBodyEnds;ocrTableRead=extracted.ocrTableRead
        signal?.throwIfAborted()
      }else{
        try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)}
        catch{reject(t.invalid);continue}
        if(!text.trim()||invalid.test(text)){reject(t.invalid);continue}
      }
      const bytes=size(text)
      if(total+bytes>2*MiB){reject(t.totalLimit);continue}
      total+=bytes
      if(!format)plain+=bytes
      const item:Attachment=format?{name,text,format,bytes:file.size,...(image?.thumbnail?{thumbnail:image.thumbnail}:{}),
        ...(image?.hebrewOcr!==undefined?{hebrewOcr:image.hebrewOcr}:{}),
        ...(pdfRead?{pdfRead}:{}),...(pptxBodyEnds?{pptxBodyEnds}:{}),...(ocrTableRead?{ocrTableRead}:{})}:{name,text}
      if(image)retainOriginal(item,raw,image.width,image.height)
      if(format==='xlsx'||format==='pptx'||format==='docx')retainOffice(item,raw)
      items.push(item)
    }catch(error){
      signal?.throwIfAborted()
      reject(extractionError(error,t))
    }
  }
  return {items,warning:[...new Set(errors)].join('\n')}
}
