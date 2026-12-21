import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'

// Use the production parser, selection and result validation. Only the native
// transport is replaced. history is the already verified input to retainedCheck.
const {output}=await build({configFile:false,logLevel:'error',plugins:[{
  name:'retained-transport',enforce:'pre',
  resolveId(id){if(id==='@tauri-apps/api/core')return '\0studio'},
  load(id){if(id==='\0studio')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.retainedProbe(op,message)'}
}],build:{write:false,minify:false,rollupOptions:{
  input:fileURLToPath(new URL('../src/chat/retained.ts',import.meta.url)),
  preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {retainedCheck,restoresMore}=await import('data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const path='src/order.ts', other='src/copy.ts'
const source='export function order(x){return x}\nexport function count(x){return x.length}\n'
const parent={[path]:source,[other]:source}
const candidate={...parent,[path]:source+'// edited',[other]:source+'// edited'}
const retry={...candidate,[path]:source+'// repaired'}
const item=(x,expected=String(x).toUpperCase())=>({args:[x],expected})
const target=(cases,module=path,exportName='order')=>({path:module,exportName,cases})
const result=results=>({status:results.every(r=>r.ok)?'pass':'fail',results})
const pass=cases=>result(cases.map(({expected})=>({ok:true,actual:expected})))
const miss={ok:false,actual:'old'}
function version(id,cases,module=path,name='order'){
  const lesson={id,ok:true,project:'chat',files:[{path:module}]}
  const behavior={...target(cases,module,name),before:result(cases.map(()=>miss)),after:pass(cases)}
  return {id,owner:'chat',model:'local',lesson,report:{ok:true,behavior}}
}
function prepare(versions,{current,policy='auto',history=versions.map(v=>v.lesson),signal=new AbortController().signal}={}){
  return retainedCheck({id:'chat',model:'local',policy,versions},history,parent,current,signal)
}
function intercept(t,reply=({cases})=>pass(cases)){
  const calls=[]
  globalThis.retainedProbe=(op,q)=>{
    calls.push({...q,action:op})
    return reply(q)
  }
  t.after(()=>{
    delete globalThis.retainedProbe
    for(const c of calls)assert.deepEqual([c.action,c.op],['studio','probe'])
  })
  return calls
}

test('one target collects the four newest improvements in demonstration order across lessons',async t=>{
  const calls=intercept(t)
  const [a,b,c,d,e]=['a','b','c','d','e'].map(x=>item(x))
  const newest=version('latest',[d,e])
  newest.report.behavior.partial=true // recovered complete examples only
  const check=prepare([
    version('first',[a,b,c]),version('other',[item('copy')],other),
    version('different',[item('count')],path,'count'),newest
  ])
  const out=await check(candidate,[other,path])
  const expected=target([d,e,a,b])
  assert.deepEqual(out,{...expected,before:pass(expected.cases),after:pass(expected.cases)})
  assert.deepEqual(calls.map(({files,path,exportName,cases})=>({files,path,exportName,cases})),
    [parent,candidate].map(files=>({files,...expected})))
})

test('new and current expectations retire older inputs by JSON value, preserving array order',async t=>{
  const calls=intercept(t)
  const prior=item({meta:{a:1,b:2}},'previous')
  const revised=item({meta:{b:2,a:1}},'revised')
  const obsolete=item([{a:1,b:2}],'obsolete')
  const current=target([item([{b:2,a:1}],'explicit')])
  const forward=item([1,2]),reverse=item([2,1])
  const check=prepare([version('first',[prior,forward,obsolete]),version('last',[revised,reverse])],{current})
  assert.deepEqual((await check(candidate,[path])).cases,[revised,reverse,forward])
  assert.deepEqual(calls.map(c=>c.cases),[[revised,reverse,forward],[revised,reverse,forward]])
})

test('identical inputs in different modules do not collide or redirect a retry',async t=>{
  const calls=intercept(t)
  const a=item('a')
  const check=prepare([version('first',[a]),version('copy',[item('b')],other)],{
    current:target([item('a','other result')],other)
  })
  const first={...parent,[path]:candidate[path]}
  assert.deepEqual((await check(first,[path])).cases,[a])
  assert.deepEqual((await check(retry,[other,path])).cases,[a])
  assert.deepEqual(calls.map(q=>[q.files,q.path]),[[parent,path],[first,path],[retry,path]])
})

test('only the parent’s passing prefix has the same earlier calls on a failed edit and retry',async t=>{
  const [a,b,c,d]=['a','b','c','d'].map(x=>item(x))
  const calls=intercept(t,({files,cases})=>{
    if(files===parent)return result([...pass([a,b]).results,miss,{ok:true,actual:d.expected}])
    if(files===candidate)return result([{ok:true,actual:a.expected},miss])
    return pass(cases)
  })
  const check=prepare([version('old',[c,d]),version('recent',[a,b])])
  const broken=await check(candidate,[path])
  assert.deepEqual(broken,{...target([a,b]),before:pass([a,b]),after:result([{ok:true,actual:a.expected},miss])})
  const fixed=await check(retry,[other,path])
  assert.deepEqual(fixed,{...target([a,b]),before:pass([a,b]),after:pass([a,b])})
  assert.deepEqual(calls.map(c=>[c.files,c.cases]),[[parent,[a,b,c,d]],[candidate,[a,b]],[retry,[a,b]]])
})

test('an already passing newer expectation retires the old one without becoming a repair itself',async t=>{
  const calls=intercept(t)
  const [a,b,c]=['a','b','c'].map(x=>item(x))
  const v=version('prior',[a,b,c])
  v.report.behavior.before=result([{ok:true,actual:a.expected},{ok:false,error:'probe_call'},miss])
  const check=prepare([version('older',[item('a','superseded')]),v])
  assert.deepEqual((await check(candidate,[path])).cases,[c])
  assert.deepEqual(calls.map(q=>q.cases),[[c],[c]])
})

test('off, disregarded, unverified and unsupported evidence never reaches the native probe',async t=>{
  const calls=intercept(t)
  const a=item('a'), v=version('edit',[a])
  for(const [versions,options,changed] of [
    [[v],{policy:'off'}],[[v],{history:[]}],[[v],{history:[{...v.lesson,ok:false}]}],
    [[v],{history:[{...v.lesson,files:[{path:other}]}]}],[[v,{...v,id:'duplicate'}]],
    [[{...v,ignored:true}]],[[{...v,owner:'foreign'}]],[[{...v,model:'other'}]],
    [[v],{},[other]],[[v],{current:target([item('a','override')])}],
    [[version('renamed',[a],path,'noSuchExport')]],[[version('missing',[a],'gone.ts')],{},['gone.ts']],
    [[version('oversize',[item('a','z'.repeat(1025))])]]
  ])assert.equal(await prepare(versions,options)(candidate,changed??[path]),undefined)
  assert.equal(calls.length,0)
})

test('a stale first parent row prevents use of a later pass, without reprobe on retry',async t=>{
  const a=item('a'), b=item('b')
  const calls=intercept(t,()=>result([miss,{ok:true,actual:b.expected}]))
  const check=prepare([version('old',[b]),version('new',[a])])
  assert.equal(await check(candidate,[path]),undefined)
  assert.equal(await check(retry,[path]),undefined)
  assert.deepEqual(calls.map(c=>[c.files,c.cases]),[[parent,[a,b]]])
})

test('a parent timeout remains visible without probing either candidate',async t=>{
  const timeout={status:'unavailable',results:[],error:'probe_timeout'}
  const calls=intercept(t,()=>timeout)
  const check=prepare([version('earlier',[item('a')])])
  for(const files of [candidate,retry]){
    const report=await check(files,[path])
    assert.deepEqual(report.before,timeout)
    assert.equal(report.after.status,'unavailable')
    assert.deepEqual(report.after.results,[])
  }
  assert.deepEqual(calls.map(c=>c.files),[parent])
})

test('a partial repair can gain a match but cannot trade one away or hide a missing observation',()=>{
  const cases=[item('a'),item('b'),item('c')]
  const hit=i=>({ok:true,actual:cases[i].expected})
  const draft=rows=>({cases,after:result(rows)})
  const old=draft([hit(0),miss,miss])
  assert.equal(restoresMore(old,draft([hit(0),hit(1),miss])),true)
  assert.equal(restoresMore(old,draft([miss,hit(1),hit(2)])),false)
  assert.equal(restoresMore(old,draft([hit(0),hit(1),{ok:false,error:'probe_call'}])),false)
  assert.equal(restoresMore(old,old),false)
  assert.equal(restoresMore(old,{...draft([hit(0),hit(1),miss]),cases:[...cases]}),false)
})

test('cancelling during parent validation prevents the candidate probe',async t=>{
  const controller=new AbortController()
  const calls=intercept(t,({cases})=>{controller.abort();return pass(cases)})
  const check=prepare([version('old',[item('a')])],{signal:controller.signal})
  await assert.rejects(check(candidate,[path]),{name:'AbortError'})
  assert.deepEqual(calls.map(c=>c.files),[parent])
})

test('a provider edit rechecks the nearest repaired caller and freezes it through retries',async t=>{
  const original={
    ...parent,
    [path]:"import {format} from './index.ts'\n"+source,
    [other]:"import {order} from './order.ts'\n"+source,
    'src/index.ts':"export {format} from '../format.ts'",
    'format.ts':'export const format=x=>x.toUpperCase()'
  }
  const versions=[version('older',[item('a')]),version('newer',[item('b')],other)]
  const edited={...original,'format.ts':'export const format=x=>x'}
  const calls=intercept(t,({files,cases})=>files===edited?result([miss]):pass(cases))
  const check=retainedCheck({id:'chat',model:'local',policy:'auto',versions},
    versions.map(v=>v.lesson),original,undefined,new AbortController().signal)
  const failed=await check(edited,['format.ts'])
  assert.equal(failed.path,path)
  assert.equal(failed.before.status,'pass')
  assert.equal(failed.after.status,'fail')
  assert.equal((await check(original,[other])).after.status,'pass')
  assert.deepEqual(calls.map(c=>[c.path,c.cases]),Array(3).fill([path,[item('a')]]))
})

test('direct evidence wins over a newer dependent and current inputs retire indirect checks',async t=>{
  const original={...parent,[other]:"import {order} from './order.ts'\n"+source}
  const versions=[version('direct',[item('a')]),version('dependent',[item('b')],other)]
  const calls=intercept(t)
  const run=(versions,current)=>retainedCheck({id:'chat',model:'local',policy:'auto',versions},
    versions.map(v=>v.lesson),original,current,new AbortController().signal)(candidate,[path])
  assert.equal((await run(versions)).path,path)
  assert.equal(await run(versions.slice(1),target([item('b','override')],other)),undefined)
  assert.equal(calls.length,2)
})
