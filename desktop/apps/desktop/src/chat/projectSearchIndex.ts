import type {Conversation,Files,Message,Version} from './kinds'
import type {FileRef} from './strategy'

const SLOT_COUNT=128
const unknown=0,absent=1,present=2
type Row={hash:string,hits:Uint8Array}

// Cache only requested term membership and exact file digests. No source
// text is copied into the index or persisted in the journal.
export class ProjectSearchIndex {
  private rows=new Map<string,Row>()
  private slots=new Map<string,number>()
  private verifiedHash?:string
  private catalogRef?:WeakRef<FileRef[]>
  private scanned=0
  private reused=0
  private hashed=0

  async catalog(files:Files,hashText:(text:string)=>Promise<string>,verifiedHash:string,signal?:AbortSignal):Promise<FileRef[]>{
    const unchanged=this.verifiedHash===verifiedHash,next=new Map<string,Row>(),refs:FileRef[]=[]
    const paths=Object.keys(files).sort()
    this.hashed=0
    for(let i=0;i<paths.length;i+=48){
      signal?.throwIfAborted()
      const batch=await Promise.all(paths.slice(i,i+48).map(async path=>{
        const text=files[path],old=this.rows.get(path)
        const reuse=unchanged&&old
        if(!reuse)this.hashed++
        const hash=reuse?old.hash:await hashText(text)
        const row=old?.hash===hash?old:{hash,hits:new Uint8Array(SLOT_COUNT)}
        return {path,text,hash,row}
      }))
      for(const {path,text,hash,row} of batch){next.set(path,row);refs.push(Object.freeze({path,text,hash}))}
    }
    signal?.throwIfAborted()
    this.rows=next
    this.verifiedHash=verifiedHash
    this.catalogRef=new WeakRef(refs)
    return refs
  }

  private prepare(query:Set<string>){
    const requested=new Map<string,number>()
    if(query.size>SLOT_COUNT)return requested
    for(const term of query){
      let slot=this.slots.get(term)
      if(slot===undefined){
        if(this.slots.size<SLOT_COUNT)slot=this.slots.size
        else{
          // Existing requested terms retain their slots during this pass.
          const evict=[...this.slots.keys()].find(word=>!query.has(word))!
          slot=this.slots.get(evict)!
          this.slots.delete(evict)
          for(const row of this.rows.values())row.hits[slot]=unknown
        }
      }else this.slots.delete(term)
      this.slots.set(term,slot)
      requested.set(term,slot)
    }
    return requested
  }

  // Each eligible file is covered by overlapping short lexical windows.
  // A very long identifier stays visible to the separate exact lookup.
  // Nothing here claims semantic equivalence beyond the shared tokenizer.
  async lookup(files:FileRef[],query:Set<string>,keywords:(text:string)=>Set<string>,signal?:AbortSignal){
    const requested=this.prepare(query),sameCatalog=this.catalogRef?.deref()===files
    const results=new Map<string,Set<string>>()
    this.scanned=0;this.reused=0
    let processed=0
    for(const file of files){
      signal?.throwIfAborted()
      const stored=this.rows.get(file.path)
      const valid=!!stored&&stored.hash===file.hash&&sameCatalog&&requested.size===query.size
      const row=valid?stored:undefined
      const found=new Set<string>(),remaining=new Set<string>()
      for(const term of query){
        const value=row?.hits[requested.get(term)!]??unknown
        if(value===present)found.add(term)
        else if(value===unknown)remaining.add(term)
      }
      if(remaining.size){
        this.scanned++
        const text=(file.text??'').replace(/([a-z])([A-Z])/g,'$1 $2')
        processed+=text.length
        // Short windows avoid the lexical tokenizer's 96-term cap, even
        // in densely packed source. Overlap carries words across boundaries.
        const word=/[\p{L}\p{N}\p{M}]/u
        const part=(at:number)=>word.test(String.fromCodePoint(text.codePointAt(at)??0))
        const low=(at:number)=>text.charCodeAt(at)>=0xdc00&&text.charCodeAt(at)<=0xdfff
        const continues=(at:number)=>at<text.length&&(low(at)||part(low(at-1)?at-2:at-1)&&part(at))
        for(let i=0;i<text.length&&remaining.size;){
          let end=Math.min(text.length,i+176)
          while(continues(end))end++
          for(const word of keywords(text.slice(i,end)))if(remaining.delete(word))found.add(word)
          if(end===text.length)break
          i=Math.max(i+128,end-48)
          while(i<end&&continues(i))i++
        }
        if(row)for(const [term,slot] of requested)row.hits[slot]=found.has(term)?present:absent
      }else this.reused++
      results.set(file.path,found)
      if(processed>=262144){
        processed=0
        await new Promise<void>(resolve=>setTimeout(resolve,0))
      }
    }
    signal?.throwIfAborted()
    return results
  }

  coverage(){return {files:this.rows.size,hashedFiles:this.hashed,scannedFiles:this.scanned,reusedFiles:this.reused}}

  declarations(goal:string,files:FileRef[]){
    const names=new Set<string>()
    for(const match of goal.matchAll(/`([^`\r\n]+)`|[\p{L}_$][\p{L}\p{M}\p{N}_$]*/gu)){
      const symbol=match[1]??match[0]
      if(isIdentifier(symbol)&&(match[1]||/[a-z][A-Z]|_|\$/u.test(symbol)))names.add(symbol)
      if(names.size>=8)break
    }
    const offsets=new Map<string,number>()
    if(names.size)for(const file of files){
      const candidates=declarationOffsets(file.path,file.text??'',names,2)
      // Focus directly only when this file has one matching declaration.
      if(candidates.length===1)offsets.set(file.path,candidates[0].offset)
    }
    return offsets
  }
}

let active:{scope:string,index:ProjectSearchIndex}|undefined
export async function scopedProjectCatalog(c:Conversation,base:Version,hashText:(text:string)=>Promise<string>,signal?:AbortSignal){
  // The caller has already verified the exact selected private snapshot. A
  // branch, owner, deletion/forget boundary or conversation change cannot
  // inherit a different project's cache. A new immutable local revision can
  // reuse only rows whose actual text digest is still the same.
  const scope=JSON.stringify([c.id,base.owner,c.origin??'',c.cutoff??0,c.editBoundary??0])
  const eligible=base.owner===c.id&&base.id===c.selected&&!!base.hash
  if(!eligible||active?.scope!==scope)active=eligible?{scope,index:new ProjectSearchIndex()}:undefined
  const index=active?.index??new ProjectSearchIndex()
  return {files:await index.catalog(base.files,hashText,base.hash??'',signal),index}
}

const identifier='[\\p{L}_$][\\p{L}\\p{M}\\p{N}_$]{0,119}'
const literal=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
const isIdentifier=(s:string)=>new RegExp('^'+identifier+'$','u').test(s)

// Common declaration spellings, bounded to exact physical source lines.
// These are candidates for a named symbol, not a language-server binding.
export function declarationOffsets(path:string,text:string,names:Set<string>,limit=Infinity){
  let pattern:RegExp|undefined
  if(/\.[cm]?[jt]sx?$/iu.test(path))pattern=/^[ \t]*(?:export[ \t]+(?:default[ \t]+)?)?(?:declare[ \t]+)?(?:async[ \t]+)?(?:function[ \t]*\*?|class|interface|type|enum|const|let|var)[ \t]+([\p{L}_$][\p{L}\p{M}\p{N}_$]*)/gmu
  else if(/\.py$/iu.test(path))pattern=/^[ \t]*(?:(?:async[ \t]+)?(?:def|class)[ \t]+([\p{L}_][\p{L}\p{M}\p{N}_]*)|([\p{L}_][\p{L}\p{M}\p{N}_]*)[ \t]*=(?!=))/gmu
  else if(/\.rs$/iu.test(path))pattern=/^[ \t]*(?:pub(?:\([^\r\n)]{1,80}\))?[ \t]+)?(?:async[ \t]+)?(?:unsafe[ \t]+)?(?:fn|struct|enum|trait|type|const|static|mod)[ \t]+([\p{L}_][\p{L}\p{M}\p{N}_]*)/gmu
  else if(/\.go$/iu.test(path))pattern=/^[ \t]*(?:func|type|const|var)[ \t]+([\p{L}_][\p{L}\p{M}\p{N}_]*)/gmu
  if(!pattern)return []
  const rows:{name:string,offset:number}[]=[]
  for(const match of text.matchAll(pattern)){
    const name=match[1]??match[2]
    if(names.has(name)){
      rows.push({name,offset:match.index+match[0].lastIndexOf(name)})
      if(rows.length>=limit)break
    }
  }
  return rows
}

export type SymbolAnchor={path:string,line?:number,column?:number}
export type Lookup={kind:'references'|'definitions',symbol:string,anchor?:SymbolAnchor}
export function authoredSourceLookup(text:string):Lookup|undefined{
  if(/[\r\n\p{C}]/u.test(text)||text.length>850)return
  const found=/^(.*?)(?:\s+in\s+(?:the\s+file\s+)?|\s+בקובץ\s+|\s+ב[-־]?\s*)(?:`([^`\r\n]{1,512})`|([\p{L}\p{M}\p{N}_./@$+-]{0,511}[\p{L}\p{M}\p{N}_@$+-]))(?:\s+(?:at\s+)?line\s+(\d{1,6})(?:\s+column\s+(\d{1,6}))?|\s+בשורה\s+(\d{1,6})(?:\s+בעמודה\s+(\d{1,6}))?)?[.!? ]*$/iu.exec(text.trim())
  const suffix=found&&(found[2]||/[./]/u.test(found[3]))?found:undefined
  const phrase=suffix?suffix[1]:text.trim()
  if(phrase.length>220)return
  const line=suffix&&(suffix[4]??suffix[6]),column=suffix&&(suffix[5]??suffix[7])
  const anchor:SymbolAnchor|undefined=suffix?{path:suffix[2]??suffix[3],...(line?{line:Number(line)}:{}),...(column?{column:Number(column)}:{})}:undefined
  if(anchor&&(anchor.line!==undefined&&(anchor.line<1||anchor.line>524288)||anchor.column!==undefined&&(anchor.column<1||anchor.column>524288)))return
  const target='(?:`('+identifier+')`|('+identifier+'))'
  const reference=new RegExp('^(?:(?:please )?(?:find|list|show) (?:all )?'+(anchor?'(?:semantic )?':'')+'(?:references|occurrences|uses) (?:of |to )|(?:מצא|הצג|תמצא) (?:את )?(?:כל )?(?:ההפניות|המופעים) (?:של |ל[-־]? ?))'+target+'[.!? ]*$','iu')
  const definition=new RegExp('^(?:(?:please )?(?:find|show) (?:the )?definition of '+target+'|where is '+target+' defined|(?:איפה|היכן) (?:מוגדר|מוגדרת) '+target+')[.!? ]*$','iu')
  const match=reference.exec(phrase)
  if(match)return {kind:'references',symbol:match[1]??match[2],...(anchor?{anchor}:{})}
  const declared=definition.exec(phrase)
  const symbol=declared?.slice(1).find(Boolean)
  if(symbol)return {kind:'definitions',symbol,...(anchor?{anchor}:{})}
}

export function sourceLookupRequest(c:Conversation|undefined,q:Message|undefined=c?.messages.at(-1)){
  if(!c?.selected||!q||q.role!=='user'||q.mode==='build'||q.mode==='chat'||q.attachments?.length||q.datasets?.length||c.datasets?.length||
    q.undo||c.writingId||q.inputVersion!==c.selected||q.inputWriting!==undefined)return
  const versions=c.versions.filter(v=>v.id===c.selected)
  if(versions.length!==1||!versions[0].project||versions[0].owner!==c.id||!versions[0].hash)return
  const lookup=authoredSourceLookup(q.content)
  if(lookup)return {...lookup,base:versions[0]}
}

export async function exactSourceLookup(files:Files,lookup:Lookup,signal?:AbortSignal){
  const references:{path:string,line:number,column:number,text:string}[]=[]
  const names=new Set([lookup.symbol])
  const pattern=new RegExp('(?<![\\p{L}\\p{M}\\p{N}_$])'+literal(lookup.symbol)+'(?![\\p{L}\\p{M}\\p{N}_$])','gu')
  let total=0,processed=0
  for(const path of Object.keys(files).sort()){
    signal?.throwIfAborted()
    const text=files[path]
    const declarations=lookup.kind==='definitions'?declarationOffsets(path,text,names):[]
    const offsets=lookup.kind==='definitions'?declarations.map(row=>row.offset):function*(){
      for(const match of text.matchAll(pattern))yield match.index
    }()
    const breaks=/\r\n|[\r\n\u2028\u2029]/g
    let line=1,lineStart=0,lineEnd=breaks.exec(text)
    for(const offset of offsets){
      total++
      if(references.length>=60)continue
      while(lineEnd&&lineEnd.index<offset){line++;lineStart=lineEnd.index+lineEnd[0].length;lineEnd=breaks.exec(text)}
      const begin=Math.max(lineStart,offset-75),end=Math.min(lineEnd?.index??text.length,offset+lookup.symbol.length+100)
      references.push({path,line,column:offset-lineStart+1,text:text.slice(begin,end).replace(/\r$/u,'')})
    }
    processed+=text.length
    if(processed>=262144){
      processed=0
      await new Promise<void>(resolve=>setTimeout(resolve,0))
    }
  }
  signal?.throwIfAborted()
  return {total,files:Object.keys(files).length,references}
}
