import {inputKey,interfaces,maxProbeCases,parseTarget,probe,type ProbeInputs} from './behavior'
import type {Behavior,Conversation,Files,Locale,ProbeTarget} from './kinds'
import type {Experience,Selection} from './strategy'
import {dependencyGraph} from './soulGraph.js'

// A file can be selected yet its first excerpt can miss the implementation.
// Focus an already selected provider on the last verified export used by
// the named caller. No previous code, examples or expectations enter the prompt.
export function verifiedFocus(c:Conversation,choice:Selection,files:Files,goal:string){
  const offsets=new Map<string,number>()
  if(c.policy!=='auto'||choice.reason!=='corroborated')return offsets
  for(const row of choice.ranked){
    const {path,evidence}=row,caller=evidence?.importedBy
    if(!caller||row.explicit||row.declaration||row.boost<=0||!choice.selected.includes(path))continue
    const id=evidence.ids.at(-1)
    const versions=c.versions.filter(v=>v.lesson?.id===id)
    if(versions.length!==1)continue
    const v=versions[0],b=v.report?.behavior
    if(v.owner!==c.id||v.model!==c.model||!v.lesson?.ok||v.ignored||b?.path!==path||
       !files[path]||!files[caller]||b.exportName==='default'||!files[caller].includes(b.exportName))continue
    const api=interfaces([{path,text:files[path],complete:true,start:1}],goal)
    const signature=api.targets.get(path)?.get(b.exportName)
    if(!signature)continue
    const index=files[path].indexOf(signature)
    if(index>=0&&files[path].lastIndexOf(signature)===index)offsets.set(path,index)
  }
  return offsets
}

// Newest first at each distance. A direct change has priority over all
// dependency paths. Only inspect the parent's imports if direct examples
// were insufficient. The graph never supplies an expected answer.
function* affected(history:Experience[],lessons:Map<string,Behavior>,original:Files,changed:string[],hasTarget:()=>boolean){
  const touched=new Set(changed)
  const callers:Behavior[]=[]
  for(let i=history.length-1;i>=0;i--){
    const event=history[i], b=lessons.get(event.id)
    if(!event.ok||!b||!event.files.some(f=>f.path===b.path)||!Object.hasOwn(original,b.path))continue
    if(touched.has(b.path))yield b
    else callers.push(b)
  }
  if(!callers.length||!changed.length||hasTarget())return
  const graph=dependencyGraph(new Map(Object.entries(original)))
  const distance=new Map<string,number>()
  for(const b of callers)if(!distance.has(b.path))distance.set(b.path,graph.distance(b.path,touched))
  for(const b of callers.sort((a,b)=>distance.get(a.path)!-distance.get(b.path)!))
    if(Number.isFinite(distance.get(b.path)))yield b
}

// Only follow the hash-checked ancestry already accepted by historyFor.
// File selection uses words in the request. Verification uses the actual
// edited paths, so a different description does not lose a working example.
function priorExamples(c:Conversation,history:Experience[],original:Files,changed:string[],current?:ProbeTarget|ProbeInputs){
  if(c.policy!=='auto'||!history.length)return
  const eligible=new Set(history.filter(e=>e.ok).map(e=>e.id))
  const lessons=new Map<string,Behavior>()
  const declarations=new Map<string,ReturnType<typeof interfaces>['targets']>()
  for(const v of c.versions){
    const b=v.report?.behavior
    if(v.owner===c.id&&v.model===c.model&&v.lesson&&eligible.has(v.lesson.id)&&
      b?.before?.status==='fail'&&b.after?.status==='pass'&&!v.ignored){
      if(lessons.has(v.lesson.id))return
      lessons.set(v.lesson.id,b)
    }
  }
  // A single export owns the native call. Preserve its example order and
  // use spare slots for distinct earlier repairs.
  const reserved=new Map<string,Set<string>>()
  const identity=(t:ProbeTarget|ProbeInputs)=>JSON.stringify([t.path,t.exportName])
  if(current)reserved.set(identity(current),new Set('keys' in current?current.keys:
    current.cases.map(item=>inputKey(item.args))))
  let batch:ProbeTarget|undefined
  for(const b of affected(history,lessons,original,changed,()=>!!batch)){
    if(batch&&(batch.path!==b.path||batch.exportName!==b.exportName))continue
    let targets=declarations.get(b.path)
    if(!targets){
      targets=interfaces([{path:b.path,text:original[b.path],complete:true,start:1}]).targets
      declarations.set(b.path,targets)
    }
    const target=parseTarget(JSON.stringify({path:b.path,exportName:b.exportName,cases:b.cases}),targets)
    if(!target||target.partial||b.before.results?.length!==target.cases.length||
        b.after.results?.length!==target.cases.length)continue
    const id=identity(target)
    const seen=reserved.get(id)??new Set<string>()
    reserved.set(id,seen)
    for(const [index,item] of target.cases.entries()){
      const key=inputKey(item.args)
      if(seen.has(key))continue
      // A newer observation supersedes the older expectation even when
      // it already passed before the change and earns no credit itself.
      seen.add(key)
      const before=b.before.results[index], after=b.after.results[index]
      if(before?.ok!==false||!Object.hasOwn(before,'actual')||
         after?.ok!==true||!Object.hasOwn(after,'actual'))continue
      batch??={path:b.path,exportName:b.exportName,cases:[]}
      batch.cases.push(item)
      if(batch.cases.length===maxProbeCases)return batch
    }
  }
  return batch
}

// One target per turn, on the first suite-passing change. Keep it fixed
// during repair. Re-establish the old result against the selected parent
// because dependencies may have changed even when the module did not.
export function retainedCheck(c:Conversation,history:Experience[],original:Files,current:ProbeTarget|ProbeInputs|undefined,signal:AbortSignal){
  let started=false, saved:Omit<Behavior,'after'>|undefined
  let unavailable:Behavior|undefined
  return async(files:Files,changed:string[]):Promise<Behavior|undefined>=>{
    signal.throwIfAborted()
    if(!started){
      const target=priorExamples(c,history,original,changed,current)
      if(!target)return
      started=true
      const before=await probe(original,target)
      signal.throwIfAborted()
      // The module is loaded once per batch. Removing a middle call would
      // change the state seen by later calls. Keep only a confirmed prefix.
      let count=0
      if(before.results.length===target.cases.length){
        for(const row of before.results){
          if(row?.ok!==true||!Object.hasOwn(row,'actual'))break
          count++
        }
      }
      if(count){
        saved={...target,cases:target.cases.slice(0,count),
          before:{status:'pass',results:before.results.slice(0,count)}}
      }else if(before.status==='unavailable'){
        unavailable={...target,before,after:{status:'unavailable',results:[],error:'parent_unavailable'}}
      }
    }
    if(!saved)return unavailable
    const after=await probe(files,saved)
    signal.throwIfAborted()
    return {...saved,after}
  }
}

// The same frozen batch is used on every attempt. If both drafts still
// have mismatches, require a strict gain without losing any earlier pass.
export function restoresMore(first:Behavior|undefined,next:Behavior){
  if(!first||first.cases!==next.cases||next.after.status!=='fail')return false
  const a=first.after.results,b=next.after.results
  return a.length===b.length&&b.length===next.cases.length&&
    b.every((r,i)=>Object.hasOwn(r,'actual')&&(!a[i].ok||r.ok))&&
    b.some((r,i)=>r.ok&&!a[i].ok)
}

export function retainedMessage(b:{after:Pick<Behavior['after'],'status'>},locale:Locale){
  const he=locale==='he'
  if(b.after.status==='fail')return he?'תוצאה שעבדה בגרסה הקודמת השתנתה.':'A result that worked in the previous version changed.'
  if(b.after.status==='unavailable')return he?'לא הצלחתי לבדוק שוב את התוצאה הקודמת.':'I couldn’t recheck an earlier result.'
  return he?'הדוגמאות הקודמות עדיין עוברות.':'Earlier examples still pass.'
}

export function regressionFeedback(b:Behavior){
  const i=b.after.results.findIndex(r=>!r.ok&&Object.hasOwn(r,'actual'))
  const example=b.cases[i]
  const data=example?JSON.stringify({args:example.args,previous:example.expected,now:b.after.results[i].actual}):''
  return 'The selected version passed an earlier example for '+b.path+' '+b.exportName+
    '. Your edit changed its result. Preserve the earlier behavior if compatible with the latest request. '+
    'The latest request takes precedence. Fix the general case, never hardcode examples or weaken tests.\n'+data.slice(0,550)
}
