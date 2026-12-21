import type {Files,Locale,Version} from './kinds'
import {declarationOffsets,type Lookup} from './projectSearchIndex'
import {mentions} from './strategy'
import {studio} from './tools'
import {coversSource,type Excerpt,type SourceRange} from './changeSet'

export type SymbolRow={path:string,offset:number,length:number,line:number,column:number,name:string,definition:boolean,write:boolean,contextOffset:number,contextLength:number}
type SymbolStatus='ok'|'ambiguous'|'anchor_missing'|'unresolved'|'unsupported'
export type SymbolReceipt={compiler:string,status:SymbolStatus,reason:string,files:number,total:number,rows:SymbolRow[],anchor?:SymbolRow}
export type SemanticNeighborhood={symbol:string,anchor:SymbolRow,rows:SymbolRow[],total:number,files:number}

const supported=/\.(?:[cm]?[jt]s|[jt]sx)$/iu
const inline=(s:string)=>{const fence='\x60'.repeat(1+Math.max(0,...[...s.matchAll(/\x60+/g)].map(m=>m[0].length)));return fence+' '+s+' '+fence}
const address=(r:SymbolRow)=>r.path+':'+r.line+':'+r.column
function excerpt(files:Files,r:SymbolRow){
  const source=files[r.path]
  const before=source.slice(0,r.offset),after=source.slice(r.offset+r.length)
  const begin=Math.max(before.lastIndexOf('\n'),before.lastIndexOf('\r'),before.lastIndexOf('\u2028'),before.lastIndexOf('\u2029'))+1
  const next=after.search(/[\r\n\u2028\u2029]/u)
  return source.slice(Math.max(begin,r.offset-75),Math.min(next<0?source.length:r.offset+r.length+next,r.offset+r.length+100)).trim()
}

function validRow(files:Files,r:SymbolRow){
  if(!r||!Object.hasOwn(files,r.path)||!Number.isSafeInteger(r.offset)||r.offset<0||!Number.isSafeInteger(r.length)||r.length<1||r.length>240)return false
  const text=files[r.path]
  if(r.offset+r.length>text.length||text.slice(r.offset,r.offset+r.length)!==r.name)return false
  if(!Number.isSafeInteger(r.contextOffset)||r.contextOffset<0||r.contextOffset>r.offset||!Number.isSafeInteger(r.contextLength)||r.contextLength<1||r.contextOffset+r.contextLength<r.offset+r.length||r.contextOffset+r.contextLength>text.length)return false
  const lines=text.slice(0,r.offset).split(/\r\n|[\r\n\u2028\u2029]/u)
  return r.line===lines.length&&r.column===lines.at(-1)!.length+1&&typeof r.definition==='boolean'&&typeof r.write==='boolean'
}

export async function nativeSymbolLookup(owner:string,base:Version,lookup:Lookup,signal:AbortSignal):Promise<SymbolReceipt|undefined>{
  const anchor=lookup.anchor
  if(!anchor||!Object.hasOwn(base.files,anchor.path)||!supported.test(anchor.path))return
  signal.throwIfAborted()
  try{
    const receipt=await studio<SymbolReceipt>({op:'project_symbols',owner,version:base.id,hash:base.hash,kind:lookup.kind,symbol:lookup.symbol,...anchor})
    signal.throwIfAborted()
    if(receipt?.compiler!=='6.0.3'||!['ok','ambiguous','anchor_missing','unresolved','unsupported'].includes(receipt.status)||
      !Number.isSafeInteger(receipt.files)||receipt.files<0||receipt.files>Object.keys(base.files).length||!Number.isSafeInteger(receipt.total)||receipt.total<0||
      !Array.isArray(receipt.rows)||receipt.rows.length!==Math.min(60,receipt.total)||!receipt.rows.every(row=>validRow(base.files,row))||
      receipt.anchor&&(!validRow(base.files,receipt.anchor)||receipt.anchor.path!==anchor.path||receipt.anchor.name!==lookup.symbol))throw Error('project_symbols_invalid')
    return receipt
  }catch(error){
    signal.throwIfAborted()
    if(String(error).includes('project_symbols_unavailable'))return
    throw error
  }
}

// The current authored goal must identify one exact source path and a named
// code identifier. Advisory model search terms never select this binding.
export async function semanticNeighborhood(owner:string,base:Version,goal:string,signal:AbortSignal):Promise<SemanticNeighborhood|undefined>{
  const paths=Object.keys(base.files).filter(path=>supported.test(path)&&mentions(goal,path))
  if(paths.length!==1)return
  const path=paths[0],body=base.files[path]
  const withoutPath=goal.replaceAll(path,' ')
  const quoted=[...new Set([...withoutPath.matchAll(/`([\p{L}_$][\p{L}\p{M}\p{N}_$]{0,119})`/gu)].map(m=>m[1]))]
  const names=new Set(quoted.length?quoted:withoutPath.match(/[\p{L}_$][\p{L}\p{M}\p{N}_$]{0,119}/gu)??[])
  const declared=declarationOffsets(path,body,names,8)
  const symbols=[...new Set(declared.map(row=>row.name))]
  const symbol=symbols.length===1?symbols[0]:quoted.length===1?quoted[0]:undefined
  if(!symbol)return
  try{
    const result=await nativeSymbolLookup(owner,base,{kind:'references',symbol,anchor:{path}},signal)
    if(result?.status==='ok'&&result.anchor)return {symbol,anchor:result.anchor,rows:result.rows,total:result.total,files:result.files}
  }catch(error){
    signal.throwIfAborted()
    if(String(error).includes('project_stale'))throw error
    // An unavailable optional semantic lookup leaves the ordinary project
    // retrieval path available. An invalid source receipt never enters it.
  }
}

export function neighborhoodFocus(neighborhood:SemanticNeighborhood){
  const focus=new Map<string,number>([[neighborhood.anchor.path,neighborhood.anchor.offset]])
  for(const row of neighborhood.rows)if(!focus.has(row.path))focus.set(row.path,row.offset)
  return focus
}

const sourceRange=(row:SymbolRow):SourceRange=>({start:row.contextOffset,end:row.contextOffset+row.contextLength})
export function neighborhoodRanges(neighborhood:SemanticNeighborhood,original:Files,current:Files){
  const ranges=new Map<string,SourceRange[]>()
  for(const row of [neighborhood.anchor,...neighborhood.rows]){
    if(!Object.hasOwn(current,row.path)||current[row.path]!==original[row.path])continue
    const locations=ranges.get(row.path)??[]
    locations.push(sourceRange(row));ranges.set(row.path,locations)
  }
  return ranges
}

// Compact exact locations remain visible even when their full source
// cannot fit in this inference call. Only contiguous shown source grants
// edit authority. Offsets from a changed candidate remain base evidence.
export function neighborhoodContext(neighborhood:SemanticNeighborhood,original:Files,current:Files,views:Excerpt[],seen:Set<string>){
  const groups=new Map<string,string[]>()
  let covered=0
  for(const row of neighborhood.rows){
    const unchanged=Object.hasOwn(current,row.path)&&current[row.path]===original[row.path]
    const shown=unchanged&&coversSource(current[row.path],views.filter(view=>view.path===row.path),sourceRange(row))
    if(shown){covered++;seen.add(JSON.stringify([row.path,row.offset,row.length]))}
    const entries=groups.get(row.path)??[]
    entries.push(row.line+':'+row.column+' '+row.name+' ('+(shown?'context shown':unchanged?'read context if needed':'original location; source changed')+')')
    groups.set(row.path,entries)
  }
  const description=[
    'Verified original TypeScript/JavaScript symbol references for '+JSON.stringify(neighborhood.symbol)+' in '+JSON.stringify(neighborhood.anchor.path)+'.',
    covered+' of '+neighborhood.total+' reference contexts are shown in this call. These are source facts; preserve the user objective.',
    ...[...groups].map(([path,entries])=>path+' · '+entries.join('; ')),
    ...(neighborhood.total>neighborhood.rows.length?[String(neighborhood.total-neighborhood.rows.length)+' further locations exceed the returned reference list.']:[]),
    'If an affected source context is omitted, request a read of its path with an exact search term or "line N" in find before editing it.'
  ].join('\n')
  return {description,covered}
}

export function semanticLookupText(receipt:SymbolReceipt,lookup:Lookup,files:Files,locale:Locale,version:number){
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  const title=t('TypeScript 6.0.3 language service','שירות השפה TypeScript 6.0.3')+' · '+t('Project version ','גרסת הפרויקט ')+version
  const location=receipt.anchor?inline(address(receipt.anchor)):inline(lookup.anchor!.path)
  const rows=receipt.rows.map(row=>'- '+inline(address(row))+' · '+inline(excerpt(files,row))+(row.definition?t(' · Declaration',' · הגדרה'):''))
  const more=receipt.total>rows.length?t('Showing the first '+rows.length+' locations.','מוצגים '+rows.length+' המיקומים הראשונים.'):''
  if(receipt.status==='ambiguous')return [title,t('There are several distinct bindings for ','נמצאו כמה קישורים שונים עבור ')+inline(lookup.symbol)+' '+t('in ','בקובץ ')+location+'. '+t('Specify a line or column to select one.','ציינו שורה או עמודה כדי לבחור אחד.'),more,rows.join('\n')].filter(Boolean).join('\n\n')
  if(receipt.status==='anchor_missing')return [title,t('The exact identifier ','המזהה המדויק ')+inline(lookup.symbol)+' '+t('could not be found at the requested location in ','לא נמצא במיקום המבוקש בקובץ ')+location+'.'].join('\n\n')
  if(receipt.status==='unresolved')return [title,t('The language service could not resolve a local symbol result for ','שירות השפה לא הצליח לאתר תוצאת סמל מקומית עבור ')+inline(lookup.symbol)+' · '+location+'.'].join('\n\n')
  const summary=lookup.kind==='definitions'?
    t('Resolved '+receipt.total+' local definition locations for ','נמצאו '+receipt.total+' מיקומי הגדרה מקומיים עבור '):
    t('Resolved '+receipt.total+' symbol-linked reference locations for ','נמצאו '+receipt.total+' מיקומי הפניה המקושרים לסמל עבור ')
  return [title,summary+inline(lookup.symbol)+' · '+location+'.',t('The language service loaded '+receipt.files+' supported project source files.','שירות השפה טען '+receipt.files+' קובצי מקור נתמכים בפרויקט.'),more,rows.join('\n')].filter(Boolean).join('\n\n')
}
