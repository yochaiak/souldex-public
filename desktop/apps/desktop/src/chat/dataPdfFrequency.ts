import {collectionAnswer,collectionQuery,onlyPdfs,pdfFrequencyScope,phraseRule,type CollectionQuery} from './dataCollectionQuery'
import {dataCount} from './dataDisplay'
import {inert} from './dataDocumentRequest'
import {maxDataCitations,type DataReceipt,type DataStep,type DatasetRef} from './dataTypes'
import {DataVerifier} from './dataVerification'
import type {Locale,Message} from './kinds'

type Question={text:string,query:CollectionQuery}

export function pdfFrequencyQuestions(ask:string,refs:DatasetRef[]):Question[]|undefined{
  if(!ask.includes('\n')||ask.length>5000||!onlyPdfs(refs)||refs.some(r=>r.live||r.skipped))return
  // A number or bullet before a question only marks its place in the list.
  const lines=ask.trim().split(/\r?\n/u).map(line=>line.trim().replace(/^(?:\d{1,2}[.)]|[-*•])\s+/u,'')).filter(Boolean)
  if(lines.length<2||lines.length>8)return
  const questions:Question[]=[]
  let phrases=0
  for(const line of lines){
    const query=collectionQuery(line,true,undefined,true)
    if(query?.plan.comparison!=='frequency'||!query.phrases||query.selection?.mode==='distribution')return
    phrases+=query.phrases.length
    questions.push({text:line,query})
  }
  if(phrases<=maxDataCitations)return questions
}

export function pdfFrequencyAnswer(questions:Question[],receipts:DataReceipt[],refs:DatasetRef[],locale:Locale,
  verification:NonNullable<DataReceipt['verification']>){
  const citations:DataReceipt['citations']=[]
  const steps:DataStep[]=[]
  const parts:string[]=[]
  for(const [i,{text,query}] of questions.entries()){
    const d=receipts[i]
    const content=collectionAnswer(query,d,refs,locale,true)
    const offset=citations.length
    citations.push(...d.citations)
    const title=(locale==='he'?'שאלה ':'Question ')+dataCount(i+1,locale)
    parts.push('**'+title+'**\n\n'+content.replace(/\[S(\d+)\]/gu,(_,n)=>'[S'+(offset+Number(n))+']'))
    steps.push({title:inert(text),sql:d.sql,terms:d.plan.terms,columns:d.columns,rows:d.rows,total:String(d.rows.length),
      limited:d.limited,approximate:d.approximate,warnings:d.warnings,sources:d.sources,counts:[],
      elapsedMs:d.elapsedMs,cached:d.cached,passageIds:d.citations.map((_,j)=>offset+j+1)})
  }
  if(citations.length>maxDataCitations)throw Error('data_verification')
  const {plan,version}=receipts[0]
  const operations=String(receipts.length)
  const data:DataReceipt={plan:{...plan,kind:'investigate',comparison:undefined,terms:''},version,
    columns:[],rows:[],matched:operations,total:operations,sql:'',parameters:[],approximate:false,limited:false,
    cached:receipts.every(d=>d.cached),complete:receipts.every(d=>d.complete),
    fallback:receipts.some(d=>d.fallback)||undefined,peakBytes:Math.max(...receipts.map(d=>d.peakBytes)),
    elapsedMs:0,citations,warnings:[...new Set(receipts.flatMap(d=>d.warnings))],
    sources:[...new Set(receipts.flatMap(d=>d.sources))],investigation:{steps},pdfFrequency:{locale,receipts},verification}
  if(new TextEncoder().encode(JSON.stringify(data)).length>900*1024)throw Error('data_limit')
  const scope=pdfFrequencyScope(refs,locale,Math.min(...receipts.map(d=>d.ocrDocuments??0)))
  return {content:[...(scope?[scope]:[]),...parts,phraseRule(locale)].join('\n\n'),data}
}

export function verifyPdfFrequencyMembers(questions:Question[],receipts:unknown,verifier:DataVerifier):asserts receipts is DataReceipt[]{
  if(!Array.isArray(receipts)||receipts.length!==questions.length)throw Error('data_verification')
  for(const [i,d] of receipts.entries()){
    if(!d||typeof d!=='object'||Object.hasOwn(d,'pdfFrequency')||d.investigation)throw Error('data_verification')
    verifier.verify(d,questions[i].query.plan)
  }
}

// Rebuild the derived answer and its citation indexes from the persisted
// member receipts and original, version-bound request.
export function restorePdfFrequency(message:Message,author:Message|undefined):Message{
  const previous=message.data,group=previous?.pdfFrequency
  if(!previous||!Object.hasOwn(previous,'pdfFrequency'))return message
  const locale=group?.locale==='he'?'he':'en'
  try{
    if(!group||group.locale!==locale||message.role!=='assistant'||message.state!=='done'||
      author?.role!=='user'||!Array.isArray(author.datasets))
      throw Error('data_verification')
    const refs=author.datasets,questions=pdfFrequencyQuestions(author.content,refs)
    const version=refs.map(ref=>ref.version).join(':')
    if(!questions||version!==previous.version)throw Error('data_verification')
    const verifier=new DataVerifier(version,false)
    verifyPdfFrequencyMembers(questions,group.receipts,verifier)
    const answer=pdfFrequencyAnswer(questions,group.receipts,refs,locale,verifier.summary())
    if(Number.isSafeInteger(previous.elapsedMs)&&previous.elapsedMs>=0)answer.data.elapsedMs=previous.elapsedMs
    const recovery=previous.recovery
    if(recovery&&[recovery.retries,recovery.waitedMs,recovery.worker,recovery.model].every(n=>Number.isSafeInteger(n)&&n>=0)&&
      recovery.worker+recovery.model===recovery.retries&&recovery.retries<=4){
      answer.data.recovery={retries:recovery.retries,waitedMs:recovery.waitedMs,worker:recovery.worker,model:recovery.model}
      answer.data.fallback=true
    }
    return {...message,...answer}
  }catch{
    return {...message,data:undefined,content:locale==='he'?
      'לא ניתן לאמת את ספירות המסמכים שנשמרו.':'The saved document counts could not be verified.'}
  }
}
