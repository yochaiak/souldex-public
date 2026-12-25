import type {Selection, Experience} from './strategy'
import type {BrowserReceipt} from './artifacts'

export type Locale = 'he'|'en'
export type NativeDataProgress={frame:import('./dataTypes').DataProgress,locale:Locale}
export type PdfRead={ocrPages:number[],attemptedPages:number[],noTextPages:number[]}
export type OcrTable={page:number,rows:string[][],bounds:[number,number,number,number],preview:string}
export type OcrTableRead={attemptedPages:number[],tables:OcrTable[],limited:boolean}
export type VideoRead={durationMs:number,sha256:string,audio:boolean,attempted:number,frames:{timeMs:number,thumbnail?:string}[]}
export type TranscriptRead={cues:{startMs:number,endMs:number}[]}
export type Attachment = {name:string,text:string,format?:'pdf'|'docx'|'image'|'xlsx'|'pptx'|'video'|'transcript',bytes?:number,thumbnail?:string,hebrewOcr?:boolean,pdfRead?:PdfRead,videoRead?:VideoRead,pptxBodyEnds?:(number|null)[],transcriptRead?:TranscriptRead,ocrTableRead?:OcrTableRead}
export type WebSource={url:string,title:string,text:string,retrievedAt:number}
export type SourceRef = {
  message:string,attachment:number,name:string,format:'pdf'|'docx'|'image'|'xlsx'|'pptx'|'video'|'transcript',section:number,start:number,text:string,ocr?:true,hebrewOcr?:boolean,videoTimeMs?:number,videoSha256?:string,transcriptStartMs?:number,transcriptEndMs?:number
}
export type Mode = 'auto'|'build'|'chat'
export type WritingFormat='docx'|'pdf'|'xlsx'|'pptx'
export type SavedFile={id:string,owner:string,format:WritingFormat,name:string,hash:string,bytes:number}
export type Media={photos:import('./commons').Photo[],chart?:{title:string,labels:string[],values:number[],unit:string,source?:string}}
export type Writing=SavedFile & {media?:Media,title:string,body:string,parent?:string,alternate?:SavedFile&{sourceHash?:string},
  officePreview?:'generated'|'source'|'exact'}
// One row per model call. Omitted counters were not reported by the worker.
export type CallUsage = {
  purpose:import('./tools').Purpose, status:'done'|'failed'|'stopped', wallMs:number,
  startedAt?:number, deliveredAt?:number,
  formatRequested?:boolean, responseShape?:'non_json'|'object'|'array'|'scalar'|'empty',
  delivered?:boolean, truncated?:boolean, inputTokens?:number, outputTokens?:number, firstMs?:number, elapsedMs?:number
}
export type ExecutionMemory={
  data?:import('./dataTypes').DataReceipt
  pendingQuoteReport?:import('./dataQuoteExport').PendingQuoteReport
  photo?:import('./commons').Photo
  objective?:import('./orchestration').Objective
  soulOutcomes?:import('./soulPolicy').ToolOutcome[]
  web?:WebSource[]
  plannedFrom?:string
  buildProgress?:import('./projectMilestones').BuildProgress
  execution?:import('./execution').Receipt[]
  packageRun?:import('./packageScripts').PackageRunState
  repairs?:import('./executionSoul').RepairEvent[]
  repairDecisions?:import('./repairEpisode').RecordedDecision[]
  filePlan?:import('./projectAssembly').FilePlan
}
export type Message = ExecutionMemory & {
  factualAudit?:import('./factualReliability').FactualAudit
  check?:string // Details of a finished text that the user did not give. Never copied or exported.
  reportAbandoned?:true
  identityAudit?:import('./identityLearning').IdentityAudit
  datasets?:import('./dataTypes').DatasetRef[]
  datasetQuote?:import('./dataCitationFollowup').DatasetQuoteReceipt
  datasetCitationRequest?:import('./dataCitationFollowup').DatasetCitationRequest
  datasetQuoteExportRequest?:import('./dataQuoteExport').QuoteExportRequest
  quoteReport?:import('./dataQuoteExport').PendingQuoteReport
  datasetCitationUnavailable?:true
  libraryRequest?:boolean,libraryAnswer?:string
  pin?:import('./preferences').Pin
  imageEdit?:import('./imageEdit').ImageEdit
  localOnly?:boolean
  taskStatusOf?:string
  illustration?:import('./illustration').Illustration
  draftFiles?:Files
  writing?:Writing, inputWriting?:string, undo?:boolean, sources?:SourceRef[],
  id:string, role:'user'|'assistant', content:string, attachments?:Attachment[], inputVersion?:string,
  state?:'streaming'|'done'|'stopped'|'error', model?:string, version?:string, mode?:Mode,
  inputTokens?:number, outputTokens?:number, elapsedMs?:number, calls?:CallUsage[], issues?:string[], activity?:string[]
}
export type Files = Record<string,string>
export type Scope='style'|'logic'|'structure'
export type Policy='auto'|'off'|'recent'|'soul'
export type Observation={scope:Scope,ok:boolean}
export type State={version:string,backend:string,active:boolean,state:{first:string,second:string,signal:string,observations:number,contacts:number,scope:Scope}}
export type Decision={mode:Policy,scope:Scope,route:Scope,reason:string,prior?:State,ordinary:boolean,attempts:number}
export type ProbeCase={args:unknown[],expected:unknown}
export type ProbeTarget={path:string,exportName:string,cases:ProbeCase[],partial?:boolean}
export type ProbeResult={status:'pass'|'fail'|'unavailable',results:{ok:boolean,actual?:unknown,error?:string}[],error?:string}
export type Behavior=ProbeTarget & {before:ProbeResult,after:ProbeResult}
export type PythonTestResult={files:number,discovered:number,started:number,passed:number,skipped:number,
  expectedFailures:number,unexpectedSuccesses:number,failures:number,errors:number,ok:boolean}
export type CheckResult={
  typescript?:{files:number,compiled:number,ok:boolean}
  pythonTests?:PythonTestResult
  contracts?:{caller:string,provider:string,line:number,reason:string}[]
  behavior?:Behavior,retained?:Behavior[],ok:boolean,kind:'tests'|'syntax'|'none',syntax:number,tests:number,
  errors:string[],baseline?:CheckResult,staticOK?:boolean,workflow?:import('./workflowCheck').WorkflowEvidence,workflows?:import('./workflowCheck').WorkflowEvidence[]
}
export type ProjectDecision={choice:Selection,received:string[],attempts:number,inputs:number,outputs:number,elapsedMs:number}
export type Version = {pendingPatch?:import('./projectPatch').PendingPatch,patchExport?:import('./projectPatch').PatchExport,executionPlan?:import('./execution').ExecutionPlan,executionSuite?:import('./execution').ExecutionPlan[],pendingMilestones?:number,id:string, title:string, created:number, files:Files, path:string, checks:string[],parent?:string,
  recheckUsage?:import('./workflowCheck').RecheckUsage,
  rejected?:Experience[], project?:boolean, report?:CheckResult, activity?:string[], route?:ProjectDecision, lesson?:Experience, ignored?:boolean,
  browser?:BrowserReceipt, layer?:string, blocked?:Partial<Record<Scope,'failed'|'user'>>,
  owner?:string, evidence?:Observation[], decision?:Decision, learned?:State[], model?:string, hash?:string}
export type Conversation = {datasets?:import('./dataTypes').DatasetRef[],id:string,writingId?:string,project?:boolean,title:string,updated:number,messages:Message[],versions:Version[],selected?:string,model?:string,rev?:number,policy?:Policy,cutoff?:number,editBoundary?:number,origin?:string}
export type Controller = {
  configureModel?:(name:string,automatic:boolean,signal?:AbortSignal)=>Promise<void>
  modelInventory?:import('./modelNotice').ModelInventory
  modelNotice?:import('./modelNotice').ModelNotice
  localOnly?:boolean
  manageData?:(action:import('./dataTypes').DataAction,transfer?:(next:string)=>void)=>Promise<boolean>
  setPin?:(owner:string,turn:string,keep:boolean)=>void
  runningId?:string
  showWriting:(id:string)=>void, revealWriting:(doc:Writing,format?:WritingFormat)=>Promise<boolean>,
  openProject:(title:string,files:Files)=>Promise<boolean>,
  runChecks:()=>Promise<void>, reviewPatch:(parent:string)=>Promise<import('./projectPatch').PatchReview|undefined>,
  savePatch:(review?:import('./projectPatch').PatchReview)=>Promise<import('./projectPatch').PatchExport|undefined>,
  dismissPatch:()=>Promise<boolean|undefined>,
  composer?:string // Unchanged while a conversation opens in the composer that is already on screen.
  active:Conversation|undefined, chats:Conversation[], models:string[], model:string, busy:boolean,
  phase:string, dataProgress?:NativeDataProgress, error:string, preview:boolean, togglePreview:()=>void,
  select:(id:string)=>void, create:()=>void, rename:(id:string,title:string)=>void,remove:(id:string)=>void,
  send:(text:string,attachments:Attachment[],mode?:Mode,localOnly?:boolean)=>boolean, stop:()=>void,
  regenerate:()=>void,edit:(messageId:string,text:string)=>void, branch:(messageId:string)=>void,
  dismissError:()=>void, chooseVersion:(id:string)=>void, forgetLearning:()=>void
}
