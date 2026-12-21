import type { AttachedFiles, Task } from './engine'
import { validFilenameOptions } from './filenameQuestion'

export const limits={source:96*1024,test:16*1024,regression:16*1024,dependency:48*1024,total:160*1024,count:12}
export const bytes=(file:{text:string})=>new TextEncoder().encode(file.text).byteLength
export const size=(n:number)=>n<1024?n+' B':(n/1024).toFixed(1)+' KiB'

export function validText(text:string){
  if(typeof text!=='string'||!text.trim()||/[\u0000\ud800-\udfff]/u.test(text))return false
  const rest=text.replaceAll('\r\n','')
  return !rest.includes('\r') && !(text.includes('\r\n') && rest.includes('\n'))
}

export function validFile(name:string) {
  return typeof name==='string' && name.length<=128 && !name.includes('node_modules') && name.toLowerCase()!=='check.ts' &&
    /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(ts|js|mts|mjs)$/.test(name)
}

// Reflect the native catalog's structural rules. The picker revalidates
// exclusions, file identity and content before returning any selected bytes.
export function validPath(path:string,tree?:boolean){
  if(!tree)return validFile(path)
  if(typeof path!=='string'||path.length>180)return false
  const parts=path.split('/')
  const name=parts.pop()!
  return parts.length<=12 && parts.every(dir=>/^[A-Za-z0-9_-]{1,128}$/.test(dir)) && validFile(name)
}

export function distinctPaths(paths:string[]){
  if(new Set(paths.map(name=>name.toLowerCase())).size!==paths.length)return false
  const dirs=new Map<string,string>()
  for(const path of paths){
    for(let i=path.indexOf('/');i!==-1;i=path.indexOf('/',i+1)){
      const parent=path.slice(0,i), key=parent.toLowerCase()
      if(dirs.has(key)&&dirs.get(key)!==parent)return false
      dirs.set(key,parent)
    }
  }
  return true
}

type Scope=Pick<Task,'target'|'test_name'|'tree'|'regression_name'|'dependencies'>
export function inputScope(input?:AttachedFiles):Scope {
  return {tree:input?.tree,target:input?.target,test_name:input?.test_name,
    regression_name:input?.regression?.name,dependencies:input?.dependencies?.map(file=>file.name)}
}
export function fileKey(scope:Scope){
  return JSON.stringify([scope.tree,scope.target,scope.test_name,scope.regression_name,[...(scope.dependencies??[])].sort()])
}
export function validScope(scope:Scope){
  const {tree,target,test_name,regression_name,dependencies=[]}=scope
  if(tree!==undefined && tree!==true || !Array.isArray(dependencies) || dependencies.length>limits.count)return false
  if(target==null)return test_name==null && !tree && regression_name===undefined && dependencies.length===0
  if(!test_name||regression_name!==undefined&&(!tree||!regression_name))return false
  const names=[target,test_name,...(regression_name?[regression_name]:[]),...dependencies]
  return names.every(name=>validPath(name,tree)) && distinctPaths(names)
}

// Shared boundary for explicit reads of a task snapshot or a saved composer.
// Even a well-formed layout must not import a manual replacement.
export function validAttachment(input:AttachedFiles):boolean {
  const fields=(v:object,names:string[])=>!!v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).every(k=>names.includes(k))
  const valid=(file:{name:string;text:string},cap:number)=>
    fields(file,['name','text'])&&typeof file.name==='string'&&validText(file.text)&&bytes(file)<=cap
  if(!fields(input,['target','test_name','source','test','tree','regression','dependencies'])||
    typeof input.target!=='string'||typeof input.test_name!=='string'||
    !validText(input.source)||!validText(input.test)||
    bytes({text:input.source})>limits.source||bytes({text:input.test})>limits.test||
    input.regression!==undefined&&!valid(input.regression,limits.regression))return false
  const deps=input.dependencies===undefined?[]:input.dependencies
  return Array.isArray(deps)&&deps.length<=limits.count&&deps.every(d=>valid(d,limits.dependency))&&
    deps.reduce((n,d)=>n+bytes(d),0)<=limits.total&&validScope(inputScope(input))
}

export function validChecks(task:Task){
  const {tree,test_name,regression_name:extra,checks=[],state}=task
  if(!Array.isArray(checks))return false
  const suites=extra?[test_name,extra]:[test_name]
  for(const [i,check] of checks.entries()){
    if(!['baseline','candidate'].includes(check.stage)||typeof check.passed!=='boolean'||
      !Number.isFinite(check.cpu_ms)||check.cpu_ms<0)return false
    if(!tree){
      if(check.test_name!==undefined && check.test_name!==test_name)return false
      continue
    }
    if(check.test_name!==suites[i%suites.length]||check.stage!==(i<suites.length?'baseline':'candidate'))return false
  }
  if(!tree||task.summary)return true
  const ready=checks[0]?.passed===false && (!extra||checks[1]?.passed===true)
  if(checks.length>suites.length&&!ready)return false
  if(state==='unchanged')return checks.length===suites.length&&checks.every(row=>row.passed)
  if(state==='review'||state==='complete'){
    return ready && checks.length>=2*suites.length && checks.length%suites.length===0 &&
      checks.slice(-suites.length).every(row=>row.passed)
  }
  return true
}

function validSites(task:Task){
  const sites=task.expectation_sites
  if(sites===undefined)return true
  const pair=task.inconsistency
  if(!pair || !sites || typeof sites!=='object' || Array.isArray(sites) ||
    Object.keys(sites).length!==3 || typeof sites.test_sha256!=='string' ||
    !/^[a-f0-9]{64}$/.test(sites.test_sha256))return false
  const start=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<limits.test
  if(!start(sites.primary)||!start(sites.other))return false
  const primaryEnd=sites.primary+String(pair.primary_expected).length
  const otherEnd=sites.other+String(pair.other_expected).length
  return primaryEnd<limits.test && otherEnd<limits.test &&
    (pair.primary_line<pair.other_line?primaryEnd<sites.other:otherEnd<sites.primary)
}

export function validConflict(task:Task){
  const same=task.inconsistency!==undefined
  const c=same?task.inconsistency:task.conflict
  if(c===undefined)return task.expectation_sites===undefined
  // The engine may prove a contradiction before either route proposes a
  // change. A model-enabled task must have no evidence of an inference.
  if(task.model_calls!==undefined || task.usage?.input!==0 || task.usage.output!==0)return false
  if(same){
    if(task.conflict!==undefined)return false
  }else if(!task.tree || !task.regression_name)return false
  if(task.summary || task.question!==undefined || task.state!=='failed' ||
    !task.target || !task.test_name || task.manual || task.parent_id || task.reuse ||
    task.patch || task.artifact || task.export_path || task.blocked_reason || task.usage_pending ||
    !Number.isSafeInteger(task.attempt) || task.attempt<1 ||
    task.checks?.length!==(task.regression_name?2:1))return false
  const [primary,regression]=task.checks
  if(primary.stage!=='baseline' || primary.test_name!==task.test_name || primary.passed!==false ||
    primary.diagnostic?.kind!=='assertion' || regression && (regression.stage!=='baseline' ||
    regression.test_name!==task.regression_name || regression.passed!==true || regression.diagnostic!==undefined))return false
  if(!c || typeof c!=='object' || Array.isArray(c) || Object.keys(c).length!==6 ||
    typeof c.function!=='string' || !/^[$A-Za-z_][$A-Za-z_0-9]{0,127}$/.test(c.function) ||
    !Array.isArray(c.args) || !c.args.length || c.args.length>3)return false
  for(const value of c.args)if(!Number.isSafeInteger(value)||Math.abs(value)>1_000_000||same&&Object.is(value,-0))return false
  // A multi-line assertion can start before the captured failure frame.
  const line=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=limits.test
  const other=task.inconsistency?.other_line??task.conflict?.regression_line
  const expected=task.inconsistency?.other_expected??task.conflict?.regression_expected
  return line(c.primary_line)&&line(other)&&line(primary.diagnostic.line)&&
    c.primary_line<=primary.diagnostic.line&&Number.isSafeInteger(c.primary_expected)&&
    Number.isSafeInteger(expected)&&c.primary_expected!==expected&&
    (!same||(other<c.primary_line||other>primary.diagnostic.line)&&
      !Object.is(c.primary_expected,-0)&&!Object.is(expected,-0)) && validSites(task)
}

// Match the reserved bindings in the text-list import parser.
const reservedBindings=new Set(('arguments await break case catch class const continue debugger '+
  'default delete do else enum eval export extends false finally for function if implements '+
  'import in instanceof interface let new null package private protected public return '+
  'static super switch this throw true try typeof var void while with yield').split(' '))
export function validExportName(name:unknown){
  return typeof name==='string'&&/^[$A-Za-z_][$A-Za-z_0-9]{0,127}$/.test(name)&&!reservedBindings.has(name)
}
const strictComparison=/^[$A-Za-z_][$A-Za-z_0-9]{0,127}(?:\.(?:strict\.)?(?:strictEqual|equal))?$/

// Only the initial probes claim independence. A later consistency check
// is intentionally redundant. Up to three rows, with exact integer pivots.
function independent(calls:number[][],affine:boolean) {
  const rows=calls.map(args=>(affine?[...args,1]:args).map(BigInt))
  for(const [index,row] of rows.entries()){
    const pivot=row.findIndex(v=>v!==0n)
    if(pivot<0)return false
    for(let i=index+1;i<rows.length;i++){
      const scale=rows[i][pivot]
      rows[i]=rows[i].map((v,j)=>v*row[pivot]-row[j]*scale)
    }
  }
  return true
}

// These identifiers can enter a new assertion only after the user supplies
// its result. Never accept a statement, expression or answer from this field.
export function validQuestion(task:Task){
  const q=task.question
  if(q===undefined)return true
  if(task.summary || task.conflict!==undefined || task.no_model!==true || task.state!=='failed' ||
    !task.target || !task.test_name || task.manual || task.parent_id || task.reuse ||
    task.patch || task.artifact || task.export_path || task.blocked_reason || task.usage_pending ||
    !Number.isSafeInteger(task.attempt) || task.attempt<1 ||
    task.checks?.length!==(task.regression_name?2:1))return false
  const [primary,guard]=task.checks
  if(primary.stage!=='baseline' || primary.test_name!==task.test_name || primary.passed!==false ||
    primary.diagnostic?.kind!=='assertion' || guard && (guard.stage!=='baseline' ||
    guard.test_name!==task.regression_name || !guard.passed || guard.diagnostic!==undefined))return false
  const identifier=(s:unknown)=>typeof s==='string'&&/^[$A-Za-z_][$A-Za-z_0-9]{0,127}$/.test(s)
  const frame=primary.diagnostic.line
  if(!q || typeof q!=='object' || Array.isArray(q) ||
    !identifier(q.function) || !identifier(q.callee) || typeof q.assertion!=='string' ||
    q.assertion.split('.')[0]===q.callee || !Number.isSafeInteger(q.examples) ||
    typeof frame!=='number' || !Number.isSafeInteger(frame) || frame>limits.test ||
    !Number.isSafeInteger(q.primary_line) || q.primary_line<1 || q.primary_line>frame)return false
  if(q.kind==='filename'){
    return Object.keys(q).length===9 && !task.dependencies?.length &&
      q.examples>=3 && q.examples<=63 && strictComparison.test(q.assertion) &&
      [q.function,q.callee,q.assertion.split('.')[0]].every(validExportName) &&
      validFilenameOptions(q)
  }
  if(q.kind==='words'){
    return Object.keys(q).length===8 && q.probe==='blue ROAD' &&
      q.examples>=3 && q.examples<=63 && Number.isSafeInteger(q.rules) && q.rules>=2 && q.rules<=9 &&
      strictComparison.test(q.assertion) &&
      [q.function,q.callee,q.assertion.split('.')[0]].every(name=>!reservedBindings.has(name))
  }
  if(q.kind==='text_set'){
    const order=['empty','trim','case','nfc']
    const grouped=q.extra!==undefined
    if(grouped){
      if(!Array.isArray(q.extra)||q.extra.length<1||q.extra.length>3||
        q.rules!==2**(1+q.extra.length))return false
      let i=order.indexOf(q.probe)
      for(const axis of q.extra){
        if(order.indexOf(axis)<=i)return false
        i=order.indexOf(axis)
      }
    }
    return Object.keys(q).length===(grouped?9:8) &&
      [q.function,q.callee,q.assertion.split('.')[0]].every(name=>!reservedBindings.has(name)) &&
      /^[$A-Za-z_][$A-Za-z_0-9]{0,127}(?:\.(?:strict\.)?(?:deepStrictEqual|deepEqual))?$/.test(q.assertion) &&
      order.includes(q.probe) &&
      q.examples>=3 && q.examples<=128 &&
      Number.isSafeInteger(q.rules) && q.rules>=2 && q.rules<=16
  }
  // Only the arguments are supplied by the host. Output literals are
  // entered locally after the user reviews the current receipt.
  const point=(values:unknown):values is number[]=>Array.isArray(values)&&
    values.length>=1&&values.length<=3&&values.every(n=>
      Number.isSafeInteger(n)&&Math.abs(n)<=1_000_000&&!Object.is(n,-0))
  if(!point(q.args)||!Number.isSafeInteger(q.rank)||q.rank<1||q.rank>q.unknowns)return false
  const hasMore=q.more!==undefined, hasChecks=q.validation!==undefined
  if(hasMore&&(!Array.isArray(q.more)||!q.more.length||q.more.length>3||
    q.more.some(a=>!point(a)||a.length!==q.args.length)))return false
  const calls=[q.args,...(q.more??[])]
  if(new Set(calls.map(row=>row.join(','))).size!==calls.length)return false
  const missing=q.unknowns-q.rank
  const verify=q.validation??0
  if(hasChecks&&(!Number.isSafeInteger(verify)||verify<1||verify>calls.length))return false
  if(hasMore||hasChecks){
    const needed=Math.max(0,Math.max(3,q.unknowns+1)-q.examples-missing)
    if(calls.length!==missing+verify||verify<needed||
        (!task.regression_name&&verify!==needed))return false
  }else if(!missing)return false
  if(!independent(calls.slice(0,calls.length-verify),q.unknowns>q.args.length))return false
  return Object.keys(q).length===9+Number(hasMore)+Number(hasChecks) &&
    strictComparison.test(q.assertion) &&
    Array.isArray(q.parameters) && q.parameters.length===q.args.length &&
    q.parameters.every(identifier) && new Set(q.parameters).size===q.parameters.length &&
    [q.function,q.callee,q.assertion.split('.')[0],...q.parameters].every(name=>!reservedBindings.has(name)) &&
    (q.unknowns===q.args.length || q.unknowns===q.args.length+1) &&
    q.examples>=q.rank && q.examples<=2*limits.test
}
