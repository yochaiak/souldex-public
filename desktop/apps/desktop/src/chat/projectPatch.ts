import type {Conversation,Version} from './kinds'
import {digest} from './tools'

export type PatchPair={id:string,parent:string,version:string,parentHash:string,versionHash:string}
type PatchReceipt=PatchPair&{bytes:number,sha256:string}
export type PendingPatch=PatchReceipt&{request:string}
export type PatchReview=PatchReceipt&{preview:string,shownBytes:number}
export type PatchExport=PatchReceipt&{path:string}

const key=/^[a-f0-9]{32}$/iu
const hash=/^[a-f0-9]{64}$/u
const maxPatch=48*1024*1024,maxPreview=128*1024

export function patchVersions(c:Conversation,parent:string){
  const roots=c.versions.filter(v=>v.id===parent)
  const selected=c.versions.filter(v=>v.id===c.selected)
  if(roots.length!==1||selected.length!==1)return
  const before=roots[0],after=selected[0]
  const owned=(v:Version)=>v.owner===c.id||v.owner===undefined&&c.origin===undefined
  if(!owned(before)||!owned(after)||before===after||
    c.versions.indexOf(before)>=c.versions.indexOf(after))return
  return {before,after}
}

export async function patchPair(c:Conversation,parent:string):Promise<PatchPair>{
  const pair=patchVersions(c,parent)
  if(!pair)throw Error('project_stale')
  const {before,after}=pair
  const [parentHash,versionHash]=await Promise.all([digest(before.files),digest(after.files)])
  if(before.hash&&before.hash!==parentHash||after.hash&&after.hash!==versionHash)throw Error('project_stale')
  return {id:c.id,parent:before.id,version:after.id,parentHash,versionHash}
}

function receipt(raw:unknown,pair:PatchPair):raw is PatchReceipt{
  if(!raw||typeof raw!=='object')return false
  const value=raw as PatchReceipt
  return key.test(pair.id)&&key.test(pair.parent)&&key.test(pair.version)&&
    Object.entries(pair).every(([name,expected])=>(value as unknown as Record<string,unknown>)[name]===expected)&&
    hash.test(pair.parentHash)&&hash.test(pair.versionHash)&&hash.test(value.sha256)&&
    Number.isSafeInteger(value.bytes)&&value.bytes>0&&value.bytes<=maxPatch
}

export function readPatchReview(raw:unknown,pair:PatchPair):PatchReview|undefined{
  if(!receipt(raw,pair))return
  const value=raw as PatchReview
  if(typeof value.preview==='string'&&value.shownBytes===new TextEncoder().encode(value.preview).length&&
    value.shownBytes>0&&value.shownBytes<=maxPreview&&value.shownBytes<=value.bytes)return value
}

function exportPath(raw:PatchReceipt):raw is PatchExport{
  const path=(raw as PatchExport).path
  return typeof path==='string'&&path.startsWith('/')&&path.length<=4096&&
    new RegExp('^'+raw.parent+'-'+raw.version+'-[a-f0-9]{32}\\.patch$','iu').test(path.split('/').at(-1)??'')
}

export function readPatchExport(raw:unknown,review:PendingPatch):PatchExport|undefined{
  const pair:PatchPair={id:review.id,parent:review.parent,version:review.version,parentHash:review.parentHash,versionHash:review.versionHash}
  if(receipt(raw,pair)&&raw.bytes===review.bytes&&raw.sha256===review.sha256&&exportPath(raw)&&
    raw.path.split('/').at(-1)===pair.parent+'-'+pair.version+'-'+review.request+'.patch')
    return {...pair,bytes:raw.bytes,sha256:raw.sha256,path:raw.path}
}

export function pendingPatch(c:Conversation,version:Version):PendingPatch|undefined{
  const pending=version.pendingPatch
  if(!pending||pending.id!==c.id||pending.version!==version.id||c.selected!==version.id||!key.test(pending.request))return
  const pair=patchVersions(c,pending.parent)
  if(!pair||pair.before.hash&&pair.before.hash!==pending.parentHash||pair.after.hash&&pair.after.hash!==pending.versionHash)return
  const expected:PatchPair={id:c.id,parent:pair.before.id,version:pair.after.id,parentHash:pending.parentHash,versionHash:pending.versionHash}
  if(receipt(pending,expected))return pending
}

export function savedPatch(c:Conversation,version:Version):PatchExport|undefined{
  const value=version.patchExport
  if(!value||value.id!==c.id||value.version!==version.id)return
  const pair=c.selected===version.id&&patchVersions(c,value.parent)
  if(!pair||pair.before.hash&&pair.before.hash!==value.parentHash||pair.after.hash&&pair.after.hash!==value.versionHash)return
  const expected:PatchPair={id:c.id,parent:pair.before.id,version:pair.after.id,parentHash:value.parentHash,versionHash:value.versionHash}
  if(receipt(value,expected)&&exportPath(value))return value
}
