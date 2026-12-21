import {invoke} from '@tauri-apps/api/core'
import {keys} from './compare'
import {validExportName,validQuestion} from './attachmentScope'
import type {AttachedFiles,ListProbe,Task} from './engine'

type Origin={origin:string;artifact:string;function:string;examples:number}
type FileMatch=Origin & {answer:string}
type ListMatch=Origin & {answers:boolean[]}
type Conflict={role:'test'|'regression';line:number}
type Scope={id:string;digest:string;state:'failed';attempt:number}
type Reply={ok:true;workspace:string} & (
  | {filename_hint:Scope & {probe:string;matches:FileMatch[]}}
  | {list_hint:Scope & {probes:ListProbe[];matches:ListMatch[];excluded:Conflict|null}}
)
export type ProjectEvidence={
  matches:(FileMatch|ListMatch)[]
  excluded?:{name:string;line:number;text:string}
}

const scope=['id','digest','state','attempt','matches']

function validateMatches(matches:Origin[],field:'answer'|'answers',id:string,limit:number){
  if(!Array.isArray(matches)||matches.length>limit)throw Error()
  const origins=new Set<string>()
  for(const m of matches){
    if(!keys(m,[field,'origin','artifact','function','examples'])||
      typeof m.origin!=='string'||!/^[a-f0-9]{24}$/.test(m.origin)||m.origin===id||origins.has(m.origin)||
      typeof m.artifact!=='string'||!/^[a-f0-9]{64}$/.test(m.artifact)||
      !validExportName(m.function)||!Number.isSafeInteger(m.examples)||m.examples<3||m.examples>128)throw Error()
    origins.add(m.origin)
  }
}

// Only a location may come from the lookup. Source bytes are always read
// from the current, already opened snapshot, never from another task.
function exclusion(value:Conflict|null, files:AttachedFiles){
  if(value===null)return
  if(!keys(value,['role','line'])||!Number.isSafeInteger(value.line)||value.line<1)throw Error()
  const selected=value.role==='test'?{name:files.test_name,text:files.test}:
    value.role==='regression'?files.regression:undefined
  const text=selected?.text.split(/\r?\n/)[value.line-1]
  if(!selected||!text?.trim())throw Error()
  return {name:selected.name,line:value.line,text}
}

// Only the fixed task binding crosses the bridge. Local choices and file
// bodies stay in the open dialog. No ticket, proposal or automatic answer.
export async function lookup(workspace:string,task:Task,files:AttachedFiles):Promise<ProjectEvidence>{
  const q=task.question
  if(!/^[a-f0-9]{24}$/.test(workspace)||!validQuestion(task)||task.dependencies?.length||
    (q?.kind!=='filename'&&q?.kind!=='text_set'))throw Error()
  const {id,base:digest,attempt,state}=task
  const op=q.kind==='filename'?'filename_hint':'list_hint'
  const message={op,id,digest,state,attempt}
  const data=await invoke<Reply>('request',{message,workspace,view:{focus:id}})
  if(!keys(data,['ok','workspace',op])||data.ok!==true||data.workspace!==workspace)throw Error()
  const same=(hint:Scope)=>hint.id===id&&hint.digest===digest&&hint.attempt===attempt&&hint.state===state
  if('filename_hint' in data&&q.kind==='filename'){
    const h=data.filename_hint
    if(!keys(h,[...scope,'probe'])||!same(h)||h.probe!==q.probe)throw Error()
    validateMatches(h.matches,'answer',id,q.answers.length)
    for(const [i,m] of h.matches.entries()){
      if(!q.answers.includes(m.answer)||(i>0&&h.matches[i-1].answer>=m.answer))throw Error()
    }
    return {matches:h.matches}
  }
  if('list_hint' in data&&q.kind==='text_set'){
    const h=data.list_hint
    const probes=[q.probe,...(q.extra??[])]
    if(!keys(h,[...scope,'probes','excluded'])||!same(h)||!Array.isArray(h.probes)||
      h.probes.length!==probes.length||h.probes.some((p,i)=>p!==probes[i]))throw Error()
    validateMatches(h.matches,'answers',id,Math.min(q.rules,2**probes.length))
    let previous=-1
    for(const {answers} of h.matches){
      if(!Array.isArray(answers)||answers.length!==probes.length||!answers.every(v=>typeof v==='boolean'))throw Error()
      const order=answers.reduce((n,v)=>2*n+Number(v),0)
      if(order<=previous)throw Error()
      previous=order
    }
    return {matches:h.matches,excluded:exclusion(h.excluded,files)}
  }
  throw Error()
}
