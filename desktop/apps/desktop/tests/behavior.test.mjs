import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {build} from 'vite'
import {compact,expand} from '../src/chat/journal.ts'

// Exercise the real orchestration, replacing only the desktop boundary and
// model. Native tests cover the production filesystem and isolated runner.
const bundle=await build({configFile:false,logLevel:'error',plugins:[{
  name:'test-transport',enforce:'pre',resolveId(id){if(id==='@tauri-apps/api/core')return '\0studio';if(id==='checks')return '\0checks'},
  load(id){if(id==='\0checks')return 'export * from "/src/chat/projectRun.ts"; export * from "/src/chat/behavior.ts"'
    if(id==='\0studio')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.dispatch(op,message)'}
}],build:{write:false,minify:false,rollupOptions:{
  input:'checks',preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {projectTurn,historyFor,recheck,parseTarget,completeExamples}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.output[0].code).toString('base64'))
const hash=s=>createHash('sha256').update(s).digest('hex')
const digest=files=>hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))
const path='src/labels.ts'
const original={[path]:'export function label(names:string[]){return names.join()}\n',
  'tests/labels.test.mjs':"test('plain',()=>assert.equal(label(['A']),'A'))"}
const version=(id,files,parent)=>({id,files,hash:digest(files),created:Number(id),parent,layer:'repository/1',model:'local',owner:'chat'})
const goal='Make label ignore empty names'
const proposal=(find,content)=>({summary:'Prepared a change',edits:[{path,op:'replace',find,content}]})
const spec={path,exportName:'label',cases:[{args:[['A','','B']],expected:'A,B'}]}
const pass={status:'pass',results:[{ok:true,actual:'A,B'}]}
const miss={status:'fail',results:[{ok:false,actual:'A,,B'}]}
const unavailable={status:'unavailable',results:[{ok:false,error:'probe_import'}],error:'probe_import'}

test('a missing answer still reserves the input against superseded history',()=>{
  const targets=new Map([[path,new Map([['label','label(names:string[])']])]])
  let blocked
  const current=parseTarget(JSON.stringify({...spec,cases:[{args:[['new']]},...spec.cases]}),
    targets,x=>{blocked=x})
  assert.deepEqual(current,{...spec,partial:true})
  assert.deepEqual([...blocked.keys],[JSON.stringify([['new']]),JSON.stringify(spec.cases[0].args)])
  assert.equal(blocked.path,path)
  assert.equal(blocked.exportName,spec.exportName)
  assert(!JSON.stringify(current).includes('new'))
})

test('a mechanical retry consumes an attempt, rechecks the whole tree and cannot bypass examples',async()=>{
  const old='export const label=(names:string[])=>names.map(s=>{const name=s;return name.toLowerCase()})'
  const incomplete=old.replace('name=s','name=s.trim()').slice(0,-1)
  const base=version('1',{...original,[path]:old+'\n'})
  const messages=[{role:'user',content:'Trim each label before returning its lowercase form.'}]
  const chat={id:'chat',selected:base.id,model:'local',messages,versions:[base],policy:'auto'}
  const checked=[],probed=[],written=[]
  const model=[]
  globalThis.dispatch=(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){written.push(q.files);return {matches:true,path:'private'}}
    if(q.op==='check'){
      checked.push(q.files[path])
      if(q.files[path]===incomplete+'\n')
        return {ok:false,kind:'syntax',syntax:2,tests:0,errors:[path+': Unexpected end']}
      return {ok:true,kind:'tests',syntax:2,tests:1,errors:[]}
    }
    assert.equal(q.op,'probe')
    probed.push(q.files[path])
    return {status:'fail',results:[{ok:false,actual:[' a ']}]}
  }
  const call=async purpose=>{
    model.push(purpose)
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Update label',search:'label'})
    if(purpose==='project_probe')return JSON.stringify({...spec,cases:[{args:[[' A ']],expected:['a']}]})
    return model.length===3?JSON.stringify(proposal(old,incomplete)):'malformed'
  }
  const out=await projectTurn(chat,'en',messages,{call,signal:new AbortController().signal,ui:a=>a,
    phase:()=>{},counts:()=>({inputTokens:1,outputTokens:2})})
  assert.deepEqual(checked,[old+'\n',incomplete+'\n',incomplete+')\n'])
  assert.deepEqual(probed,[old+'\n',incomplete+')\n'])
  assert.deepEqual(model,['project_plan','project_probe','project_edit','project_edit'])
  assert.equal(out.version.route.attempts,3)
  assert.equal(out.version.lesson,undefined)
  assert.match(out.content,/draft/)
  assert.equal(written.length,1)
  assert.equal(written[0][path],incomplete+')\n')
  assert.equal(base.files[path],old+'\n')
})

async function task({results,specification=spec,badRetry=false}){
  const calls=[],checks=[],commits=[],issues=[]
  globalThis.dispatch=(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){commits.push(q.files);return {matches:true,path:'private'}}
    if(q.op==='check')return {ok:true,kind:'tests',syntax:2,tests:1,errors:[]}
    if(q.op==='probe'){
      checks.push(q)
      return results.shift()
    }
    throw Error('unexpected request')
  }
  const base=version('1',original)
  const chat={id:'chat',selected:base.id,model:'local',messages:[{role:'user',content:goal}],versions:[base]}
  let edits=0
  const call=async(purpose,prompt)=>{
    calls.push({purpose,prompt})
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Edit labels',search:'label'})
    if(purpose==='project_probe')return JSON.stringify(specification)
    assert.equal(purpose,'project_edit')
    edits++
    if(edits===1)return JSON.stringify(proposal('names.join()','names.slice().join()'))
    if(badRetry)return 'malformed'
    return JSON.stringify(proposal('names.slice().join()','names.filter(Boolean).join()'))
  }
  const out=await projectTurn(chat,'en',chat.messages,{call,signal:new AbortController().signal,ui:a=>a,
    phase:()=>{},diagnostic:s=>issues.push(s),counts:()=>({inputTokens:1,outputTokens:2})})
  assert.equal(commits.length,1)
  assert.equal(commits[0]['tests/labels.test.mjs'],original['tests/labels.test.mjs'])
  return {out,calls,checks,edits,issues}
}

test('examples are fixed before the first edit, a mismatch triggers repair and only the demonstrated file gets credit',async()=>{
  const {out,calls,checks,edits}=await task({results:[miss,miss,pass,pass]})
  assert.equal(edits,2)
  assert.deepEqual(calls.map(c=>c.purpose),['project_plan','project_probe','project_edit','project_edit'])
  assert.match(calls[1].prompt.at(-1).content,/label\(\['A'\]\)/)
  assert.doesNotMatch(calls[2].prompt.at(-1).content,/A,,B/)
  assert.match(calls[3].prompt.at(-1).content,/A,,B/)
  assert.equal(checks.length,3)
  assert.equal(checks[0].files[path],original[path])
  assert.equal(out.version.report.behavior.after.status,'pass')
  assert.deepEqual(out.version.lesson.files.map(f=>f.path),[path])
  assert.equal(out.version.lesson.files[0].beforeHash,hash(original[path]))
  const [saved]=expand(JSON.parse(JSON.stringify(compact({versions:[out.version]})))).versions
  const repeated=await recheck(saved,new AbortController().signal)
  assert.deepEqual(repeated.behavior,out.version.report.behavior)
  assert.equal(checks.length,4)
  assert.equal(calls.length,4)
  for(const q of checks)assert.deepEqual(q.cases,[{args:[['A','','B']],expected:'A,B'}])
})

test('a malformed retry cannot lose a reviewable revision or claim success',async()=>{
  const {out,edits}=await task({results:[miss,miss],badRetry:true})
  assert.equal(edits,2)
  assert.match(out.version.files[path],/slice/)
  assert.equal(out.version.lesson,undefined)
  assert.match(out.content,/saved a draft/)
  assert.doesNotMatch(out.content,/Prepared a change/)
})

test('a passing incumbent suite, non-discriminating or unsupported examples alone cannot teach the selector',async()=>{
  for(const results of [[pass,pass],[unavailable,pass],[unavailable,unavailable]]){
    const {out,edits}=await task({results})
    assert.equal(edits,1)
    assert.equal(out.version.lesson,undefined)
    assert.match(out.content,/couldn’t (?:verify|confirm)/)
  }
})

test('do not execute invented targets or arguments inconsistent with the visible signature',async()=>{
  for(const specification of [{...spec,path:'other.ts'},{...spec,exportName:'missing'},
     {...spec,cases:[{args:['string'],expected:true}]},
     {...spec,cases:[...spec.cases,...spec.cases]},{...spec,cases:[{args:'broken',expected:null}]}]){
    const {out,checks}=await task({specification,results:[]})
    assert.equal(checks.length,0)
    assert.equal(out.version.report.behavior,undefined)
    assert.equal(out.version.lesson,undefined)
  }
})

test('deletion or an unverified change ends the old evidence even after a byte-identical restoration',async()=>{
  globalThis.dispatch=()=>({matches:true})
  const first=version('1',original)
  first.lesson={id:'lesson',ok:true,project:'chat',goal,files:[{path,hash:hash(original[path])}]}
  const unchanged=version('2',{...original,'README.md':'labels'},'1')
  const chat={id:'chat',model:'local',versions:[first,unchanged]}
  assert.equal((await historyFor(chat,unchanged)).length,1)
  for(const files of [{'README.md':'labels'},{...original,[path]:'export const label = x=>x'}]){
    const changed=version('3',files,'2')
    const restored=version('4',original,'3')
    assert.deepEqual(await historyFor({...chat,versions:[first,unchanged,changed,restored]},restored),[])
  }
})

test('only proposals missing an expected value can be omitted before execution',async()=>{
  const incomplete={args:[['B']],after:'B'}
  const {checks,out}=await task({results:[miss,pass],specification:{...spec,cases:[incomplete,...spec.cases]}})
  assert.equal(checks.length,2)
  for(const q of checks)assert.deepEqual(q.cases,spec.cases)
  assert.equal(out.version.report.behavior.partial,true)
  const malformed=await task({results:[],specification:{...spec,cases:[incomplete]}})
  assert.equal(malformed.checks.length,0)
  assert.equal(malformed.out.version.lesson,undefined)
})

async function revisit({policy='auto',stale=false,newExpectation=false,retry='repair',deleted=false}={}){
  const init=version('1',original)
  const initial='names.filter(Boolean).join()'
  const acquired=version('2',{...original,[path]:original[path].replace('names.join()',initial)},init.id)
  acquired.lesson={id:'earlier',project:'chat',goal,ok:true,
    files:[{path,hash:hash(acquired.files[path]),beforeHash:hash(original[path])}]}
  const suite={ok:true,kind:'tests',syntax:2,tests:1,errors:[]}
  acquired.report={...suite,behavior:{...spec,before:miss,after:pass}}
  const chat=expand(JSON.parse(JSON.stringify(compact({
    id:'chat',selected:acquired.id,model:'local',policy,versions:[init,acquired],messages:[{
      role:'user',id:'request',content:'Update the labels to trim surrounding spaces.'}]}))))
  const trim={path,exportName:'label',cases:[{args:[[' A ']],expected:'A'}]}
  const calls=[],probes=[],commits=[],issues=[]
  const trimmed='names.map(s=>s.trim()).join()'
  globalThis.dispatch=(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){commits.push(q.files);return {matches:true,path:'private'}}
    if(q.op==='check')return {...suite}
    if(q.op==='probe'){
      const old=JSON.stringify(q.cases)===JSON.stringify(spec.cases)
      probes.push({old,actual:q.files[path]})
      if(old){
        if(q.files[path]===acquired.files[path])return stale?miss:pass
        return q.files[path].includes(trimmed)?miss:pass
      }
      return q.files[path]===acquired.files[path]?miss:pass
    }
    throw Error('unexpected request')
  }
  const call=async(purpose,prompt)=>{
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Trim names',search:'label'})
    if(purpose==='project_probe')return JSON.stringify(newExpectation?
      {...spec,cases:[{args:spec.cases[0].args,expected:'A,,B'}]}:trim)
    assert.equal(purpose,'project_edit')
    calls.push(prompt.at(-1).content)
    if(calls.length===1)return JSON.stringify(deleted?
       {summary:'Removed',edits:[{op:'delete',path,content:'',find:''}]}:proposal(initial,trimmed))
    if(retry==='invalid')return 'malformed'
    return JSON.stringify(proposal(trimmed,'names.map(s=>s.trim()).filter(Boolean).join()'))
  }
  const out=await projectTurn(chat,'en',chat.messages,{call,signal:new AbortController().signal,ui:a=>a,
    phase:()=>{},diagnostic:s=>issues.push(s),counts:()=>({inputTokens:1,outputTokens:2})})
  assert.equal(commits.length,1)
  return {out,calls,probes,issues}
}

test('a follow-up catches a lost behavior that passes the current examples and suite',async()=>{
  const {out,calls,probes,issues}=await revisit()
  assert.equal(calls.length,2)
  assert.doesNotMatch(calls[0],/A,,B/)
  assert.match(calls[1],/earlier example/)
  assert.match(calls[1],/A,,B/)
  assert.match(issues[0],/previous version changed/)
  assert.equal(probes.filter(q=>q.old).length,3)
  assert.equal(out.version.report.behavior.after.status,'pass')
  const [older]=out.version.report.retained
  assert.equal(older.before.status,'pass')
  assert.equal(older.after.status,'pass')
  assert.deepEqual(older.cases,spec.cases)
  assert.equal(out.version.lesson.files[0].path,path)
  assert.match(out.version.files[path],/trim\(\).*filter/)
  const checked=await recheck(out.version,new AbortController().signal)
  assert.deepEqual(checked.retained,[older])
  assert.equal(probes.filter(q=>q.old).length,4)
})

test('failed repair is transparent, gets no credit and never destroys the previous version',async()=>{
  const {out,calls}=await revisit({retry:'invalid'})
  assert.equal(calls.length,2)
  assert.equal(out.version.report.retained[0].after.status,'fail')
  assert.equal(out.version.lesson,undefined)
  assert.match(out.content,/draft.*previous version changed/)
  assert.doesNotMatch(out.content,/Prepared a change/)
})

test('the newest explicit example wins and a stale or disabled earlier check cannot cause a retry',async()=>{
  for(const args of [{newExpectation:true},{stale:true},{policy:'off'}]){
    const {out,calls,probes}=await revisit(args)
    assert.equal(out.version.report.retained,undefined)
    assert.equal(probes.filter(q=>q.old).length,args.stale?1:0)
    assert.equal(calls.length,1)
  }
})

test('a lost export is reported as unavailable, never silently checked off',async()=>{
  const {out,probes}=await revisit({deleted:true})
  assert.equal(out.version.report.retained[0].after.status,'unavailable')
  assert.equal(out.version.report.retained[0].after.error,'missing_module')
  assert.equal(probes.filter(q=>q.old).length,1)
  assert.equal(out.version.lesson,undefined)
  assert.match(out.content,/couldn’t recheck/)
})

test('truncation preserves only closed examples, including braces inside strings, and never a partial value',()=>{
  const targets=new Map([[path,new Map([['label','label(names:string[])']])]])
  const prefix=JSON.stringify({path,exportName:'label',cases:[]}).slice(0,-2)
  const first={args:[['}],',String.raw`"\}`]],expected:{reply:'}'}}
  const row=JSON.stringify(first)
  for(const tail of [',{"args":[["x"]],"expected":"part', ', {', '', ']']){
    const raw=completeExamples(prefix+row+tail)
    const accepted=parseTarget(raw,targets)
    assert.deepEqual(accepted.cases,[first])
    assert.equal(accepted.partial,true)
  }
  for(const tail of [row.slice(0,-1),row+',oops','{"args":[[]]','null',row+', '+row+', '+row+', '+row+', {']){
    assert.equal(completeExamples(prefix+tail),undefined)
  }
})

test('conflicting duplicate examples cannot bypass validation by reordering nested keys',()=>{
  const targets=new Map([[path,new Map([['label','label(names:string[])']])]])
  const shared=[{a:true,b:[1,2]}]
  const item={args:[shared],expected:'A'}
  const other={args:[[{b:[1,2],a:true}]],expected:'B'}
  const parse=cases=>parseTarget(JSON.stringify({...spec,cases}),targets)
  assert.equal(parse([item,other]),undefined)
  other.args[0][0].b.reverse()
  assert.equal(parse([item,other]).cases.length,2)
})
