import { invoke, isTauri } from '@tauri-apps/api/core'
import type { FilenameQuestion } from './filenameQuestion'
import { fileKey, inputScope, validChecks, validConflict, validQuestion, validScope } from './attachmentScope'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export type Locale = 'en' | 'he'
export type TaskState =
  | 'draft' | 'ready' | 'running' | 'verifying' | 'paused'
  | 'unchanged' | 'cancelled' | 'failed' | 'blocked' | 'review' | 'complete'
export type AttachedFiles = {
  target:string; source:string; test_name:string; test:string
  dependencies?: {name:string;text:string}[]
} & ({tree?:never;regression?:never}|{tree:true;regression?:{name:string;text:string}})
export type Editable = {id:string; digest:string; target:string; source:string; replacement?:string|null}
export type Recall={
  id:string; digest:string; state:'ready'|'none'|'conflict'|'rejected'; count:number
  origin?:string; artifact?:string; ticket?:string; fact?:string; preview?:string
  goal_changed?:boolean; test_changed?:boolean
}
export type ConflictChoice = {
  origin:string; artifact:string; title:string; preview:string
  goal_changed:boolean; test_changed:boolean
}
export type Comparison = {
  id:string; digest:string; ticket:string; origin:string; artifact:string; fact:string
  previous_goal?:string; current_goal?:string
  files:{
    role:'source'|'test'|'regression'|'dependency'; name:string
    changed:boolean; previous?:string; current?:string
  }[]
}
export type TaskCheck = {
  stage:'baseline'|'candidate'; passed:boolean; cpu_ms:number; test_name?:string
  diagnostic?:{kind:'assertion'|'test_error'|'budget';line?:number}
}
const tracePhases=['preflight','adapter','tokens','identity','startup','load','allocation','generate','release','audit','done','unavailable'] as const
const stoppingReadings=['warning','critical','missing','unexpected'] as const
const readings=['normal',...stoppingReadings] as const
type Reading=typeof readings[number]
export type CallTrace={
  phase:typeof tracePhases[number]; before:Reading; after:Reading
  guard:'none'|Exclude<Reading,'normal'>; samples:number
}
export type PressureMemory={
  wired_at_stop:number; compressed_at_stop:number
  wired_after:number; compressed_after:number
  to_stop_ms:number; cleanup_ms:number
}
export type ModelCall = {
  finish:'stop'|'length'|'other'|'refused'|'interrupted'
  elapsed_ms:number; limit:number; out_limit:number
  input?:number; output?:number; required?:number
  cold_ms?:number; first_ms?:number; prefill_ms?:number; decode_ms?:number; wall_ms?:number
  model_cpu_ms?:number; model_peak_bytes?:number; runtime_bytes?:number; accelerator_bytes?:number
  trace?:CallTrace
  memory?:PressureMemory
}
export type TestConflict = {
  function:string; args:number[]
  primary_line:number; primary_expected:number
  regression_line:number; regression_expected:number
}
export type TestInconsistency = Omit<TestConflict,'regression_line'|'regression_expected'> & {
  other_line:number; other_expected:number
}
// Byte offsets into the exact saved UTF-8 test, including any BOM.
export type ExpectationSites = {primary:number; other:number; test_sha256:string}
export type ListProbe = 'trim'|'empty'|'case'|'nfc'
export type ExampleQuestion = {
  function:string; assertion:string; callee:string; examples:number; primary_line:number
} & (
  | {kind?:never; args:number[]; parameters:string[]; rank:number; unknowns:number; more?:number[][]; validation?:number}
  | {kind:'text_set'; probe:ListProbe; extra?:ListProbe[]; rules:number}
  | {kind:'words'; probe:'blue ROAD'; rules:number}
  | FilenameQuestion
)
export type RevisionRef = {id:string;digest:string;attempt:number;state:TaskState}
export type Task = {
  revision?:RevisionRef
  summary?:boolean
  event_start?:number
  event_total?:number
  reuse_withdrawn?:true
  reuse?: {origin:string;artifact:string;fact:string;ticket:string}
  manual?:boolean
  readonly no_model?:boolean
  parent_id?:string|null
  usage_pending?: 'guest'|'model'
  blocked_reason?: 'memory_pressure'|'worker_unavailable'
  dependencies?: string[]
  tree?:true
  regression_name?:string
  checks?:TaskCheck[]
  model_calls?:ModelCall[]
  conflict?:TestConflict
  inconsistency?:TestInconsistency
  expectation_sites?:ExpectationSites
  question?:ExampleQuestion
  target?:string|null
  test_name?:string|null
  id: string
  title: string
  project: string
  state: TaskState
  attempt: number
  created: number
  base: string
  patch: string
  artifact: string
  events: { at: number; kind: string; detail: string }[]
  usage: { input: number; output: number; elapsed_ms: number; cpu_ms: number; peak_bytes: number }
  export_path?: string
}
export type Fact = {
  id:string; text:string; source:string; revision?:string
  task_id?:string|null; test_name?:string|null; regression_name?:string|null; attempt?:number|null; target?:string|null; artifact?:string|null
}
export type Runtime = {
  model:string; available:boolean; guest:boolean
  host?: {
    version:string;arch:string;memory_bytes:number|null;parallelism:number|null;pressure:'normal'|'elevated'|'unknown'
    pages?:{free:number;file_backed:number;wired:number;compressed:number}
  }
}
export type Snapshot = {
  focus:string
  recent_count:number
  more_tasks:boolean
  more_memory:boolean
  workspace:string
  recall?:Recall
  created_id?:string
  editable?:Editable
  ok: boolean
  error?: string
  tasks: Task[]
  memory: Fact[]
  runtime: Runtime
}
export type Effect = 'run' | 'pause' | 'resume' | 'cancel' | 'export' | 'undo'
export type Request =
  | { op: 'list' }
  | { op:'recall';id:string;digest:string }
  | { op:'reuse';id:string;digest:string;ticket:string }
  | { op:'rules_copy';id:string;digest:string;attempt:number;state:TaskState }
  | { op:'source';id:string;digest:string }
  | { op:'branch';id:string;digest:string;replacement:string }
  | { op: 'create'; goal: string; locale: Locale; input?:never; no_model?:never; revision?:never }
  | { op: 'create'; goal: string; locale: Locale; input:AttachedFiles; no_model?:true; revision?:RevisionRef; draft_id?:string }
  | { op: 'remember'; text: string }
  | { op: 'forget'; id: string }
  | { op: 'revise'; id:string; text:string }
  | { op:'run'|'resume'; id:string; digest:string; attempt:number }
  | { op:Exclude<Effect,'run'|'resume'>; id:string; digest:string }

export const active = (task: Task) => ['ready','running','verifying'].includes(task.state)
export const effectOf = (task: Task): Effect | undefined => {
  switch (task.state) {
    case 'review': return 'export'
    case 'complete': return 'undo'
    case 'paused': return 'resume'
    case 'failed': return task.no_model ? undefined : 'run'
    case 'draft':
    case 'blocked': return 'run'
  }
}

export function scoped(task:Task, op:Effect):Request {
  if(op==='run'||op==='resume')return {op,id:task.id,digest:task.base,attempt:task.attempt}
  return {op,id:task.id,digest:op==='export'||op==='undo'?task.artifact:task.base}
}

const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const completedKeys=new Set(['input','output','cold_ms','first_ms','prefill_ms','decode_ms','wall_ms',
  'model_cpu_ms','model_peak_bytes','runtime_bytes','accelerator_bytes'])
function validTrace(value:unknown):value is CallTrace {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==5)return false
  const {phase,before,after,guard,samples}=value as CallTrace
  if(!tracePhases.includes(phase)||!readings.includes(before)||!readings.includes(after)||
    (guard!=='none'&&!stoppingReadings.includes(guard))||!integer(samples)||samples<1||samples>10000)return false
  return phase==='preflight'
    ? samples===1&&guard===(before==='normal'?'none':before)
    : before==='normal'
}
function validPressureMemory({memory:m,finish,trace,elapsed_ms}:ModelCall){
  if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).length!==6||
    finish!=='interrupted'||!trace||trace.phase==='preflight'||trace.samples<2||
    (trace.guard!=='warning'&&trace.guard!=='critical'))return false
  return [m.wired_at_stop,m.compressed_at_stop,m.wired_after,m.compressed_after].every(
    value=>Number.isSafeInteger(value)&&Math.abs(value)<=2**50)&&
    [m.to_stop_ms,m.cleanup_ms].every(value=>integer(value)&&value<=86400000)&&
    m.to_stop_ms+m.cleanup_ms<=elapsed_ms
}
function validCalls(t:Task){
  const calls=t.model_calls
  if(calls===undefined)return true
  if(t.summary||t.no_model||t.manual||t.reuse||t.attempt<1||t.state==='cancelled'||
    !Array.isArray(calls)||!calls.length||calls.length>2)return false
  let input=0,output=0
  for(const [i,c] of calls.entries()){
    if(!c||typeof c!=='object'||Array.isArray(c)||!integer(c.elapsed_ms)||!integer(c.limit)||
        c.limit===0||!integer(c.out_limit)||c.out_limit===0||c.limit+c.out_limit>8192||
        c.limit+input>12288||c.out_limit+output>2048)return false
    const complete=['stop','length','other'].includes(c.finish)
    for(const [k,v] of Object.entries(c)){
      if(['finish','elapsed_ms','limit','out_limit'].includes(k))continue
      if(k==='memory'){
        // Discard unusable optional readings before publishing the IPC snapshot.
        // A valid stop trace remains useful even without these six counters.
        if(!validPressureMemory(c))delete c.memory
        continue
      }
      if(k==='trace'){
        if(c.finish!=='interrupted'||t.usage_pending!=='model'||!validTrace(v))return false
        const pressure=v.guard==='warning'||v.guard==='critical'
        if(t.blocked_reason&&pressure!==(t.blocked_reason==='memory_pressure'))return false
        continue
      }
      if(!integer(v)||!(complete?completedKeys.has(k):k==='required'&&c.finish==='refused'))return false
    }
    if(complete){
      if(!integer(c.input)||!c.input||c.input>c.limit||!integer(c.output)||!c.output||c.output>c.out_limit)return false
      input+=c.input
      output+=c.output
    }else if(i!==calls.length-1 || !(c.finish==='refused'?integer(c.required)&&c.required>c.limit:
      c.finish==='interrupted'&&t.usage_pending==='model'))return false
  }
  return t.usage?.input===input&&t.usage.output===output
}
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
function validPages({pages,memory_bytes}:NonNullable<Runtime['host']>){
  if(pages===undefined)return true
  if(!pages||typeof pages!=='object'||Array.isArray(pages)||Object.keys(pages).length!==4)return false
  return [pages.free,pages.file_backed,pages.wired,pages.compressed].every(
    n=>integer(n)&&(memory_bytes===null||n<=memory_bytes))
}
function wellFormed(value: Snapshot) {
  return value?.runtime && typeof value.runtime.model === 'string' &&
    typeof value.runtime.available === 'boolean' && typeof value.runtime.guest === 'boolean' &&
    (value.runtime.host===undefined || !!value.runtime.host &&
      typeof value.runtime.host.arch==='string' && typeof value.runtime.host.version==='string' &&
      ['normal','elevated','unknown'].includes(value.runtime.host.pressure) &&
      [value.runtime.host.memory_bytes,value.runtime.host.parallelism].every(n=>n===null||finite(n))&&validPages(value.runtime.host)) &&
    Array.isArray(value.tasks) && value.tasks.every(t =>
      [t.id,t.project,t.state,t.title,t.base,t.artifact,t.patch].every(v=>typeof v==='string') &&
      (t.target == null ? t.test_name == null : typeof t.target==='string' && typeof t.test_name==='string') &&
      (t.manual===true ? typeof t.parent_id==='string' && t.parent_id!==t.id && !!t.target : t.parent_id==null) &&
      (t.revision===undefined || !!t.target && !t.manual && validReference(t.revision) && t.revision.id!==t.id) &&
      (t.no_model===undefined || t.no_model===true && !!t.target && !!t.test_name && !t.manual &&
        !t.reuse && t.usage_pending!=='model' && t.usage?.input===0 && t.usage.output===0) &&
      (t.reuse===undefined || t.manual && typeof t.reuse?.origin==='string' && typeof t.reuse.fact==='string' &&
        digest(t.reuse.ticket) && digest(t.reuse.artifact)) &&
      (t.reuse_withdrawn===undefined || t.reuse_withdrawn===true && !!t.reuse && !t.summary &&
        !['cancelled','review','complete'].includes(t.state)) &&
      (t.usage_pending===undefined || t.usage_pending==='model' || t.usage_pending==='guest') &&
      (t.blocked_reason===undefined || t.blocked_reason==='memory_pressure' || t.blocked_reason==='worker_unavailable') &&
      !hasPrivateInput(t) && validCalls(t) && validScope(t) && validChecks(t) && validConflict(t) && validQuestion(t) &&
      integer(t.attempt) && [t.created,t.usage?.input,t.usage?.output,t.usage?.cpu_ms,t.usage?.elapsed_ms,t.usage?.peak_bytes].every(finite) &&
      Array.isArray(t.events) && t.events.every(e =>
        typeof e.kind==='string' && typeof e.detail==='string' && finite(e.at))) &&
    Array.isArray(value.memory) && value.memory.every(f =>
      [f.id,f.text,f.source].every(v=>typeof v==='string') &&
      [f.task_id,f.target,f.test_name,f.regression_name,f.artifact,f.revision].every(v=>v==null||typeof v==='string') &&
      (f.attempt==null || finite(f.attempt)))
}

type View={
  focus?:string;before?:string;query?:string;events_before?:number
  memory_before?:string;memory_query?:string;memory_filter?:'all'|'notes'|'verified'
}
const integer=(n:unknown):n is number=>finite(n)&&Number.isSafeInteger(n)
export function reference(task:Task):RevisionRef {
  return {id:task.id,digest:task.base,attempt:task.attempt,state:task.state}
}
export function validReference(ref:RevisionRef) {
  return !!ref && typeof ref==='object' && Object.keys(ref).length===4 &&
    typeof ref.id==='string' && /^[a-z0-9_-]{1,128}$/i.test(ref.id) && digest(ref.digest) &&
    integer(ref.attempt) && ['draft','paused','failed','blocked','review','complete','unchanged'].includes(ref.state)
}
export function sameReference(a?:RevisionRef,b?:RevisionRef) {
  return a===b || !!a && !!b && a.id===b.id && a.digest===b.digest && a.state===b.state && a.attempt===b.attempt
}
function taskScope(base:string,noModel:boolean,manual:boolean,files:string,parent?:string|null,link?:Task['reuse'],ref?:RevisionRef){
  return JSON.stringify([base,noModel,manual,files,parent,link?.origin,link?.artifact,link?.fact,link?.ticket,
    ref?.id,ref?.digest,ref?.attempt,ref?.state])
}
const hasPrivateInput=(answer:object)=>['saved_input','comparison','conflicts','revision_review','list_choices','list_hint','filename_hint','revise_list','composer_content','composer_detached','composer'].some(key=>Object.hasOwn(answer,key))

function scopedSnapshot(answer:Snapshot,workspace:string,view:View){
  // Reading original files is a separate, explicit request. Ordinary engine
  // responses (including page reads) must never expose that payload.
  if(hasPrivateInput(answer)||!wellFormed(answer)||answer.workspace!==workspace||typeof answer.focus!=='string'||
    !integer(answer.recent_count)||answer.recent_count>40||answer.recent_count>answer.tasks.length||
    answer.tasks.length>48||answer.memory.length>40||typeof answer.more_tasks!=='boolean'||typeof answer.more_memory!=='boolean'||
    new Set(answer.tasks.map(t=>t.id)).size!==answer.tasks.length)return false
  const expected=answer.created_id??view.focus??answer.tasks[0]?.id??''
  if(answer.focus!==expected || (expected&&!answer.tasks.some(t=>t.id===expected)))return false
  return answer.tasks.every(t=>{
    if(t.id!==answer.focus)return t.summary===true&&!t.patch&&!t.events.length&&!t.checks?.length&&t.export_path==null
    if(t.summary||!integer(t.event_total)||!integer(t.event_start)||t.events.length>80)return false
    const end=Math.min(t.event_total,(view.events_before??(t.event_total+1))-1)
    return t.events.length===Math.min(end,80)&&t.event_start===(end?end-t.events.length+1:0)
  })
}

export function useEngine(workspace:string, selected:string|null) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [connected, setConnected] = useState(false)
  const [fault, setFault] = useState<string>()
  const [commandError, setCommandError] = useState<string>()
  const [pending, setPending] = useState('')
  const [executing, setExecuting] = useState('')
  const busy = useRef(false)
  const reading = useRef<symbol|null>(null)
  const focus = useRef(selected)
  const generation=useRef(0)
  useLayoutEffect(()=>{
    if(selected!==focus.current){
      generation.current++
      focus.current=selected
      reading.current=null
    }
  },[selected])
  const sequence = useRef(0)
  const published = useRef(0)
  // An approval applies to an immutable execution mode. A later response
  // must never drop a no-model restriction, even while the dialog is open.
  const taskScopes=useRef(new Map<string,string>())
  const checkScopes=useCallback((rows:Task[])=>{
    const known=taskScopes.current
    const updates=rows.map(row=>[row.id,taskScope(row.base,!!row.no_model,!!row.manual,fileKey(row),row.parent_id,row.reuse,row.revision)] as const)
    if(updates.some(([id,scope])=>known.has(id)&&known.get(id)!==scope))throw 'protocol'
    for(const [id,scope] of updates)known.set(id,scope)
  },[])
  const call = useCallback(async (message: Request): Promise<Snapshot | undefined> => {
    const n = ++sequence.current
    const cursor=generation.current
    const view:View=message.op==='rules_copy'?{focus:message.id}:
      message.op==='source'||message.op==='recall'?{focus:''}:focus.current===null?{}:{focus:focus.current}
    try {
      if (!isTauri()) throw 'engine_missing'
      if(message.op==='create'&&!validScope(inputScope(message.input)))throw 'protocol'
      const answer = await invoke<Snapshot>('request', { message, workspace, view })
      if (answer?.ok !== true) {
        if(answer&&hasPrivateInput(answer))throw 'protocol'
        const why = typeof answer?.error === 'string' ? answer.error : 'protocol'
        if (message.op === 'list') throw why
        setCommandError(why)
        return
      }
      if(!scopedSnapshot(answer,workspace,view))throw 'protocol'
      if(message.op==='rules_copy'){
        const original=answer.tasks.find(row=>row.id===message.id)
        const copy=answer.tasks.find(row=>row.id===answer.created_id)
        if(!copy || !original || !original.target || original.manual || original.no_model ||
          original.base!==message.digest || copy.id===original.id)throw 'protocol'
        // Pin the narrower grant even if a later poll follows a malformed
        // creation response. No refresh may turn this into a model task.
        const files=fileKey(original)
        if(!taskScopes.current.has(copy.id))taskScopes.current.set(copy.id,taskScope(copy.base,true,false,files))
        if(copy.no_model!==true || copy.manual || copy.reuse || copy.parent_id!=null ||
          !digest(copy.base) || copy.base===original.base || fileKey(copy)!==files ||
          copy.title!==original.title || copy.state!=='draft' || copy.attempt!==0 ||
          copy.checks?.length || copy.patch || copy.artifact || copy.export_path ||
          copy.usage_pending || copy.blocked_reason || copy.usage.elapsed_ms || copy.usage.cpu_ms ||
          copy.usage.peak_bytes || original.state!==message.state || original.attempt!==message.attempt)throw 'protocol'
      }else if(message.op==='branch'||message.op==='create'||message.op==='reuse'){
        const result=answer.tasks.find(t=>t.id===answer.created_id)
        if(!result || (message.op==='create' ? result.manual : !result.manual || result.parent_id!==message.id) ||
          (message.op==='reuse'?result.reuse?.ticket!==message.ticket:!!result.reuse))throw 'protocol'
        if(message.op==='create'){
          if(message.revision && (result.id!==message.draft_id || result.title!==message.goal ||
            result.state!=='draft'||result.attempt!==0||!digest(result.base)||result.checks?.length||
            result.patch||result.artifact||result.export_path||result.usage_pending||result.blocked_reason||
            Object.values(result.usage).some(Boolean)))throw 'protocol'
          // The refresh after a failed create response must not immediately
          // admit a row that lost the requested restriction.
          const files=fileKey(inputScope(message.input))
          if(!taskScopes.current.has(result.id))taskScopes.current.set(result.id,
            taskScope(result.base,!!message.no_model,false,files,undefined,undefined,message.revision))
          if(result.no_model!==message.no_model || fileKey(result)!==files ||
             !sameReference(result.revision,message.revision))throw 'protocol'
        }else{
          const parent=answer.tasks.find(t=>t.id===message.id)
          if(!parent||parent.base!==message.digest||fileKey(parent)!==fileKey(result))throw 'protocol'
        }
      } else if(answer.created_id!==undefined)throw 'protocol'
      checkScopes(answer.tasks)
      if(message.op==='recall'){
        const r=answer.recall
        if(workspace==='local'||!r||answer.editable!==undefined||r.id!==message.id||r.digest!==message.digest||
          !answer.tasks.some(x=>x.id===r.id&&x.base===r.digest)||!['ready','none','conflict','rejected'].includes(r.state)||
          !Number.isSafeInteger(r.count)||r.count<0)throw 'protocol'
        if(r.state==='ready'){
          if(Object.keys(r).length!==11 || r.count!==1 || !digest(r.ticket)||!digest(r.artifact)||typeof r.preview!=='string'||!r.preview ||
              typeof r.goal_changed!=='boolean'||typeof r.test_changed!=='boolean'||typeof r.fact!=='string'||!r.fact ||
              !answer.tasks.some(x=>x.id===r.origin&&x.artifact===r.artifact&&['review','complete'].includes(x.state)))throw 'protocol'
        } else if(Object.keys(r).length!==4 || (r.state==='conflict'?r.count<2:r.count!==0))throw 'protocol'
        return cursor===generation.current ? answer : undefined
      }
      if(answer.recall!==undefined)throw 'protocol'
      // Return source only to the editor that explicitly requested this task.
      // Polls, workspace state and the notes pane never receive the module.
      if(message.op==='source') {
        const e=answer.editable
        const parent=answer.tasks.find(x=>x.id===message.id)
        if(!e || hasPrivateInput(e) || !parent || e.id!==message.id || e.digest!==message.digest || e.target!==parent.target ||
           e.digest!==parent.base || typeof e.source!=='string' || !e.source.length ||
           (parent.manual ? typeof e.replacement!=='string' : e.replacement!=null))throw 'protocol'
        return cursor===generation.current ? answer : undefined
      }
      if(answer.editable!==undefined)throw 'protocol'
      // Long workers and short reads can arrive out of order. Never replace a
      // newer view with the stale result of an earlier command.
      if (cursor===generation.current && n > published.current) {
        published.current = n
        setSnapshot(answer)
        setConnected(true)
        setFault(undefined)
      }
      return answer
    } catch (error) {
      if (cursor===generation.current && n >= published.current) {
        published.current = n
        setConnected(false)
        setFault(typeof error === 'string' ? error : 'protocol')
      }
    }
  }, [workspace,checkScopes])

  const refresh = useCallback(async () => {
    if (reading.current) return
    const request=Symbol()
    reading.current = request
    try { await call({ op:'list' }) }
    finally { if(reading.current===request)reading.current=null }
  },[call])

  // Explicit refresh must perform a new read even if a periodic request
  // is in flight. The ordinary sequence guard discards older snapshots.
  const refreshMemory=useCallback(async()=>{
    const result=await call({op:'list'})
    if(!result?.runtime.host)throw Error('Memory reading unavailable')
  },[call])

  // Page reads never publish a different task into the workspace or carry
  // an edit grant. An unavailable page may be retried independently.
  const readPage=useCallback(async (view:View)=>{
    try{
      const result=await invoke<Snapshot>('request',{message:{op:'list'},workspace,view})
      if(result?.ok===true&&scopedSnapshot(result,workspace,view)&&result.created_id===undefined&&
        result.editable===undefined&&result.recall===undefined){
        checkScopes(result.tasks)
        return result
      }
    }catch{/* Caller displays the appropriate local page error. */}
  },[workspace,checkScopes])
  const pageTasks=useCallback(async (options:{before?:string;query?:string})=>{
    const r=await readPage({focus:'',...options})
    if(r)return {rows:r.tasks.slice(0,r.recent_count),more:r.more_tasks}
  },[readPage])
  const pageMemory=useCallback(async (options:{before?:string;query?:string;filter?:'all'|'notes'|'verified'})=>{
    const r=await readPage({focus:'',memory_before:options.before,memory_query:options.query,memory_filter:options.filter})
    if(r)return {rows:r.memory,more:r.more_memory}
  },[readPage])
  const pageEvents=useCallback(async (id:string,before:number)=>{
    const r=await readPage({focus:id,events_before:before})
    return r?.tasks.find(t=>t.id===id)
  },[readPage])

  const run = useCallback(async (message: Request) => {
    const long = message.op === 'run' || message.op === 'resume'
    if (busy.current || (long && executing)) return
    setCommandError(undefined)
    if (long) setExecuting(message.id)
    else { busy.current = true; setPending(message.op) }
    try {
      return await call(message)
    } finally {
      if (long) setExecuting('')
      else { busy.current = false; setPending('') }
      void refresh()
    }
  }, [call,refresh,executing])

  const poll = !!executing || !!snapshot?.tasks.some(active)
  useEffect(() => {
    void refresh()
    const visibleRefresh=()=>{if(document.visibilityState!=='hidden')void refresh()}
    const timer = setInterval(visibleRefresh, poll ? 1000 : 10000)
    document.addEventListener('visibilitychange',visibleRefresh)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange',visibleRefresh)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh,poll,selected])

  return {snapshot,connected,pending,executing,fault,commandError,run,refresh,refreshMemory,pageMemory,pageTasks,pageEvents,clearError:()=>setCommandError(undefined)}
}
