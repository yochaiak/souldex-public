import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'
import {compact,expand} from '../src/chat/journal.ts'

// Exercise the production turn, evidence and journal with disposable
// in-memory responses in place of the native transport and model.
const entry=name=>JSON.stringify(fileURLToPath(new URL('../src/chat/'+name+'.ts',import.meta.url)))
const {output}=await build({configFile:false,logLevel:'error',plugins:[{
  name:'test-transport',enforce:'pre',
  resolveId(id){
    if(id==='@tauri-apps/api/core')return '\0native'
    if(id==='evidence-test')return '\0entry'
  },
  load(id){
    if(id==='\0native')return 'export class Channel{}; export const invoke=(op,{message})=>globalThis.checkTree(op,message)'
    if(id==='\0entry')return 'export * from '+entry('projectEvidence')+'; export {projectTurn} from '+entry('projectRun')
  }
}],build:{write:false,minify:false,rollupOptions:{
  input:'evidence-test',
  preserveEntrySignatures:'strict',output:{format:'es'}
}}})
const {historyFor,outcome,fileHash,verifiedCredit,fixedSuite,projectTurn}=await import(
  'data:text/javascript;base64,'+Buffer.from(output[0].code).toString('base64'))
const hash=text=>createHash('sha256').update(text).digest('hex')
const path='src/order.ts',helper='src/discount.mjs',spec='tests/order.test.ts'
const initial={[path]:'export const price = 1',[spec]:'existing tests'}
const fixed={...initial,[path]:'export const price = 2'}
const version=(id,files,parent)=>({id,files,parent,layer:'repository/1',project:true,model:'local',owner:'chat',
  created:Number(id),hash:hash(JSON.stringify(Object.keys(files).sort().map(p=>[p,files[p]])))})
const chat=(...versions)=>({id:'chat',model:'local',messages:[],versions,selected:versions.at(-1).id})
const report={ok:true,kind:'tests',tests:1,syntax:2,errors:[],
  baseline:{ok:false,kind:'tests',tests:1,syntax:2,errors:['not ok 1 - wrong price']}}
const goal='Fix order pricing'
const lesson={id:'correct',ok:true,project:'chat',goal,files:[{path,hash:hash(fixed[path]),beforeHash:hash(initial[path])}]}
const rejected=(id,rejectedAt)=>({id,project:'chat',goal,ok:false,baseId:'20',model:'local',rejectedAt,
  files:[{path,hash:hash(fixed[path]),beforeHash:hash(fixed[path])}]})
const saved=(...versions)=>expand(JSON.parse(JSON.stringify(compact(chat(...versions)))))
const history=c=>historyFor(c,c.versions.find(v=>v.id===c.selected))
const ids=async c=>(await history(c)).map(e=>e.id)
const base=()=>version('10',initial)
const repair=()=>({...version('20',fixed,'10'),lesson,report})
const verify=(t,missing=[])=>{
  const calls=[]
  globalThis.checkTree=(op,q)=>{
    assert.equal(op,'studio')
    assert.equal(q.op,'verify')
    calls.push(q.version)
    return {matches:!missing.includes(q.version)}
  }
  t.after(()=>delete globalThis.checkTree)
  return calls
}

test('only a red incumbent test becoming green counts as a suite repair',()=>{
  assert.equal(fixedSuite(report),true)
  assert.equal(fixedSuite({...report,tests:2}),true)
  for(const change of [{ok:false},{kind:'syntax'},{errors:['check_timeout']},{baseline:undefined},{tests:0}]){
    assert.equal(fixedSuite({...report,...change}),false)
  }
  for(const change of [{ok:true},{tests:0},{tests:2},{kind:'none'},{errors:[]},
    ...['check_timeout','check_memory','unverified_file_only','no_passing_tests','tests_failed'].map(e=>({errors:[e]}))]){
    assert.equal(fixedSuite({...report,baseline:{...report.baseline,...change}}),false)
  }
})

test('a passing suite alone can credit only one changed implementation, including after a restart',async t=>{
  verify(t)
  const docs={...fixed,'docs/notes.md':'documentation','extra.test.mjs':'test'}
  assert.deepEqual(await verifiedCredit(initial,docs,Object.keys(docs),true),[path])
  assert.deepEqual(await verifiedCredit(initial,docs,[path],false),[])
  assert.deepEqual(await verifiedCredit(initial,{...docs,[helper]:'export const fee = 1'},[path],true),[])
  assert.deepEqual(await verifiedCredit({...initial,[helper]:'fee'},fixed,[path,helper],true),[])
  assert.deepEqual(await verifiedCredit(initial,{...initial,'docs/notes.md':'x'},['docs/notes.md'],true),[])
  const legacy={...version('20',docs,'10'),report,lesson:{...lesson,files:[
    ...lesson.files,{path:'docs/notes.md',hash:hash(docs['docs/notes.md'])}]}}
  assert.deepEqual((await history(saved(base(),legacy)))[0].files,lesson.files)
  const ambiguous={...legacy,...version('20',{...docs,[helper]:'fee'},'10')}
  assert.deepEqual(await history(saved(base(),ambiguous)),[])
})

test('improved behavior is specific to the changed export and requires both observations',async t=>{
  verify(t)
  const behavior={path,exportName:'price',cases:[{args:[],expected:2}],
    before:{status:'fail',results:[{actual:1,ok:false}]},after:{status:'pass',results:[{actual:2,ok:true}]}}
  const files={...fixed,[helper]:'extra'}
  assert.deepEqual(await verifiedCredit(initial,files,[helper,path],false,behavior),[path])
  assert.deepEqual(await verifiedCredit(initial,{...initial,[helper]:'extra'},[helper,path],true,behavior),[])
  assert.deepEqual(await verifiedCredit(initial,files,[helper],true,behavior),[])
  for(const side of ['before','after']){
    const b={...behavior,[side]:{status:'unavailable',results:[]}}
    assert.deepEqual(await verifiedCredit(initial,files,[path],true,b),[])
    const partial={...behavior,[side]:{...behavior[side],results:[]}}
    assert.deepEqual(await verifiedCredit(initial,files,[path],true,partial),[])
  }
  const v={...version('20',files,'10'),lesson,report:{...report,baseline:undefined,behavior}}
  assert.deepEqual(await ids(saved(base(),v)),['correct'])
  const before={status:'fail',results:[{ok:false,error:'probe_import'}]}
  assert.deepEqual(await ids(saved(base(),{...v,report:{...v.report,behavior:{...behavior,before}}})),[])
})

test('rollback failures do not enter an existing child or its descendants',async t=>{
  const calls=verify(t)
  const v={...repair(),rejected:[rejected('earlier',21),rejected('simultaneous',30),rejected('later',45)]}
  const child=version('30',{...fixed,'readme.md':'new'},'20')
  const c=saved(base(),v,child,version('40',child.files,'30'))
  assert.deepEqual(await ids(c),['correct','earlier'])
  assert.equal(new Set(calls).size,calls.length)
  assert.deepEqual(await ids({...c,selected:'20'}),['correct','earlier','simultaneous','later'])
  assert.deepEqual(await ids(saved(base(),v,version('50',child.files,'20'))),
    ['correct','earlier','simultaneous','later'])
})

test('empty, ineligible and retired history performs no speculative native reads',async t=>{
  const calls=verify(t)
  const chain=Array.from({length:20},(_,i)=>version(String(i+1),initial,i?String(i):undefined))
  assert.deepEqual(await ids(saved(...chain)),[])
  const v=repair()
  const child=version('30',fixed,'20')
  const unproven={...v,lesson:undefined,rejected:[rejected('later',31),rejected('same instant',30)]}
  for(const ignored of [
    {ignored:true},{report:{...report,ok:false}},{lesson:{...lesson,project:'elsewhere'}},
    {lesson:{...lesson,files:[{...lesson.files[0],hash:hash('incorrect')}]}}
  ])assert.deepEqual(await ids(saved(base(),{...v,...ignored},child)),[])
  assert.deepEqual(await ids(saved(base(),unproven,child)),[])
  assert.deepEqual(await ids({...saved(base(),v,child),cutoff:25}),[])
  assert.deepEqual(await ids(saved(base(),v,version('30',initial,'20'),version('40',fixed,'30'))),[])
  assert.deepEqual(calls,[])
})

test('restoring an eligible branch verifies each required snapshot through its oldest justified input',async t=>{
  const calls=verify(t)
  const earlier=version('5',initial)
  const v={...base(),parent:earlier.id}
  const branch=version('30',{...fixed,'notes.md':'observed'},'20')
  const child=version('40',branch.files,'30')
  const otherBranch=version('50',initial,'10')
  const c=saved(earlier,v,repair(),branch,child,otherBranch)
  assert.deepEqual(await ids(c),[])
  assert.deepEqual(calls,[])
  assert.deepEqual(await ids({...c,selected:child.id}),['correct'])
  assert.deepEqual(calls,['30','20','10'])
  c.versions.find(item=>item.id==='30').hash=hash('broken intermediate version')
  calls.length=0
  assert.deepEqual(await ids({...c,selected:child.id}),[])
  assert.deepEqual(calls,[])
})

test('a fresh failure on an inherited input verifies the newer chain but no earlier unrelated tree',async t=>{
  const calls=verify(t)
  const v={...repair(),rejected:[{...rejected('fresh',25),project:'fork'}]}
  const next={...version('30',fixed,'20'),owner:'fork'}
  const c={...saved(base(),v,next),id:'fork',cutoff:24}
  assert.deepEqual(await ids(c),['fresh'])
  assert.deepEqual(calls,['20'])
})

test('after forget, a new failed edit can be remembered on an old base and under a new model or branch',async t=>{
  verify(t)
  const v={...repair(),rejected:[rejected('past',21),rejected('fresh',31)]}
  const c={...saved(base(),v),cutoff:30}
  assert.deepEqual(await ids(c),['fresh'])
  assert.deepEqual(await ids({...c,id:'fork'}),[])
  assert.deepEqual(await ids({...c,model:'other'}),[])
  const fork={...c,id:'fork',model:'other'}
  const event=await outcome(fork,goal,[path,spec],initial,fixed,false)
  assert.equal(event.baseId,v.id)
  assert.equal(event.project,fork.id)
  assert.equal(event.model,fork.model)
  assert.ok(Number.isSafeInteger(event.rejectedAt))
  assert.deepEqual(event.files,rejected('fresh',31).files)
  fork.versions.at(-1).rejected.push(event)
  assert.deepEqual(await ids(fork),[event.id])
  assert.deepEqual(await ids(c),['fresh'])
})

test('reject incomplete, misbound, inherited and stale failures before retrieval',async t=>{
  verify(t)
  const good=rejected('valid',31)
  for(const change of [{model:undefined},{model:'other'},{baseId:'other'},{project:'other'},{ok:true},
    {rejectedAt:undefined},{rejectedAt:19},{rejectedAt:Infinity},{files:[]},
    {files:[{path,hash:hash(fixed[path])}]},{files:[{...good.files[0],beforeHash:hash('stale')}]},
    {files:[{path,hash:hash('stale'),beforeHash:hash('stale')}]}]){
    const v={...repair(),rejected:[{...good,...change}]}
    assert.deepEqual(await ids(chat(base(),v)),['correct'])
  }
})

test('fresh failure on a previously repaired file is not a source transition',async t=>{
  verify(t)
  const c=chat(base(),repair())
  const event=await outcome(c,goal,[path],{[path]:'broken'},fixed,false)
  assert.deepEqual(event.files,rejected('new',23).files)
  c.versions.at(-1).rejected=[event]
  const restored=saved(...c.versions)
  assert.deepEqual(await ids(restored),['correct',event.id])
  const prior=restored.versions.at(-1)
  assert.equal(await outcome(c,goal,[spec,'docs/readme.md'],fixed,initial,true),undefined)
  assert.deepEqual(await ids({...restored,selected:'10'}),[])
  const conflicting={...prior,hash:hash('not these bytes')}
  assert.deepEqual(await ids(chat(base(),conflicting)),[])
})

test('a changed parent, byte mismatch, missing parent, or failed recheck retires the previously linked lesson',async t=>{
  verify(t,['11'])
  const v=repair()
  assert.equal(await fileHash('שלום'),hash('שלום'))
  assert.deepEqual(await ids(saved(base(),v)),['correct'])
  assert.deepEqual(await ids(saved(version('11',initial),{...v,parent:'11'})),[])
  assert.deepEqual(await ids(saved(v)),[])
  assert.deepEqual(await ids(saved({...base(),files:fixed},v)),[])
  assert.deepEqual(await ids(saved(base(),{...v,files:initial})),[])
  const again={...version('30',initial,'20'),ignored:true,report,
    lesson:{...lesson,id:'later',files:[{path,hash:hash(initial[path]),beforeHash:hash(fixed[path])}]}}
  assert.deepEqual(await ids(saved(base(),v,again)),[])
  assert.deepEqual(await ids(saved(base(),{...v,report:{...report,ok:false}})),[])
  for(const status of ['fail','unavailable']){
    const retained=[{after:{status}}]
    assert.deepEqual(await ids(saved(base(),{...v,report:{...report,retained}})),[])
  }
})

test('a failed then corrected edit publishes one attributable repair and no speculative rejection',async t=>{
  const c=chat(base())
  c.policy='auto'
  c.messages=[{role:'user',content:goal}]
  const checked=[],rejected=[],commits=[]
  globalThis.checkTree=(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){commits.push(q.files);return {matches:true,path:'disposable'}}
    assert.equal(q.op,'check')
    checked.push(q.files[path])
    return q.files[path]===fixed[path]?{...report,baseline:undefined}:{...report.baseline}
  }
  t.after(()=>delete globalThis.checkTree)
  let attempts=0
  const call=async purpose=>{
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Correct the price',search:'price'})
    assert.equal(purpose,'project_edit')
    const edits=[{path,op:'replace',find:attempts?'3':'1',content:attempts?'2':'3'}]
    if(!attempts++)edits.push({path:'README.md',op:'create',find:'',content:'Release notes'})
    return JSON.stringify({summary:'Updated pricing',edits})
  }
  const result=await projectTurn(c,'en',c.messages,{call,phase:()=>{},ui:s=>s,
    signal:new AbortController().signal,rejected:x=>rejected.push(x),counts:()=>({inputTokens:0,outputTokens:0})})
  assert.deepEqual(checked,[initial[path],'export const price = 3',fixed[path]])
  assert.equal(commits.length,1)
  assert.deepEqual(rejected,[])
  const events=await history(saved(base(),result.version))
  assert.equal(events.length,1)
  assert.equal(events[0].ok,true)
  assert.deepEqual(events[0].files,lesson.files)
})

const nativeProjectCheck=process.env.SOULDEX_PROJECT_CHECK_BINARY
test('an imported Python edit must retain previously passing unittest cases through the real native check',{
  skip:!nativeProjectCheck&&'requires the native project check test bridge',timeout:60000},async t=>{
  const original={'inventory.py':'enabled = True\nlabel = "old"',
    'tests/test_inventory.py':`import unittest
from inventory import enabled, label
class Inventory(unittest.TestCase):
    def test_label(self): self.assertIn(label, ('old', 'new'))
    @unittest.skipUnless(enabled, 'disabled')
    def test_retained(self): self.assertTrue(enabled)
`}
  const c=chat(version('30',original))
  c.policy='off'
  c.messages=[{role:'user',content:'Change the inventory display label from old to new.'}]
  const checked=[],commits=[]
  globalThis.checkTree=(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){commits.push(q.files);return {matches:true,path:'disposable'}}
    assert.equal(q.op,'check')
    const output=execFileSync(nativeProjectCheck,['--ignored','--exact','studio::tests::offline_project_check_from_stdin','--nocapture'],
      {input:JSON.stringify(q),encoding:'utf8',timeout:20000,maxBuffer:1024*1024})
    const line=output.split('\n').find(s=>s.startsWith('PROJECT_CHECK_RESULT='))
    assert.ok(line,output)
    const report=JSON.parse(line.slice('PROJECT_CHECK_RESULT='.length))
    checked.push(report)
    return report
  }
  t.after(()=>delete globalThis.checkTree)
  let attempts=0
  const call=async(purpose,turns)=>{
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Update the display label.',search:'inventory label'})
    assert.equal(purpose,'project_edit')
    if(attempts++)assert.match(JSON.stringify(turns),/Fewer Python unittest cases/)
    const edits=attempts===1?[{path:'inventory.py',op:'replace',find:'enabled = True',content:'enabled = False'}]:[
      {path:'inventory.py',op:'replace',find:'enabled = False',content:'enabled = True'},
      {path:'inventory.py',op:'replace',find:'label = "old"',content:'label = "new"'}]
    return JSON.stringify({summary:'Updated inventory label.',edits})
  }
  const result=await projectTurn(c,'en',c.messages,{call,phase:()=>{},ui:s=>s,
    signal:new AbortController().signal,counts:()=>({inputTokens:0,outputTokens:0})})
  assert.equal(result.version?.report?.pythonTests?.passed,2)
  assert.equal(result.version?.report?.ok,true)
  assert.deepEqual(checked.map(report=>report.pythonTests.passed),[2,1,2])
  assert.deepEqual(checked.map(report=>report.pythonTests.skipped),[0,1,0])
  assert.equal(commits.length,1)
  assert.equal(commits[0]['inventory.py'],'enabled = True\nlabel = "new"')
  assert.equal(commits[0]['tests/test_inventory.py'],original['tests/test_inventory.py'])
  assert.equal(c.versions[0].files['inventory.py'],original['inventory.py'])
})

// A valid source file can still fail at runtime. Keep the editable copy
// available on retry, without committing it or modifying the user's base.
for(const brokenSyntax of [false,true])test('a follow-up edits the last parseable tree · '+(brokenSyntax?'syntax failure':'runtime failure'),async t=>{
  const original={'stock.py':'quantity = 2\nprint(quantity)'}
  const planned={kind:'command',command:['python','stock.py'],usesModel:false,steps:[]}
  const v={...version('30',original),executionPlan:planned},c=chat(v)
  c.messages=[{role:'user',content:'Show three items in the weekly inventory.'}]
  const commits=[],checked=[],ran=[],prompts=[]
  const title='title = "Weekly inventory"\n'
  const bad=title+'quantity = '+(brokenSyntax?'(':'missing')
  const fixed=title+'quantity = 3'
  globalThis.checkTree=async(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='commit'){commits.push(q.files);return {matches:true,path:'disposable'}}
    if(q.op==='runtime_end')return {}
    const text=q.files['stock.py']
    if(q.op==='check'){
      checked.push(text)
      const ok=!text.includes('quantity = (')
      return {ok,kind:'syntax',tests:0,syntax:1,errors:ok?[]:['stock.py: unclosed parenthesis']}
    }
    assert.equal(q.op,'execute')
    assert.equal(q.action,'run')
    ran.push(text)
    const ok=!text.includes('missing')
    return {ok,exitCode:ok?0:1,elapsedMs:2,output:ok?'3':"NameError: name 'missing' is not defined"}
  }
  t.after(()=>delete globalThis.checkTree)
  const call=async(purpose,turns)=>{
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Update the count and title',search:'stock.py'})
    assert.equal(purpose,'project_edit')
    prompts.push(turns.at(-1).content)
    const first=prompts.length===1
    return JSON.stringify({summary:'Weekly count',edits:[{path:'stock.py',op:'replace',
      find:first||brokenSyntax?'quantity = 2':bad,content:first?bad:fixed}]})
  }
  const result=await projectTurn(c,'en',c.messages,{call,phase(){},ui:x=>x,signal:new AbortController().signal,
    counts:()=>({inputTokens:0,outputTokens:0})})
  assert.equal(prompts.length,2)
  assert.equal(prompts[1].includes('invalid edit was rolled back'),brokenSyntax)
  assert.equal(prompts[1].includes(bad),!brokenSyntax)
  assert.equal(checked.length,3)
  assert.equal(ran.length,brokenSyntax?1:2)
  assert.deepEqual(commits.map(files=>files['stock.py']),[fixed+'\nprint(quantity)'])
  assert.equal(result.version.report.workflow.ok,true)
  assert.equal(original['stock.py'],'quantity = 2\nprint(quantity)')
})

test('an existing project receives its actual fault line on retry even after a long driver trace',async t=>{
  const source='rate = 5\n'+'# rate case price quote driver traceback test issue\n'.repeat(212)+'print(assemble(rate))\n'
  const original={'app.py':source}
  const c=chat({...version('40',original),executionPlan:{kind:'command',command:['python','app.py'],steps:[],usesModel:false}})
  c.messages=[{role:'user',content:'Update the rate and make the printed quote work.'}]
  const trace='Traceback (most recent call last):\n'+
    '  File "driver.py", line 9, in wrapper\n    return launch()\n'.repeat(19)+
    '  File "./app.py", line 214, in <module>\n    print(assemble(rate))\nNameError: name \'assemble\' is not defined'
  let commands=0
  const edits=[],saved=[]
  globalThis.checkTree=async(op,q)=>{
    assert.equal(op,'studio')
    if(q.op==='verify')return {matches:true}
    if(q.op==='check')return {ok:true,kind:'syntax',syntax:1,tests:0,errors:[]}
    if(q.op==='commit'){saved.push(q.files);return {matches:true,path:'disposable'}}
    if(q.op==='runtime_end')return {}
    assert.equal(q.op,'execute')
    commands++
    const ok=q.files['app.py'].includes('print(rate)')
    return {ok,output:ok?'8':trace,exitCode:ok?0:1,elapsedMs:1}
  }
  t.after(()=>delete globalThis.checkTree)
  const call=async(purpose,turns)=>{
    if(purpose==='project_plan')return JSON.stringify({action:'edit',plan:'Set the rate',search:'rate'})
    assert.equal(purpose,'project_edit')
    edits.push(turns.at(-1).content)
    const [find,content]=edits.length===1?['rate = 5','rate = 8']:['print(assemble(rate))','print(rate)']
    return JSON.stringify({summary:'Updated quote',edits:[{path:'app.py',op:'replace',find,content}]})
  }
  const result=await projectTurn(c,'en',c.messages,{call,phase(){},ui:x=>x,signal:new AbortController().signal,
    counts:()=>({inputTokens:0,outputTokens:0})})
  assert.equal(edits.length,2)
  assert.doesNotMatch(edits[0],/print\(assemble/)
  assert.match(edits[1].split('END FILE')[0],/print\(assemble/)
  assert.equal(commands,2)
  assert.deepEqual(saved.map(f=>f['app.py']),[source.replace('rate = 5','rate = 8').replace('assemble(rate)','rate')])
  assert.equal(result.version.report.workflow.ok,true)
})
