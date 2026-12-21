import type {Conversation,Locale,Message,Writing} from './kinds'
import type {DataReportStage,DatasetRef} from './dataTypes'
import {datasetQuoteLabel,quoteSourceProvenance,recheckDatasetCitations,sameCitationScope,validDatasetQuote,type DatasetQuoteReceipt} from './dataCitationFollowup'
import {canonical} from './dataReport'
import {checkGrants} from './dataRecovery'
import {digest,uid} from './tools'
import {publishQuotedOffice,type QuoteOfficeBlock} from './writingRun'

type QuoteFormat='docx'|'xlsx'
export type QuoteExportRequest={version:1,prior:string}|{version:2,prior:string,format:'xlsx'}
export type PendingQuoteReport={version:1|2|3,format?:'xlsx',owner:string,prior:string,source:string,turn:string,locale:Locale,
  title:string,body:string,quote:DatasetQuoteReceipt,stage:DataReportStage}

const key=/^[a-f0-9]{32}$/
const sha=/^[a-f0-9]{64}$/
const english=/^(?:(?:please )?(?:export|save|convert|put|turn) (?:these|the|those|your|last|previous) (?:(?:verified|exact|source) ){0,3}(?:quotes|quotations|excerpts|passages)(?: and (?:their )?(?:precise )?(?:original )?(?:source )?locations?)? (?:as|to|into|in) (?:an? )?(?:editable )?(?:microsoft )?(word|docx|excel|xlsx)(?: document| file| workbook| spreadsheet)?|(?:please )?(?:create|make|prepare) (?:an? )?(?:editable )?(?:microsoft )?(word|docx|excel|xlsx)(?: document| file| workbook| spreadsheet)? (?:from|with|containing) (?:these|the|those|your|last|previous) (?:(?:verified|exact|source) ){0,3}(?:quotes|quotations|excerpts|passages)(?: and (?:their )?(?:precise )?(?:original )?(?:source )?locations?)?)[.! ]*$/iu
const hebrew=/^(?:(?:בבקשה )?(?:ת?ייצא|ת?שמור|ת?מיר|המר)(?:ו|י)? (?:את )?(?:הציטוטים|ציטוטים אלה|הקטעים|קטעים אלה)(?: המאומתים| המדויקים| האלה)?(?: ואת מיקומי המקור| ואת מיקומיהם המקוריים)? (?:ל|ב|כ)[־-]?(?:מסמך |קובץ |גיליון |חוברת )?(וורד|word|docx|אקסל|excel|xlsx)(?: הניתן לעריכה)?|(?:בבקשה )?(?:צור|תיצור|הכן|תכין)(?:ו|י)? (?:לי )?(?:מסמך|קובץ|גיליון|חוברת) (וורד|word|docx|אקסל|excel|xlsx)(?: הניתן לעריכה)? (?:מ|עם |המכיל את )(?:הציטוטים|הקטעים)(?: המאומתים| המדויקים| האלה)?(?: ואת מיקומי המקור| ואת מיקומיהם המקוריים)?)[.! ]*$/iu
const continueReport=/^(?:continue|resume|המשך|המשיכו|תמשיך|תמשיכי)[.! ]*$/iu

export function quoteExportIntent(messages:readonly Message[]){
  const current=messages.at(-1),previous=messages.at(-2),request=messages.at(-3)
  if(current?.role!=='user'||current.libraryRequest||current.attachments?.length||current.mode==='build'||
    previous?.role!=='assistant'||request?.role!=='user')return
  const text=current.content.trim()
  if(previous.pendingQuoteReport&&!previous.reportAbandoned&&continueReport.test(text)){
    const format:QuoteFormat=previous.pendingQuoteReport.format??'docx'
    return {current,previous,request,resume:true as const,format}
  }
  const match=english.exec(text)??hebrew.exec(text)
  const target=match?.[1]??match?.[2]
  if((previous.datasetQuote||previous.datasetCitationUnavailable)&&target){
    const format:QuoteFormat=/^(?:excel|xlsx|אקסל)$/iu.test(target)?'xlsx':'docx'
    return {current,previous,request,resume:false as const,format}
  }
}
function quoteRequest(prior:string,format:QuoteFormat):QuoteExportRequest{
  return format==='xlsx'?{version:2,prior,format}:{version:1,prior}
}

export function prepareQuoteExport(messages:readonly Message[]){
  const intent=quoteExportIntent(messages)
  if(!intent)return
  const {current,previous,resume,format}=intent
  if(resume){
    current.datasetQuoteExportRequest=quoteRequest(previous.pendingQuoteReport!.prior,format)
  }else{
    current.datasetQuoteExportRequest=quoteRequest(previous.id,format)
    const original=previous.datasetQuote
    if(validDatasetQuote(original))current.datasetCitationRequest={version:1,prior:previous.id,numbers:original!.quotes.map((_,i)=>i+1)}
  }
  current.localOnly=true
  return intent
}

export function quoteReportContent(original:DatasetQuoteReceipt,locale:Locale,version:PendingQuoteReport['version']){
  const he=locale==='he',title=he?'ציטוטים מאומתים ממקורות':'Verified source quotations'
  const blocks:QuoteOfficeBlock[]=[]
  const rows=[he?['מקור קודם','מקור נוכחי','קובץ מקור','מיקום מקורי','ציטוט מדויק','הערת מקור']:
    ['Previous source','Current source','Source file','Original location','Exact quotation','Provenance']]
  for(const [i,{previous,source}] of original.quotes.entries()){
    blocks.push({kind:'heading',text:datasetQuoteLabel(previous,i+1,locale)},
      {kind:'paragraph',text:source.name+' · '+source.location})
    const notes:string[]=[]
    const provenance=version>=2?quoteSourceProvenance(source,locale):undefined
    if(provenance)notes.push(provenance)
    if(source.ocr)notes.push(he?'קטע שזוהה באמצעות OCR. יש לבדוק את עמוד המקור.':
      'OCR-recognized excerpt. Check the original page.')
    if(version===3&&!notes.length)notes.push(he?'טקסט שחולץ מהמקור שנבחר.':'Text extracted from the selected source.')
    for(const note of notes)blocks.push({kind:'paragraph',text:note})
    blocks.push({kind:'quote',text:source.text})
    if(version===3)rows.push(['S'+previous,'S'+(i+1),source.name,source.location,source.text,notes.join('\n')])
  }
  const body=blocks.map(b=>b.text).join('\n\n')
  const payload:QuoteOfficeBlock[]=version===3?[{kind:'table',text:'',rows,exactText:true}]:blocks
  return {title,body,blocks:payload}
}

const selection=(m:Message)=>[m.inputVersion??null,m.inputWriting??null]
async function stageFor(owner:string,source:Message,prior:Message,report:Omit<PendingQuoteReport,'stage'>,refs:DatasetRef[],id:string){
  const {title,body,blocks}=quoteReportContent(prior.datasetQuote!,report.locale,report.version)
  const payload=await digest({payload:canonical([report.format??'docx',title,blocks])})
  const binding=await digest({stage:canonical(['quote',report.version,owner,source.id,source.content,prior.id,id,report.locale,title,body,
    refs.map(r=>[r.id,r.version,r.files]),selection(source),payload,prior.datasetQuote,report.quote])})
  return {id,binding,payload}
}
function validStage(stage:DataReportStage|undefined){
  return !!stage&&Object.keys(stage).length===3&&key.test(stage.id)&&sha.test(stage.binding)&&sha.test(stage.payload)
}
const failed=(locale:Locale)=>({reportAbandoned:true as const,content:locale==='he'?
  'לא ניתן היה לאמת שוב את הציטוטים במקורות המקוריים. בחרו את המקורות ללא שינויים וחפשו בהם שוב לפני הייצוא.':
  'I couldn’t recheck the quotations against their original sources. Select the unchanged sources and run the source search again before exporting.'})
function currentReceiptMatches(original:DatasetQuoteReceipt,fresh:DatasetQuoteReceipt){
  return fresh.quotes.length===original.quotes.length&&fresh.quotes.every((entry,i)=>
    entry.previous===i+1&&canonical(entry.source)===canonical(original.quotes[i].source))
}

export async function quoteExportTurn(c:Conversation,locale:Locale,signal:AbortSignal,phase:(text:string)=>void,
  checkpoint?: (report:PendingQuoteReport)=>Promise<void>):Promise<{content:string,writing?:Writing,quoteReport?:PendingQuoteReport,reportAbandoned?:true}|undefined>{
  const intent=quoteExportIntent(c.messages)
  if(!intent)return
  const {current,previous,request,resume,format}=intent,refs=current.datasets
  if(!checkpoint||c.origin||!refs?.length||!sameCitationScope(refs,c.datasets)||
    !sameCitationScope(refs,request.datasets)||current.undo||request.undo||previous.undo||
    canonical(selection(current))!==canonical([c.selected??null,c.writingId??null]))return failed(locale)
  const old=resume?previous.pendingQuoteReport:undefined
  let source=current,prior=previous
  if(resume){
    if(!old||!['stopped','error','done'].includes(previous.state??'')||old.turn!==request.id)return failed(locale)
    const matches=c.messages.filter(m=>m.id===old.source&&m.role==='user')
    if(matches.length!==1)return failed(locale)
    source=matches[0]
    const at=c.messages.indexOf(source)
    prior=c.messages[at-1]
    if(c.messages.slice(at).filter(m=>m.role==='user').some(m=>m.undo||m.attachments?.length||
      !sameCitationScope(refs,m.datasets)||canonical(selection(m))!==canonical(selection(source))))return failed(locale)
  }
  const original=prior?.datasetQuote,sourceVersion=refs.map(r=>r.version).join(':')
  if(!validDatasetQuote(original,c.id)||original!.sourceVersion!==sourceVersion||prior.state!=='done'||prior.undo||
    original!.quotes.some(q=>/[\r\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(q.source.text)||
      format==='xlsx'&&/[\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(q.source.name+q.source.text))||
    !sameCitationScope(refs,source.datasets)||canonical(source.datasetQuoteExportRequest)!==canonical(quoteRequest(prior.id,format))||
    canonical(current.datasetQuoteExportRequest)!==canonical(quoteRequest(prior.id,format))||
    !key.test(source.id)||!key.test(prior.id))return failed(locale)
  const authorized=async()=>{signal.throwIfAborted();await checkGrants(c.id,refs,signal,()=>{})}
  const version:PendingQuoteReport['version']=format==='xlsx'?3:original!.quotes.some(q=>quoteSourceProvenance(q.source,locale))?2:1
  let report:PendingQuoteReport
  try{
    await authorized()
    if(old){
      if(old.version!==version||old.format!==(format==='xlsx'?'xlsx':undefined)||old.owner!==c.id||old.source!==source.id||old.prior!==prior.id||
        !['en','he'].includes(old.locale)||!validStage(old.stage)||!validDatasetQuote(old.quote,c.id)||
        old.quote.sourceVersion!==sourceVersion||old.quote.prior!==prior.id||!currentReceiptMatches(original!,old.quote))return failed(locale)
      const exact=quoteReportContent(original!,old.locale,old.version)
      if(old.title!==exact.title||old.body!==exact.body||canonical(old.stage)!==canonical(await stageFor(c.id,source,prior,old,refs,old.stage.id)))return failed(locale)
      report={...old,turn:current.id}
    }else{
      const result=await recheckDatasetCitations(c,{current,prior,source:request,numbers:original!.quotes.map((_,i)=>i+1)},locale,signal,phase)
      const quote='datasetQuote' in result?result.datasetQuote:undefined
      if(!validDatasetQuote(quote,c.id)||!currentReceiptMatches(original!,quote!))return failed(locale)
      const {title,body}=quoteReportContent(original!,locale,version)
      const draft:Omit<PendingQuoteReport,'stage'>={version,...(format==='xlsx'?{format}:{}),owner:c.id,source:source.id,prior:prior.id,turn:current.id,locale,title,body,quote:quote!}
      report={...draft,stage:await stageFor(c.id,source,prior,draft,refs,uid())}
    }
    // The native journal consumes the fresh quote proof and reserves this
    // exact document payload in one transaction before the writer can run.
    await checkpoint(report)
    await authorized()
  }catch(e){
    signal.throwIfAborted()
    const code=e instanceof Error?e.message:String(e)
    if(['data_expired','data_changed','studio_document_abandoned','studio_document_changed','studio_document_stage'].includes(code))return failed(locale)
    throw e
  }
  phase(format==='xlsx'?(report.locale==='he'?'שמירת הציטוטים באקסל':'Saving the quotations in Excel'):
    (report.locale==='he'?'שמירת הציטוטים במסמך וורד':'Saving the quotations in Word'))
  const {blocks}=quoteReportContent(original!,report.locale,report.version)
  const writing=await publishQuotedOffice(c.id,report,blocks,report.stage,signal,!!old,format)
  await authorized()
  const content=format==='xlsx'?(locale==='he'?'שמרתי את הציטוטים המאומתים עם מיקומיהם המקוריים בגיליון אקסל הניתן לעריכה.':
    'I saved the verified quotations and their original locations in an editable Excel workbook.'):(locale==='he'?
    'שמרתי את הציטוטים המאומתים עם מיקומיהם המקוריים במסמך וורד הניתן לעריכה.':
    'I saved the verified quotations and their original locations in an editable Word document.')
  return {writing,quoteReport:report,content}
}
