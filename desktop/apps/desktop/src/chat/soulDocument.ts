import type {Attachment,Message} from './kinds'
import type {Passage} from './documentSelection'
import {overlap,terms} from './pantheon-source.js'

// A short-lived location, never text, authority to read another attachment,
// or a claim that a previous answer was correct.
export type DocumentFocus={
  request:string,answer:string,message:string,attachment:number,section:number,start:number,length:number
}
type Input={file:Attachment,message:string,attachment:number}
const encoder=new TextEncoder()
const bytes=(text:string)=>encoder.encode(text).length
function unchanged(raw:string,section:number,start:number,text:string){
  if(!Number.isSafeInteger(section)||section<0||!Number.isSafeInteger(start)||start<0||text.includes('\f'))return false
  let offset=0
  for(let i=0;i<section;i++){
    offset=raw.indexOf('\f',offset)+1
    if(!offset)return false
  }
  const end=raw.indexOf('\f',offset)
  return offset+start+text.length<=(end<0?raw.length:end)&&raw.startsWith(text,offset+start)
}

// The caller has already resolved the user's scope, explicit locations
// and any semantic ranking. A follow-up can keep the passage the user
// explicitly revisited, but never at the expense of the first new result.
export function focusedSelection(selected:Passage[],inputs:Input[],budget:number,
    messages:Message[],focus?:DocumentFocus):Passage[]{
  const q=messages.at(-1),answer=messages.at(-2)
  if(!focus||!selected.length||selected.length>10||inputs.length!==1||!Number.isSafeInteger(budget)||
     q?.id!==focus.request||q.role!=='user'||q.attachments?.length||q.content.length>180||
     /[\p{N}"“”`]/u.test(q.content)||answer?.id!==focus.answer||
     answer.role!=='assistant'||answer.state!=='done'||answer.sources?.length!==1)return selected
  const input=inputs[0],s=answer.sources[0]
  if(!s||input.message!==focus.message||input.attachment!==focus.attachment||
     s.message!==input.message||s.attachment!==input.attachment||s.format!==input.file.format||
     s.name!==input.file.name||s.section!==focus.section||s.start!==focus.start||
     typeof s.text!=='string'||s.text.length!==focus.length||s.text.length>1800||!s.text.trim()||
     bytes(s.text)>Math.min(1800,Math.floor(budget/4)))return selected
  const origin=messages.find(m=>m.id===input.message)
  if(origin?.role!=='user'||origin.attachments?.[input.attachment]!==input.file||
     !unchanged(input.file.text,s.section,s.start,s.text))return selected
  if(selected.some(p=>p.file!==0||p.text===s.text||p.section===s.section&&
    p.start<s.start+s.text.length&&s.start<p.start+p.text.length))return selected

  // Replace at most one trailing passage. Never displace a lexical hit
  // or increase the fixed text budget or ten-source ceiling.
  const anchor={file:0,section:s.section,start:s.start,text:s.text}
  const rest=selected.slice(1)
  const total=selected.reduce((sum,p)=>sum+bytes(p.text),bytes(s.text))
  if(total>budget||selected.length===10){
    const tail=rest.pop()
    if(!tail||total-bytes(tail.text)>budget||overlap(terms(q.content),terms(tail.text)))return selected
  }
  return [selected[0],anchor,...rest]
}
