import type {Conversation,Locale,Message} from './kinds'
import type {DataCitation,DatasetRef} from './dataTypes'
import {dataJob,dataError} from './dataBridge'
import {checkGrants} from './dataRecovery'
import {citationLocation} from './dataDisplay'
import {studio} from './tools'

const key=/^[a-f0-9]{32}$/
const version=/^[a-f0-9]{64}$/
const location=/^(?:(?:line|page|paragraph|slide|body line) [1-9]\d{0,6}|header (?:From|To|Date|Subject))(?: · \+[1-9]\d{0,7})?$/u
const maxQuotes=4
const reference=/\[S(\d+)\]|(?:\b(?:sources?|citations?|references?)\s+(?:S|#|no\.?\s*)?|מקור(?:ות)?\s*(?:מס(?:פר|׳)?\s*)?S?)(\d+(?:\s*(?:,|and|ו[־-]?)\s*S?\d+)*)(?![\d\w])|\bS(\d+)\b/giu
const quoteRequest=/^(?:(?:please\s+)?(?:quote|show|read|repeat|cite|give me|explain|compare)\b.*|(?:what (?:exactly )?(?:did|does)|what (?:is|was) the exact wording)\b.*|(?:ת?צטט|ציטוט|הצג|הרא[יה]|קרא|תראה|תסביר|השווה|השוו|חזור על|מה (?:בדיוק )?(?:כתוב|נאמר))[^\n]*)$/iu

type Target={slot:number,location:string,section:number,passage:number,length:number,hash:string,ocr:boolean}
type NativeQuote={target:Target,name:string,text:string}
type NativeReceipt={version:string,quotes:NativeQuote[],receipt:DatasetQuoteReceipt}
export type DatasetCitationRequest={version:1,prior:string,numbers:number[]}
export type DatasetQuoteReceipt={version:1,owner:string,sourceVersion:string,prior:string,
  quotes:{previous:number,source:DataCitation}[],proof:string}

function priorCitationTurn(messages:readonly Message[]){
  const current=messages.at(-1),prior=messages.at(-2),source=messages.at(-3)
  if(current?.role!=='user'||current.libraryRequest||current.attachments?.length||current.mode==='build'||prior?.role!=='assistant'||
    source?.role!=='user'||!prior.datasetCitationUnavailable&&(!source.datasets?.length||(!prior.data&&!prior.datasetQuote)))return
  return {current,prior,source}
}

// Require an authored quote/read request with explicit previous source
// numbers. Leave ordinary document questions and publication choices alone.
export function datasetCitationIntent(messages:readonly Message[]){
  const turn=priorCitationTurn(messages)
  if(!turn)return
  const question=turn.current.content.trim()
  if(question.includes('\n')||!quoteRequest.test(question))return
  const numbers=[...new Set([...question.matchAll(reference)].flatMap(m=>(m[1]??m[2]??m[3]).match(/\d+/g)!.map(Number)))]
  if(/\[S(?!\d+\])/iu.test(question))numbers.push(-1)
  if(!numbers.length)return
  return {...turn,numbers}
}

export function sameCitationScope(a:DatasetRef[]|undefined,b:DatasetRef[]|undefined){
  return !!a?.length&&!!b?.length&&a.length===b.length&&a.every((r,i)=>
    !r.live&&!b[i].live&&key.test(r.id)&&version.test(r.version)&&r.id===b[i].id&&
    r.version===b[i].version&&r.files===b[i].files&&Number.isSafeInteger(r.files)&&r.files>0)
}

function plainCitation(c:DataCitation|undefined){
  return !!c&&typeof c.id==='string'&&/^t(?:0|[1-9]\d{0,5})$/.test(c.id)&&
    typeof c.name==='string'&&!!c.name&&!/[\\/\p{Cc}]/u.test(c.name)&&
    typeof c.location==='string'&&location.test(c.location)&&typeof c.text==='string'&&
    !!c.text.trim()&&!c.text.includes('\0')&&Array.from(c.text).length<=600&&
    Number.isSafeInteger(c.section)&&Number.isSafeInteger(c.passage)&&c.section!>0&&
    c.section!<=c.passage!&&c.passage!<=1_000_000&&
    (c.ocr===undefined||typeof c.ocr==='boolean')&&
    Object.keys(c).every(k=>['id','name','location','text','section','passage','ocr'].includes(k))
}

export function validDatasetQuote(receipt:DatasetQuoteReceipt|undefined,owner?:string){
  return !!receipt&&Object.keys(receipt).length===6&&receipt.version===1&&key.test(receipt.owner)&&key.test(receipt.proof)&&
    (owner===undefined||receipt.owner===owner)&&key.test(receipt.prior)&&
    typeof receipt.sourceVersion==='string'&&receipt.sourceVersion.split(':').every(v=>version.test(v))&&Array.isArray(receipt.quotes)&&
    receipt.quotes.length>0&&receipt.quotes.length<=maxQuotes&&
    receipt.quotes.every(q=>q&&Object.keys(q).length===2&&
      Number.isSafeInteger(q.previous)&&q.previous>0&&q.previous<=48&&plainCitation(q.source))
    &&new Set(receipt.quotes.map(q=>q.previous)).size===receipt.quotes.length
}

async function hashText(text:string){
  if(!globalThis.crypto?.subtle)return studio<string>({op:'digest',source:text})
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}

export async function datasetCitationTurn(c:Conversation,locale:Locale,signal:AbortSignal,phase:(message:string)=>void){
  const intent=datasetCitationIntent(c.messages)
  if(!intent)return
  return recheckDatasetCitations(c,intent,locale,signal,phase)
}

export async function recheckDatasetCitations(c:Conversation,intent:{current:Message,prior:Message,source:Message,numbers:number[]},
  locale:Locale,signal:AbortSignal,phase:(message:string)=>void){
  const {current,prior,source,numbers}=intent,he=locale==='he'
  const t=(en:string,iw:string)=>he?iw:en
  const unavailable=()=>({datasetCitationUnavailable:true as const,content:t(
    'I couldn’t recheck those exact sources. Select the original unchanged local sources and run the source search again.',
    'לא ניתן היה לבדוק שוב את המקורות המדויקים. בחרו את המקורות המקומיים המקוריים ללא שינויים וחפשו בהם שוב.')})
  const grants=current.datasets
  if(prior.datasetCitationUnavailable||!grants?.length||!sameCitationScope(grants,c.datasets)||!sameCitationScope(grants,source.datasets)||c.origin||
    c.messages.length-3<(c.editBoundary??0)||source.undo||prior.undo||prior.state!=='done')return unavailable()
  const sourceVersion=grants.map(g=>g.version).join(':')
  const authored=current.datasetCitationRequest
  if(!authored||authored.version!==1||authored.prior!==prior.id||!Array.isArray(authored.numbers)||
    authored.numbers.length!==numbers.length||!authored.numbers.every((n,i)=>n===numbers[i]))return unavailable()
  const citations=prior.data?.citations??(validDatasetQuote(prior.datasetQuote)?prior.datasetQuote!.quotes.map(q=>q.source):undefined)
  if((prior.data?.version??prior.datasetQuote?.sourceVersion)!==sourceVersion||!key.test(prior.id)||!key.test(current.id)||
    !citations||numbers.length>maxQuotes||numbers.some(n=>!Number.isSafeInteger(n)||n<1||n>citations.length||!plainCitation(citations[n-1])))return unavailable()
  phase(t('Rechecking the exact cited passages','בדיקה חוזרת של קטעי המקור המדויקים'))
  try{
    signal.throwIfAborted()
    const requested=numbers.map(n=>citations[n-1])
    const targets:Target[]=await Promise.all(requested.map(async s=>({slot:Number(s.id.slice(1)),location:s.location,
      section:s.section!,passage:s.passage!,length:Array.from(s.text).length,hash:await hashText(s.text),ocr:s.ocr===true})))
    const reply=await dataJob<NativeReceipt>(c.id,{op:'citation_quotes',sources:grants.map(g=>g.id),versions:grants.map(g=>g.version),
      turn:prior.id,request:current.id,numbers,targets},signal,()=>{})
    signal.throwIfAborted()
    if(reply.version!==sourceVersion||!Array.isArray(reply.quotes)||reply.quotes.length!==targets.length)throw Error('data_changed')
    const quotes:DatasetQuoteReceipt['quotes']=[]
    for(const [i,q] of reply.quotes.entries()){
      const original=requested[i],target=targets[i]
      if(!q?.target||Object.keys(q.target).length!==Object.keys(target).length||
        !Object.entries(target).every(([k,v])=>q.target[k as keyof Target]===v)||q.name!==original.name||
        q.text!==original.text||await hashText(q.text)!==target.hash)throw Error('data_changed')
      quotes.push({previous:numbers[i],source:{id:original.id,name:q.name,location:target.location,text:q.text,
        section:target.section,passage:target.passage,...(target.ocr?{ocr:true}:{})}})
    }
    await checkGrants(c.id,grants,signal,()=>{})
    const datasetQuote=reply.receipt
    if(!validDatasetQuote(datasetQuote,c.id)||datasetQuote.sourceVersion!==sourceVersion||datasetQuote.prior!==prior.id||
      datasetQuote.quotes.length!==quotes.length||datasetQuote.quotes.some((entry,i)=>{
        const expected=quotes[i]
        return entry.previous!==expected.previous||!Object.entries(expected.source).every(([k,v])=>entry.source[k as keyof DataCitation]===v)||
          Object.keys(entry.source).length!==Object.keys(expected.source).length
      }))throw Error('data_verification')
    return {content:t('I rechecked these exact excerpts against the original selected local sources.',
      'בדקתי שוב את הקטעים המדויקים במקורות המקומיים המקוריים שנבחרו.'),datasetQuote}
  }catch(e){
    signal.throwIfAborted()
    const code=e instanceof Error?e.message:String(e)
    return ['data_expired','data_changed','data_missing','data_unavailable','data_limit','data_timeout','data_busy','data_memory','data_disk'].includes(code)?
      {...unavailable(),content:unavailable().content+' '+dataError(e,locale)}:unavailable()
  }
}

export function datasetQuoteLabel(previous:number,current:number,locale:Locale){
  return locale==='he'?`מקור S${previous} בתשובה הקודמת · S${current}`:`Previous source S${previous} · S${current}`
}

export function quoteSourceProvenance(source:DataCitation,locale:Locale){
  const he=locale==='he'
  if(/\.pptx$/iu.test(source.name))return he?
    'טקסט שחולץ מהשקופית. שקופיות וצורות המסומנות כמוסתרות והערות דובר הושמטו.':
    'Text extracted from slide content. Slides and shapes marked hidden and speaker notes are omitted.'
  if(/\.eml$/iu.test(source.name))return source.location.startsWith('header ')?(he?
    'כותרת כפי שנשמרה בהודעה. ערכי הכותרת אינם מאומתים.':
    'Stored email header. Header values are unverified.'):(he?
    'טקסט מההודעה לאחר פענוח. הוא עשוי לכלול ציטוטים או העברות. זהות הכותבים אינה מאומתת.':
    'Decoded email text. Quoted or forwarded text may be present. Authorship is unverified.')
}

export function datasetQuoteCopy(receipt:DatasetQuoteReceipt,content:string,locale:Locale,owner?:string){
  if(!validDatasetQuote(receipt,owner))return locale==='he'?'קטעי המקור השמורים אינם זמינים.':'The saved quotations are unavailable.'
  return [content,...receipt.quotes.map(({previous,source},i)=>[
    datasetQuoteLabel(previous,i+1,locale)+' · '+source.name+' · '+citationLocation(source,locale),
    quoteSourceProvenance(source,locale),source.text].filter(Boolean).join('\n'))].join('\n\n')
}
