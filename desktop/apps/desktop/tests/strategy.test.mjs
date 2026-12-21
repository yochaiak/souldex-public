import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,readFileSync} from 'node:fs'
import {test} from 'node:test'
import * as strategy from '../src/chat/strategy.ts'

const digest = s => createHash('sha256').update(s).digest('hex')
const files = ['strategy.ts','ProjectContext.tsx','tools.ts'].map(name=>{
  const text=readFileSync(new URL('../src/chat/'+name,import.meta.url),'utf8')
  return {path:'src/chat/'+name,hash:digest(text),text}
})
const [primary,other] = files
const goal = 'Restore project task approval'
const pick = (history, overrides={}) => strategy.selectFiles({
  project:'desktop',goal,files,history,mode:'recent',...overrides
})
const event = (id, file=primary, ok=true, purpose=goal) =>
  ({id,project:'desktop',goal:purpose,ok,files:[{path:file.path,hash:file.hash,beforeHash:file.beforeHash}]})
const row = (result, file=primary) => result.ranked.find(item=>item.path===file.path)

test('verified semantic paths share an explicit tier across memory modes',async()=>{
  const entries={
    'src/core.ts':'export function parse(value:number){return value}',
    'src/consumer.ts':"import {parse as convert} from './core'; const result=convert(3)",
    'src/decoy.ts':'export function parse(value:string){return value.toUpperCase()} // parse approval parse'
  }
  const refs=Object.entries(entries).map(([path,text])=>({path,text,hash:digest(text)}))
  const intent='Change `parse` in `src/core.ts` and update its callers'
  const history=[{id:'earlier',project:'desktop',goal:intent,ok:true,files:[refs[2]]}]
  const semantic=new Map([['src/core.ts',16],['src/consumer.ts',55]])
  for(const mode of ['off','recent','soul','auto']){
    const result=await pick(history,{goal:intent+' src/decoy.ts parse',intent,files:refs,semantic,search:'src/decoy.ts parse',limit:2,mode})
    assert.deepEqual(result.selected,['src/core.ts','src/consumer.ts'],mode)
    assert.equal(result.ranked.find(row=>row.path==='src/consumer.ts').semanticOffset,55)
  }
})

test('scope and hash lineage stop at file creation, including same-byte recreations',async()=>{
  const earlier=event('earlier',primary,false)
  const recreated=event('recreated')
  const result=await pick([earlier,recreated])
  assert.deepEqual(row(result).evidence.ids,['recreated'])
  assert.equal((await pick([earlier,event('replacement',primary,true,'Canvas scrolling')])).observations,0)
  assert.equal((await pick([{...recreated,project:'other'}])).observations,0)
  const mismatched=event('stale',{...primary,hash:digest('different')})
  assert.equal((await pick([earlier,mismatched])).observations,0)
})

test('linked edits survive a later unrelated edit and a rejected attempt vetoes support',async()=>{
  const old=digest('prior source')
  const first=event('first',{...primary,hash:old})
  const second=event('second',{...primary,beforeHash:old})
  const failed=event('rejected',{...primary,beforeHash:primary.hash},false)
  const result=await pick([first,second,failed])
  assert.deepEqual(row(result).evidence.ids,['first','second','rejected'])
  assert.ok(row(result).boost<=0)
  assert.deepEqual(row(await pick([first,{...second,goal:'Canvas scrolling'}])).evidence.ids,['first'])
  assert.equal((await pick([first,{...second,files:[{...second.files[0],beforeHash:'invalid'}]}])).observations,0)
})

test('generic actions and a planner-only overlap cannot activate unrelated evidence',async()=>{
  for (const [previous,current] of [
    ['Fix invoice rounding','Fix attachment search'],
    ['תקן את תצוגת ההערות','תקן את משך החיבור'],
    ['Update invoice.ts','Update backup.ts'],
  ]) {
    const result=await pick([event('earlier',primary,true,previous)],{goal:current})
    assert.equal(result.observations,0)
  }
  const result=await pick([event('earlier')],{intent:'Change sidebar width',goal:'Change sidebar width project task approval'})
  assert.equal(result.observations,0)
  assert.ok(row(result,other).base>0)
})

test('explicit file scope belongs to the user, including relative paths and diagnostic locations',async()=>{
  for (const where of ['src/chat/strategy.ts:12:4','(./src/chat/strategy.ts:3)','`src/chat/strategy.ts`.']) {
    assert.ok(strategy.mentions(where,primary.path))
  }
  for (const where of ['old.strategy.ts','src/strategy.ts','../strategy.ts','/other/strategy.ts','strategy.ts.bak','strategy.tsx']) {
    assert.equal(strategy.mentions(where,'strategy.ts'),false)
  }
  assert.equal(strategy.mentions('anything',''),false)
  for (const mode of ['off','recent','soul','auto']) {
    const intent='Check ./src/chat/strategy.ts'
    const result=await pick([event('old',other)],{mode,limit:1,intent,goal:intent+' src/chat/ProjectContext.tsx'})
    assert.deepEqual(result.selected,[primary.path])
    assert.equal(row(result,other).explicit,false)
    assert.equal(result.contacts,0)
  }
})

function bridge(t,invoke){
  const previous=globalThis.window
  globalThis.window={__TAURI_INTERNALS__:{invoke}}
  t.after(()=>{if(previous===undefined)delete globalThis.window;else globalThis.window=previous})
}

const paths=files.map(({path,hash})=>({path,hash}))
const automatic={mode:'auto',goal:'Restore approval',files:paths}
const previousEdit=(file,ok=true)=>event('verified',file,ok,automatic.goal)

test('automatic mode skips irrelevant, stale, fixed, rejected and explicitly assigned positions',async t=>{
  let calls=0
  bridge(t,async()=>{calls++;throw Error('unavailable')})
  for(const [history,extra,reason] of [
    [[],{},'no_match'],
    [[{...previousEdit(primary),project:'elsewhere'}],{},'no_match'],
    [[previousEdit({...primary,hash:digest('stale')})],{},'no_match'],
    [[previousEdit(other)],{},'fixed'],
    [[previousEdit(other,false)],{},'withheld'],
    [[previousEdit(primary)],{intent:'Restore approval in '+other.path+' and '+primary.path},'withheld'],
  ]){
    const result=await pick(history,{...automatic,...extra})
    assert.equal(result.reason,reason)
    assert.deepEqual(result.selected,(await pick([],{...automatic,...extra,mode:'off'})).selected)
  }
  assert.equal(calls,0)
  const missing=await pick([previousEdit(primary)],automatic)
  assert.equal(calls,1)
  assert.equal(missing.reason,'unavailable')
  assert.equal(row(missing).boost,0)
  assert.deepEqual(missing.selected,(await pick([],{...automatic,mode:'off'})).selected)
})

const root=new URL('../../../',import.meta.url)
const nativeAvailable=process.platform==='darwin' && existsSync('/opt/homebrew/bin/python3.14') &&
  existsSync(new URL('../soul-acquired-operators/local_soul/native/_pyweak.cpython-314-darwin.so',root))

test('automatic selection requires the pinned native kernel to reproduce the full ordered prefix',
  {skip:!nativeAvailable},async t=>{
    const script=readFileSync(new URL('adapters/context_state.py',root),'utf8')
    const requests=[]
    bridge(t,async(key,body)=>{
      requests.push([key,body])
      return JSON.parse(execFileSync('/usr/bin/sandbox-exec',['-p',
        '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)',
        '/opt/homebrew/bin/python3.14','-IBS','-c',script],{cwd:root,env:{LANG:'en_US.UTF-8'},
        input:JSON.stringify(body.observation),timeout:5000,encoding:'utf8'}))
    })
    const history=[previousEdit(primary)]
    const agree=await pick(history,automatic)
    assert.equal(agree.reason,'corroborated')
    assert.deepEqual(agree.selected,(await pick(history,{...automatic,mode:'recent'})).selected)
    assert.equal(agree.selected[0],primary.path)
    assert.equal(agree.contacts,2)
    assert.equal(agree.nonlinear,1)
    assert.equal(row(agree).state.vote,3/8)
    // The present project sources give tools.ts three distinct hits, ProjectContext
    // two and strategy.ts none. The top file agrees but the second differs.
    const query='Workspace approval infer tokens messages'
    const prior=[event('earlier',primary,true,query)]
    const lexical=await pick([],{goal:query,mode:'off'})
    const ordinary=await pick(prior,{goal:query,mode:'recent'})
    assert.equal(row(lexical,other).base,2/5)
    assert.equal(row(ordinary).boost,1/2)
    assert.equal(ordinary.selected[1],primary.path)
    const veto=await pick(prior,{goal:query,mode:'auto'})
    assert.equal(veto.reason,'withheld')
    assert.deepEqual(veto.selected,lexical.selected)
    assert.ok(veto.ranked.every(r=>r.boost===0))
    assert.equal(row(veto).state.vote,3/8)
    assert.deepEqual(requests,Array(2).fill(['context_state',{observation:{channels:[[16]]}}]))
  })

test('no native calls for identical evidence or fixed priority, but a real choice still reaches the bridge',async t=>{
  let calls=0
  bridge(t,async key=>{
    assert.equal(key,'context_state')
    calls++
    throw Error('deliberately unavailable')
  })
  const all={...event('whole'),files:files.map(({path,hash})=>({path,hash}))}
  for (const scenario of [
    [[all],{}],
    [[event('single')],{files:[primary]}],
    [[event('fixed')],{goal:goal+' '+primary.path}],
    [[event('ignored',other)],{goal:goal+' '+primary.path,limit:1}],
  ]) {
    const [history,params]=scenario
    const selected=await pick(history,{...params,mode:'soul'})
    assert.deepEqual(selected.selected,(await pick([],{...params,mode:'off'})).selected)
    assert.equal(selected.observations,0)
    assert.equal(selected.contacts,0)
  }
  assert.equal(calls,0)
  const ordinary=await pick([event('eligible')])
  assert.ok(row(ordinary).boost>0)
  const fallback=await pick([event('eligible')],{mode:'soul'})
  assert.equal(calls,1)
  assert.equal(fallback.reason,'unavailable')
  assert.deepEqual(fallback.selected,(await pick([],{mode:'off'})).selected)
})

test('identical pulse sequences execute once per request, preserving order and separating different histories',async t=>{
  const observed=[]
  bridge(t,async(_,q)=>{
    observed.push(q.observation.channels)
    return {ok:true,version:strategy.layer,contacts:12,nonlinear:2,
      states:[{vote:.25},{vote:-.5},{vote:0}]}
  })
  const input=[[1,12],[1,12],[12,1],[-1,12],[1,12]]
  for(let i=0;i<2;i++){
    const result=await strategy.replayChannels(input)
    assert.equal(result.contacts,12)
    assert.equal(result.representedContacts,20)
    assert.deepEqual(result.states.map(s=>s.vote),[.25,.25,-.5,0,.25])
  }
  assert.deepEqual(observed,[[[1,12],[12,1],[-1,12]],[[1,12],[12,1],[-1,12]]])
  for(const invalid of [[],[[]],[[0]],[[1.5]],Array(129).fill([1]),[Array(17).fill(1)]])
    await assert.rejects(strategy.replayChannels(invalid))
  assert.equal(observed.length,2)
})

test('a planner path needs a declaration in that module and stays below explicit user paths',async()=>{
  const sources=[
    {path:'src/view.ts',text:'export const view = () => invoiceTotal(items) // invoice lines display'},
    {path:'lib/ledger.ts',text:'export function invoiceTotal(rows){return rows.length}'},
    {path:'src/old.ts',text:'// export function invoiceTotal()'}
  ]
  const paths=sources.map(f=>({...f,hash:digest(f.text)}))
  const input={files:paths,goal:'invoice lines display',intent:'invoice lines display',limit:1}
  for(const mode of ['off','recent','soul','auto']){
    const result=await pick([],{...input,mode,search:'lib/ledger.ts invoiceTotal'})
    assert.deepEqual(result.selected,['lib/ledger.ts'])
    assert.equal(result.ranked[0].explicit,false)
    assert.equal(result.ranked[0].declaration,true)
    for(const search of ['lib/ledger.ts','lib/ledger.ts missing','src/old.ts invoiceTotal','a/lib/ledger.ts invoiceTotal']){
      const actual=await pick([],{...input,mode,search})
      assert.deepEqual(actual.selected,['src/view.ts'])
    }
    const explicit=await pick([],{...input,mode,intent:'Check src/old.ts',search:'lib/ledger.ts invoiceTotal'})
    assert.deepEqual(explicit.selected,['src/old.ts'])
  }
})

test('a named caller reaches a previously repaired dependency across languages',async t=>{
  const refs=[
    {path:'src/invoice.ts',text:"import {format} from '../shared/round.ts'\nexport const invoice=x=>format(x)"},
    {path:'docs/notes.md',text:'הסבר חישוב בחשבונית invoice'},
    {path:'shared/round.ts',text:'export const format=x=>x.toFixed(2)'}
  ].map(f=>({...f,hash:digest(f.text)}))
  const goal='הסבר חישוב בחשבונית invoice.ts'
  const request={mode:'auto',files:refs,goal,limit:3}
  const previous=event('prior',refs[2],true,'Currency precision')
  const history=[previous]
  const calls=[]
  bridge(t,async(key,body)=>{
    calls.push([key,body.observation.channels])
    return {ok:true,version:strategy.layer,contacts:2,nonlinear:0,states:[{vote:3/32}]}
  })
  const ordinary=await pick([],{...request,mode:'off'})
  assert.deepEqual(ordinary.selected,refs.map(f=>f.path))
  assert.deepEqual((await pick(history,{...request,limit:2})).selected,ordinary.selected.slice(0,2))
  const result=await pick(history,request)
  assert.equal(result.reason,'corroborated')
  assert.deepEqual(result.selected,[refs[0].path,refs[2].path,refs[1].path])
  assert.equal(result.ranked[1].explicit,false)
  assert.equal(result.ranked[1].evidence.importedBy,refs[0].path)
  assert.equal(result.observations,1)
  for(const [events,extra] of [
    [history,{mode:'off'}],[history,{intent:'הסבר חישוב בחשבונית',search:'invoice.ts'}],
    [[event('other',{...refs[2],hash:digest('old')})],{}],
    [[{...previous,project:'other'}],{}],
    [[{...previous,ok:false}],{}],
    [history,{files:[{...refs[0],text:'// import {format} from "../shared/round.ts"'},...refs.slice(1)]}],
  ])assert.ok(!(await pick(events,{...request,...extra})).contacts)
  assert.deepEqual(calls,[['context_state',[[8]]]])
})
