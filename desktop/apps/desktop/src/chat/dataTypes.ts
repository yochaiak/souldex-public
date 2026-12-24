// Only opaque grants, bounded result values and verifiable source locations
// cross the native boundary. Numbers stay strings across JavaScript IPC.
export const maxDataCitations=48
export const ocrWarning='OCR was used for scanned documents. Check the original pages for recognition errors.'
export const textOnlyWarning='Extracted text only. Image-only content is excluded.'
export type DatasetRef={id:string,name:string,bytes:number,files:number,version:string,skipped?:number,live?:boolean,directory?:boolean,
  formats?:Record<string,number>,formatBytes?:Record<string,number>,
  exclusions?:{unsupported:number,hidden:number,links:number,nested:number,other:number}}
export type DataColumn={name:string,type:string}
export type DataTable={generatedRow?:boolean,id:string,name:string,kind:'document'|'table',columns:DataColumn[],warnings:string[],members?:number,columnCount?:number}
export type BoundSource={id:string,name:string,kind:'document'|'table',parts:{location:string,text:string}[]}
export type DataBundle={complete:boolean,sources:BoundSource[],
  records:{columns:string[],rows:{id:string,values:(string|null)[]}[]}[]}
export type DataCatalog={bundle?:DataBundle,peakBytes?:number,version:string,tables:DataTable[],total:number,skipped:number,partial?:boolean,partition?:DataTable,
  nativeCatalog?:'issued'|'reused'}
export type DataPlan={
  articleTitle?:1,articleField?:'firstAuthor'|'journal',comparison?:'overlap'|'frequency'|'publication',inventory?:'files'|'documents'|'collection',
  explain?:boolean,kind:'query'|'investigate'|'search'|'summary'|'overview'|'clarify'|'rules'
  rules?:import('./dataRuleProof').RulesPlan
  sql?:string,program?:string,tables?:string[]
  table:string,join:string,left:string,right:string
  filters:{column:string,op:string,value:string}[]
  group:string[],metrics:{op:string,column:string,other:string}[]
  sort:string,descending:boolean,limit:number,terms:string
  format:'none'|'xlsx'|'pptx'|'pdf'|'docx'
}
type PrintedNumber={text:string,confidence:number,dpi:number,box:number[]}
export type DataCitation={id:string,name:string,location:string,text:string,section?:number,passage?:number,ocr?:boolean,
  headingMatch?:'spacing'|'decoder'|'metadata',pdfTitle?:{info:string,xmp:string},
  issueHeader?:{peer:number,year:PrintedNumber[],folio:PrintedNumber[],adjacent:PrintedNumber[]},
  incompleteMetadata?:boolean,editorial?:'history'|'citation'|'original',
  bibliography?:'imprint'|'history'|'citation'|'issue'|'identifier',
  stamp?:{box:number[],label:string,footer?:true,readings:{text:string,confidence:number,dpi:number}[]}}
export type DataStep={
  title:string,sql:string,program?:string,terms?:string,operationKey?:string,columns:string[],rows:(string|null)[][],total:string,
  limited:boolean,approximate:boolean,warnings:string[],sources:string[],counts:{id:string,rows:string}[],
  elapsedMs:number,inputRows?:string,cached?:boolean
  programMode?:'native'|'stream'|'memory',batches?:number,passageIds?:number[],preview?:boolean
}
export type DataComparison={
  step:number,axis:string,before:string,after:string,
  baseline?:{step:number,field:string,before:string,after:string,delta:string},
  groups:{label:string,changes:{field:string,before:string,after:string,delta:string}[],
    effects?:{metric:string,first:string,second:string,firstEffect:string,secondEffect:string}}[]
}
export type DecisionSummary={values:{label:string,value:string}[],formula:string,files:number,
  ratioQuestion?:string,binding?:'direct'|'model'|'reused',
  terms?:import('./dataCapacity').Terms,scope?:string,price?:number}
export type DataComposition={version:1,kind:'mean',field:string,population:string,nativeAttestation?:true,
  sum:{turn:string,sql:string,value:string},count:{turn:string,sql:string,value:string}}
export type OperandProof={version:1,token:string,turn:string}
export type DataReportStage={id:string,binding:string,payload:string}
export type PendingDataReport={
  owner:string,turn:string,source:string,format:Exclude<DataPlan['format'],'none'>,locale:import('./kinds').Locale,
  title:string,body:string,response:string,media?:import('./kinds').Media,artifact?:import('./kinds').SavedFile,stage?:DataReportStage,seal:string
}
export type ReviewInterruption='data_model_pressure'|'data_model_stalled'|'data_model_interrupted'
export type DataExecutionBudget={threads:number,batch:number,constrained:boolean,
  // Native RSS watchdog. Across fresh worker passes this is the minimum
  // granted watchdog, and peakBytes is the maximum peak, so utilization is an upper bound.
  rssWatchdogBytes?:number}

export function rssWatchdog(b:DataExecutionBudget|undefined){
  const n=b?.rssWatchdogBytes
  return typeof n==='number'&&Number.isSafeInteger(n)&&n>=384*1024**2&&n<=3*1024**3?n:undefined
}

export function validExecutionBudget(b:DataExecutionBudget|undefined):b is DataExecutionBudget{
  return !!b&&typeof b.constrained==='boolean'&&Number.isInteger(b.threads)&&b.threads>=1&&b.threads<=4&&
    Number.isInteger(b.batch)&&b.batch>=8192&&b.batch<=65536
}
export type PendingDataReview={
  owner:string,turn:string,source:string,locale:import('./kinds').Locale,
  parts:string[],noticeCount:number,checked:boolean,extra:boolean,tally?:string,deferred?:ReviewInterruption,chain?:string,seal:string
}
export type DataReceipt={
  // Issued by the native broker after a fresh scalar query postflight.
  operandProof?:OperandProof
  financeMetric?:import('./financeCatalog').FinanceMetricReceipt
  // As returned by the broker. A saved answer keeps it under verification.
  rules?:Omit<import('./dataRuleProof').RulesProof,'owner'>
  pendingReview?:PendingDataReview
  pendingReport?:PendingDataReport
  statisticRequest?:string
  recheck?:import('./dataRecheck').Recheck
  fileQuestion?:{metric:'count'|'size'|'countShare'|'sizeShare',formats:string[]}
  manifestOnly?:boolean
  manifestRead?:boolean
  frequency?:{counts:number[],readable:number,refs:(number|null)[],readers:number,byMatches:number[][]}
  pdfFrequency?:{locale:import('./kinds').Locale,receipts:DataReceipt[]}
  documentStats?:{files:number,readable:number,excluded:number,ocr:number,passages:number,sections:number}
  collectionOverview?:{files:number,tableFiles:number,inspectedTableFiles:number,tables:number,
    documents:number,selectedDocuments:number,readableDocuments:number,
    formats:string[][],schema:{id:string,columns:DataColumn[]}[]}
  ocrDocuments?:number
  phraseDocuments?:number[]
  articleFieldProof?:{kind:'firstAuthor',info:string,creators:string[],refs:number[]}|{kind:'journal',refs:number[]}
  titleProof?:{passage:number,heading:number,info?:string,xmp?:string,secondaryHeading?:string,
    layout?:{marker:string,byline:string,affiliation:string,before:number,size:number,after:number}}
  overlap?:{left:number,right:number,both:number,leftOnly:number,rightOnly:number}
  indexedFiles?:number,indexCheckpoint?:number,indexBytes?:number,ingestMs?:number
  executionBudget?:DataExecutionBudget
  decision?:DecisionSummary
  verification?:{operations:number,identities:number,sourceTables:number,review?:import('./dataEvidence').InterpretationAudit,schemaReused?:boolean,parallelRead?:boolean,
    composition?:DataComposition,nativeCatalog?:'issued'|'reused',planNormalization?:'blank-table-terms',
    affine?:{version:1,input:string,output:string,population:string,distinctInputs:string,coefficients:[string,string,string],
      acquiredTurn?:string,reused?:true,evaluation?:import('./dataFractionalLawProof').FractionalLawEvaluation},
    polynomial?:{version:1,input:string,output:string,population:string,distinctInputs:string,degree:0|1|2,
      coefficients:[string,string,string,string],acquiredTurn?:string,reused?:true,evaluation?:import('./dataFractionalLawProof').FractionalLawEvaluation},
    projective?:{version:1,kind:'mobius',owner:string,source:string,input:string,output:string,population:string,distinctInputs:string,
      coefficients:[string,string,string,string],anchors:[string,string][],acquiredTurn:string,
      arguments:string[],values:([string,string]|null)[],reused?:true},
    lawComposition?:import('./dataLawComposition').LawCompositionProof,
    sourceLaw?:import('./dataSourceLawProof').SourceLawProof,
    crossSourceLaw?:import('./dataSourceLawProof').CrossSourceLawProof,
    relation?:import('./dataKeyDiscovery').RelationProof,
    foreignKey?:import('./dataKeyDiscovery').ForeignKeyProof,
    foreignReconciliation?:import('./dataKeyDiscovery').ForeignReconciliationProof,
    rules?:import('./dataRuleProof').RulesProof,
    publication?:{version:1,status:'verified'|'withheld'|'reused'},statistics?:{rows:number},
    searchRetry?:{initial:{terms:string,matched:string},alternate?:{terms:string,matched:string,complete:boolean},
      status:'completed'|'unavailable'|'unchanged',procedure?:import('./soulSearch').SearchProcedure}}
  recovery?:{retries:number,waitedMs:number,worker:number,model:number}
  comparison?:DataComparison
  investigation?:{steps:DataStep[],stop?:string,offset?:number,remaining?:number,compiled?:boolean,packing?:number,exactRequest?:string,checkpoint?:{owner:string,turn:string}},counts?:DataStep['counts'],inputRows?:string
  programMode?:DataStep['programMode'],batches?:number
  version:string,planKey?:string,plan:DataPlan,columns:string[],rows:(string|null)[][],matched:string,total:string,
  cached:boolean,complete:boolean,peakBytes:number,elapsedMs:number,limited:boolean,
  fallback?:boolean,warnings:string[],citations:DataCitation[],sql:string,parameters:string[],
  sources:string[],approximate:boolean
  coverage?:{documents:number,matchedDocuments:number,representedDocuments:number,sections:number,
    representedSections:number,passages:number,matchedPassages:number}
}
// Continuations keep previous tables on the turn that produced them.
// Q numbers in each new segment start after the earlier verified operations.
export function stepOffset(d:Pick<DataReceipt,'investigation'>){
  const n=d.investigation?.offset
  return typeof n==='number'&&Number.isSafeInteger(n)&&n>0?n:0
}
export type DataProgress={phase:string,current:number,total:number}
export type DataAction={op:'pick'|'scratch'|'index_workspace'|'default_workspace'|'list',locale?:'he'|'en'}|{op:'revoke',sources:string[]}|
  {op:'connect',driver:'postgres'|'mysql',port:number,database:string,schema:string,table:string,user:string,password:string}
