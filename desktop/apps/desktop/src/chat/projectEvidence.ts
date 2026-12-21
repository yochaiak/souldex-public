import type {Behavior,CheckResult,Conversation,Files,Version} from './kinds'
import type {Experience,FileRef} from './strategy'
import {improved} from './behavior'
import {isTest} from './changeSet'
import {changedPaths} from './projectFiles'
import {digest,studio,uid,verifyFiles} from './tools'

const encoder=new TextEncoder()
const limit=16
const source=(path:string)=>/\.[cm]?[jt]s$/i.test(path)&&!isTest(path)
export async function fileHash(text:string){
  if(!crypto.subtle)return studio<string>({op:'digest',source:text})
  const hash=await crypto.subtle.digest('SHA-256',encoder.encode(text))
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('')
}

// An unregistered test file, timeout or tool failure is not a red test.
export function fixedSuite(report:CheckResult):boolean{
  const before=report.baseline
  return report.kind==='tests'&&report.ok===true&&Array.isArray(report.errors)&&report.errors.length===0&&
    before?.kind==='tests'&&before.ok===false&&Number.isSafeInteger(before.tests)&&before.tests>0&&
    Number.isSafeInteger(report.tests)&&report.tests>=before.tests&&Array.isArray(before.errors)&&
    before.errors.some(e=>typeof e==='string'&&/^not ok /.test(e))
}

// A suite result establishes a change in behavior for the whole project.
// Without an export-specific observation, attribute it only when a single
// implementation changed. A removed or renamed module also counts here.
export async function verifiedCredit(original:Files,files:Files,changed:string[],fixed:boolean,behavior?:Behavior):Promise<string[]>{
  const paths=changedPaths(original,files).filter(source)
  if(behavior){
    const {path,cases,before,after}=behavior
    // Do not treat a loader error or a label with missing observations as
    // evidence that an implementation previously returned a wrong result.
    if(!before||!after||!improved(behavior)||!Array.isArray(cases)||!cases.length||cases.length>4||
      !Array.isArray(before.results)||before.results.length!==cases.length||
      !Array.isArray(after.results)||after.results.length!==cases.length||
      !before.results.some(r=>r?.ok===false&&Object.hasOwn(r,'actual'))||
      !after.results.every(r=>r?.ok===true&&Object.hasOwn(r,'actual')))return []
    return paths.includes(path)&&changed.includes(path)&&
      Object.hasOwn(original,path)&&Object.hasOwn(files,path)?[path]:[]
  }
  const [path]=paths
  return fixed&&paths.length===1&&changed.includes(path)&&Object.hasOwn(files,path)?[path]:[]
}

export async function outcome(c:Conversation,goal:string,paths:string[],files:Files,original:Files,ok:boolean):Promise<Experience|undefined>{
  // Failed edits never replace the input. The negative observation belongs
  // to the attempted version, at the time of this attempt, under this model.
  const after=ok?files:original
  const affected=[...new Set(paths)].filter(p=>source(p)&&Object.hasOwn(after,p))
  const intent=goal.slice(0,1200).replace(/[\ud800-\udbff]$/,'')
  if(!affected.length||affected.length>8||!intent.trim()||(!ok&&(!c.selected||!c.model)))return
  return {id:uid(),project:c.id,goal:intent,ok,
    ...(!ok?{baseId:c.selected,model:c.model,rejectedAt:Date.now()}:{}),
    files:await Promise.all(affected.map(async path=>{
      const hash=await fileHash(after[path])
      const beforeHash=ok?(Object.hasOwn(original,path)?await fileHash(original[path]):undefined):hash
      return {path,hash,beforeHash}
    }))}
}

function valid(e:Experience,project:string,ok:boolean){
  return e&&e.ok===ok&&e.project===project&&typeof e.id==='string'&&e.id&&
    typeof e.goal==='string'&&e.goal.trim()&&e.goal.length<=1200&&
    Array.isArray(e.files)&&e.files.length>0&&e.files.length<=8&&
    e.files.every(f=>f&&typeof f.path==='string'&&f.path&&(ok||source(f.path)))&&
    new Set(e.files.map(f=>f.path)).size===e.files.length
}

export async function historyFor(c:Conversation,base:Version){
  const history:Experience[]=[]
  const all=new Map(c.versions.map(v=>[v.id,v]))
  if(!c.model||!c.id||all.size!==c.versions.length||all.get(base.id)!==base||
    (c.selected!==undefined&&c.selected!==base.id))return []
  const seen=new Set<string>()
  const cutoff=c.cutoff??0
  // Walk metadata first. A restored branch can have no matching events even
  // when another branch has many. Defer full-tree hashing and native reads
  // until an event in this branch has matched its own file hashes.
  const newer:{version:Version,parent:Version,linked?:string}[]=[]
  const retired=(path:string)=>newer.some(({version,parent,linked})=>
    linked!==path&&version.files[path]!==parent.files[path])
  // The selected tree has just passed native verification in the caller.
  // Check each ancestor at most once, including the parent of a lesson
  // before admitting a transition from that parent's bytes.
  const verified=new Set<Version>()
  async function authentic(v:Version){
    if(verified.has(v))return true
    if(!v.id||!v.owner||!v.model||!v.hash||!Number.isSafeInteger(v.created)||v.hash!==await digest(v.files))return false
    if(v!==base&&!await verifyFiles(v,c.id))return false
    verified.add(v)
    return true
  }
  let checked=0
  async function verifiedThrough(v:Version){
    while(checked<newer.length){
      if(!await authentic(newer[checked].version))return false
      checked++
    }
    return authentic(v)
  }

  let v:Version|undefined=base
  let until=Infinity
  while(v&&seen.size<limit&&!seen.has(v.id)&&v.layer==='repository/1'){
    seen.add(v.id)
    const parent:Version|undefined=v.parent?all.get(v.parent):undefined
    const local=v.owner===c.id&&v.model===c.model&&v.created>cutoff
    let linked:string|undefined
    const events:Experience[]=[]
    const hashes=new Map<string,string>(), files=v.files
    const matches=async(f:FileRef)=>{
      if(!Object.hasOwn(files,f.path))return false
      if(!hashes.has(f.path))hashes.set(f.path,await fileHash(files[f.path]))
      return hashes.get(f.path)===f.hash
    }
    const {lesson,report}=v
    const intact=!v.parent||!!(local&&parent&&parent.created<=v.created&&!seen.has(parent.id))
    if(local&&intact&&lesson&&!v.ignored&&valid(lesson,c.id,true)&&
       (!report||report.ok===true&&report.kind!=='none'&&
        (!report.retained||Array.isArray(report.retained)&&report.retained.every(b=>b?.after?.status==='pass')))){
      // Reapply attribution to older saved lessons too. A legacy lesson
      // with no report still needs one verifiable changed implementation.
      const fixed=!report||fixedSuite(report)
      const changed=parent?changedPaths(parent.files,v.files):Object.keys(v.files)
      const credit=await verifiedCredit(parent?.files??{},v.files,changed,fixed,report?.behavior)
      const f=lesson.files.find(item=>credit.includes(item.path))
      if(f&&!retired(f.path)&&await matches(f)){
        const previous=parent&&Object.hasOwn(parent.files,f.path)?parent.files[f.path]:undefined
        if(f.beforeHash===(previous===undefined?undefined:await fileHash(previous))){
          if(previous!==undefined)linked=f.path
          events.push({...lesson,files:[f]})
        }
      }
    }
    // A later failure after rolling back must not enter the history of an
    // existing child. Old undated failures cannot establish this boundary.
    // Fresh scoped failures can still belong to an inherited or reset base.
    if(Array.isArray(v.rejected))for(const e of v.rejected.slice(-8)){
      if(!valid(e,c.id,false)||e.baseId!==v.id||e.model!==c.model)continue
      const at=e.rejectedAt
      if(at===undefined||!Number.isSafeInteger(at)||at<v.created||at<=cutoff||at>=until)continue
      const eligible:FileRef[]=[]
      for(const f of e.files){
        if(f.beforeHash!==f.hash||!await matches(f)){eligible.length=0;break}
        if(!retired(f.path))eligible.push(f)
      }
      if(eligible.length)events.push({...e,files:eligible})
    }
    if(events.length){
      if(!await verifiedThrough(v))break
      // A positive transition also needs its predecessor. A rejection is
      // bound to the selected input alone, even after a reset or fork.
      if(parent&&events.some(e=>e.ok)&&!await authentic(parent)){
        history.unshift(...events.filter(e=>!e.ok))
        break
      }
      history.unshift(...events)
    }
    if(!local||!intact||!parent||history.length>=limit)break
    newer.push({version:v,parent,linked})
    until=v.created
    v=parent
  }
  return history.slice(-limit)
}
