import type {Conversation,Locale} from './kinds'
import {literalMeasurements} from './claimEvidence'
import {savedSources} from './webEvidence'
import {pdfReadFor} from './pdfRead'

type Relation='location'|'partOf'|'memberOf'|'belongsTo'|'owns'|'acquired'|'subsidiary'
export type Entity={id:string,label:string}
export type EvidenceOrigin={turn:string,name:string,kind:'web'|'document'|'text',key:string,
  section?:number,format?:'pdf'|'docx',url?:string,retrievedAt?:number,ocr?:boolean}
export type Witness={origin:EvidenceOrigin,quote:string,start:number,value:string}
export type Connection={id:string,subject:Entity,kind:'measurement'|'relationship',relation?:Relation,target?:Entity,
  unit?:string,noun?:string,witnesses:Witness[],different:boolean}
export type EvidenceGraph={entities:Entity[],connections:Connection[],examined:number,limited:boolean}
type Source={origin:EvidenceOrigin,text:string}
const sentence=new Intl.Segmenter('und',{granularity:'sentence'})
const fold=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/gu,' ').trim()
const entityKey=(s:string)=>fold(s).replace(/^the /u,'')
const simple=(s:string)=>s.length>=2&&s.length<=100&&s.split(/\s+/u).length<=10&&/\p{L}{2}/u.test(s)&&
  /^[\p{L}\p{N}\p{M} .,'’&\-־]+$/u.test(s)&&
  !/^(?:it|this|that|they|we|he|she|these|those|the same|הוא|היא|זה|זאת|הם|הן)(?:\s|$)/iu.test(s)

const relations:[Relation,RegExp][]=[
  ['location',/^(.+?) (?:is|was) located in (.+)$/iu],
  ['partOf',/^(.+?) (?:is|was) (?:a )?part of (.+)$/iu],
  ['memberOf',/^(.+?) (?:is|was) a member of (.+)$/iu],
  ['belongsTo',/^(.+?) belongs to (.+)$/iu],
  ['owns',/^(.+?) owns (.+)$/iu],
  ['acquired',/^(.+?) acquired (.+)$/iu],
  ['subsidiary',/^(.+?) (?:is|was) a subsidiary of (.+)$/iu],
  ['location',/^(.+?) (?:נמצא|נמצאת|ממוקם|ממוקמת) ב(.+)$/u],
  ['partOf',/^(.+?) (?:(?:הוא|היא) )?חלק מ(.+)$/u],
  ['belongsTo',/^(.+?) (?:שייך|שייכת) ל(.+)$/u],
  ['acquired',/^(.+?) (?:רכש|רכשה) את (.+)$/u],
  ['owns',/^(.+?) בעלים של (.+)$/u],
]

function literalRelation(quote:string){
  if(quote.length>160||/\b(?:not|never|may|might|could|possibly|perhaps|and|or|unless|because|according|if)\b|(?:לא |ייתכן|אולי|אבל|בגלל|למעט|אם )/iu.test(quote))return
  const line=quote.trim().replace(/[.!?。！？]+$/u,'').replace(/\s+/gu,' ')
  for(const [relation,pattern] of relations){
    const found=pattern.exec(line)
    if(!found)continue
    const subject=found[1].trim(),target=found[2].trim()
    if(simple(subject)&&simple(target)&&entityKey(subject)!==entityKey(target))return {subject,target,relation}
  }
}

// Only saved local attachment extractions authored in this conversation and
// complete public source receipts are available here. Revocable tool answers
// require their own current authorization procedures and do not enter a graph.
function* eligibleSources(chat:Conversation):Generator<Source>{
  for(let i=chat.messages.length-1;i>=0;i--){
    const message=chat.messages[i]
    if(!message.id)continue
    if(message.role==='user'&&!message.libraryRequest&&!message.datasets?.length){
      for(const [attachment,file] of (message.attachments??[]).entries()){
        if(typeof file.text!=='string'||typeof file.name!=='string'||file.format&&file.format!=='pdf'&&file.format!=='docx')continue
        const format=file.format==='pdf'||file.format==='docx'?file.format:undefined
        const parts=format?file.text.split('\f'):[file.text]
        const scanned=pdfReadFor(file)
        for(const [section,text] of parts.entries()){
          if(!text.trim())continue
          yield {text,origin:{turn:message.id,name:file.name,kind:format?'document':'text',
            key:JSON.stringify([message.id,'attachment',attachment,section]),format,section:format?section+1:undefined,
            ocr:scanned?.ocrPages.includes(section+1)||undefined}}
        }
      }
    }else if(message.role==='assistant'&&(!message.state||message.state==='done')&&!message.data&&!message.libraryAnswer){
      for(const [index,source] of savedSources(message).entries())
        yield {text:source.text,origin:{turn:message.id,name:source.title,kind:'web',key:JSON.stringify([message.id,'web',index]),
          url:source.url,retrievedAt:source.retrievedAt}}
    }
  }
}

function* quotes(text:string){
  for(const line of text.matchAll(/[^\r\n]+/gu)){
    for(const part of sentence.segment(line[0])){
      const quote=part.segment.trim()
      if(quote&&quote.length<=160)yield {quote,start:line.index+part.index+part.segment.indexOf(quote)}
    }
  }
}

export function conversationConnections(chat:Conversation):EvidenceGraph{
  const entities=new Map<string,Entity>(),connections=new Map<string,Connection>()
  let examined=0,remaining=1024*1024,witnesses=0,limited=false
  const entity=(label:string)=>{
    const id=entityKey(label),existing=entities.get(id)
    if(existing)return existing
    const value={id,label};entities.set(id,value);return value
  }
  function insert(id:string,connection:Omit<Connection,'id'|'witnesses'|'different'>,witness:Witness){
    const row=connections.get(id)??{id,...connection,witnesses:[],different:false}
    if(row.witnesses.some(existing=>existing.origin.key===witness.origin.key&&existing.start===witness.start&&existing.value===witness.value))return
    if(!connections.has(id)&&connections.size>=200||witnesses>=512){limited=true;return}
    row.witnesses.push(witness);witnesses++
    row.different=row.kind==='measurement'&&new Set(row.witnesses.map(item=>item.value)).size>1&&
      new Set(row.witnesses.map(item=>item.origin.key)).size>1
    connections.set(id,row)
  }
  for(const source of eligibleSources(chat)){
    if(examined>=128||source.text.length>remaining||limited){limited=true;break}
    examined++;remaining-=source.text.length
    for(const {quote,start} of quotes(source.text)){
      for(const measure of literalMeasurements(quote)){
        if(!simple(measure.subject))continue
        const subject=entity(measure.subject),id=JSON.stringify(['measurement',subject.id,measure.frame])
        insert(id,{subject,kind:'measurement',unit:measure.unit,noun:measure.noun},
          {origin:source.origin,quote,start,value:measure.value})
      }
      const relation=literalRelation(quote)
      if(relation){
        const subject=entity(relation.subject),target=entity(relation.target),id=JSON.stringify([subject.id,relation.relation,target.id])
        insert(id,{subject,target,kind:'relationship',relation:relation.relation},
          {origin:source.origin,quote,start,value:target.label})
      }
      if(limited)break
    }
  }
  const edges=[...connections.values()]
  const present=new Set(edges.flatMap(edge=>edge.target?[edge.subject.id,edge.target.id]:[edge.subject.id]))
  return {entities:[...entities.values()].filter(node=>present.has(node.id)),connections:edges,examined,limited}
}

export function connectionLabel(connection:Connection,locale:Locale){
  if(connection.kind==='measurement')return locale==='he'?'מדידה שדווחה':'Reported measurement'
  const names=locale==='he'?{location:'מיקום',partOf:'חלק מ',memberOf:'חבר ב',belongsTo:'שייך ל',owns:'בעלות על',acquired:'רכישה של',subsidiary:'חברת בת של'}:
    {location:'Located in',partOf:'Part of',memberOf:'Member of',belongsTo:'Belongs to',owns:'Owns',acquired:'Acquired',subsidiary:'Subsidiary of'}
  return names[connection.relation!]
}

export function findConnections(graph:EvidenceGraph,query:string,locale:Locale){
  const words=fold(query).split(' ').filter(Boolean)
  return graph.connections.filter(connection=>{
    const haystack=fold([connection.subject.label,connection.target?.label??'',connectionLabel(connection,locale),
      ...connection.witnesses.flatMap(w=>[w.value,w.quote,w.origin.name,w.origin.url??''])].join(' '))
    return words.every(word=>haystack.includes(word))
  })
}
