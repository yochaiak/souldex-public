import type {Conversation,Locale,Message,Writing} from './kinds'
import type {DataReceipt,DataReportStage,DatasetRef,PendingDataReport} from './dataTypes'
import {stepOffset} from './dataTypes'
import {citationLocation,dataNotice} from './dataDisplay'
import {dataBytes} from './dataHistory'
import {shownRows} from './dataDigits'
import {traceReply} from './analysisTrace'
import {digest,uid} from './tools'
import {publish,recoverStagedWriting,verifyWriting,writingPayloadBlocks} from './writingRun'
import {writingBlocks} from './writingFormat'
import {exportableForeignReconciliation,foreignReconciliationExportRequest,verifiedForeignReconciliation} from './dataKeyDiscovery'

const cell=(s:string|null)=>s===null?'∅':s.replace(/[^\p{L}\p{M}\p{N} ]/gu,c=>'&#'+c.codePointAt(0)+';')
function reportTable(d:Pick<DataReceipt,'rows'|'columns'>,literal=false){
  const row=(r:(string|null)[])=>'| '+r.map(value=>{
    const escaped=cell(value)
    return literal?escaped.replace(/^ +| +$/gu,s=>'&#32;'.repeat(s.length)):escaped
  }).join(' | ')+' |'
  return [row(d.columns),'| '+d.columns.map(()=>'---').join(' | ')+' |',...d.rows.map(row)].join('\n')
}

// Preserve the complete financial result as a compact report and distinguish
// its bounded detail from the total number of mismatched or unused keys.
export function foreignReconciliationReport(d:DataReceipt,format:'docx'|'xlsx',locale:Locale){
  const observed=verifiedForeignReconciliation(d)
  if(!observed)throw Error('data_verification')
  const t=(en:string,he:string)=>locale==='he'?he:en
  const {proof,detail,detailCount}=observed,title=t('Verified grouped reconciliation','התאמה כספית מקובצת מאומתת')
  const summary={columns:[t('Measure','מדד'),t('Exact value','ערך מדויק')],rows:[
    [t('Currency, minor units','מטבע, ביחידות משנה'),proof.currency],[t('Source version','גרסת מקור'),d.version],
    [t('Child table','טבלת ילד'),proof.child.name],[t('Child key','מפתח ילד'),proof.child.key],
    [t('Child amount field','עמודת סכום ילד'),proof.child.amount],[t('Child currency field','עמודת מטבע ילד'),proof.child.currencyField],
    [t('Parent table','טבלת אב'),proof.parent.name],[t('Parent key','מפתח אב'),proof.parent.key],
    [t('Parent expected amount field','עמודת סכום אב צפוי'),proof.parent.amount],[t('Parent currency field','עמודת מטבע אב'),proof.parent.currencyField],
    [t('Matched child rows','שורות ילד מותאמות'),observed.childRows],[t('Unmatched child rows','שורות ילד ללא התאמה'),'0'],
    [t('All parent keys','כל מפתחות האב'),observed.joined],[t('Parent keys with child rows','מפתחות אב עם שורות ילד'),observed.used],
    [t('Unused parent keys','מפתחות אב ללא ילד'),observed.unused],[t('Child total','סכום ילד'),observed.actual],
    [t('Parent expected total','סכום אב צפוי'),observed.expected],[t('Unused parent expected total','סכום אב צפוי ללא ילד'),observed.unusedExpected],
    [t('Difference (child minus parent)','הפרש (ילד פחות אב)'),observed.difference],[t('Total absolute difference per parent','סכום הפרשים מוחלטים לכל אב'),observed.absolute],
    [t('Child excess','עודף ילד'),observed.childExcess],[t('Parent excess','עודף אב'),observed.parentExcess],
    [t('Equal parent amounts','סכומי אב שווים'),observed.equal],[t('Different parent amounts','סכומי אב שונים'),observed.different],
    [t('Mismatched or unused parent keys in total','כל מפתחות האב עם הפרש או ללא ילד'),detailCount],
    [t('Detail rows shown','שורות פירוט מוצגות'),String(detail.length)]]}
  const details={columns:[t('Parent key','מפתח אב'),t('Child rows','שורות ילד'),t('Child total','סכום ילד'),
    t('Parent expected amount','סכום אב צפוי'),t('Difference','הפרש')],rows:detail}
  const scope=t('Amounts, key counts and the requested currency were independently checked on all source rows. Every child matched exactly one parent. Every parent is included, counting its expected amount once. Parents without child rows contribute zero child amount.',
    'הסכומים, ספירות המפתחות והמטבע המבוקש אומתו באופן עצמאי בכל שורות המקור. לכל ילד נמצאה התאמה אחת באב. כל מפתח אב נכלל פעם אחת בסכום הצפוי. למפתחות אב ללא שורות ילד סכום ילד של אפס.')
  const coverage=detail.length?t(`Detail shows ${detail.length} of ${detailCount} parent keys with a difference or no child rows, ordered by parent key.`,
    `הפירוט מציג ${detail.length} מתוך ${detailCount} מפתחות אב עם הפרש או ללא שורות ילד, לפי סדר מפתח האב.`):
    t('There are no parent keys with an amount difference or missing child rows.','אין מפתחות אב עם הפרש או ללא שורות ילד.')
  const note=format==='xlsx'?t('Report cells are editable text to preserve exact values.','תאי הדוח הם טקסט הניתן לעריכה, כדי לשמר את הערכים המדויקים.') :''
  const body=[scope,note,'## '+t('Complete reconciliation','התאמה מלאה'),reportTable(summary,true),coverage,
    detail.length?'## '+t(`Detail (${detail.length} of ${detailCount})`,`פירוט (${detail.length} מתוך ${detailCount})`):'',
    detail.length?reportTable(details,true):''].filter(Boolean).join('\n\n')
  const expected=[summary,...(detail.length?[details]:[])].map(table=>[table.columns,...table.rows])
  const parsed=writingBlocks(body).flatMap(block=>block.rows?[block.rows]:[])
  if(JSON.stringify(parsed)!==JSON.stringify(expected))throw Error('writing_table_changed')
  const response=t(`Reused the complete verified reconciliation for the unchanged source versions. ${coverage}`,
    `נעשה שימוש חוזר בהתאמה המלאה שאומתה עבור גרסאות המקור שלא השתנו. ${coverage}`)
  return {title,body,response}
}

// The conversation retains one receipt per segment. The file includes all
// verified steps in their original Q order and keeps older S numbers scoped
// to their own segment, without renumbering the conversation's citations.
export function reportBody(d:DataReceipt,parts:string[],locale:Locale,earlier:DataReceipt[]=[]){
  const t=(a:string,b:string)=>locale==='he'?b:a
  const segments=[...earlier].reverse().concat(d)
  let end=0
  const steps=segments.flatMap((receipt,i)=>{
    const part=receipt.investigation,offset=stepOffset(receipt)
    if(!part){if(segments.length!==1)throw Error('data_changed');return []}
    if(receipt.version!==d.version||receipt.plan.format!==d.plan.format||offset!==end||!part.steps.length||
      i<segments.length-1&&(!part.stop||receipt.complete||!receipt.verification?.operations))throw Error('data_changed')
    end+=part.steps.length
    const scope=i<segments.length-1?'Q'+(offset+1)+'–Q'+end+' / ':''
    return part.steps.map((step,j)=>({step,number:offset+j+1,scope,receipt}))
  })
  const fit=(r:Pick<DataReceipt,'rows'|'columns'>)=>r.columns.length<=12&&r.rows.length<=99
  const citations=segments.flatMap((r,i)=>{
    const scope=i<segments.length-1?'Q'+(stepOffset(r)+1)+'–Q'+(stepOffset(r)+r.investigation!.steps.length)+' / ':''
    return r.citations.map((x,j)=>scope+'S'+(j+1)+' · '+cell(x.name)+' · '+cell(citationLocation(x,locale))+' · '+cell(x.text))
  })
  const warnings=[...new Set(segments.flatMap(r=>r.warnings.filter(w=>w!==r.investigation?.stop)))].map(w=>cell(dataNotice(w,locale)))
  // An earlier compacted table remains a preview. Its exact SQL, counts
  // and Q number are retained, and the report discloses omitted values.
  const limited=segments.some(r=>r.limited||r.investigation?.steps.some(s=>s.preview||s.limited))
  function* details(tables=true){
    for(const [i,{step:s,number,scope,receipt}] of steps.entries()){
      const refs=s.passageIds??[]
      if(refs.some(n=>!Number.isSafeInteger(n)||n<=0||n>receipt.citations.length))throw Error('data_verification')
      const note=refs.length?'\n\n'+refs.map(n=>scope+'S'+n).join(' · '):''
      const scalar=!tables&&s.rows.length===1&&s.rows[0].length===s.columns.length?
        s.columns.map((name,j)=>cell(name)+' · '+cell(shownRows(s)[0][j])).join('\n\n')+'\n\n':''
      yield 'Q'+number+' · '+cell(s.title)+'\n\n'+scalar+
        (tables&&i+1<steps.length&&s.columns.length&&fit(s)?reportTable({columns:s.columns,rows:shownRows(s)})+'\n\n':'')+
        cell(s.sql)+(s.program?'\n\n'+cell(s.program):'')+note
    }
  }
  const shown=shownRows(d),results=d.columns.length&&fit(d)?reportTable({columns:d.columns,rows:shown}):''
  const excerpt=limited?t('Excerpt of results','חלק מהתוצאות'):''
  // Stop assembling an oversized full report as soon as its writer budget
  // is exceeded. A resumed task can contain many independently saved parts.
  function renderable(body:string){
    try{
      const blocks=writingBlocks(body)
      const tables=blocks.filter(b=>b.kind==='table').length
      return d.plan.format!=='xlsx'||tables>0&&tables<=16
    }catch{return false}
  }
  const blocks:string[]=[]
  let size=0
  const complete=fit(d)&&steps.every(s=>fit(s.step))
  if(complete||!steps.length){
    for(const item of [...parts,results,excerpt,...warnings])if(item){blocks.push(item);size+=dataBytes(item)+2}
    if(size<=96*1024)for(const item of details()){
      size+=dataBytes(item)+2
      if(size>96*1024)break
      blocks.push(item)
    }
    if(size<=96*1024)for(const item of citations){blocks.push(item);size+=dataBytes(item)+2}
    if(size<=96*1024){
      const body=blocks.join('\n\n')
      if(renderable(body))return body
    }
  }
  const brief=[t('Report excerpt. The conversation contains the saved tables, source passages and calculations.',
    'תמצית הדוח. הטבלאות שנשמרו, קטעי המקור והחישובים זמינים בשיחה.')]
  let room=94*1024-dataBytes(brief.join('\n\n'))
  function add(block:string){
    const bytes=dataBytes(block)+2
    if(!block||bytes>room)return false
    brief.push(block);room-=bytes
    return true
  }
  // Keep the calculation index ahead of lengthy narrative so the bounded
  // report identifies earlier Q numbers even across a resumed investigation.
  const columns=[t('Step','שלב'),t('Calculation','חישוב'),t('Results','תוצאות')]
  const tableLimit=d.plan.format==='xlsx'?15:512
  for(let start=0;start<steps.length&&start/99<tableLimit;start+=99){
    const rows=steps.slice(start,start+99).map(({number,step:s})=>['Q'+number,Array.from(s.title).slice(0,90).join(''),s.total])
    if(!add(reportTable({columns,rows})))break
  }
  for(const part of parts)for(const line of part.split('\n\n'))if(!add(line))break
  for(const w of warnings)add(w)
  if(!add(results)&&d.columns.length>0&&d.columns.length<=12){
    for(let n=Math.min(99,d.rows.length);n>0;n=Math.floor(n/2)){
      if(add(reportTable({columns:d.columns,rows:shown.slice(0,n)})))break
    }
  }
  for(const item of details(d.plan.format!=='xlsx'))add(item)
  for(const item of citations)add(item)
  const body=brief.join('\n\n')
  if(renderable(body))return body
  // Hundreds of short notes can reach the typed-block limit before the
  // byte limit. Keep a valid prefix with the excerpt disclosure and index.
  const firstTable=brief.findIndex(block=>block.startsWith('|'))+1
  if(d.plan.format==='xlsx'&&!firstTable)throw Error('writing_table')
  let low=d.plan.format==='xlsx'?firstTable:1,high=brief.length-1,selected=''
  while(low<=high){
    const mid=Math.floor((low+high)/2),prefix=brief.slice(0,mid).join('\n\n')
    if(renderable(prefix)){selected=prefix;low=mid+1}
    else high=mid-1
  }
  if(!selected)throw Error('writing_limit')
  return selected
}

// JSON keys are canonicalized so the same receipt remains valid across a
// native journal round trip, where object member order can change.
export function canonical(value:unknown){
  return JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v)
}
async function seal(d:DataReceipt,report:PendingDataReport,source:Message){
  const {pendingReport,...receipt}=d
  const {seal,...draft}=report
  return digest({receipt:canonical(receipt),draft:canonical(draft),
    scope:canonical([source.id,source.content,source.datasets?.map(r=>[r.id,r.version])])})
}
async function reportStage(d:DataReceipt,report:PendingDataReport,source:Message,id:string):Promise<DataReportStage>{
  const proofVersion=d.verification?.foreignReconciliation?.version
  if(proofVersion!==1&&proofVersion!==2)throw Error('data_verification')
  const payload=await digest({payload:canonical([report.format,report.title,writingPayloadBlocks(report.body,report.format,report.format==='xlsx')])})
  const binding=await digest({stage:canonical([proofVersion,report.owner,source.id,source.content,id,report.format,report.title,report.body,
    report.response,source.datasets?.map(r=>[r.id,r.version,r.files]),[source.inputVersion??null,source.inputWriting??null],payload])})
  return {id,binding,payload}
}
async function verifyReportStage(d:DataReceipt,report:PendingDataReport,source:Message){
  const stage=report.stage
  if(!stage||Object.keys(stage).length!==3||!/^[a-f0-9]{32}$/.test(stage.id)||!/^[a-f0-9]{64}$/.test(stage.binding)||
    !/^[a-f0-9]{64}$/.test(stage.payload)||report.artifact&&report.artifact.id!==stage.id||
    canonical(stage)!==canonical(await reportStage(d,report,source,stage.id)))throw Error('data_verification')
}
export const sameGrants=(q:Message|undefined,refs:DatasetRef[])=>q?.role==='user'&&q.datasets?.length===refs.length&&
  refs.every((r,i)=>q.datasets![i].id===r.id&&q.datasets![i].version===r.version&&!r.live&&!q.datasets![i].live)
export const stagedReportRejected=(e:unknown)=>['studio_document_changed','studio_document_abandoned'].includes(e instanceof Error?e.message:String(e))
export const stagedReportFailure=(locale:Locale)=>locale==='he'?
  'לא ניתן היה לאמת את הדוח השמור. הפעילו שוב את ההתאמה המקובצת לפני הייצוא.':
  'The saved report could not be verified. Run the grouped reconciliation again before exporting.'

function validateReport(d:DataReceipt,report:PendingDataReport){
  const valid=report&&report.format===d.plan.format&&['docx','pdf','xlsx','pptx'].includes(report.format)&&
    ['en','he'].includes(report.locale)&&typeof report.title==='string'&&!!report.title&&report.title.length<=100&&
    typeof report.body==='string'&&!!report.body&&dataBytes(report.body)<=96*1024&&
    typeof report.response==='string'&&dataBytes(report.response)<=96*1024&&
    !d.investigation?.stop&&!d.investigation?.remaining&&Number.isSafeInteger(d.verification?.operations)&&!!d.verification?.operations
  if(!valid)throw Error('data_verification')
  const a=report.artifact
  if(a&&typeof a!=='object')throw Error('data_verification')
  if(d.verification?.foreignReconciliation){
    if(report.format!=='xlsx'&&report.format!=='docx'||report.media!==undefined)throw Error('data_verification')
    const exact=foreignReconciliationReport(d,report.format,report.locale)
    if(report.title!==exact.title||report.body!==exact.body||report.response!==exact.response||
      a&&report.format==='xlsx'&&(!('officePreview' in a)||a.officePreview!=='exact'))throw Error('data_verification')
  }else if(report.stage)throw Error('data_verification')
  if(a&&(a.owner!==report.owner||a.format!==report.format||!(/^[a-f0-9]{32}$/.test(a.id))||
    !/^[a-f0-9]{64}$/.test(a.hash)||!Number.isSafeInteger(a.bytes)||a.bytes<=0||!a.name?.endsWith('.'+a.format)))throw Error('data_verification')
}

// Only the adjacent pending deliverable (or intervening verified trace and
// empty continuation attempts) may consume an explicit Continue request.
export async function pendingDataReport(c:Conversation,refs:DatasetRef[],continuation:RegExp){
  if(c.origin||refs.some(r=>r.live))return
  let i=c.messages.length-2
  for(;i>0;i-=2){
    const m=c.messages[i],q=c.messages[i-1]
    if(!sameGrants(q,refs)||m?.role!=='assistant'||q.undo||m.undo||m.writing||m.version||m.reportAbandoned)return
    const d=m.data,report=d?.pendingReport
    if(d&&report){
      if(!['done','stopped','error'].includes(m.state??'')||report.owner!==c.id||report.turn!==q.id||
        d.version!==refs.map(r=>r.version).join(':')||q.id!==report.source&&!continuation.test(q.content.trim()))throw Error('data_changed')
      const sources=c.messages.slice(0,i).filter(row=>row.id===report.source&&sameGrants(row,refs))
      if(sources.length!==1)throw Error('data_changed')
      validateReport(d,report)
      if(report.seal!==await seal(d,report,sources[0]))throw Error('data_verification')
      if(d.verification?.foreignReconciliation){
        if(report.stage)await verifyReportStage(d,report,sources[0])
        const sourceIndex=c.messages.indexOf(sources[0]),origin=exportableForeignReconciliation({...c,messages:c.messages.slice(0,sourceIndex+1)},refs)
        if(!origin||foreignReconciliationExportRequest(sources[0].content)!==report.format||
          c.messages.slice(sourceIndex).filter(m=>m.role==='user').some(m=>!sameGrants(m,refs)||m.undo||m.attachments?.length||
            m.mode==='chat'||m.mode==='build'||m.inputVersion!==c.selected||m.inputWriting!==c.writingId)||
          canonical(origin.observed)!==canonical(verifiedForeignReconciliation(d))||
          canonical(origin.receipt.investigation?.steps)!==canonical(d.investigation?.steps))throw Error('data_verification')
      }
      return {receipt:d,report,source:sources[0]}
    }
    if(!d&&(traceReply(c.id,q,m)||continuation.test(q.content.trim())))continue
    return
  }
}

type Checkpoint=(d:DataReceipt)=>Promise<void>
export async function publishReport(d:DataReceipt,report:PendingDataReport,source:Message,signal:AbortSignal,checkpoint?:Checkpoint,
  authorize?:()=>Promise<void>):Promise<Writing>{
  validateReport(d,report)
  const exact=!!d.verification?.foreignReconciliation
  if(exact&&(!authorize||!checkpoint))throw Error('data_verification')
  const remember=async()=>{
    report.seal=await seal(d,report,source)
    d.pendingReport=report
    await checkpoint?.(structuredClone(d))
  }
  if(authorize)await authorize()
  const recovering=!!report.stage
  if(report.stage)await verifyReportStage(d,report,source)
  else if(exact&&!report.artifact)report.stage=await reportStage(d,report,source,uid())
  await remember()
  signal.throwIfAborted()
  if(authorize)await authorize()
  const rememberArtifact=async(artifact:import('./kinds').SavedFile)=>{
    if(report.stage&&report.artifact){
      if(canonical(report.artifact)!==canonical(artifact))throw Error('studio_document_changed')
      return
    }
    report.artifact=artifact
    await remember()
  }
  if(report.stage&&recovering){
    const writing=await recoverStagedWriting(report.owner,report,report.format,report.stage,signal,rememberArtifact)
    if(writing){
      await authorize!()
      delete d.pendingReport
      return writing
    }
    if(report.artifact)throw Error('studio_document_changed')
  }
  // If the last attempt reached the native atomic write, verify that exact
  // receipt first. A transient verification failure does not render twice.
  const candidate=report.artifact
  if(candidate&&await verifyWriting(candidate,signal)){
    if(authorize)await authorize()
    delete d.pendingReport
    return {...candidate,title:report.title,body:report.body,...(report.media?{media:report.media}:{})}
  }
  if(candidate){
    delete report.artifact
    if(exact&&!report.stage)report.stage=await reportStage(d,report,source,uid())
    await remember();signal.throwIfAborted();if(authorize)await authorize()
  }
  const writing=await publish(report.owner,report,report.format,signal,undefined,report.media,rememberArtifact,exact&&report.format==='xlsx',report.stage)
  if(authorize)await authorize()
  delete d.pendingReport
  return writing
}
