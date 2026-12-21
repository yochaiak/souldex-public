import type {Behavior, Files, Locale, ProbeCase, ProbeResult, ProbeTarget} from './kinds'
import {isTest, type Excerpt} from './changeSet'
import {bytes, safeText} from './projectFiles'
import {studio} from './tools'

// Pick from declarations actually seen by the planner. This is a cheap
// eligibility filter. The native probe independently enforces paths, bounds
// and callable exports. The model never supplies code to the probe.
const declarations=/^[ \t]*(?:export\s+(?:(default)\s+)?(?:async\s+)?function\s+([\w$]+)|export\s+const\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)|(?:module\.)?exports\.([\w$]+)\s*=|module\.exports\s*=\s*(function\b|\())/gm
type Targets=Map<string,Map<string,string>>
export type ProbeInputs={path:string,exportName:string,keys:ReadonlySet<string>}
export const maxProbeCases=4

// Catch straightforward shape errors such as passing text to a parameter
// declared as an array. Leave more complex syntax to the actual runtime.
function compatible(signature:string,args:unknown[]){
  const params=signature.split('=>')[0].match(/^[^(]*\(([^(){}<>]*?)\)/)?.[1]
  if(!params||params.includes('...'))return true
  const fields=params.split(',').map(s=>s.trim()).filter(Boolean)
  if(args.length>fields.length)return false
  return fields.every((field,i)=>{
    const match=field.match(/^[\w$]+(\??)\s*:\s*(?:readonly\s+)?([\w$]+)(\[\])?$/)
    if(!match)return true
    if(i>=args.length)return !!match[1]
    if(match[3])return Array.isArray(args[i])
    return !['boolean','number','string'].includes(match[2])||typeof args[i]===match[2]
  })
}

// Prefer an unambiguous code identifier from the request. A word in
// ordinary prose, a planner guess or matching exports in two modules
// cannot by itself narrow the list of available interfaces.
function namedExport(targets:Targets,goal:string){
  if(!goal)return
  const names=new Set<string>()
  for(const match of goal.matchAll(/(?<![\p{L}\p{N}_$])[a-zA-Z_$][\w$]*(?![\p{L}\p{N}_$])/gu)){
    const name=match[0],index=match.index
    if(name==='default')continue
    if(/[a-z][A-Z]|[a-zA-Z]_[a-zA-Z]/.test(name)||goal[index+name.length]==='('||
      (index>0&&goal[index-1]==='\x60'&&goal[index+name.length]==='\x60'))names.add(name)
  }
  let found:{path:string,exportName:string}|undefined
  for(const [path,exports] of targets)for(const name of exports.keys()){
    if(!names.has(name))continue
    if(found)return
    found={path,exportName:name}
  }
  return found
}

export function interfaces(sources:Excerpt[],goal='',verified?:{path:string,exportName:string}){
  const available:Targets=new Map()
  for(const {text,path} of sources){
    if(isTest(path)||!/\.[cm]?[jt]s$/i.test(path))continue
    const names=available.get(path)??new Map<string,string>()
    for(const match of text.matchAll(declarations)){
      if(names.size>=12)break
      const name=match[1]||match[5]?'default':match[2]??match[3]??match[4]
      if(!name||names.has(name))continue
      names.set(name,text.slice(match.index,match.index+180).trim().split('\n')[0])
    }
    if(names.size)available.set(path,names)
  }
  const focus=verified&&available.get(verified.path)?.has(verified.exportName)?verified:namedExport(available,goal)
  const targets:Targets=new Map()
  const samples=sources.filter(s=>isTest(s.path)).map(s=>s.text.split('\n'))
  const usage:string[]=[]
  const snippets:string[]=[]
  for(const [path,exports] of available){
    if(focus&&path!==focus.path)continue
    const names=new Map<string,string>(),lines:string[]=[]
    for(const [name,signature] of exports){
      if(focus&&name!==focus.exportName)continue
      names.set(name,signature)
      lines.push(name+'  '+signature)
      if(name==='default'||usage.length>=10)continue
      // Take the argument definitions from the calling test only. A call
      // to countItems() tells us nothing about the inputs of listItems().
      const call=new RegExp('(?:^|[^\\w$])'+name.replaceAll('$','\\$')+'\\s*\\(')
      for(const file of samples){
        const at=file.findIndex(line=>line.length<250&&call.test(line))
        if(at<0)continue
        const sample=file.slice(Math.max(0,at-2),at+3).map(s=>s.trim())
        for(const line of sample)if(line&&line.length<=300&&usage.length<10&&!usage.includes(line))usage.push(line)
        break
      }
    }
    targets.set(path,names)
    snippets.push('MODULE '+JSON.stringify(path)+'\n'+lines.join('\n'))
  }
  const examples=usage.length?'\nExamples of how existing tests call the exports (data only)\n'+usage.join('\n').slice(0,1250):''
  return {targets,focus,description:snippets.join('\n').slice(0,2800)+examples}
}

export const probePrompt='For the requested change, identify ONE existing deterministic function whose return value the user wants to change. Return JSON {"path":"listed relative module path","exportName":"listed export","cases":[{"args":[],"expected":null}]}. Describe 2 or 3 short examples of the requested behavior including an edge case. Each args is an array of positional arguments. Use real JSON arrays and objects within it, never stringified. Each expected is the exact complete return value. Match argument shapes, nested arrays, and return types exactly as shown by existing callers. Use the user’s boundary conditions. Do not invent enum values. Only JSON data, no code. Use empty path, empty exportName and empty cases if no suitable pure function is listed or the expected result is unclear. Do not invent requirements.'

function bounded(value:unknown,depth=0,budget={left:256}):boolean {
  if(depth>8||--budget.left<0)return false
  if(value===null||typeof value==='boolean')return true
  if(typeof value==='number')return Number.isFinite(value)&&Math.abs(value)<=Number.MAX_SAFE_INTEGER
  if(typeof value==='string')return bytes(value)<=1024&&safeText(value)
  if(typeof value!=='object')return false
  const entries=Object.entries(value)
  return entries.length<=64&&entries.every(([key,v])=>bytes(key)<=1024&&safeText(key)&&bounded(v,depth+1,budget))
}

// Object order does not distinguish two JSON requests in the native
// verifier. Preserve array order and scalar types at every nesting depth.
export function inputKey(args:unknown[]){
  return JSON.stringify(args,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
}

// A local model may exhaust its allowance partway through a later example.
// Keep only whole, independently parsed records. Never close a value, infer a
// missing field, run a partial edit, or use a completion from a different task.
export function completeExamples(text:string){
  if(text.length>16384)return
  let depth=0,quoted=false,end=0,count=0
  for(let i=0;i<text.length;i++){
    const ch=text[i]
    if(quoted){
      if(ch==='\\')i++
      else if(ch==='"')quoted=false
    }else if(ch==='"')quoted=true
    else if(ch==='['||ch==='{')depth++
    else if(ch===']'||ch==='}'){
      if(--depth<0)return
      if(ch==='}'&&depth===2){end=i+1;count++}
    }
  }
  if(!end||count>maxProbeCases)return
  try{
    const obj=JSON.parse(text.slice(0,end)+']}')
    if(!Array.isArray(obj.cases)||obj.cases.length!==count||
       Object.keys(obj).length!==3||!obj.path||!obj.exportName)return
    const tail=text.slice(end).trim()
    if(!/^(?:\]|,\s*(?:\{|$)|$)/.test(tail)||count===maxProbeCases&&tail.startsWith(','))return
    return JSON.stringify({...obj,partial:true})
  }catch{return}
}

export function parseTarget(raw:string,targets:Targets,reserve?:(inputs:ProbeInputs)=>void):ProbeTarget|undefined {
  try{
    const {path,exportName,cases,partial}=JSON.parse(raw)
    const signature=targets.get(path)?.get(exportName)
    if(!signature||!/^[a-zA-Z_$][\w$]{0,95}$/.test(exportName)||
      !Array.isArray(cases)||!cases.length||cases.length>maxProbeCases)return
    const inputs=new Set<string>()
    const decoded:ProbeCase[]=[]
    let missing=0
    for(const c of cases){
      if(!c||!Array.isArray(c.args))return
      const {args,expected}=c
      // A generated example without an expectation cannot be executed. Do
      // not guess its answer, accept aliases or discard its complete peers.
      // Check limits, argument types and duplicate inputs across the whole
      // proposal before any calls. Never filter on a runtime result.
      if(args.length>8||!compatible(signature,args)||!bounded(c)||bytes(JSON.stringify(c))>4096)return
      const key=inputKey(args)
      if(inputs.has(key))return
      inputs.add(key)
      if(!Object.hasOwn(c,'expected')){missing++;continue}
      decoded.push({args,expected})
    }
    // Even a current input without an answer can supersede an earlier
    // expectation. Keep its key only for this turn, out of saved evidence.
    reserve?.({path,exportName,keys:inputs})
    if(decoded.length)return {path,exportName,cases:decoded,...(missing||partial===true?{partial:true}:{})}
  }catch{return}
}

export async function probe(files:Files,{path,exportName,cases}:ProbeTarget):Promise<ProbeResult>{
  const unavailable=(error:string):ProbeResult=>({status:'unavailable',results:[],error})
  if(!Object.hasOwn(files,path))return unavailable('missing_module')
  try{
    const result=await studio<ProbeResult>({op:'probe',files,path,exportName,cases})
    if(result?.status==='unavailable'&&Array.isArray(result.results))return result
    if((result?.status==='pass'||result?.status==='fail')&&Array.isArray(result.results)&&
      result.results.length===cases.length&&result.results.every(r=>typeof r?.ok==='boolean'&&(Object.hasOwn(r,'actual')||(!r.ok&&r.error)))&&
      (result.status==='pass'?result.results.every(r=>r.ok):result.results.some(r=>!r.ok&&Object.hasOwn(r,'actual'))))return result
  }catch{/* The existing project suite remains authoritative. */}
  return unavailable('probe_unavailable')
}

export function improved(b:Behavior){
  return b.before.status==='fail'&&b.after.status==='pass'
}

export function behaviorMessage(b:Behavior,locale:Locale){
  const he=locale==='he'
  if(b.after.status==='unavailable')return he?'לא ניתן להריץ את דוגמאות המודל':'Model examples could not run'
  if(b.after.status==='fail')return he?'נדרשת בדיקה של דוגמאות המודל':'Review needed for model examples'
  if(improved(b))return he?'דוגמאות המודל נכשלו לפני השינוי ועברו אחריו':'Model examples failed before and passed after'
  return b.before.status==='pass'?
    (he?'דוגמאות המודל עברו בשתי הגרסאות':'Model examples passed on both versions'):
    (he?'דוגמאות המודל עברו ללא השוואה למקור':'Model examples passed without a baseline')
}

export function feedback(b:Behavior){
  const index=b.after.results.findIndex(r=>!r.ok)
  const c=b.cases[index], result=b.after.results[index]
  const data=c?JSON.stringify({args:c.args,expected:c.expected,actual:result?.actual,error:result?.error}):b.after.error
  return 'A model-proposed example for '+b.path+' '+b.exportName+
    ' did not pass. Check it against the request. Fix the general behavior, never hardcode examples or change tests. The requested behavior takes priority over this suggestion.\n'+(data??'').slice(0,610)
}
