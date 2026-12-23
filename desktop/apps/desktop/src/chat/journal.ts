import type {Conversation,Files} from './kinds'
import {restorePdfFrequency} from './dataPdfFrequency'

// Keep complete versions in memory. On disk store each distinct source once
// per conversation, including deleted files needed for rollback. No shared
// blobs across users, unrelated projects or histories.
export function compact(chat:Conversation){
  if(!chat.versions.some(v=>v.project))return chat
  const strings:string[]=[]
  const entries=new Map<string,number>()
  const versions=chat.versions.map(({files,...v})=>{
    const contents=Object.entries(files).map(([path,text])=>{
      let index=entries.get(text)
      if(index===undefined){index=strings.length;entries.set(text,index);strings.push(text)}
      return [path,index] as const
    })
    return {...v,contents}
  })
  return {...chat,versions,dictionary:strings,layout:'project/1'}
}

// Historical artifacts lack provenance. Keep that absence and discard an
// invalid persisted marker so the preview will check the saved file.
function officeOrigins(chat:Conversation){
  if(!Array.isArray(chat?.messages))return chat
  return {...chat,messages:chat.messages.map((saved,i)=>{
    const message=saved?.data&&Object.hasOwn(saved.data,'pdfFrequency')?restorePdfFrequency(saved,chat.messages[i-1]):saved
    const writing=message?.writing
    if(writing&&(writing.format==='docx'||writing.format==='xlsx')&&message.quoteReport)
      return {...message,writing:{...writing,officePreview:'exact' as const}}
    if(writing?.format==='docx'&&writing.officePreview==='exact')
      return {...message,writing:{...writing,officePreview:'exact' as const}}
    if(!writing||!Object.hasOwn(writing,'officePreview'))return message
    // A grouped reconciliation workbook must be inspected from its saved
    // bytes. A changed provenance marker cannot opt it into inferred cells.
    if(writing.format==='xlsx'&&message.data?.verification?.foreignReconciliation&&writing.officePreview!=='exact'){
      const {officePreview,...rest}=writing
      return {...message,writing:rest}
    }
    if((writing.format==='xlsx'||writing.format==='pptx')&&
      (writing.officePreview==='generated'||writing.officePreview==='source'))return message
    if(writing.format==='xlsx'&&writing.officePreview==='exact')return message
    const {officePreview,...rest}=writing
    return {...message,writing:rest}
  })}
}

export function expand(value:unknown):Conversation{
  if(!value||typeof value!=='object'||!('layout' in value))return officeOrigins(value as Conversation)
  const item=value as Omit<Conversation,'versions'>&{layout:string,dictionary:string[],
    versions:(Omit<Conversation['versions'][number],'files'>&{contents:[string,number][]})[]}
  const {layout,dictionary,versions,...chat}=item
  if(layout!=='project/1'||!Array.isArray(dictionary)||!Array.isArray(versions))throw Error('studio_record')
  return officeOrigins({...chat,versions:versions.map(({contents,...v})=>{
    if(!Array.isArray(contents)||!contents.length||contents.length>2048)throw Error('studio_record')
    const files:Files=Object.create(null)
    for(const [path,i] of contents){
      if(typeof path!=='string'||Object.hasOwn(files,path)||!Number.isInteger(i)||i<0||i>=dictionary.length||
         typeof dictionary[i]!=='string')throw Error('studio_record')
      files[path]=dictionary[i]
    }
    return {...v,files}
  })})
}
