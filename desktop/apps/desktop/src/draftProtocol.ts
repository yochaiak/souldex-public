import {invoke} from '@tauri-apps/api/core'
import {validAttachment} from './attachmentScope'
import {keys} from './compare'
import {validReference,type AttachedFiles,type Locale,type RevisionRef} from './engine'
import {submitRevision,type EditorValue} from './WorkspaceHost'

export type DraftInfo={token:string;saved_at:number}
type Content={
  text:string;demo:boolean;no_model:boolean;locale:Locale
  input?:AttachedFiles;revision?:RevisionRef;draft_id?:string
}
type Message=
  | {op:'composer_info'}
  | {op:'composer_save';expected:string;content:Content}
  | {op:'composer_read'|'composer_delete';token:string}
type Reply={ok:true;workspace:string;composer:DraftInfo;composer_content?:Content;composer_detached?:true}

const token=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{24}$/.test(value)
function validContent(c:Content){
  const files=c?.input!==undefined, linked=c?.revision!==undefined
  if(!keys(c,['text','demo','no_model','locale',...(files?['input']:[]),...(linked?['revision','draft_id']:[])])||
    typeof c.text!=='string'||c.text.length>1000||/[\u0000\ud800-\udfff]/u.test(c.text)||
    typeof c.demo!=='boolean'||typeof c.no_model!=='boolean'||(c.locale!=='en'&&c.locale!=='he')||
    !c.text.trim()&&!files&&!c.demo||c.demo&&(files||c.no_model)||
    c.input!==undefined&&!validAttachment(c.input))return false
  return !linked||!!c.input&&!!c.revision&&validReference(c.revision)&&token(c.revision.id)&&
    token(c.draft_id)&&c.revision.id!==c.draft_id
}

async function exchange(workspace:string,message:Message){
  const r=await invoke<Reply>('request',{workspace,message,view:{}})
  const read=message.op==='composer_read'
  const detached=read&&r?.composer_detached===true
  if(!keys(r,['ok','workspace','composer',...(read?['composer_content']:[]),...(detached?['composer_detached']:[])])||
    detached&&!r.composer_content?.revision||
    r.ok!==true||r.workspace!==workspace||!keys(r.composer,['token','saved_at']))throw Error()
  const {token:id,saved_at:at}=r.composer
  if(id===''?at!==0:!token(id)||!Number.isSafeInteger(at)||at<=0||at>8_640_000_000_000)throw Error()
  if(message.op==='composer_save'&&(!id||message.expected===id)||
    message.op==='composer_delete'&&id!==''||
    message.op==='composer_read'&&(message.token!==id||!r.composer_content||!validContent(r.composer_content)))throw Error()
  return r
}

export async function draftInfo(workspace:string){
  return (await exchange(workspace,{op:'composer_info'})).composer
}
export async function deleteDraft(workspace:string,id:string){
  return (await exchange(workspace,{op:'composer_delete',token:id})).composer
}
export async function saveDraft(workspace:string,expected:string,v:EditorValue,locale:Locale){
  const submission=v.link?submitRevision(v.link,v.draft.trim(),locale,v.noModel):undefined
  const content:Content={text:v.draft,demo:v.demo,no_model:v.noModel,locale,
    ...(v.files?{input:v.files}:{}),
    ...(v.link&&submission?{revision:v.link.source,draft_id:submission.id}:{})}
  if(!validContent(content))throw Error()
  const {composer}=await exchange(workspace,{op:'composer_save',expected,content})
  const value:EditorValue={...v,link:v.link&&{...v.link,submission}}
  return {info:composer,value}
}
export async function restoreDraft(workspace:string,id:string){
  const {composer,composer_content:c,composer_detached:detached}=await exchange(workspace,{op:'composer_read',token:id})
  if(!c)throw Error()
  const link=c.revision&&c.draft_id?{source:c.revision,submission:{
    id:c.draft_id,goal:c.text.trim(),locale:c.locale,noModel:c.no_model,
  }}:undefined
  const value:EditorValue={draft:c.text,files:c.input,demo:c.demo,noModel:c.no_model,link}
  return {info:composer,value,detached:!!detached}
}
