import { invoke } from '@tauri-apps/api/core'
import { bytes, limits, validText } from './attachmentScope'
import type { Comparison, ConflictChoice, Recall, Task } from './engine'

export const keys = (value:unknown, names:string[]) => !!value && typeof value==='object' &&
  !Array.isArray(value) && Object.keys(value).length===names.length &&
  names.every(name=>Object.hasOwn(value,name))

const proof = ['id','digest','ticket','origin','artifact','fact'] as const

export function sameSuggestion(before:Recall, after?:Recall) {
  return after?.state==='ready' && proof.every(key=>before[key]===after[key]) &&
    before.preview===after.preview && before.goal_changed===after.goal_changed &&
    before.test_changed===after.test_changed
}

function matchesInputs(c:Comparison, task:Task, r:Recall, prior:string){
  const goals=r.goal_changed?['previous_goal','current_goal']:[]
  if(!keys(c,[...proof,'files',...goals]) || !proof.every(key=>r[key]===c[key]))return false
  if(r.goal_changed ? c.current_goal!==task.title || c.previous_goal!==prior || prior===task.title
    : prior!==task.title)return false
  return validComparisonFiles(c.files,task,r)
}

// Prior repair suggestions require identical helpers and regression checks.
// Revisions can change those files but never the editable source.
export function validComparisonFiles(files:Comparison['files'],task:Task,recall?:Recall) {
  const expected=[
    ['source',task.target],['test',task.test_name],
    ...(task.regression_name?[['regression',task.regression_name]]:[]),
    ...(task.dependencies??[]).map(name=>['dependency',name]),
  ]
  if(!Array.isArray(files)||files.length!==expected.length)return false
  let previousBytes=0,currentBytes=0
  return files.every((file,index)=>{
    const [role,name]=expected[index]
    const fields=['role','name','changed']
    if(!file || file.role!==role || file.name!==name)return false
    if(recall && role==='test' && file.changed!==recall.test_changed)return false
    if(file.changed===false)return keys(file,fields)
    if(file.changed!==true || (recall ? role!=='source' && role!=='test' : role==='source') ||
       !keys(file,[...fields,'previous','current']))return false
    if(typeof file.previous!=='string'||typeof file.current!=='string'||file.previous===file.current||
       !validText(file.previous)||!validText(file.current))return false
    const a=bytes({text:file.previous}),b=bytes({text:file.current})
    if(role==='dependency'){
      previousBytes+=a
      currentBytes+=b
    }
    return a<=limits[file.role] && b<=limits[file.role] && previousBytes<=limits.total && currentBytes<=limits.total
  })
}

// An explicit read for one open dialog. Never merge previous file bodies into
// a task snapshot, including the snapshot of a pending verification child.
export async function readComparison(workspace:string, task:Task, r:Recall, prior?:string) {
  if(workspace==='local'||!prior||r.state!=='ready'||!r.ticket||
     r.id!==(task.reuse?task.parent_id:task.id))throw Error('comparison unavailable')
  const message={op:'compare',id:r.id,digest:r.digest,ticket:r.ticket}
  const response=await invoke<{ok:true;workspace:string;comparison:Comparison}>('request',{
    message,workspace,view:{focus:r.id},
  })
  if(!keys(response,['ok','workspace','comparison'])||response.ok!==true||
    response.workspace!==workspace||!matchesInputs(response.comparison,task,r,prior)){
    throw Error('comparison unavailable')
  }
  return response.comparison
}

function validChoice(value:ConflictChoice, task:Task){
  const fields=['origin','artifact','title','preview','goal_changed','test_changed']
  return keys(value,fields) && typeof value.origin==='string' && value.origin!==task.id &&
    /^[a-z0-9_-]{1,128}$/i.test(value.origin) && typeof value.artifact==='string' &&
    /^[a-f0-9]{64}$/.test(value.artifact) && typeof value.title==='string' &&
    !!value.title.trim() && !value.title.includes('\0') && bytes({text:value.title})<=4096 &&
    value.goal_changed===(value.title!==task.title) && typeof value.test_changed==='boolean' &&
    typeof value.preview==='string' && bytes({text:value.preview})<=64*1024 &&
    value.preview.startsWith(`--- a/${task.target}\n+++ b/${task.target}\n@@ `) &&
    !value.preview.includes('\0')
}

// No proof ID, ticket or proposed destination edit belongs in a conflict
// response. The only private data here is the two original change records.
export type ChangePair = [number,number]
export type ConflictPage = {
  pair:ChangePair
  commitment:string
  choices:[ConflictChoice,ConflictChoice]
}

function validPair(pair:unknown,count:number):pair is ChangePair {
  return Array.isArray(pair)&&pair.length===2&&pair[0]!==pair[1]&&
    pair.every(n=>Number.isSafeInteger(n)&&n>0&&n<=count)
}

function retained(previous:ConflictPage, pair:ChangePair, choices:ConflictChoice[]){
  return choices.every((choice,i)=>previous.choices.every((prior,j)=>{
    if(pair[i]!==previous.pair[j])return choice.origin!==prior.origin&&choice.artifact!==prior.artifact&&
      choice.preview!==prior.preview
    return choice.origin===prior.origin&&choice.artifact===prior.artifact&&choice.title===prior.title&&
      choice.preview===prior.preview&&choice.goal_changed===prior.goal_changed&&choice.test_changed===prior.test_changed
  }))
}

export async function readConflicts(workspace:string,task:Task,r:Recall,
    pair:ChangePair=[1,2],previous?:ConflictPage):Promise<ConflictPage>{
  const initial=pair[0]===1&&pair[1]===2
  if(workspace==='local'||!task.target||task.manual||r.state!=='conflict'||!Number.isSafeInteger(r.count)||
     !validPair(pair,r.count)||r.id!==task.id||r.digest!==task.base||(!previous&&!initial)||
     (previous&&(r.count<=2||!previous.commitment)))throw Error('conflict unavailable')
  const scope={id:task.id,digest:task.base,state:task.state,attempt:task.attempt,count:r.count}
  const message={op:'conflicts',...scope,pair,...(previous?{commitment:previous.commitment}:{})}
  type Reply={ok:true;workspace:string;conflicts:typeof scope & Partial<ConflictPage>}
  const response=await invoke<Reply>('request',{message,workspace,view:{focus:task.id}})
  const c=response?.conflicts
  const fields=[...Object.keys(scope),'choices','pair','commitment']
  if(!keys(response,['ok','workspace','conflicts'])||response.ok!==true||response.workspace!==workspace||
     !keys(c,fields)||c.id!==task.id||c.digest!==task.base||c.state!==task.state||c.attempt!==task.attempt||
     c.count!==r.count||!Array.isArray(c.choices)||c.choices.length!==2||!c.choices.every(row=>validChoice(row,task))||
     !validPair(c.pair,r.count)||c.pair.some((n,i)=>n!==pair[i])||
     typeof c.commitment!=='string'||!/^[a-f0-9]{64}$/.test(c.commitment)||
     (previous&&(previous.commitment!==c.commitment||!retained(previous,pair,c.choices)))){
    throw Error('invalid conflict reply')
  }
  const [a,b]=c.choices
  if(a.origin===b.origin||a.artifact===b.artifact||a.preview===b.preview)throw Error('duplicate conflict')
  return {choices:c.choices,pair,commitment:c.commitment}
}

// Poll the binding of the entire live set. A successful poll never carries
// a patch, a task snapshot or a permission to act.
export async function conflictStillCurrent(workspace:string,task:Task,r:Recall,page:ConflictPage) {
  const {pair,commitment}=page
  if(workspace==='local'||r.state!=='conflict'||r.id!==task.id||r.digest!==task.base||
     !validPair(pair,r.count)||!/^[a-f0-9]{64}$/.test(commitment))return false
  const scope={id:task.id,digest:task.base,state:task.state,attempt:task.attempt,count:r.count,commitment}
  type Reply={ok:true;workspace:string;conflict_status:typeof scope & {pair:ChangePair}}
  const answer=await invoke<Reply>('request',{
    workspace,message:{op:'conflict_status',...scope,pair},view:{focus:task.id},
  })
  if(!keys(answer,['ok','workspace','conflict_status'])||answer.ok!==true||answer.workspace!==workspace)return false
  const status=answer.conflict_status
  return keys(status,[...Object.keys(scope),'pair'])&&
    (Object.keys(scope) as (keyof typeof scope)[]).every(key=>status[key]===scope[key])&&
    validPair(status.pair,r.count)&&status.pair.every((n,i)=>n===pair[i])
}
