import type {Attachment,Conversation,Locale,Message,SourceRef} from './kinds'
import type {FactualAudit} from './factualReliability'
import {fieldCalculation,fieldArithmeticAnswer,literalFieldLabel,literalRecord,type FieldCalculation,type FieldMatch} from './documentArithmetic'

type Request={labels:string[],literal:boolean,calculation?:FieldCalculation}
type Location={section:number,start:number,offset:number,length:number}
type Matches={count:number,locations:Location[],limited:boolean}
type Entry={raw:string,partial:Map<string,Matches>,complete?:Map<string,Matches>,scans:number,unindexable:boolean}
export type FieldWork={characters:number,lines:number,lookups:number,indexWrites:number}
export type FieldMethod='direct'|'memo'|'indexed'|'adaptive'
const maximumText=500_000, maximumFields=2048, maximumMatches=10
const empty=():Matches=>({count:0,locations:[],limited:false})
const normalize=(s:string)=>s.normalize('NFC').toLowerCase().replace(/\s+/gu,' ').trim()
const validLabel=(s:string)=>s.length>=1&&s.length<=140&&/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ()._/%+\-־]*$/u.test(s)

// This is a literal record lookup. Broader questions about the meaning of
// a document continue through the ordinary evidence-grounded conversation.
function fieldRequest(text:string):Request|undefined{
  const q=text.trim().replace(/[?.!]$/u,'').trim()
  if(q.length>850||/[\r\n]/u.test(q))return
  const doc='(?:the\\s+)?(?:attached|uploaded)\\s+(?:word\\s+)?(?:document|documents|file|files|note|notes|report|reports)'
  const atEnd=q.match(new RegExp('^(.*?)\\s+(in|from|according to|across)\\s+'+doc+'$','iu'))
  const atStart=q.match(new RegExp('^according to\\s+'+doc+'[,،]?\\s+(.+)$','iu'))
  const hebrew=q.match(/^(.*?)\s+(במסמך המצורף|מהמסמך המצורף|בקובץ המצורף|מהקובץ המצורף|במסמכים המצורפים|מהמסמכים המצורפים|בקבצים המצורפים|מהקבצים המצורפים|בין המסמכים המצורפים|בין הקבצים המצורפים)$/u)
  const body=(atEnd?.[1]??atStart?.[1]??hebrew?.[1])?.trim()
  if(!body)return
  const across=atEnd?.[2].toLowerCase()==='across'||hebrew?.[2].startsWith('בין ')===true
  const calculation=fieldCalculation(body,across)
  if(calculation){
    const operands=calculation.operands
    if(!operands.every(o=>validLabel(o.label)))return
    const labels=[...new Map(operands.map(o=>[normalize(o.label),o.label])).values()]
    return {labels,literal:true,calculation}
  }
  if(across)return
  const selection=body.match(/^(?:please\s+)?(?:what (?:is|are)|extract|look up|show|find)\s+(?:the\s+)?(?:(?:exact\s+)?(?:value|values|field|fields)\s+(?:of|for)\s+)?(.+)$/iu)?.[1]??
    body.match(/^(?:מה(?:ו|ם)?\s+(?:(?:הערך|הערכים|השדה|השדות)\s+של\s+)?|(?:מצא|מצאי|הצג|הציגי|חלץ|חלצי|שלוף|שלפי)\s+(?:את\s+)?)(.+)$/u)?.[1]
  if(!selection)return
  const quoted=[...selection.matchAll(/"([^"\r\n]+)"|“([^”\r\n]+)”|`([^`\r\n]+)`/gu)]
  if(quoted.length){
    if(quoted.length>4||selection.replace(/"[^"\r\n]+"|“[^”\r\n]+”|`[^`\r\n]+`/gu,'#').replace(/\s+/gu,' ').trim().match(/^#(?:\s*(?:,|and|ו[-־]?)\s*#){0,3}$/iu)===null)return
    const labels=quoted.map(m=>(m[1]??m[2]??m[3]).trim())
    if(!labels.every(validLabel)||new Set(labels.map(normalize)).size!==labels.length)return
    return {labels,literal:true}
  }
  if(validLabel(selection))return {labels:[selection],literal:false}
}

// Only the latest visible authored attachment group is eligible. New
// attachments replace the group, even when the new format is unsupported.
function scope(last:Message|undefined,c?:Conversation,visible?:Message[]){
  if(!last||last.role!=='user'||last.mode==='build'||last.undo||last.libraryRequest||last.datasets?.length||last.inputVersion||last.inputWriting||c?.selected||c?.writingId||c?.datasets?.length||c?.project)return
  const request=fieldRequest(last.content)
  if(!request)return
  let author=last
  if(!author.attachments?.length){
    if(!c||c.origin||c.cutoff!==undefined&&(!Number.isSafeInteger(c.cutoff)||c.cutoff<0||c.editBoundary===undefined))return
    const boundary=c.editBoundary??0
    if(!Number.isSafeInteger(boundary)||boundary<0||boundary>c.messages.length)return
    const end=c.messages.at(-1)===last?c.messages.length-1:c.messages.length
    let earlier:Message|undefined
    for(let i=end-1;i>=boundary;i--){
      const candidate=c.messages[i]
      if(candidate.role==='user'&&candidate.attachments?.length){earlier=candidate;break}
    }
    if(!earlier||earlier.mode==='build'||earlier.libraryRequest||earlier.datasets?.length||earlier.inputVersion||earlier.inputWriting||visible&&!visible.includes(earlier))return
    author=earlier
  }
  const files=author.attachments!
  if(files.length>5||!files.every(f=>f.format==='docx'&&typeof f.text==='string'&&f.text.length>0)||files.reduce((n,f)=>n+f.text.length,0)>maximumText)return
  return {request,author,files}
}

export function sourceFieldIntent(last:Message|undefined,c?:Conversation,visible?:Message[]){
  return scope(last,c,visible)?.request.literal===true
}

// Locations point into the original extraction, so no second stored copy of
// an answer or generated proposition is ever needed. Weak keys expire with
// the attachment and an exact current-text check invalidates any changed file.
export class FieldCatalog {
  private entries=new WeakMap<Attachment,Entry>()
  private admissions=0

  lookup(file:Attachment,labels:string[],method:FieldMethod,work:FieldWork):Matches[]{
    const keys=labels.map(normalize)
    let entry=this.entries.get(file)
    if(method==='direct'||!entry||entry.raw!==file.text){
      entry={raw:file.text,partial:new Map(),scans:0,unindexable:false}
      if(method!=='direct'){
        if(this.admissions===8){this.entries=new WeakMap();this.admissions=0}
        this.entries.set(file,entry);this.admissions++
      }
    }
    work.lookups+=keys.length
    if(entry.complete)return keys.map(k=>entry.complete!.get(k)??empty())
    const missing=new Set(keys.filter(k=>!entry!.partial.has(k)))
    if(missing.size){
      // One-off queries rent the scan. A miss after a prior full scan can
      // justify indexing the same evidence, within fixed retention limits.
      let complete=!entry.unindexable&&(method==='indexed'||method==='adaptive'&&entry.scans>=1)?new Map<string,Matches>():undefined
      const found=new Map([...missing].map(k=>[k,empty()]))
      work.characters+=file.text.length
      let records=0,offset=0
      for(const [section,text] of file.text.split('\f').entries()){
        for(const match of text.matchAll(/[^\r\n]+/gu)){
          work.lines++
          const line=match[0],colon=line.indexOf(':')
          if(colon<1)continue
          const label=normalize(line.slice(0,colon))
          if(!validLabel(label))continue
          const start=match.index!,length=line.length
          const safe=length<=600&&!/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(line)
          const add=(set:Matches)=>{
            set.count++
            if(!safe||set.locations.length===maximumMatches)set.limited=true
            else set.locations.push({section,start,offset:offset+start,length})
          }
          const queried=found.get(label)
          if(queried)add(queried)
          if(complete){
            if(++records>maximumFields*2||!complete.has(label)&&complete.size===maximumFields){complete=undefined;entry.unindexable=true}
            else{
              const set=complete.get(label)??empty()
              add(set);complete.set(label,set);work.indexWrites++
            }
          }
        }
        offset+=text.length+1
      }
      entry.scans++
      if(complete){
        entry.complete=complete;entry.partial.clear()
        return keys.map(key=>complete!.get(key)??empty())
      }
      for(const [key,result] of found){
        entry.partial.set(key,result)
        if(method!=='direct')work.indexWrites++
      }
    }
    const result=keys.map(key=>{
      const value=entry!.partial.get(key)??empty()
      if(method!=='direct'&&!missing.has(key)){
        entry!.partial.delete(key);entry!.partial.set(key,value);work.indexWrites++
      }
      return value
    })
    while(entry.partial.size>32)entry.partial.delete(entry.partial.keys().next().value!)
    return result
  }

  retained(file:Attachment){
    const entry=this.entries.get(file)
    if(!entry||entry.raw!==file.text)return {labels:0,locations:0}
    const tables=entry.complete?[entry.partial,entry.complete]:[entry.partial]
    return {labels:tables.reduce((n,m)=>n+m.size,0),locations:tables.reduce((n,m)=>n+[...m.values()].reduce((k,v)=>k+v.locations.length,0),0)}
  }
}

const catalog=new FieldCatalog()

export function sourceFieldTurn(c:Conversation,visible:Message[],locale:Locale,signal:AbortSignal){
  const selected=scope(c.messages.at(-1),c,visible)
  if(!selected)return
  signal.throwIfAborted()
  const {request,author,files}=selected
  const work:FieldWork={characters:0,lines:0,lookups:0,indexWrites:0}
  const byFile:FieldMatch[][]=[]
  for(const [attachment,file] of files.entries()){
    const matches=catalog.lookup(file,request.labels,c.policy==='off'?'direct':'adaptive',work)
    byFile.push(matches.map(match=>{
      const result:FieldMatch={count:match.count,limited:match.limited,sources:[]}
      for(const loc of match.locations){
        const text=file.text.slice(loc.offset,loc.offset+loc.length)
        if(text?.length!==loc.length){result.limited=true;continue}
        result.sources.push({message:author.id,attachment,name:file.name,format:'docx',section:loc.section,start:loc.start,text})
      }
      return result
    }))
  }
  const totals=request.labels.map((_,i)=>({count:byFile.reduce((n,m)=>n+m[i].count,0),limited:byFile.some(m=>m[i].limited),sources:byFile.flatMap(m=>m[i].sources)}))
  if(request.calculation){
    const calculation=request.calculation
    const groups=calculation.across?byFile.map(matches=>({label:request.labels[0],match:matches[0]})):
      calculation.operands.map(operand=>{
        const i=request.labels.findIndex(label=>normalize(label)===normalize(operand.label))
        if(!operand.file)return {label:operand.label,match:totals[i]}
        const selected=files.flatMap((file,j)=>typeof file.name==='string'&&file.name.normalize('NFC')===operand.file!.normalize('NFC')?[j]:[])
        return selected.length===1?{label:operand.label,match:byFile[selected[0]][i]}:{label:operand.label,match:{count:0,limited:false,sources:[]},fileAmbiguous:true}
      })
    return fieldArithmeticAnswer(calculation,groups,locale)
  }
  const tooMany=totals.reduce((n,r)=>n+r.count,0)>maximumMatches
  if(!request.literal&&(tooMany||totals.some(r=>!r.count||r.limited)))return
  const he=locale==='he', sources:SourceRef[]=[],lines:string[]=[]
  if(tooMany){
    lines.push(he?'נמצאו יותר מעשר רשומות עם התוויות המבוקשות. כדאי לצמצם את הבקשה לתווית אחת או למסמך אחד.':'More than ten matching entries were found. Please narrow the lookup to one field or one document.')
  }else for(const [i,result] of totals.entries()){
    if(result.limited){lines.push((he?'לא ניתן להציג במלואה את הרשומה של ':'Could not display the complete entry for ')+literalFieldLabel(request.labels[i])+'.');continue}
    if(!result.count){lines.push((he?'לא נמצאה שורת רשומה עם התווית המדויקת ':'No standalone record line with the exact label ')+literalFieldLabel(request.labels[i])+(he?' בטקסט שחולץ מהמסמך.':' in the extracted document text.'));continue}
    const values=result.sources.map(source=>source.text.slice(source.text.indexOf(':')+1).trim()).filter(Boolean)
    if(new Set(values).size>1)lines.push(he?'ברשומות שנמצאו לתווית זו מופיעים ערכים שונים. אי אפשר לקבוע מהן ערך יחיד.':'The matching entries for this label contain different recorded values. They do not establish a single value.')
    for(const source of result.sources){
      sources.push(source)
      lines.push(literalRecord(source,sources.length))
      if(!source.text.slice(source.text.indexOf(':')+1).trim())lines.push(he?'בשורה זו אין ערך אחרי התווית.':'This extracted line has no value after the label.')
    }
  }
  const audit:FactualAudit={version:1,risk:'complex',revised:false,claims:sources.map(s=>({kind:/\d/u.test(s.text)?'quantity':'explanation',status:'source'})),counts:{source:sources.length,computed:0,provisional:0,omitted:0}}
  const lead=sources.length?(he?'אלה הרשומות המתאימות בטקסט שבמסמך המצורף.':'Matching entries in the attached document text.')+'\n\n':''
  return {content:lead+lines.join('\n\n'),sources,factualAudit:audit,inputTokens:0,outputTokens:0}
}
